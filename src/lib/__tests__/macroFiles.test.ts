import { deflateRawSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MACRO_CATALOG, MACRO_FILES, getMacroSeriesDef } from "@/data/macro/catalog";
import { FILE_PARSERS } from "@/lib/macro/sources/files/parsers";
import { readXls } from "@/lib/macro/sources/files/xls";
import { excelDateToISO, readXlsxSheet } from "@/lib/macro/sources/files/xlsx";
import { fetchMacroFile, MACRO_FILE_IDS, pointsFromFile, seriesInFile } from "@/lib/macro/sources/macroFiles";
import { SourceBreaker, SourceError } from "@/lib/macro/sources/sourceFetch";
import { buildXls, cells, record } from "./helpers/buildXls";
import { FILE_FIXTURES, readFixture, WHOLE_FILE_IDS } from "./helpers/macroFixtures";

const at = (points: ReadonlyArray<readonly [string, number]> | undefined, date: string) => points?.find(([d]) => d === date)?.[1];

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("IPC del INDEC", () => {
  const series = FILE_PARSERS["indec-ipc"](FILE_FIXTURES["indec-ipc"]());

  it("noviembre de 2026 da lo que publicó el INDEC", () => {
    const november = (key: string) => at(series.get(key), "2026-11-30");
    expect([november("0:mes"), november("0:anio")]).toEqual([1.5, 31.9]);
    expect([november("Núcleo:mes"), november("Núcleo:anio")]).toEqual([1.4, 29.2]);
    expect([november("Regulados:mes"), november("Regulados:anio")]).toEqual([2.6, 43.3]);
    expect([november("Estacional:mes"), november("Estacional:anio")]).toEqual([-0.4, 27.1]);
    expect([november("B:mes"), november("S:mes")]).toEqual([0.8, 2.8]);
    expect([november("01:mes"), november("04:mes")]).toEqual([0.1, 3.5]);
  });

  it("toma sólo el total nacional, con los meses en orden y sin repetir", () => {
    const csv = FILE_FIXTURES["indec-ipc"]().toString("latin1");
    expect(csv).toContain(";GBA");
    for (const [key, points] of series) {
      const dates = points.map(([d]) => d);
      expect(dates, key).toEqual([...new Set(dates)].sort());
    }
    expect(series.get("0:indice")!.slice(0, 2)).toEqual([["2016-12-31", 100], ["2017-01-31", 101.5859]]);
  });

  it("lo que no está disponible no se vuelve cero", () => {
    // Diciembre de 2016 es la base: el INDEC pone NA en las variaciones.
    expect(at(series.get("0:mes"), "2016-12-31")).toBeUndefined();
    expect(at(series.get("0:anio"), "2017-01-31")).toBeUndefined();
  });

  it("si cambia un título de columna, avisa en vez de leer otra", () => {
    const changed = Buffer.from(FILE_FIXTURES["indec-ipc"]().toString("latin1").replace("v_m_IPC", "variacion"), "latin1");
    expect(() => FILE_PARSERS["indec-ipc"](changed)).toThrow("Falta la columna v_m_IPC");
  });
});

describe("EMAE y balanza comercial del INDEC", () => {
  it("octubre de 2026: actividad", () => {
    const series = FILE_PARSERS["indec-emae"](FILE_FIXTURES["indec-emae"]());
    expect(series.get("desestacionalizado")!.at(-1)).toEqual(["2026-10-31", 152.1512]);
    expect(series.get("mes")!.at(-1)).toEqual(["2026-10-31", -0.04]);
    expect(series.get("anio")!.at(-1)).toEqual(["2026-10-31", -1.84]);
    expect(series.get("desestacionalizado")![0]).toEqual(["2004-01-31", 98.4565]);
    expect(series.get("desestacionalizado")).toHaveLength(274);
    // El INDEC completa con ceros el primer año, que no tiene contra qué compararse.
    expect(series.get("anio")![0][0]).toBe("2005-01-31");
  });

  it("noviembre de 2026: exportaciones, importaciones y saldo", () => {
    const series = FILE_PARSERS["indec-ica"](FILE_FIXTURES["indec-ica"]());
    expect(["exportaciones", "importaciones", "saldo"].map((key) => series.get(key)!.at(-1))).toEqual([
      ["2026-11-30", 9201.86],
      ["2026-11-30", 5943.01],
      ["2026-11-30", 3258.85],
    ]);
  });

  it("los años provisorios, que llevan asterisco, no pisan al último definitivo", () => {
    const series = FILE_PARSERS["indec-ica"](FILE_FIXTURES["indec-ica"]());
    const exports = series.get("exportaciones")!;
    // De enero de 1990 a noviembre de 2026, sin huecos.
    expect(exports).toHaveLength(36 * 12 + 11);
    expect(at(exports, "2023-11-30")).not.toBe(9201.86);
    expect(at(exports, "2024-11-30")).toBeDefined();
    for (const [date, balance] of series.get("saldo")!) {
      expect(Math.abs(at(exports, date)! - at(series.get("importaciones"), date)! - balance), date).toBeLessThan(0.011);
    }
  });

  it("si un año no se reconoce, avisa en vez de mezclar los meses", () => {
    const sheet = [
      cells.label(0, 2, "Exportaciones"),
      cells.label(0, 3, "Importaciones"),
      cells.label(0, 4, "Saldo"),
      ...[cells.label(1, 0, "2025"), cells.label(1, 1, "Enero"), cells.number(1, 2, 5)],
      ...[cells.label(2, 0, "2026 (prov.)"), cells.label(2, 1, "Enero"), cells.number(2, 2, 6)],
    ];
    expect(() => FILE_PARSERS["indec-ica"](buildXls("FOB-CIF", Buffer.alloc(0), sheet))).toThrow("no van en orden");
  });
});

