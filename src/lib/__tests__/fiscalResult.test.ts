import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MACRO_FILES } from "@/data/macro/catalog";
import { createMacroFeed } from "@/lib/macro/macroFeed";
import type { MacroBackend } from "@/lib/macro/macroStore";
import { readFiscalReport, type FiscalMonths } from "@/lib/macro/sources/files/fiscalReport";
import { fetchFiscalResult, parseReportLinks, pickFiscalNews, SAVED_FISCAL, savedFiscalSeries } from "@/lib/macro/sources/fiscalResult";
import { SourceBreaker } from "@/lib/macro/sources/sourceFetch";
import { parseTreasuryNews } from "@/lib/macro/sources/treasuryPages";
import { readFiscalFixture, readPage } from "./helpers/macroFixtures";
import { createMacroSources } from "./helpers/macroSources";

const NEWS = MACRO_FILES["hacienda-imig"].url;
const ARTICLE = "https://www.argentina.gob.ar/noticias/en-noviembre-el-sector-publico-nacional-continuo-registrando-superavit-financiero-33148";
const REPORT = "https://www.argentina.gob.ar/sites/default/files/2026/12/imig_noviembre_2026-12_0.xlsx";
const upTo = (month: string): FiscalMonths => Object.fromEntries(Object.entries(SAVED_FISCAL).filter(([m]) => m <= month));
const at = (points: ReadonlyArray<readonly [string, number]> | undefined, date: string) => points?.find(([d]) => d === date)?.[1];

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("informe mensual de Hacienda", () => {
  it("noviembre de 2026, con los once meses del año", () => {
    const months = readFiscalReport(readFiscalFixture("2026-11"), "2026-11");
    expect(Object.keys(months)).toHaveLength(11);
    // Los números que cita la noticia: superávit financiero de $33.148 millones y primario de $2.025.404 millones.
    expect(months["2026-11"]).toEqual({
      ingresos: 15_150_124.8,
      gasto: 13_124_721.2,
      primario: 2_025_403.6,
      intereses: 1_992_256,
      financiero: 33_147.6,
      extraordinarios: 0,
      programa: 2_119_381.9,
    });
    expect(months["2026-01"].extraordinarios).toBe(1_039_903.3);
  });

  it("diciembre de 2025, que venía con otro armado: el mes y el del año anterior", () => {
    const months = readFiscalReport(readFiscalFixture("2025-12"), "2025-12");
    expect(Object.keys(months).sort()).toEqual(["2024-12", "2025-12"]);
    expect(months["2025-12"]).toMatchObject({ primario: -2_876_449.6 });
    expect(months["2025-12"].extraordinarios).toBeUndefined();
    // Lo guardado viene de datos.gob.ar: las dos publicaciones dicen lo mismo.
    for (const [month, values] of Object.entries(months)) {
      for (const key of ["ingresos", "gasto", "primario", "intereses", "financiero"] as const) {
        expect(Math.abs(values[key] - SAVED_FISCAL[month][key]), `${month} ${key}`).toBeLessThan(1);
      }
    }
  });

  it("si no trae el mes que se busca, avisa", () => {
    expect(() => readFiscalReport(readFiscalFixture("2025-12"), "2026-11")).toThrow("no trae 2026-11");
  });
});

describe("historia guardada", () => {
  it("va de enero de 2016 en adelante sin saltear un mes, y en todos cierran las cuentas", () => {
    const months = Object.keys(SAVED_FISCAL);
    expect(months[0]).toBe("2016-01");
    expect(months.length).toBe((Number(months.at(-1)!.slice(0, 4)) - 2016) * 12 + Number(months.at(-1)!.slice(5)));
    for (const [month, m] of Object.entries(SAVED_FISCAL)) {
      expect(Math.abs(m.ingresos - m.gasto - m.primario), month).toBeLessThan(1);
      expect(Math.abs(m.primario - m.intereses - m.financiero), month).toBeLessThan(1);
    }
  });

  it("coincide con lo que dijo Hacienda en cada noticia de 2026", () => {
    const quoted = pickFiscalNews(parseTreasuryNews(readPage("hacienda_noticias"))!).flatMap(({ month, title }) => {
      const primary = /(?:superávit|déficit) primario de \$([\d.]+) millones/.exec(title)?.[1];
      return primary ? [[month, Number(primary.replaceAll(".", ""))] as const] : [];
    });
    expect(quoted.length).toBeGreaterThanOrEqual(5);
    for (const [month, primary] of quoted) expect(Math.round(Math.abs(SAVED_FISCAL[month].primario)), month).toBe(primary);
  });
});

