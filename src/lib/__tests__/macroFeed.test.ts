import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MACRO_CATALOG } from "@/data/macro/catalog";
import { captureMacro } from "@/lib/macro/captureMacro";
import { buildBoardCsv, buildSeriesCsv } from "@/lib/macro/macroCsv";
import { boardStartISO, createMacroFeed } from "@/lib/macro/macroFeed";
import {
  appendVersion,
  createFileBackend,
  createKvBackend,
  diffPoints,
  readStoredMacro,
  saveMacro,
  type MacroBackend,
} from "@/lib/macro/macroStore";
import { macroTtlMs } from "@/lib/macro/publicationWindow";
import { fetchSeriesHistory } from "@/lib/macro/seriesHistory";
import { fetchIndexPoints } from "@/lib/macro/sources/argentinaDatos";
import { fetchBcraListing, fetchBcraPoints, parseBcraListing, parseBcraPoints } from "@/lib/macro/sources/bcra";
import { SourceBreaker, SourceError } from "@/lib/macro/sources/sourceFetch";
import type { MacroPoint } from "@/types/macro";
import { WHOLE_FILE_IDS } from "./helpers/macroFixtures";
import { createMacroSources } from "./helpers/macroSources";

const NIGHT = new Date("2026-12-22T23:40:00Z"); // 20:40 en Buenos Aires