describe("historia del REM", () => {
  const series = FILE_PARSERS["bcra-rem"](FILE_FIXTURES["bcra-rem"]());

  it("la encuesta de noviembre de 2026", () => {
    expect(at(series.get("ipc:mediana"), "2026-11-30")).toBe(1.8);
    expect(at(series.get("ipc:desvio"), "2026-11-30")).toBe(0.1478);
    expect(at(series.get("nucleo:mediana"), "2026-11-30")).toBe(1.75);
    expect(at(series.get("expo:mediana"), "2026-11-30")).toBe(9046.5);
    expect(at(series.get("expo:desvio"), "2026-11-30")).toBe(453.4869);
    expect(at(series.get("impo:mediana"), "2026-11-30")).toBe(6202.2877);
    expect(series.get("ipc:mediana")!.at(-1)).toEqual(["2027-05-31", 1.6]);
  });

  it("los próximos 12 meses se leen aunque cambie la mayúscula", () => {
    const next = series.get("ipc:12m")!;
    expect(next.at(-1)).toEqual(["2026-11-30", 23.5]);
    expect(next.length).toBeGreaterThan(12);
    expect(next.at(-2)![0]).toBe("2026-10-31"); // esa encuesta es del 30/10: va fechada a fin de mes
  });

  it("de cada mes se queda con la última encuesta, y todas llegan a seis meses", () => {
    // La encuesta de noviembre ya no pregunta el dólar de noviembre: queda el de octubre.
    expect(at(series.get("dolar:mediana"), "2026-11-30")).toBe(1558.4818);
    for (const key of ["ipc", "nucleo", "expo", "impo", "dolar", "tamar"]) expect(series.get(`${key}:mediana`)!.at(-1)![0], key).toBe("2027-05-31");
  });

  it("el resultado primario del año y el del siguiente, en millones", () => {
    expect(series.get("primario:anio")!.at(-1)).toEqual(["2026-11-30", 15_220_000]);
    expect(series.get("primario:siguiente")!.at(-1)).toEqual(["2026-11-30", 18_479_000.8]);
    // Hasta octubre la encuesta lo escribía con otra mayúscula.
    expect(series.get("primario:anio")!.at(-2)![0]).toBe("2026-10-31");
  });

  it("avisa si la hoja o las columnas no están", () => {
    expect(() => readXlsxSheet(FILE_FIXTURES["bcra-rem"](), "Otra hoja")).toThrow('no trae la hoja "Otra hoja"');
    expect(() => FILE_PARSERS["bcra-rem"](Buffer.from("no es un zip, pero tiene más de veintidós letras"))).toThrow("No es un .xlsx");
  });
});

