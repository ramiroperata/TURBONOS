import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getReleaseDef, indecCalendarUrl, RELEASES } from "@/data/macro/releases";
import savedCalendar from "@/data/macro/release_calendar.json";
import { shiftMonth } from "@/engine/macro/months";
import { isArgBusinessDay } from "@/lib/calendarAR";
import { buenosAiresTime, msUntilReleaseCheck } from "@/lib/macro/publicationWindow";
import { loadReleaseCalendar, mergeCalendar, savedEvents } from "@/lib/macro/releaseCalendar";
import {
  parseBcraCalendar,
  parseFiscalCalendar,
  parseIndecCalendar,
  parseReservesTemplateCalendar,
  periodFromTitle,
  textOf,
} from "@/lib/macro/sources/calendarPages";
import { SourceBreaker } from "@/lib/macro/sources/sourceFetch";
import type { ReleaseEvent, ReleaseId } from "@/types/macro";
import { readPage } from "./helpers/macroFixtures";
import { createMacroSources } from "./helpers/macroSources";

const of = (events: readonly ReleaseEvent[], release: ReleaseId) => events.filter((e) => e.release === release);

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("fechas guardadas", () => {
  const events = savedEvents();

  it("trae las 57 fechas del IPC de enero de 2023 a septiembre de 2027, un mes tras otro", () => {
    const ipc = of(events, "ipc");
    expect(ipc).toHaveLength(57);
    expect(ipc.map((e) => e.period)).toEqual(Array.from({ length: 57 }, (_, i) => shiftMonth("2022-12", i)));
    expect(ipc[0]).toEqual({ release: "ipc", date: "2023-01-12", time: "16:00", period: "2022-12" });
    // Contra los calendarios en PDF del INDEC.
    expect(ipc.filter((e) => e.date >= "2027-01-01").map((e) => e.date)).toEqual([
      "2027-01-14", "2027-02-12", "2027-03-12", "2027-04-15", "2027-05-13", "2027-06-11", "2027-07-14", "2027-08-12", "2027-09-14",
    ]);
  });

  it("ninguna publicación mensual del INDEC saltea un mes, y todas salen después del período", () => {
    for (const def of RELEASES.filter((r) => r.org === "INDEC")) {
      const periods = of(events, def.id).map((e) => e.period);
      expect(periods.length, def.id).toBeGreaterThan(8);
      expect(periods, def.id).toEqual(periods.map((_, i) => shiftMonth(periods[0], i * def.covers)));
    }
    for (const e of events) expect(e.date.slice(0, 7) > e.period, `${e.release} ${e.date}`).toBe(true);
  });

  it("están en orden, sin repetir y en días hábiles", () => {
    const keys = events.map((e) => `${e.release}|${e.period}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(events.map((e) => e.date)).toEqual(events.map((e) => e.date).sort());
    expect(events).toHaveLength(savedCalendar.events.length);
    expect(of(events, "ipc").filter((e) => !isArgBusinessDay(e.date))).toEqual([]);
  });
});

describe("lectura de los calendarios", () => {
  it("INDEC, enero de 2027: fecha, hora y mes de cada dato", () => {
    const events = parseIndecCalendar(readPage("indec_Enero-2027"), "2027-01")!;
    expect(events).toEqual([
      { release: "industria", date: "2027-01-08", time: "16:00", period: "2026-11" },
      { release: "construccion", date: "2027-01-08", time: "16:00", period: "2026-11" },
      { release: "ipc", date: "2027-01-14", time: "16:00", period: "2026-12" },
      { release: "mayoristas", date: "2027-01-19", time: "16:00", period: "2026-12" },
      { release: "ica", date: "2027-01-20", time: "16:00", period: "2026-12" },
      { release: "salarios", date: "2027-01-20", time: "16:00", period: "2026-11" },
      { release: "emae", date: "2027-01-21", time: "16:00", period: "2026-11" },
    ]);
  });

  it("INDEC, meses con datos trimestrales y con otro título para el IPC", () => {
    const december = parseIndecCalendar(readPage("indec_Diciembre-2026"), "2026-12")!;
    expect(december.map((e) => e.release).sort()).toEqual(
      ["balanza-pagos", "construccion", "desempleo", "emae", "ica", "industria", "ipc", "mayoristas", "pbi", "salarios"]
    );
    expect(of(december, "pbi")[0].period).toBe("2026-09");
    expect(of(parseIndecCalendar(readPage("indec_Enero-2023"), "2023-01")!, "ipc")).toEqual([
      { release: "ipc", date: "2023-01-12", time: "16:00", period: "2022-12" },
    ]);
  });

  it("una hora que falta no se inventa ni se toma de otro informe", () => {
    const page = readPage("indec_Enero-2027");
    const title = "&#205;ndice de precios al consumidor (IPC)";
    const cut = page.slice(0, page.indexOf(title)) + page.slice(page.indexOf(title)).replace("16:00hs", "a confirmar");
    expect(of(parseIndecCalendar(cut, "2027-01")!, "ipc")).toEqual([{ release: "ipc", date: "2027-01-14", time: null, period: "2026-12" }]);
  });

  it("BCRA: el REM y el informe de cambios, cada uno del mes anterior", () => {
    const events = parseBcraCalendar(readPage("bcra_calendario"))!;
    expect(of(events, "rem")).toHaveLength(12);
    expect(of(events, "cambios")).toHaveLength(12); // en agosto lo titula "de la Evolución"
    expect(of(events, "rem").at(-1)).toEqual({ release: "rem", date: "2026-12-04", time: null, period: "2026-11" });
    expect(of(events, "cambios").at(-1)).toEqual({ release: "cambios", date: "2026-12-30", time: null, period: "2026-11" });
    expect(of(events, "rem")[0]).toEqual({ release: "rem", date: "2026-01-07", time: null, period: "2025-12" });
  });

  it("planilla de reservas: sólo los pares del informe mensual", () => {
    const events = parseReservesTemplateCalendar(readPage("bcra_planilla"))!;
    expect(events).toHaveLength(13);
    expect(events.map((e) => e.period).sort()).toEqual(Array.from({ length: 13 }, (_, i) => shiftMonth("2025-12", i)));
    expect(events).toContainEqual({ release: "planilla-reservas", date: "2026-12-23", time: null, period: "2026-11" });
    expect(events).toContainEqual({ release: "planilla-reservas", date: "2027-01-22", time: null, period: "2026-12" });
    // El 30/11 también está en el informe semanal, publicado el 3/12.
    expect(events.some((e) => e.date === "2026-12-03")).toBe(false);
  });

  it("Hacienda: sólo el resultado fiscal, cada uno del mes anterior", () => {
    const page = readPage("hacienda_calendario");
    const events = parseFiscalCalendar(page)!;
    expect(events.map((e) => e.period)).toEqual(Array.from({ length: 12 }, (_, i) => shiftMonth("2025-12", i)));
    expect(events.at(-1)).toEqual({ release: "fiscal", date: "2026-12-17", time: null, period: "2026-11" });
    // Si la etiqueta nombra otro mes, la fecha está mal cargada y no se toma.
    expect(parseFiscalCalendar(page.replace("Resultado fiscal de noviembre", "Resultado fiscal de octubre"))).toHaveLength(11);
  });

  it("una página que no es el calendario da null: no hay fechas, que no es lo mismo que cero fechas", () => {
    for (const html of ["", "<html><title>INDEC</title></html>"]) {
      expect(parseIndecCalendar(html, "2027-01")).toBeNull();
      expect(parseBcraCalendar(html)).toBeNull();
      expect(parseReservesTemplateCalendar(html)).toBeNull();
      expect(parseFiscalCalendar(html)).toBeNull();
    }
  });

  it("saca el período del final del título", () => {
    expect(periodFromTitle("Índice de salarios. Noviembre de 2026", 1)).toBe("2026-11");
    expect(periodFromTitle("Índice de producción industrial pesquero (IPI pesquero). Setiembre 2026.", 1)).toBe("2026-09");
    expect(periodFromTitle("Informe de avance del nivel de actividad. Tercer trimestre de 2026", 3)).toBe("2026-09");
    expect(periodFromTitle("Informe de avance del nivel de actividad. Cuarto trimestre de 2026", 3)).toBe("2026-12");
    expect(periodFromTitle("Incidencia de la pobreza y la indigencia en 31 aglomerados urbanos. Primer semestre de 2026", 6)).toBe("2026-06");
    expect(periodFromTitle("Incidencia de la pobreza y la indigencia en 31 aglomerados urbanos. Segundo semestre de 2026", 6)).toBe("2026-12");
    expect(periodFromTitle("Complejos exportadores. Año 2025", 1)).toBeNull();
    expect(periodFromTitle("Mercado de trabajo", 3)).toBeNull();
  });

  it("lee acentos escritos de tres maneras", () => {
    expect(textOf("<b>&#205;ndice</b>&nbsp;de  producci&oacute;n &#xF1;")).toBe("Índice de producción ñ");
  });

  it("arma la dirección de cada mes", () => {
    expect(indecCalendarUrl("2027-01")).toBe("https://www.indec.gob.ar/Calendario/FiltrosCalendario/mes/Enero-2027/ES");
    expect(getReleaseDef("ipc").main).toBe(true);
  });
});

describe("lo leído contra lo guardado", () => {
  const ev = (release: ReleaseId, date: string, period: string): ReleaseEvent => ({ release, date, time: "16:00", period });
  const page = (month: string, events: ReleaseEvent[]) => ({ events, covers: (e: ReleaseEvent) => e.release !== "rem" && e.date.startsWith(month) });

  it("si una fecha se corre de mes, queda sólo la nueva", () => {
    const saved = [ev("ipc", "2027-01-14", "2026-12"), ev("salarios", "2027-01-29", "2026-11")];
    const moved = ev("salarios", "2027-02-02", "2026-11");
    expect(mergeCalendar(saved, [page("2027-01", [saved[0]]), page("2027-02", [moved])])).toEqual([saved[0], moved]);
    // También si la página del mes nuevo es la única que se pudo leer.
    expect(mergeCalendar(saved, [page("2027-02", [moved])])).toEqual([saved[0], moved]);
  });

  it("lo que ya no figura en la página se borra, y lo que la página no abarca se queda", () => {
    const saved = [ev("rem", "2027-01-05", "2026-12"), ev("ipc", "2027-01-14", "2026-12"), ev("ipc", "2027-03-12", "2027-02")];
    expect(mergeCalendar(saved, [page("2027-01", [])]).map((e) => e.date)).toEqual(["2027-01-05", "2027-03-12"]);
  });

  const breakers = () => ({ indec: new SourceBreaker(), bcra: new SourceBreaker(), tesoro: new SourceBreaker(), hacienda: new SourceBreaker() });

  it("con las páginas en línea lee tres meses del INDEC, las dos del BCRA, la de Hacienda y las noticias de Finanzas", async () => {
    const sources = createMacroSources();
    const calendar = await loadReleaseCalendar("2026-12-22", "2026-12-01", breakers());
    expect(sources.calls).toHaveLength(7);
    expect(calendar).toMatchObject({ live: true, coverage: { indec: "2027-09-30", bcra: "2026-12-30", hacienda: "2026-12-17" }, savedOn: savedCalendar.savedOn });
    expect(calendar.events.every((e) => e.date >= "2026-12-01")).toBe(true);
    // Lo leído coincide con lo guardado: el archivo se armó con las mismas páginas.
    expect(calendar.events).toEqual(savedEvents().filter((e) => e.date >= "2026-12-01"));
  });

  it("si una página cae, ese mes sale de lo guardado y se avisa", async () => {
    const sources = createMacroSources();
    sources.override = (url) => {
      if (url.pathname.includes("Enero-2027")) return new Response("", { status: 500 });
      if (!url.pathname.includes("Febrero-2027")) return undefined;
      return new Response(readPage("indec_Febrero-2027").replace('nro-dia">12<', 'nro-dia">15<'));
    };
    const { live, events } = await loadReleaseCalendar("2026-12-22", "2026-12-23", breakers());
    expect(live).toBe(false);
    expect(of(events, "ipc").slice(0, 3).map((e) => e.date)).toEqual(["2027-01-14", "2027-02-15", "2027-03-12"]);
  });

  it("si no abre la de Hacienda valen sus fechas guardadas, sin aviso", async () => {
    const sources = createMacroSources();
    sources.override = (url) => (url.pathname.startsWith("/economia/sechacienda/") ? new Response("", { status: 503 }) : undefined);
    const { live, events, coverage } = await loadReleaseCalendar("2026-12-10", "2026-12-10", breakers());
    expect(live).toBe(true);
    expect(coverage.hacienda).toBe("2026-12-17");
    expect(of(events, "fiscal")).toEqual([{ release: "fiscal", date: "2026-12-17", time: null, period: "2026-11" }]);
  });

  it("sin ninguna página quedan las fechas guardadas", async () => {
    createMacroSources().down = true;
    const calendar = await loadReleaseCalendar("2026-12-22", "2026-12-23", breakers());
    expect(calendar.live).toBe(false);
    expect(calendar.events).toEqual(savedEvents().filter((e) => e.date >= "2026-12-23"));
  });
});

describe("cuándo volver a preguntar por un dato anunciado", () => {
  const at = buenosAiresTime("2027-01-14", "16:00");
  const minutes = (iso: string) => msUntilReleaseCheck(new Date(iso), [at]) / 60_000;

  it("espera hasta dos minutos antes, pregunta cada minuto y a la hora y media deja de insistir", () => {
    expect(new Date(at).toISOString()).toBe("2027-01-14T19:00:00.000Z");
    expect(minutes("2027-01-14T18:00:00Z")).toBe(58);
    expect(minutes("2027-01-14T18:57:30Z")).toBe(1);
    expect(minutes("2027-01-14T19:20:00Z")).toBe(1);
    expect(minutes("2027-01-14T20:30:00Z")).toBe(1);
    expect(minutes("2027-01-14T20:31:00Z")).toBe(Infinity);
  });

  it("sin nada pendiente no apura, y con varios manda el más cercano", () => {
    expect(msUntilReleaseCheck(new Date("2027-01-14T19:00:00Z"), [])).toBe(Infinity);
    expect(msUntilReleaseCheck(new Date("2027-01-14T18:00:00Z"), [at, at - 30 * 60_000])).toBe(28 * 60_000);
  });
});