function memoryBackend(): MacroBackend & { series: Record<string, string>; versions: Record<string, Record<string, string>>; fail: boolean } {
  const self = {
    series: {} as Record<string, string>,
    versions: {} as Record<string, Record<string, string>>,
    fail: false,
    async readSeries() {
      if (self.fail) throw new Error("Redis caído");
      return { ...self.series };
    },
    async writeSeries(entries: Record<string, string>) {
      Object.assign(self.series, entries);
    },
    async readVersions(id: string, dates: string[]) {
      return Object.fromEntries(dates.flatMap((d) => (self.versions[id]?.[d] ? [[d, self.versions[id][d]]] : [])));
    },
    async writeVersions(id: string, entries: Record<string, string>) {
      self.versions[id] = { ...self.versions[id], ...entries };
    },
  };
  return self;
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("lector del BCRA", () => {
  it("conserva ceros y negativos donde tienen sentido y los descarta donde no", () => {
    const json = {
      results: [{ detalle: [{ fecha: "2026-12-21", valor: -5.5 }, { fecha: "2026-12-18", valor: 0 }, { fecha: "2026-12-17", valor: "36.05" }] }],
    };
    expect(parseBcraPoints(json, true)).toEqual([["2026-12-17", 36.05], ["2026-12-18", 0], ["2026-12-21", -5.5]]);
    expect(parseBcraPoints(json, false)).toEqual([["2026-12-17", 36.05]]);
  });

  it("ignora filas rotas y respuestas sin detalle", () => {
    const detalle = [null, { fecha: "ayer", valor: 1 }, { fecha: "2026-12-21", valor: null }, { fecha: "2026-12-21", valor: "" }, { fecha: "2026-12-21", valor: "x" }];
    expect(parseBcraPoints({ results: [{ detalle }] }, true)).toEqual([]);
    for (const json of [null, {}, { results: [] }, { results: [{}] }, "html"]) expect(parseBcraPoints(json, true)).toEqual([]);
    expect(parseBcraListing({ results: [{ idVariable: 1, ultFechaInformada: "2026-12-18", ultValorInformado: 51833 }, { idVariable: "2" }, null] })).toEqual(
      new Map([[1, { lastDate: "2026-12-18", lastValue: 51833 }]])
    );
  });

  it("junta las páginas de una historia larga", async () => {
    const rows = Array.from({ length: 7_000 }, (_, i) => ({ fecha: new Date(Date.UTC(2000, 0, 1 + i)).toISOString().slice(0, 10), valor: i + 1 })).reverse();
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (input: string) => {
      urls.push(input);
      const offset = Number(new URL(input).searchParams.get("offset") ?? 0);
      return Response.json({ metadata: { resultset: { count: rows.length } }, results: [{ detalle: rows.slice(offset, offset + 3000) }] });
    });
    const points = await fetchBcraPoints(1, { desde: "1900-01-01", hasta: "2100-12-31", allowsNonPositive: false, revalidateSec: 0 }, new SourceBreaker());
    expect(urls).toHaveLength(3);
    expect(points).toHaveLength(7_000);
    expect(points[0]).toEqual(["2000-01-01", 1]);
    expect(points.at(-1)![1]).toBe(7_000);
  });

  it("busca en más páginas si una variable se corrió, y sigue si una página falla", async () => {
    const pages: Record<string, unknown> = {
      0: { metadata: { resultset: { count: 4037 } }, results: [{ idVariable: 1, ultFechaInformada: "2026-12-18", ultValorInformado: 1 }] },
      1000: { metadata: { resultset: { count: 4037 } }, results: [] },
      2000: { metadata: { resultset: { count: 4037 } }, results: [{ idVariable: 1188, ultFechaInformada: "2026-12-22", ultValorInformado: 2020 }] },
    };
    const offsets: string[] = [];
    vi.stubGlobal("fetch", async (input: string) => {
      const offset = new URL(input).searchParams.get("offset")!;
      offsets.push(offset);
      return pages[offset] ? Response.json(pages[offset]) : new Response("", { status: 500 });
    });
    expect([...(await fetchBcraListing([1, 1188], new SourceBreaker())).keys()]).toEqual([1, 1188]);
    expect(offsets).toEqual(["0", "1000", "2000"]);
    // La 5 no aparece en ninguna: devuelve lo que encontró.
    expect([...(await fetchBcraListing([1, 5], new SourceBreaker())).keys()]).toEqual([1]);
    delete pages[1000];
    expect((await fetchBcraListing([1], new SourceBreaker())).size).toBe(1);
    delete pages[0];
    await expect(fetchBcraListing([1], new SourceBreaker())).rejects.toThrow("El BCRA respondió con el error 500");
  });

  it("deja de insistir cuando la fuente está caída y vuelve a probar después", async () => {
    let now = 0;
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls++;
      throw new TypeError("fetch failed");
    });
    const breaker = new SourceBreaker(3, 45_000, () => now);
    const query = { desde: "2026-01-01", hasta: "2026-12-22", allowsNonPositive: false, revalidateSec: 60 };
    for (let i = 0; i < 10; i++) await expect(fetchBcraPoints(1, query, breaker)).rejects.toThrow("El BCRA no responde");
    expect(calls).toBe(3);
    now = 45_001;
    await expect(fetchBcraPoints(1, query, breaker)).rejects.toBeInstanceOf(SourceError);
    expect(calls).toBe(4);
  });

  it("un pedido mal armado no cuenta como caída", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", async () => {
      calls++;
      return new Response("", { status: 400 });
    });
    const breaker = new SourceBreaker(2);
    for (let i = 0; i < 4; i++)
      await expect(fetchBcraPoints(1, { desde: "a", hasta: "b", allowsNonPositive: true, revalidateSec: 0 }, breaker)).rejects.toThrow("error 400");
    expect(calls).toBe(4);
  });

  it("el riesgo país usa el último dato aunque la historia venga atrasada", async () => {
    const answers: Record<string, unknown> = {
      "riesgo-pais": [{ fecha: "2026-12-18", valor: 851 }, { fecha: "2026-12-17", valor: 852 }, { valor: 1 }],
      ultimo: { fecha: "2026-12-21", valor: 785 },
    };
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (input: string) => {
      urls.push(input);
      const key = new URL(input).pathname.split("/").at(-1)!;
      return answers[key] ? Response.json(answers[key]) : new Response("", { status: 500 });
    });
    expect(await fetchIndexPoints("riesgo-pais", new SourceBreaker())).toEqual([["2026-12-17", 852], ["2026-12-18", 851], ["2026-12-21", 785]]);
    expect(urls[1]).toContain("?hasta=2026-12-21");
    delete answers.ultimo;
    expect((await fetchIndexPoints("riesgo-pais", new SourceBreaker(), "2026-12-18"))).toEqual([["2026-12-18", 851]]);
  });
});