describe("lector de .xls", () => {
  const u16 = (n: number) => Buffer.from([n & 0xff, n >> 8]);
  const sst = (...blocks: Buffer[]) =>
    Buffer.concat(blocks.map((b, i) => (i === 0 ? record(0xfc, Buffer.concat([Buffer.from([2, 0, 0, 0, 2, 0, 0, 0]), b])) : record(0x3c, b))));

  it("lee cada tipo de celda", () => {
    const rows = [
      cells.shared(0, 0, 1),
      cells.number(0, 2, 152.15),
      cells.rk(1, 0, (-7 << 2) | 0x02), // entero
      cells.rk(1, 1, (12345 << 2) | 0x03), // entero dividido por cien
      cells.rks(2, 1, [(1 << 2) | 0x02, (250 << 2) | 0x03]),
      cells.formula(3, 0, 4.5),
      cells.textFormula(3, 1, "según año"),
      cells.label(4, 0, "suelto"),
    ];
    const strings = sst(Buffer.concat([u16(1), Buffer.from([0]), Buffer.from("a"), u16(3), Buffer.from([0]), Buffer.from("mes")]));
    expect([...readXls(buildXls("Tabla", strings, rows))]).toEqual([
      ["Tabla", [["mes", null, 152.15], [-7, 123.45], [null, 1, 2.5], [4.5, "según año"], ["suelto"]]],
    ]);
  });

  it("une los textos que se cortan entre dos registros, aunque cambie el ancho de las letras", () => {
    const strings = sst(
      Buffer.concat([u16(12), Buffer.from([0]), Buffer.from("Exporta", "latin1")]),
      // Al seguir, el primer byte dice que ahora van dos bytes por letra.
      Buffer.concat([Buffer.from([1]), Buffer.from("cione", "utf16le"), u16(4), Buffer.from([1]), Buffer.from("añ", "utf16le")]),
      Buffer.concat([Buffer.from([0]), Buffer.from("os", "latin1")])
    );
    const book = buildXls("Tabla", strings, [cells.shared(0, 0, 0), cells.shared(0, 1, 1)]);
    expect(readXls(book).get("Tabla")).toEqual([["Exportacione", "años"]]);
  });

  it("lee los libros chicos, que van guardados de otra manera", () => {
    const strings = sst(Buffer.concat([u16(1), Buffer.from([0]), Buffer.from("a"), u16(1), Buffer.from([0]), Buffer.from("b")]));
    const book = buildXls("Hoja 1", strings, Array.from({ length: 40 }, (_, i) => cells.number(i, 0, i)), { small: true });
    expect(readXls(book).get("Hoja 1")!.map((row) => row[0])).toEqual(Array.from({ length: 40 }, (_, i) => i));
  });

  it("un archivo que no es, o que llegó cortado, da error", () => {
    expect(() => readXls(Buffer.from("<html>"))).toThrow("No es un .xls");
    expect(() => readXls(FILE_FIXTURES["indec-emae"]().subarray(0, 20_000))).toThrow();
    expect(() => FILE_PARSERS["indec-ica"](FILE_FIXTURES["indec-ica"]().subarray(0, 100_000))).toThrow();
  });
});

