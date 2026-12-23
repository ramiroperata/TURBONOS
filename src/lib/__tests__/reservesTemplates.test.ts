import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import saved from "@/data/macro/planilla_reservas.json";
import { MACRO_CATALOG, reservesTemplateUrl } from "@/data/macro/catalog";
import { loadMacroSeries } from "@/engine/__tests__/helpers/macroFixture";
import { readReservesTemplate } from "@/lib/macro/sources/files/reservesTemplate";
import { fetchReservesTemplates, templateSeries, type SavedTemplates } from "@/lib/macro/sources/reservesTemplates";
import { fetchSeriesHistory } from "@/lib/macro/seriesHistory";
import { fetchCurrencyPoints } from "@/lib/macro/sources/bcraExchange";
import { SourceBreaker } from "@/lib/macro/sources/sourceFetch";
import { readTemplatePdf } from "./helpers/macroFixtures";

const SAVED = saved.months as SavedTemplates;
/** Como si el repositorio sólo tuviera las planillas hasta `month`. */
const savedUntil = (month: string) => Object.fromEntries(Object.entries(SAVED).filter(([m]) => m <= month));

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("lector de la planilla", () => {
  it("lee las dos clases de PDF que publica el BCRA", async () => {
    expect(await readReservesTemplate(readTemplatePdf("2026-01"), "2026-01")).toEqual({
      brutas: 44503.12,
      prestamosYDepositos: 22605.91,
      prestamosYDepositos3m: 21445.38,
      swaps: 18706.39,
      otros: 7503.61,
      encajes: 17250.88,
      tesoro: 526.24,
      organismos: 2411.99,
      otrasCuentas: 118.32,
    });
    expect(await readReservesTemplate(readTemplatePdf("2026-06"), "2026-06")).toEqual(SAVED["2026-06"]);
  });

  it("no toma la planilla de otro mes ni un archivo que no es la planilla", async () => {
    await expect(readReservesTemplate(readTemplatePdf("2026-01"), "2026-02")).rejects.toThrow("no es de 2026-02");
    await expect(readReservesTemplate(new TextEncoder().encode("<html>"), "2026-01")).rejects.toThrow();
  });
});

describe("planillas guardadas", () => {
  it("no falta ningún mes", () => {
    const months = Object.keys(SAVED);
    expect(months[0]).toBe("2024-12");
    months.forEach((month, i) => {
      const index = (m: string) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5));
      if (i > 0) expect(index(month) - index(months[i - 1]), month).toBe(1);
    });
  });

  it("coinciden con lo que el BCRA publica por día: reservas, encajes y depósitos del Tesoro", () => {
    const daily = loadMacroSeries();
    const at = (id: "reservas" | "encajes-dolares" | "tesoro-dolares" | "dolar-oficial", month: string) =>
      daily[id].filter(([d]) => d.startsWith(month)).at(-1)?.[1];
    const months = Object.keys(SAVED).filter((m) => m >= "2025-12");
    expect(months.length).toBeGreaterThanOrEqual(11);
    for (const month of months) {
      const t = SAVED[month];
      expect(Math.abs(t.brutas - at("reservas", month)!), month).toBeLessThan(1.5);
      expect(Math.abs(t.encajes - at("encajes-dolares", month)!), month).toBeLessThan(1.5);
      expect(Math.abs(t.tesoro - at("tesoro-dolares", month)! / at("dolar-oficial", month)!), month).toBeLessThan(1.5);
    }
  });

  it("los US$ 2.500 M que la de diciembre de 2025 no detalla van con los organismos", () => {
    const series = templateSeries(SAVED);
    const at = (key: string) => series.get(key)!.find(([d]) => d === "2025-12-31")![1];
    expect(at("bopreal")).toBeCloseTo(2315.72, 2);
    expect(at("repo")).toBeCloseTo(5791.85, 2);
    expect(at("netas")).toBeCloseTo(1573.68, 2);
    expect(at("supernetas")).toBeCloseTo(-2711.9, 2);
  });
});