describe("tablero macro", () => {
  it("con las fuentes sanas trae todas las series en vivo", async () => {
    const sources = createMacroSources();
    const { board } = await createMacroFeed({ now: () => NIGHT, backend: memoryBackend }).load();
    expect(board.complete).toBe(true);
    for (const { id, onBoard, frequency, boardMonths } of MACRO_CATALOG) {
      expect(board.series[id].origin, id).toBe("vivo");
      if (onBoard) expect(board.series[id].points, id).toEqual(sources.data[id].filter(([d]) => d >= boardStartISO("2026-12-22", { frequency, boardMonths })));
    }
    expect(board.series["repo-terceros-monto"].points).toEqual([["2026-12-18", 100]]);
    // Dos páginas del listado y una historia por serie del tablero.
    expect(sources.calls.filter((c) => c.includes("monetarias?"))).toHaveLength(2);
    expect(sources.calls.filter((c) => c.includes("monetarias/"))).toHaveLength(MACRO_CATALOG.filter((d) => d.source === "bcra" && d.onBoard).length);
    // Y un pedido por archivo, para todas sus series.
    expect(sources.fileAnswers.sort()).toEqual(WHOLE_FILE_IDS.map((id) => `${id} 200`).sort());
  });

  it("las diarias llevan catorce meses y las mensuales, cinco años", async () => {
    createMacroSources();
    const { board } = await createMacroFeed({ now: () => NIGHT, backend: memoryBackend }).load();
    expect(boardStartISO("2026-12-22")).toBe("2025-10-01");
    expect(boardStartISO("2026-12-22", { frequency: "M" })).toBe("2021-12-01");
    expect(board.series["emae-indice"].points[0][0]).toBe("2021-12-31");
    expect(board.series["saldo-comercial"].points).toHaveLength(60);
  });

  it("la historia lleva la última fecha en la dirección, y las bandas miran hacia adelante", async () => {
    const sources = createMacroSources();
    await createMacroFeed({ now: () => NIGHT, backend: memoryBackend }).load();
    expect(sources.calls).toContain("/estadisticas/v4.0/monetarias/1?desde=2025-10-01&hasta=2026-12-18&limit=3000");
    expect(sources.calls).toContain("/estadisticas/v4.0/monetarias/1188?desde=2025-10-01&hasta=2027-02-28&limit=3000");
    expect(boardStartISO("2027-01-05")).toBe("2025-11-01");
  });

  it("repite lo ya consultado hasta que vence, y a la vez no pide dos veces", async () => {
    const sources = createMacroSources();
    let now = NIGHT.getTime();
    const feed = createMacroFeed({ now: () => new Date(now), backend: memoryBackend });
    const [a, b] = await Promise.all([feed.load(), feed.load()]);
    expect(a.board).toBe(b.board);
    const calls = sources.calls.length;
    expect((await feed.load()).board).toBe(a.board);
    expect(sources.calls).toHaveLength(calls);
    now += 11 * 60_000;
    expect((await feed.load()).board).not.toBe(a.board);
    expect(sources.calls.length).toBeGreaterThan(calls);
  });

  it("si el BCRA no responde queda el último dato guardado, con su fecha y el motivo", async () => {
    const sources = createMacroSources();
    const backend = memoryBackend();
    const first = await createMacroFeed({ now: () => NIGHT, backend: () => backend }).load();
    await first.novelties!.save();

    sources.down = true;
    sources.calls.length = 0;
    // Otra instancia: no tiene nada en memoria.
    const later = createMacroFeed({ now: () => new Date("2026-12-23T15:00:00Z"), backend: () => backend });
    const { board, novelties } = await later.load();
    expect(board.complete).toBe(false);
    expect(novelties).toBeNull();
    expect(board.series.reservas).toMatchObject({
      origin: "guardado",
      checkedAt: NIGHT.toISOString(),
      error: "El BCRA no responde",
    });
    expect(board.series.reservas.points.at(-1)).toEqual(["2026-12-18", 51833]);
    // Sin el corte sería un pedido por serie.
    expect(sources.calls.filter((c) => c.includes("monetarias")).length).toBeLessThan(10);
  });

  it("una serie que se suma al tablero guarda su historia aunque no haya un dato nuevo", async () => {
    createMacroSources();
    const backend = memoryBackend();
    const load = () => createMacroFeed({ now: () => NIGHT, backend: () => backend }).load();
    await (await load()).novelties!.save();
    // Así quedaba guardada mientras no se mostraba: sólo con el último dato.
    const full = JSON.parse(backend.series["m2-transaccional"]) as { points: unknown[] };
    expect(full.points.length).toBeGreaterThan(200);
    backend.series["m2-transaccional"] = JSON.stringify({ ...full, points: full.points.slice(-1) });

    const { novelties } = await load();
    expect(novelties).toMatchObject({ newPoints: 0, correctedPoints: 0 });
    await novelties!.save();
    expect(JSON.parse(backend.series["m2-transaccional"]).points).toEqual(full.points);
    expect(backend.versions).toEqual({});
  });

  it("sin Redis usa lo que la instancia ya había leído", async () => {
    const sources = createMacroSources();
    let now = NIGHT.getTime();
    const broken = memoryBackend();
    broken.fail = true;
    const feed = createMacroFeed({ now: () => new Date(now), backend: () => broken });
    expect((await feed.load()).novelties).toBeNull(); // no se sabe qué es nuevo: no se guarda
    sources.down = true;
    now += 60 * 60_000;
    const { board } = await feed.load();
    expect(board.series.tamar.origin).toBe("guardado");
    expect(board.series.tamar.points.at(-1)).toEqual(["2026-12-21", 24.9375]);
  });

  it("sin nada guardado dice que no hay datos: nunca un cero", async () => {
    createMacroSources().down = true;
    const { board } = await createMacroFeed({ now: () => NIGHT, backend: memoryBackend }).load();
    for (const { id, source } of MACRO_CATALOG) {
      expect(board.series[id].checkedAt, id).toBeNull();
      expect(board.series[id].error).toMatch(/no responde$/);
      // Las planillas de reservas y el resultado fiscal tienen su historia en el repositorio.
      if (source !== "bcra-planilla" && source !== "hacienda-imig") expect(board.series[id]).toMatchObject({ points: [], origin: "sin datos" });
      else expect(board.series[id].origin).toBe("guardado");
    }
    expect(board.series["reservas-netas"].points.at(-1)).toEqual(["2026-11-30", 10054.91]);
  });

  it("la falla de una serie no toca a las demás", async () => {
    const sources = createMacroSources();
    sources.override = (url) => (url.pathname.endsWith("/monetarias/198") ? new Response("", { status: 404 }) : undefined);
    const { board, novelties } = await createMacroFeed({ now: () => NIGHT, backend: memoryBackend }).load();
    expect(board.series["repo-saldo"]).toMatchObject({ origin: "sin datos", error: "El BCRA respondió con el error 404" });
    expect(board.series.reservas.origin).toBe("vivo");
    expect(board.complete).toBe(false);
    expect(novelties).not.toBeNull();
  });

  it("si falla el listado, pide cada historia hasta hoy", async () => {
    const sources = createMacroSources();
    sources.override = (url) => (url.pathname.endsWith("/monetarias") ? new Response("", { status: 400 }) : undefined);
    const { board } = await createMacroFeed({ now: () => NIGHT, backend: memoryBackend }).load();
    expect(board.series.reservas.origin).toBe("vivo");
    expect(sources.calls).toContain("/estadisticas/v4.0/monetarias/1?desde=2025-10-01&hasta=2026-12-22&limit=3000");
    expect(board.series["repo-terceros-monto"].origin).toBe("sin datos");
  });

  it("si el listado trae una corrección del último dato, manda sobre la historia en caché", async () => {
    const sources = createMacroSources();
    sources.override = (url) => {
      if (!url.pathname.endsWith("/monetarias/1")) return undefined;
      const detalle = [{ fecha: "2026-12-17", valor: 51577 }, { fecha: "2026-12-18", valor: 51800 }];
      return Response.json({ metadata: { resultset: { count: 2 } }, results: [{ detalle }] });
    };
    const { board } = await createMacroFeed({ now: () => NIGHT, backend: memoryBackend }).load();
    expect(board.series.reservas.points).toEqual([["2026-12-17", 51577], ["2026-12-18", 51833]]);
  });

  it("anota cuándo vio cada dato nuevo y qué valores corrigieron", async () => {
    const sources = createMacroSources();
    const backend = memoryBackend();
    let now = NIGHT;
    const visit = async () => {
      const result = await createMacroFeed({ now: () => now, backend: () => backend }).load();
      await result.novelties?.save();
      return result;
    };
    // La primera carga no sabe cuándo se publicó cada cosa y no lo inventa.
    const first = await visit();
    expect(first.novelties).toMatchObject({ newPoints: 0, correctedPoints: 0 });
    expect(first.board.series["compras-bcra"].latestSeenAt).toBeNull();
    expect(backend.versions).toEqual({});
    // Sin novedades no escribe nada.
    expect((await visit()).novelties).toBeNull();

    now = new Date("2026-12-23T21:30:00Z");
    sources.data["compras-bcra"].push(["2026-12-18", 71]);
    sources.data["compras-bcra"].find(([d]) => d === "2026-12-17")![1] = 38.2;
    const second = await visit();
    expect(second.novelties).toMatchObject({ newPoints: 1, correctedPoints: 1 });
    const seen = second.board.series["compras-bcra"];
    expect(seen.latestSeenAt).toBe(now.toISOString());
    expect(seen.corrections).toEqual([{ date: "2026-12-17", from: 36.05, to: 38.2, seenAt: now.toISOString() }]);
    expect(backend.versions["compras-bcra"]).toEqual({
      "2026-12-18": JSON.stringify([[71, now.toISOString()]]),
      "2026-12-17": JSON.stringify([[36.05, null], [38.2, now.toISOString()]]),
    });

    now = new Date("2026-12-24T21:30:00Z");
    sources.data["compras-bcra"].find(([d]) => d === "2026-12-17")![1] = 40;
    await visit();
    expect(JSON.parse(backend.versions["compras-bcra"]["2026-12-17"])).toHaveLength(3);
    // El último dato no cambió: sigue la fecha en que se lo vio.
    expect((await visit()).board.series["compras-bcra"].latestSeenAt).toBe("2026-12-23T21:30:00.000Z");
  });

  it("la captura diaria informa lo que hizo y nunca lanza", async () => {
    createMacroSources();
    const backend = memoryBackend();
    const feed = createMacroFeed({ now: () => NIGHT, backend: () => backend });
    expect(await captureMacro(feed)).toMatchObject({ ok: true, liveSeries: MACRO_CATALOG.length, totalSeries: MACRO_CATALOG.length });
    expect(Object.keys(backend.series)).toHaveLength(MACRO_CATALOG.length);
    expect(await captureMacro({ load: async () => { throw new Error("x"); } })).toMatchObject({ ok: false, error: "Error: x" });
  });
});