describe("el mes nuevo", () => {
  it("reconoce las noticias del resultado y elige el Excel de ingresos y gastos", () => {
    const news = pickFiscalNews(parseTreasuryNews(readPage("hacienda_noticias"))!);
    expect(news[0]).toMatchObject({ date: "2026-12-17", month: "2026-11", url: ARTICLE });
    expect(news.map((n) => n.month)).toContain("2026-06"); // "En el primer semestre de 2026…"
    expect(parseReportLinks(readPage("hacienda_noticia_noviembre"))).toEqual([
      REPORT,
      "https://www.argentina.gob.ar/sites/default/files/2026/12/noviembre_26.xlsx",
    ]);
  });

  function serve(pages: Record<string, string | Buffer | undefined>) {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      const body = pages[url];
      return body === undefined ? new Response("", { status: 404 }) : new Response(typeof body === "string" ? body : new Uint8Array(body));
    });
    return calls;
  }

  it("si el último ya está guardado, sólo mira el listado", async () => {
    const calls = serve({ [NEWS]: readPage("hacienda_noticias") });
    const { series } = await fetchFiscalResult(new SourceBreaker(), upTo("2026-11"));
    expect(calls).toEqual([NEWS]);
    expect(series.get("primario")!.at(-1)).toEqual(["2026-11-30", 2_025_403.6]);
  });

  it("si faltan meses, los completa con el archivo más nuevo", async () => {
    const calls = serve({ [NEWS]: readPage("hacienda_noticias"), [ARTICLE]: readPage("hacienda_noticia_noviembre"), [REPORT]: readFiscalFixture("2026-11") });
    const { series } = await fetchFiscalResult(new SourceBreaker(), upTo("2026-08"));
    expect(calls).toEqual([NEWS, ARTICLE, REPORT]);
    for (const [key, points] of savedFiscalSeries()) expect(series.get(key), key).toEqual(points.filter(([date]) => date <= "2026-11-30"));
  });

  it("si el archivo no se puede leer, falla: no deja un mes sin avisar", async () => {
    serve({ [NEWS]: readPage("hacienda_noticias"), [ARTICLE]: "<p>La noticia, sin archivos</p>" });
    await expect(fetchFiscalResult(new SourceBreaker(), upTo("2026-10"))).rejects.toThrow("cambió el formato");
    serve({ [NEWS]: "<p>Otra página</p>" });
    await expect(fetchFiscalResult(new SourceBreaker(), upTo("2026-11"))).rejects.toThrow("no tiene los resultados");
  });

  it("con el sitio caído el tablero muestra lo del repositorio y dice por qué", async () => {
    const sources = createMacroSources();
    sources.override = (url) => (url.hostname === "www.argentina.gob.ar" ? new Response("", { status: 503 }) : undefined);
    const empty: MacroBackend = { readSeries: async () => ({}), writeSeries: async () => {}, readVersions: async () => ({}), writeVersions: async () => {} };
    const { board } = await createMacroFeed({ now: () => new Date("2026-12-22T23:40:00Z"), backend: () => empty }).load();
    const payload = board.series["fiscal-primario"];
    expect(payload.origin).toBe("guardado");
    expect(payload.error).toMatch(/^La Secretaría de Hacienda /);
    expect(at(payload.points, "2026-11-30")).toBe(2_025_403.6);
    // Lo demás sigue en vivo.
    expect(board.series["inflacion-mensual"].origin).toBe("vivo");
  });
});