describe("descarga de las planillas nuevas", () => {
  const files: Record<string, { body: Uint8Array; etag: string | null }> = {};
  let asked: string[] = [];
  beforeEach(() => {
    for (const key of Object.keys(files)) delete files[key];
    asked = [];
    vi.stubGlobal("fetch", async (url: string, init: { headers: Record<string, string> }) => {
      const month = Object.keys(files).find((m) => reservesTemplateUrl(m) === url);
      const tag = init.headers["If-None-Match"];
      asked.push(`${url.slice(-8, -4)}${tag ? ` ${tag}` : ""}`);
      if (!month) return new Response("<html>", { status: 404 });
      const { body, etag } = files[month];
      if (etag && tag === etag) return new Response(null, { status: 304 });
      return new Response(body as BodyInit, { headers: etag ? { etag } : {} });
    });
  });
  const load = (tag: string | null = null, todayISO = "2026-07-25") =>
    fetchReservesTemplates(new SourceBreaker(), tag, { todayISO, months: savedUntil("2026-05"), savedOn: "2026-06-24" });
  const loaded = async (...args: Parameters<typeof load>) => {
    const answer = await load(...args);
    if (answer === "sin cambios") throw new Error("Tendría que traer las series");
    return answer;
  };

  it("sólo pide los meses que no están en el repositorio, y un mes sin publicar no es una falla", async () => {
    const first = await loaded();
    expect(asked).toEqual(["0626"]);
    expect(first.series.get("netas")!.at(-1)![0]).toBe("2026-05-31");
    // Mientras no salga, no hay nada nuevo.
    expect(await load(first.tag)).toBe("sin cambios");
  });

  it("suma la planilla cuando sale y después sólo pregunta si cambió", async () => {
    const before = await loaded();
    files["2026-06"] = { body: readTemplatePdf("2026-06"), etag: '"a"' };
    const after = await loaded(before.tag);
    expect(after.series.get("netas")!.at(-1)).toEqual(["2026-06-30", 4884.94]);
    expect(after.series.get("supernetas")!.at(-1)).toEqual(["2026-06-30", -1704.43]);
    asked = [];
    expect(await load(after.tag)).toBe("sin cambios");
    expect(asked).toEqual(['0626 "a"']);
    // Con el mes siguiente por salir, tampoco cambia nada.
    expect(await load(after.tag, "2026-08-10")).toBe("sin cambios");
    // Si el BCRA la corrige, se vuelve a leer.
    files["2026-06"].etag = '"b"';
    expect((await loaded(after.tag)).tag).toContain('\\"b\\"');
  });

  it("sin ninguna por salir vuelve a pedir la última guardada, y toma la corrección", async () => {
    const old = { ...savedUntil("2026-06"), "2026-06": { ...SAVED["2026-06"], brutas: 40000 } };
    const ask = (tag: string | null = null) =>
      fetchReservesTemplates(new SourceBreaker(), tag, { todayISO: "2026-07-25", months: old, savedOn: "2026-07-24" });
    files["2026-06"] = { body: readTemplatePdf("2026-06"), etag: '"a"' };
    const answer = await ask();
    if (answer === "sin cambios") throw new Error("Tendría que traer las series");
    expect(asked).toEqual(["0626"]);
    expect(answer.series.get("brutas")!.at(-1)).toEqual(["2026-06-30", 44870.21]);
    expect(await ask(answer.tag)).toBe("sin cambios");
    // Con el BCRA caído falla, y la vista dice que es lo guardado.
    vi.stubGlobal("fetch", async () => new Response("", { status: 503 }));
    await expect(ask(answer.tag)).rejects.toThrow("El BCRA respondió con el error 503");
  });

  it("un cambio de formato o una caída avisan, sin tocar lo que ya se mostraba", async () => {
    files["2026-06"] = { body: readTemplatePdf("2026-01"), etag: '"a"' };
    await expect(load()).rejects.toThrow("El BCRA cambió el formato de la planilla de reservas");
    files["2026-06"] = { body: readTemplatePdf("2026-06"), etag: '"a"' };
    const { tag } = await loaded();
    delete files["2026-06"];
    await expect(load(tag)).rejects.toThrow("no tiene la planilla de reservas donde la publica siempre");
    vi.stubGlobal("fetch", async () => new Response("", { status: 503 }));
    await expect(load(tag)).rejects.toThrow("El BCRA respondió con el error 503");
  });
});

describe("cotización del yuan", () => {
  it("la da vuelta y junta las páginas de una historia larga", async () => {
    const all = Array.from({ length: 1500 }, (_, i) => new Date(Date.UTC(2022, 0, 1 + i)).toISOString().slice(0, 10));
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (input: string) => {
      const url = new URL(input);
      urls.push(url.search);
      const until = url.searchParams.get("fechahasta")!;
      const rows = all.filter((d) => d <= until).slice(-1000).reverse();
      return Response.json({ results: [...rows.map((fecha) => ({ fecha, detalle: [{ tipoPase: 0.149091 }] })), { fecha: "mal" }, null] });
    });
    const points = await fetchCurrencyPoints("CNY", { desde: "1900-01-01", hasta: "2026-12-22", revalidateSec: 0 }, new SourceBreaker());
    expect(points).toHaveLength(1500);
    expect(points[0]).toEqual(["2022-01-01", 6.7073]);
    expect(urls).toHaveLength(2);
  });

  it("la historia completa arranca en la primera fecha que acepta el BCRA", async () => {
    vi.stubGlobal("fetch", async (input: string) =>
      new URL(input).searchParams.get("fechadesde")! < "1992-01-02"
        ? new Response("", { status: 400 })
        : Response.json({ results: [{ fecha: "2026-12-22", detalle: [{ tipoPase: 0.176321 }] }] })
    );
    for (const def of MACRO_CATALOG.filter((d) => d.source === "bcra-cambio")) {
      expect(await fetchSeriesHistory(def), def.id).toEqual([["2026-12-22", 5.6715]]);
    }
  });
});