describe("archivos del INDEC y del REM en el tablero", () => {
  /** Reemplaza un archivo por otra versión: distinto contenido y distinta marca. */
  const publish = (sources: ReturnType<typeof createMacroSources>, id: "indec-ipc" | "bcra-rem", change: (text: string) => string) => {
    const file = sources.files[id];
    file.body = Buffer.from(change(file.body.toString("latin1")), "latin1");
    file.etag = `"${id}-2"`;
  };

  it("si no cambiaron, otra instancia usa lo guardado y sigue siendo un dato en vivo", async () => {
    const sources = createMacroSources();
    const backend = memoryBackend();
    const first = await createMacroFeed({ now: () => NIGHT, backend: () => backend }).load();
    await first.novelties!.save();
    expect(JSON.parse(backend.series["ipc-nucleo"]).fileTag).toMatch(/\|"indec-ipc-1"$/);
    expect(JSON.parse(backend.series.reservas)).not.toHaveProperty("fileTag");

    sources.fileAnswers.length = 0;
    const later = new Date("2026-12-23T15:00:00Z");
    const { board, novelties } = await createMacroFeed({ now: () => later, backend: () => backend }).load();
    expect(sources.fileAnswers.sort()).toEqual(WHOLE_FILE_IDS.map((id) => `${id} 304`).sort());
    expect(board.complete).toBe(true);
    expect(board.series["ipc-nucleo"]).toMatchObject({ origin: "vivo", checkedAt: later.toISOString() });
    expect(board.series["ipc-nucleo"].points).toEqual(first.board.series["ipc-nucleo"].points);
    expect(novelties).toBeNull();
  });

  it("sin Redis, la misma instancia tampoco los vuelve a bajar", async () => {
    const sources = createMacroSources();
    let now = NIGHT.getTime();
    const broken = memoryBackend();
    broken.fail = true;
    const feed = createMacroFeed({ now: () => new Date(now), backend: () => broken });
    await feed.load();
    sources.fileAnswers.length = 0;
    now += 60 * 60_000;
    expect((await feed.load()).board.series["saldo-comercial"].origin).toBe("vivo");
    expect(sources.fileAnswers.every((a) => a.endsWith("304"))).toBe(true);
  });

  it("si falta guardada una de sus series, el archivo se baja entero", async () => {
    const sources = createMacroSources();
    const backend = memoryBackend();
    await (await createMacroFeed({ now: () => NIGHT, backend: () => backend }).load()).novelties!.save();
    delete backend.series["ipc-salud"];
    sources.fileAnswers.length = 0;
    const { board } = await createMacroFeed({ now: () => NIGHT, backend: () => backend }).load();
    expect(sources.fileAnswers).toContain("indec-ipc 200");
    expect(sources.fileAnswers).toContain("indec-emae 304");
    expect(board.series["ipc-salud"].points.at(-1)![0]).toBe("2026-11-30");
  });

  it("un IPC nuevo queda anotado con la hora en que se lo vio", async () => {
    const sources = createMacroSources();
    const backend = memoryBackend();
    await (await createMacroFeed({ now: () => NIGHT, backend: () => backend }).load()).novelties!.save();
    const now = new Date("2027-01-14T19:06:00Z");
    // Diciembre, con los valores de noviembre: alcanza para ver que entra.
    publish(sources, "indec-ipc", (csv) => csv + csv.split("\n").filter((l) => l.includes("202611")).join("\n").replaceAll("202611", "202612"));
    const { board, novelties } = await createMacroFeed({ now: () => now, backend: () => backend }).load();
    expect(board.series["ipc-nucleo"]).toMatchObject({ latestSeenAt: now.toISOString(), corrections: [] });
    expect(board.series["ipc-nucleo"].points.at(-1)).toEqual(["2026-12-31", 1.4]);
    await novelties!.save();
    expect(JSON.parse(backend.versions["ipc-nucleo"]["2026-12-31"])).toEqual([[1.4, now.toISOString()]]);
    expect(JSON.parse(backend.series["ipc-nucleo"]).fileTag).toMatch(/\|"indec-ipc-2"$/);
  });

  it("una encuesta nueva cambia los pronósticos sin figurar como corrección", async () => {
    const sources = createMacroSources();
    const backend = memoryBackend();
    await (await createMacroFeed({ now: () => NIGHT, backend: () => backend }).load()).novelties!.save();
    // Lo guardado tiene otra mediana para mayo, como antes de una encuesta nueva.
    for (const id of ["rem-inflacion", "rem-inflacion-desvio"] as const) {
      const stored = JSON.parse(backend.series[id]);
      stored.points.at(-1)[1] = 9;
      backend.series[id] = JSON.stringify(stored);
    }
    sources.files["bcra-rem"].etag = '"bcra-rem-2"';
    const { board, novelties } = await createMacroFeed({ now: () => NIGHT, backend: () => backend }).load();
    expect(board.series["rem-inflacion"].points.at(-1)).toEqual(["2027-05-31", 1.6]);
    expect(board.series["rem-inflacion"]).toMatchObject({ corrections: [], latestSeenAt: null });
    // Se guarda lo nuevo, pero no cuenta como dato nuevo ni corregido.
    expect(novelties).toMatchObject({ newPoints: 0, correctedPoints: 0 });
    await novelties!.save();
    expect(backend.versions).toEqual({});
    expect(JSON.parse(backend.series["rem-inflacion"]).points.at(-1)).toEqual(["2027-05-31", 1.6]);
  });

  const withoutIndec = (url: URL) => (url.hostname === "www.indec.gob.ar" ? new Response("", { status: 503 }) : undefined);

  it("con el INDEC caído la inflación sale del BCRA, y lo demás del guardado", async () => {
    const sources = createMacroSources();
    const backend = memoryBackend();
    await (await createMacroFeed({ now: () => NIGHT, backend: () => backend }).load()).novelties!.save();
    sources.override = withoutIndec;
    const { board } = await createMacroFeed({ now: () => NIGHT, backend: () => backend }).load();
    expect(board.series["inflacion-mensual"]).toMatchObject({ origin: "vivo", error: null });
    expect(board.series["inflacion-mensual"].points.at(-1)).toEqual(["2026-11-30", 1.5]);
    expect(sources.calls).toContain("/estadisticas/v4.0/monetarias/27?desde=2021-12-01&hasta=2026-11-30&limit=3000");
    expect(board.series["ipc-nucleo"]).toMatchObject({ origin: "guardado", error: "El INDEC respondió con el error 503" });
    expect(board.series["rem-inflacion"].origin).toBe("vivo");
    expect(board.calendar.live).toBe(false);
    expect(board.complete).toBe(false);
  });

  it("cuando el INDEC vuelve, el archivo se baja de nuevo y la serie recupera su versión", async () => {
    const sources = createMacroSources();
    const backend = memoryBackend();
    sources.override = withoutIndec;
    await (await createMacroFeed({ now: () => NIGHT, backend: () => backend }).load()).novelties!.save();
    expect(JSON.parse(backend.series["inflacion-mensual"])).not.toHaveProperty("fileTag");
    sources.override = () => undefined;
    sources.fileAnswers.length = 0;
    await (await createMacroFeed({ now: () => NIGHT, backend: () => backend }).load()).novelties!.save();
    expect(sources.fileAnswers).toContain("indec-ipc 200");
    expect(JSON.parse(backend.series["inflacion-mensual"]).fileTag).toMatch(/"indec-ipc-1"$/);
  });

  it("si el BCRA publica el mes antes de que el archivo cambie, se suma", async () => {
    const sources = createMacroSources();
    sources.bcraIpc.push(["2026-12-31", 1.7]);
    sources.override = (url) =>
      url.search.startsWith("?limit=1000&offset=0")
        ? Response.json({ metadata: { resultset: { count: 1000 } }, results: [{ idVariable: 27, ultFechaInformada: "2026-12-31", ultValorInformado: 1.7 }] })
        : undefined;
    const { board } = await createMacroFeed({ now: () => new Date("2027-01-14T19:06:00Z"), backend: memoryBackend }).load();
    expect(board.series["inflacion-mensual"].points.slice(-2)).toEqual([["2026-11-30", 1.5], ["2026-12-31", 1.7]]);
    expect(board.series["ipc-nucleo"].points.at(-1)![0]).toBe("2026-11-30");
  });

  it("la historia completa une el archivo del INDEC con lo anterior del BCRA", async () => {
    const sources = createMacroSources();
    const def = MACRO_CATALOG.find((d) => d.id === "inflacion-mensual")!;
    sources.bcraIpc[2] = [sources.bcraIpc[2][0], 99]; // donde están los dos, manda el INDEC
    const points = await fetchSeriesHistory(def);
    expect(points.slice(0, 3)).toEqual([["2016-11-30", 1.6], ["2016-12-31", 1.2], ["2017-01-31", 1.6]]);
    expect(points.at(-1)).toEqual(["2026-11-30", 1.5]);

    sources.override = (url) => (url.hostname === "api.bcra.gob.ar" ? new Response("", { status: 500 }) : undefined);
    expect((await fetchSeriesHistory(def))[0]).toEqual(["2017-01-31", 1.6]);
    sources.override = withoutIndec;
    expect(await fetchSeriesHistory(def)).toHaveLength(sources.bcraIpc.length);
    await expect(fetchSeriesHistory(MACRO_CATALOG.find((d) => d.id === "ipc-nucleo")!)).rejects.toThrow("El INDEC respondió con el error 503");
  });
});