describe("lector de .xlsx", () => {
  /** Zip con los archivos dados, comprimidos o no. */
  function zip(entries: Record<string, string>, method: 0 | 8 = 8): Buffer {
    const locals: Buffer[] = [];
    const index: Buffer[] = [];
    let offset = 0;
    for (const [name, text] of Object.entries(entries)) {
      const data = method === 8 ? deflateRawSync(Buffer.from(text)) : Buffer.from(text);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(name.length, 26);
      const entry = Buffer.alloc(46);
      entry.writeUInt32LE(0x02014b50, 0);
      entry.writeUInt16LE(method, 10);
      entry.writeUInt32LE(data.length, 20);
      entry.writeUInt16LE(name.length, 28);
      entry.writeUInt32LE(offset, 42);
      locals.push(local, Buffer.from(name), data);
      index.push(entry, Buffer.from(name));
      offset += 30 + name.length + data.length;
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(Object.keys(entries).length, 10);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, ...index, end, Buffer.from("comentario")]);
  }
  const book = (sheet: string) => ({
    "xl/workbook.xml": '<workbook><sheets><sheet name="A &amp; B" sheetId="1" r:id="rId7"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId7" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/sharedStrings.xml": "<sst><si><r><t>Pró</t></r><r><t xml:space=\"preserve\">x. </t></r></si><si><t>a &lt; b &#241;</t></si></sst>",
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${sheet}</sheetData></worksheet>`,
  });
  const sheet =
    '<row r="2"><c r="A2" t="s"><v>0</v></c><c r="C2"><v>1.5</v></c><c r="D2" s="4"/><c r="E2" t="str"><v>fórmula</v></c></row>' +
    '<row r="3"><c r="A3" t="inlineStr"><is><t>suelto</t></is></c><c r="B3" t="e"><v>#N/A</v></c><c r="AA3" t="s"><v>1</v></c></row>';

  it("lee los tipos de celda, los saltos de fila y los textos en tramos", () => {
    for (const method of [8, 0] as const) {
      const grid = readXlsxSheet(zip(book(sheet), method), "A & B");
      expect(grid[0]).toEqual([]);
      expect(grid[1]).toEqual(["Próx. ", null, 1.5, null, "fórmula"]);
      expect([grid[2][0], grid[2][1], grid[2][26]]).toEqual(["suelto", null, "a < b ñ"]);
    }
  });

  it("pasa las fechas de la planilla", () => {
    expect([excelDateToISO(46356), excelDateToISO(42551)]).toEqual(["2026-11-30", "2016-06-30"]);
  });
});

describe("descarga de los archivos", () => {
  const answer = (body: Buffer | string, headers: Record<string, string> = {}, status = 200) => {
    const seen: Array<Record<string, string>> = [];
    vi.stubGlobal("fetch", async (_url: string, init: { headers: Record<string, string> }) => {
      seen.push(init.headers);
      return new Response(status === 304 ? null : typeof body === "string" ? body : new Uint8Array(body), { status, headers });
    });
    return seen;
  };

  it("cada serie del catálogo que sale de un archivo está en ese archivo", async () => {
    for (const id of WHOLE_FILE_IDS) {
      answer(FILE_FIXTURES[id](), { etag: '"v1"' });
      const file = await fetchMacroFile(id, new SourceBreaker());
      if (file === "sin cambios") throw new Error("No se pidió con marca");
      expect(file.tag).toMatch(/^\d+\|"v1"$/);
      for (const def of seriesInFile(id)) expect(pointsFromFile(def, file).length, def.id).toBeGreaterThan(0);
    }
    expect(MACRO_FILE_IDS.flatMap(seriesInFile)).toHaveLength(MACRO_CATALOG.filter((d) => d.source in MACRO_FILES).length);
  });

  it("manda la marca de la versión que tiene, y si no cambió no hay nada que leer", async () => {
    const first = answer(readFixture("ipc_divisiones.csv"), { etag: '"abc:0"' });
    const file = await fetchMacroFile("indec-ipc", new SourceBreaker());
    expect(first).toEqual([{}]);
    const again = answer("", {}, 304);
    const tag = file === "sin cambios" ? null : file.tag;
    expect(await fetchMacroFile("indec-ipc", new SourceBreaker(), tag)).toBe("sin cambios");
    expect(again).toEqual([{ "If-None-Match": '"abc:0"' }]);
  });

  it("una marca de otra versión del lector no se manda: hay que leer de nuevo", async () => {
    const seen = answer(readFixture("ipc_divisiones.csv"));
    const file = await fetchMacroFile("indec-ipc", new SourceBreaker(), '0|"abc:0"');
    expect(seen).toEqual([{}]);
    // Sin marca del servidor, la próxima vez se baja entero.
    expect(file).toMatchObject({ tag: null });
  });

  it("una página web con respuesta buena es un archivo que falta, no una caída", async () => {
    const page = "\r\n<!DOCTYPE html><html><title>INDEC</title></html>";
    const breaker = new SourceBreaker(1);
    for (const type of ["text/html; charset=utf-8", "application/octet-stream"]) {
      answer(page, { "content-type": type });
      await expect(fetchMacroFile("indec-ica", breaker)).rejects.toThrow("El INDEC no tiene el archivo donde lo publica siempre");
    }
    expect(breaker.isOpen).toBe(false);
  });

  it("si cambió el armado lo dice, y anota el motivo", async () => {
    answer("Codigo;Periodo\n0;202611", { "content-type": "text/csv" });
    const error = await fetchMacroFile("indec-ipc", new SourceBreaker()).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(SourceError);
    expect(error).toMatchObject({ message: "El INDEC cambió el formato del archivo", isOutage: false });
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("INDEC, IPC"), expect.stringContaining("Falta la columna"));
  });

  it("un cero en una serie que no puede valer cero es un error de carga", () => {
    const file = { tag: null, series: new Map([["exportaciones", [["2026-10-31", 0], ["2026-11-30", 9201.86]] as Array<[string, number]>], ["saldo", [["2026-11-30", -5]] as Array<[string, number]>]]) };
    expect(pointsFromFile(getMacroSeriesDef("exportaciones")!, file)).toEqual([["2026-11-30", 9201.86]]);
    expect(pointsFromFile(getMacroSeriesDef("saldo-comercial")!, file)).toEqual([["2026-11-30", -5]]);
    expect(() => pointsFromFile(getMacroSeriesDef("importaciones")!, file)).toThrow("El archivo no trae esta serie");
  });
});
