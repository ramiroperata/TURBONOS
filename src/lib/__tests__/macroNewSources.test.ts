import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MACRO_FILES } from "@/data/macro/catalog";
import { EXCHANGE_BALANCE_SHEET, FILE_PARSERS, parseExchangeBalance } from "@/lib/macro/sources/files/parsers";
import { readXlsxSheet } from "@/lib/macro/sources/files/xlsx";
import { fetchMacroFile } from "@/lib/macro/sources/macroFiles";
import { SourceBreaker } from "@/lib/macro/sources/sourceFetch";
import { FILE_FIXTURES, parsedFileFixtures, readExchangeFile } from "./helpers/macroFixtures";
import { createMacroSources } from "./helpers/macroSources";

/** Los valores esperados salen de la ficha técnica de los indicadores, calculados aparte con otro lector. */
const files = parsedFileFixtures();
const at = (file: string, key: string, date: string) => files[file].get(key)?.find(([d]) => d === date)?.[1];

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("tipo de cambio real y materias primas del BCRA", () => {
  it("el 22 de diciembre de 2026", () => {
    const day = (key: string) => at("bcra-itcrm", key, "2026-12-22");
    expect([day("itcrm"), day("brasil"), day("eeuu"), day("china"), day("euro")]).toEqual([81.7, 78.81, 94.19, 74.49, 88.36]);
    // Contra los diez años anteriores: casi siempre estuvo más alto.
    expect(day("itcrm:percentil")).toBe(5.7);
    expect(at("bcra-itcrm", "itcrm:mes", "2026-11-30")).toBeGreaterThan(80);
  });

  it("no hay percentil sin los diez años de datos", () => {
    // El archivo recortado arranca el 1 de diciembre de 2016.
    expect(files["bcra-itcrm"].get("itcrm:percentil")![0][0]).toBe("2026-12-01");
  });

  it("materias primas el 21 de diciembre de 2026", () => {
    expect(["total", "agro", "metales", "hidrocarburos"].map((k) => at("bcra-ipmp", k, "2026-12-21"))).toEqual([286.72, 230.06, 600.69, 488.23]);
  });
});

describe("aperturas del IPC", () => {
  it("media recortada, mediana y difusión de noviembre, octubre y abril de 2026", () => {
    expect(at("indec-aperturas", "recortada", "2026-11-30")).toBe(1.61);
    expect(at("indec-aperturas", "mediana", "2026-11-30")).toBe(1.53);
    expect(["2026-11-30", "2026-10-31", "2026-04-30"].map((d) => Math.round(at("indec-aperturas", "difusion", d)!))).toEqual([24, 45, 72]);
  });
});

describe("comercio exterior y actividad por sector del INDEC", () => {
  it("precio y cantidad de noviembre de 2026", () => {
    const november = (key: string) => at("indec-precios-comercio", key, "2026-11-30");
    expect([november("expo:precio"), november("expo:cantidad")]).toEqual([219.11, 145.76]);
    expect([november("impo:precio"), november("impo:cantidad")]).toEqual([137.17, 231.64]);
  });

  it("los 16 rubros de octubre de 2026, y ningún cero negativo", () => {
    const sectors = files["indec-emae-sectores"];
    expect(sectors.size).toBe(16);
    expect(at("indec-emae-sectores", "C", "2026-10-31")).toBe(11.53);
    expect(at("indec-emae-sectores", "impuestos", "2026-10-31")).toBe(-4.01);
    for (const points of sectors.values()) for (const [, value] of points) expect(Object.is(value, -0)).toBe(false);
  });
});

describe("balance cambiario del BCRA", () => {
  const url = MACRO_FILES["bcra-cambios"].url;
  const requests = () => vi.mocked(fetch).mock.calls.filter(([input]) => input === url);

  it("octubre de 2026", () => {
    const october = (key: string) => at("bcra-cambios", key, "2026-10-31");
    expect(["cuenta-corriente", "inversion-directa", "deuda-privada", "dolarizacion"].map(october)).toEqual([2200.04, -318.96, 1866.05, -3070.33]);
  });

  it("si una columna cambia de título, avisa en vez de leer otra", () => {
    const grid = readXlsxSheet(readExchangeFile(), EXCHANGE_BALANCE_SHEET).map((row) =>
      row.map((cell) => (typeof cell === "string" && cell.startsWith("Compra-venta de billetes") ? "Otra cosa" : cell))
    );
    expect(() => parseExchangeBalance(grid)).toThrow("Cambió la columna bal040");
  });

  it("se lee por partes, y da lo mismo que el archivo entero", async () => {
    const sources = createMacroSources();
    const file = await fetchMacroFile("bcra-cambios", new SourceBreaker());
    expect(file).toMatchObject({ tag: expect.stringMatching(/\|"cambios-1"$/) });
    expect(file === "sin cambios" ? null : file.series).toEqual(files["bcra-cambios"]);
    // El final del archivo, los tres archivos chicos y la hoja; del segundo en adelante, atados a la misma versión.
    const headers = requests().map(([, init]) => (init as { headers: Record<string, string> }).headers);
    expect(headers[0]).toEqual({ Range: "bytes=-65536" });
    expect(headers.slice(1).every((h) => h["If-Range"] === '"cambios-1"')).toBe(true);
    expect(sources.exchange.sentBytes).toBeGreaterThan(0);
  });

  it("si no cambió, un solo pedido alcanza para saberlo", async () => {
    createMacroSources();
    const first = await fetchMacroFile("bcra-cambios", new SourceBreaker());
    const before = requests().length;
    expect(await fetchMacroFile("bcra-cambios", new SourceBreaker(), first === "sin cambios" ? null : first.tag)).toBe("sin cambios");
    expect(requests().length - before).toBe(1);
  });

  it("si el servidor manda el archivo entero, no lo lee", async () => {
    createMacroSources().exchange.acceptsRanges = false;
    await expect(fetchMacroFile("bcra-cambios", new SourceBreaker())).rejects.toThrow("El BCRA no deja leer el archivo por partes");
  });

  it("si el archivo cambia a mitad de la lectura, no mezcla las dos versiones", async () => {
    const sources = createMacroSources();
    const answer = vi.mocked(fetch).getMockImplementation()!;
    let served = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
      if (input === url && ++served === 2) sources.exchange.etag = '"cambios-2"';
      return answer(input, init);
    }));
    await expect(fetchMacroFile("bcra-cambios", new SourceBreaker())).rejects.toThrow("no deja leer el archivo por partes");
  });
});

describe("los archivos nuevos avisan si cambia el armado", () => {
  it("sin la hoja o la columna esperada no se lee nada", () => {
    expect(() => FILE_PARSERS["indec-emae-sectores"](FILE_FIXTURES["indec-emae"]())).toThrow("Falta la hoja con las variaciones por sector");
    expect(() => FILE_PARSERS["bcra-itcrm"](FILE_FIXTURES["bcra-ipmp"]())).toThrow("no trae la hoja");
    expect(() => FILE_PARSERS["indec-precios-comercio"](FILE_FIXTURES["indec-emae"]())).toThrow("Falta la columna");
  });
});