describe("cuando está por salir un dato", () => {
  const board = async (iso: string) => (await createMacroFeed({ now: () => new Date(iso), backend: memoryBackend }).load()).board;

  it("el día del IPC la pantalla pregunta cada minuto desde las 15:58 y hasta que aparece", async () => {
    const sources = createMacroSources();
    expect((await board("2027-01-14T15:00:00Z")).refreshSec).toBe(300);
    expect((await board("2027-01-14T18:55:00Z")).refreshSec).toBe(180); // 15:55: la próxima, a las 15:58
    expect((await board("2027-01-14T19:05:00Z")).refreshSec).toBe(60);
    const csv = sources.files["indec-ipc"].body.toString("latin1");
    sources.files["indec-ipc"] = {
      body: Buffer.from(csv + csv.split("\n").filter((l) => l.includes("202611")).join("\n").replaceAll("202611", "202612"), "latin1"),
      etag: '"nuevo"',
    };
    expect((await board("2027-01-14T19:06:00Z")).refreshSec).toBe(300);
  });

  it("si no aparece en una hora y media, vuelve al ritmo de siempre", async () => {
    createMacroSources();
    expect((await board("2027-01-14T20:31:00Z")).refreshSec).toBe(300);
  });

  it("lo consultado antes no tapa al dato: vence a las 15:58", async () => {
    const sources = createMacroSources();
    let now = Date.parse("2027-01-14T18:51:00Z");
    const feed = createMacroFeed({ now: () => new Date(now), backend: memoryBackend });
    await feed.load();
    const calls = sources.calls.length;
    now = Date.parse("2027-01-14T18:57:59Z");
    await feed.load();
    expect(sources.calls).toHaveLength(calls);
    now = Date.parse("2027-01-14T18:58:00Z");
    await feed.load();
    expect(sources.calls.length).toBeGreaterThan(calls);
  });

  it("un dato que la vista no sigue no la apura", async () => {
    createMacroSources();
    // 19/01/2027: mayoristas a las 16.
    expect((await board("2027-01-19T19:01:00Z")).refreshSec).toBe(300);
  });
});

describe("guardado", () => {
  it("compara sólo desde donde había historia", () => {
    const prev: MacroPoint[] = [["2026-02-01", 1], ["2026-02-02", 2]];
    expect(diffPoints([], prev)).toEqual([]);
    expect(diffPoints(prev, [["2026-01-31", 9], ["2026-02-01", 1], ["2026-02-02", 3], ["2026-02-03", 4]])).toEqual([
      { date: "2026-02-02", from: 2, to: 3 },
      { date: "2026-02-03", from: null, to: 4 },
    ]);
  });

  it("un guardado repetido no duplica la versión", () => {
    expect(appendVersion([[2, null], [3, "t1"]], { date: "d", from: 2, to: 3 }, "t2")).toBeNull();
    expect(appendVersion([], { date: "d", from: null, to: 3 }, "t2")).toEqual([[3, "t2"]]);
  });

  it("en Redis escribe un campo por serie y uno por fecha", async () => {
    const commands: string[][] = [];
    const answers: Record<string, unknown> = {
      HGETALL: ["reservas", JSON.stringify({ points: [["2026-12-17", 51577]], savedAt: "s", latestSeenAt: null, corrections: [] }), "rota", "{", "tamar", "no es json"],
      HMGET: [null],
      HSET: 1,
    };
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      const command = JSON.parse(init.body) as string[];
      commands.push(command);
      return Response.json({ result: answers[command[0]] });
    });
    const backend = createKvBackend({ url: "https://kv.example", token: "t" });
    const stored = await readStoredMacro(backend);
    expect(Object.keys(stored)).toEqual(["reservas"]);
    const next = { ...stored.reservas!, points: [["2026-12-17", 51577], ["2026-12-18", 51833]] as MacroPoint[], savedAt: "t1" };
    await saveMacro(backend, { reservas: { stored: next, changes: [{ date: "2026-12-18", from: null, to: 51833 }] } });
    expect(commands.slice(1)).toEqual([
      ["HMGET", "turbonos:macro:v1:versions:reservas", "2026-12-18"],
      ["HSET", "turbonos:macro:v1:versions:reservas", "2026-12-18", '[[51833,"t1"]]'],
      ["HSET", "turbonos:macro:v1:series", "reservas", JSON.stringify(next)],
    ]);
  });

  it("en desarrollo usa un archivo y no pisa uno ilegible", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "macro-"));
    try {
      const file = path.join(dir, "sub", "macro.json");
      const backend = createFileBackend(file);
      expect(await backend.readSeries()).toEqual({});
      await backend.writeSeries({ a: "1" });
      await backend.writeVersions("a", { d1: "x" });
      await backend.writeVersions("a", { d2: "y" });
      expect(await backend.readVersions("a", ["d1", "d2", "d3"])).toEqual({ d1: "x", d2: "y" });
      expect(await backend.readSeries()).toEqual({ a: "1" });
      await writeFile(file, "{roto");
      await expect(backend.writeSeries({ b: "2" })).rejects.toThrow();
      expect(await readFile(file, "utf8")).toBe("{roto");
    } finally {
      await rm(dir, { recursive: true });
    }
  });
});

describe("cada cuánto se vuelve a consultar", () => {
  const minutes = (iso: string) => macroTtlMs(new Date(iso)) / 60_000;
  it("diez minutos en horario de publicación y hasta la próxima apertura el resto", () => {
    expect(minutes("2026-12-22T19:00:00Z")).toBe(10); // martes 16:00
    expect(minutes("2026-12-23T01:00:00Z")).toBe(360); // martes 22:00: tope de seis horas
    expect(minutes("2026-12-23T10:30:00Z")).toBe(30); // miércoles 7:30: abre en media hora
    expect(minutes("2026-12-19T15:00:00Z")).toBe(360); // sábado
    expect(minutes("2026-12-21T09:00:00Z")).toBe(120); // lunes 6:00
  });
});

describe("CSV", () => {
  it("fecha, valor con signo y la unidad en el encabezado", () => {
    const def = MACRO_CATALOG.find((d) => d.id === "compras-bcra")!;
    expect(buildSeriesCsv(def, [["2026-12-16", 175.5], ["2026-12-17", -36.05]])).toBe(
      "\uFEFFfecha,compras_bcra_usd_millones\r\n2026-12-16,175.5\r\n2026-12-17,-36.05"
    );
  });

  it("el tablero entero va en un archivo, con hueco donde no hay dato", async () => {
    createMacroSources();
    const { board } = await createMacroFeed({ now: () => NIGHT, backend: memoryBackend }).load();
    const lines = buildBoardCsv(board).replace("\uFEFF", "").split("\r\n");
    const header = lines[0].split(",");
    const onBoard = MACRO_CATALOG.filter((d) => d.onBoard);
    expect(header).toHaveLength(onBoard.length + 1);
    expect(lines.every((line) => line.split(",").length === header.length)).toBe(true);
    const cell = (date: string, column: string) => lines.find((l) => l.startsWith(date))!.split(",")[header.indexOf(column)];
    expect(cell("2026-12-18", "reservas_usd_millones")).toBe("51833");
    expect(cell("2026-12-21", "reservas_usd_millones")).toBe("");
    expect(cell("2026-12-21", "tamar_tna_pct")).toBe("24.9375");
    // Las mensuales tienen más historia, pero el archivo arranca donde arrancan las diarias.
    expect(lines[1].slice(0, 10) >= "2025-10-01").toBe(true);
    expect(cell("2026-11-30", "ipc_nucleo_pct")).toBe("1.4");
    expect(cell("2027-05-31", "rem_inflacion_pct")).toBe("1.6");
    expect(cell("2026-10-31", "emae_indice_indice")).toBe("152.1512");
    expect(lines.slice(1).map((l) => l.slice(0, 10))).toEqual(lines.slice(1).map((l) => l.slice(0, 10)).sort());
  });
});
