import { describe, expect, it } from "vitest";
import {
  buildAuctions,
  buildBalanceDeadlines,
  buildDerivatives,
  buildGlobal,
  buildMarketDays,
  buildPolitics,
  buildRegulatory,
  buildReleases,
  buildUsAuctions,
  buildUsHolidays,
  sortEvents,
} from "@/engine/calendar/events";
import { countFilters, eventsOn, filterEvents, NO_FILTERS } from "@/engine/calendar/filters";
import { buildHighlights } from "@/engine/calendar/highlights";
import { buildCalendarIcs } from "@/engine/calendar/ics";
import { assessImpact } from "@/engine/calendar/impact";
import { getDayStatus } from "@/engine/calendar/marketStatus";
import { isRescheduled, trackChanges, type CalendarSnapshot, type SourceBatch } from "@/engine/calendar/tracking";
import { savedEvents } from "@/lib/macro/releaseCalendar";
import type { CalendarEvent } from "@/types/calendar";

const TODAY = "2026-12-24";
const RANGE = { from: "2026-01-01", until: "2027-12-31" };
const NONE = new Map();
const ALL: CalendarEvent[] = sortEvents([
  ...buildMarketDays(RANGE, NONE, TODAY),
  ...buildUsHolidays(RANGE, NONE, TODAY),
  ...buildReleases(savedEvents().filter((e) => e.date >= RANGE.from), TODAY),
  ...buildAuctions([], TODAY, TODAY),
  ...buildGlobal(RANGE),
  ...buildDerivatives(RANGE, NONE),
  ...buildPolitics(RANGE, TODAY),
  ...buildBalanceDeadlines(RANGE),
  ...buildRegulatory(RANGE),
]);
const get = (id: string) => ALL.find((e) => e.id === id)!;

describe("Eventos del calendario", () => {
  it("cada uno tiene identificador único, fuente con enlace, fecha de consulta y fecha válida", () => {
    expect(new Set(ALL.map((e) => e.id)).size).toBe(ALL.length);
    for (const e of ALL) {
      expect(e.source.name, e.id).toBeTruthy();
      expect(e.source.url, e.id).toMatch(/^https:\/\//);
      expect(e.checkedAt, e.id).toMatch(/^\d{4}-\d{2}-\d{2}/);
      expect(new Date(e.date).toISOString().slice(0, 10), e.id).toBe(e.date);
      if (e.time !== null) expect(e.time, e.id).toMatch(/^([01]\d|2[0-3]):[0-5]\d$/);
      if (e.endDate) expect(e.endDate > e.date, e.id).toBe(true);
      expect(`${e.title}${e.description}${e.operational}`, e.id).not.toMatch(/undefined|NaN|null\b.*null/);
    }
  });

  it("cada publicación lleva el organismo que la anuncia y su página", () => {
    expect(get("macro-fiscal-2026-11")).toMatchObject({
      title: "Resultado fiscal: Nov 26",
      description: "Publicación de la Secretaría de Hacienda. Dato de Nov 26.",
      confirmationNote: "La Secretaría de Hacienda informa el día y no la hora.",
      source: { url: "https://www.argentina.gob.ar/economia/sechacienda/calendariodepublicacion" },
    });
    expect(get("macro-rem-2026-11")).toMatchObject({ confirmationNote: "El BCRA informa el día y no la hora.", source: { name: "BCRA, Calendario de informes" } });
  });

  it("lo que no está confirmado dice por qué", () => {
    for (const e of ALL.filter((x) => x.confirmation !== "CONFIRMADO")) expect(e.confirmationNote, e.id).toBeTruthy();
  });

  it("la importancia ordena como se espera", () => {
    const level = (id: string) => get(id).impact.level;
    expect(level("macro-ipc-2026-12")).toBe("ALTO");
    expect(level("macro-rem-2026-11")).toBe("MEDIO");
    expect(level("macro-salarios-2026-11")).toBe("BAJO");
    expect(level("eleccion-2027")).toBe("CRITICO");
    expect(level("mercado-carnaval-2027-02")).toBe("CRITICO");
    expect(level("mercado-navidad-2026-12")).toBe("ALTO");
    const max = { operativa: 3, macro: 3, liquidez: 3, volatilidad: 3, posiciones: 3 };
    expect(assessImpact(max, ["CER", "TAMAR", "ONs", "Acciones", "CEDEARs"]).total).toBe(18);
    expect(assessImpact({ operativa: 0, macro: 0, liquidez: 0, volatilidad: 0, posiciones: 0 }, []).level).toBe("BAJO");
  });

  it("el cierre de fin de año está confirmado para el 31 y aclara que el 1/1 es estimado", () => {
    expect(get("mercado-fin-de-ano-2026-12")).toMatchObject({ date: "2026-12-31", endDate: "2027-01-01", confirmation: "CONFIRMADO" });
    expect(get("mercado-fin-de-ano-2026-12").confirmationNote).toContain("01/01/2027");
  });

  it("la Fed va en hora de Buenos Aires, tentativa y con el cambio de la reunión de noviembre", () => {
    const last = get("global-fomc-2027-8");
    expect(last).toMatchObject({ date: "2027-11-17", time: "16:00", sourceTime: "14:00 ET", confirmation: "TENTATIVO" });
    expect(isRescheduled(last)).toBe(true);
  });

  it("los vencimientos caen siempre en una rueda", () => {
    const derivatives = ALL.filter((e) => e.category === "DERIVADOS");
    expect(derivatives).toHaveLength(96);
    for (const e of derivatives) expect(getDayStatus(e.date).canTrade, e.id).not.toBe(false);
    expect(get("opciones-byma-2026-12").date).toBe("2026-12-18");
    expect(get("futuros-byma-2026-12").date).toBe("2026-12-30");
    expect(get("agro-a3-2027-01").date).toBe("2027-01-22");
  });

  it("los plazos de balances siguen la RG 1115/2026", () => {
    expect(ALL.filter((e) => e.subcategory === "Balances").map((e) => e.date)).toEqual(["2026-05-12", "2026-08-11", "2026-11-11", "2027-03-11", "2027-05-12", "2027-08-11", "2027-11-11"]);
  });
});

describe("Licitaciones", () => {
  it("las pasadas llevan el resultado y las que no se llamaron van como tentativas", () => {
    const done = get("licitacion-2026-12-11");
    expect(done.confirmation).toBe("CONFIRMADO");
    expect(done.facts).toContainEqual({ label: "Renovado", value: "91%" });
    expect(get("licitacion-2026-01-14").confirmation).toBe("TENTATIVO");
  });

  it("un llamado que corre la fecha conserva la identidad de la licitación prevista", () => {
    const call = { date: "2026-12-10", settlement: "2026-12-15", closes: "15:00", instruments: [], url: "https://www.argentina.gob.ar/noticias/x" };
    const events = buildAuctions([call], "2026-12-09", "2026-12-09T12:00:00Z");
    expect(events.filter((e) => e.id === "licitacion-2026-12-11")).toMatchObject([{ date: "2026-12-10", time: "15:00", confirmation: "CONFIRMADO" }]);
  });

  it("las de EE.UU. se confirman con el anuncio", () => {
    const row = { term: "10-Year" as const, reopening: true, announced: "2027-01-07", date: "2027-01-12", settlement: "2027-01-15" };
    expect(buildUsAuctions([row], TODAY, TODAY)[0].confirmation).toBe("TENTATIVO");
    expect(buildUsAuctions([row], "2027-01-07", TODAY)[0].confirmation).toBe("CONFIRMADO");
  });
});

describe("Seguimiento de cambios", () => {
  const ipc = get("macro-ipc-2026-12");
  const batch = (over: Partial<SourceBatch> = {}): SourceBatch => ({ id: "indec", live: true, until: "2027-03-31", events: [ipc], ...over });
  const track = (prev: CalendarSnapshot | null, b: SourceBatch, now = "2026-12-28T12:00:00Z") => trackChanges(prev, [b], now.slice(0, 10), now);
  const first = track(null, batch());

  it("la primera lectura no inventa cambios y la repetida tampoco", () => {
    expect(first.changes).toBe(0);
    const again = track(first.snapshot, batch());
    expect(again.changes).toBe(0);
    expect(again.events[0].history).toEqual([]);
  });

  it("anota fecha y hora nuevas, y las conserva", () => {
    const moved = track(first.snapshot, batch({ events: [{ ...ipc, date: "2027-01-15" }] }));
    expect(moved.events[0].history).toMatchObject([{ kind: "FECHA", from: "2027-01-14", to: "2027-01-15" }]);
    const later = track(moved.snapshot, batch({ events: [{ ...ipc, date: "2027-01-15", time: "17:00" }] }));
    expect(later.events[0].history.map((c) => c.kind)).toEqual(["FECHA", "HORA"]);
    expect(isRescheduled(later.events[0])).toBe(true);
  });

  it("una baja se marca cancelada solo si la fuente respondió y cubre la fecha", () => {
    expect(track(first.snapshot, batch({ events: [] })).events[0]).toMatchObject({ confirmation: "CANCELADO", history: [{ kind: "BAJA", from: "2027-01-14" }] });
    expect(track(first.snapshot, batch({ events: [], live: false })).events[0].confirmation).toBe("CONFIRMADO");
    expect(track(first.snapshot, batch({ events: [], until: "2027-01-10" })).events[0].confirmation).toBe("CONFIRMADO");
    // Lo que ya pasó no se cancela.
    expect(track(first.snapshot, batch({ events: [] }), "2027-01-20T12:00:00Z").events[0].confirmation).toBe("CONFIRMADO");
  });

  it("una cancelada que vuelve queda activa y con su historia", () => {
    const gone = track(first.snapshot, batch({ events: [] }));
    expect(track(gone.snapshot, batch({ events: [] })).changes).toBe(0);
    const back = track(gone.snapshot, batch());
    expect(back.events[0].confirmation).toBe("CONFIRMADO");
    expect(back.events[0].history.map((c) => c.kind)).toEqual(["BAJA", "ALTA"]);
  });

  it("con la fuente caída vale lo último que se leyó de ella, no lo del repositorio", () => {
    const moved = track(first.snapshot, batch({ events: [{ ...ipc, date: "2027-01-15" }] }));
    const down = track(moved.snapshot, batch({ live: false }));
    expect(down.events[0].date).toBe("2027-01-15");
    expect(down.changes).toBe(0);
    expect(down.snapshot.sources.indec.until).toBe("2027-03-31");
  });

  it("avisa lo nuevo dentro de lo ya cubierto, no la ampliación del calendario", () => {
    const extra = { ...ipc, id: "macro-x", date: "2027-02-01" };
    const far = { ...ipc, id: "macro-y", date: "2027-05-01" };
    const next = track(first.snapshot, batch({ events: [ipc, extra, far], until: "2027-06-30" }));
    expect(next.changes).toBe(1);
    expect(next.events.find((e) => e.id === "macro-x")!.history[0].kind).toBe("ALTA");
  });
});

describe("Filtros, resumen y exportación", () => {
  it("combina criterios y busca sin acentos", () => {
    expect(filterEvents(ALL, NO_FILTERS)).toHaveLength(ALL.length);
    const cer = filterEvents(ALL, { ...NO_FILTERS, categories: ["MACRO"], instruments: ["CER"], minImpact: "ALTO" });
    expect(cer.length).toBeGreaterThan(0);
    expect(cer.every((e) => e.id.startsWith("macro-ipc"))).toBe(true);
    expect(filterEvents(ALL, { ...NO_FILTERS, query: "inflacion dic 26" }).map((e) => e.id)).toContain("macro-ipc-2026-12");
    expect(filterEvents(ALL, { ...NO_FILTERS, confirmations: ["MODIFICADO"] }).map((e) => e.id)).toEqual(["global-fomc-2027-8"]);
    expect(filterEvents(ALL, { ...NO_FILTERS, orgs: ["NYSE"], markets: ["A3"] })).toEqual([]);
    expect(countFilters({ ...NO_FILTERS, orgs: ["NYSE"], query: " " })).toBe(1);
  });

  it("un cierre de varios días se ve en cada uno", () => {
    expect(eventsOn(ALL, "2027-02-09").map((e) => e.id)).toContain("mercado-carnaval-2027-02");
  });

  it("el resumen arranca hoy y no usa eventos cancelados", () => {
    const { next, critical } = buildHighlights(ALL, TODAY);
    const at = (key: string) => next.find((h) => h.key === key)!.event;
    expect(at("sin-rueda")?.date).toBe("2026-12-25");
    expect(at("sin-liquidacion")?.date).toBe(TODAY);
    expect(at("licitacion")).toBeNull();
    expect(at("dato")?.id).toBe("macro-cambios-2026-11");
    expect(critical.map((e) => e.id)).toEqual(["mercado-fin-de-ano-2026-12"]);
    const cancelled = ALL.map((e) => (e.id === "macro-cambios-2026-11" ? { ...e, confirmation: "CANCELADO" as const } : e));
    expect(buildHighlights(cancelled, TODAY).next.find((h) => h.key === "dato")!.event?.id).not.toBe("macro-cambios-2026-11");
  });

  it("exporta horas en UTC, días completos y estado", () => {
    const ics = buildCalendarIcs([get("macro-ipc-2026-12"), get("mercado-carnaval-2027-02"), get("global-copom-2027-1")], new Date("2026-12-24T12:00:00Z"));
    expect(ics).toContain("DTSTART:20270114T190000Z");
    expect(ics).toContain("DTSTART;VALUE=DATE:20270208\r\nDTEND;VALUE=DATE:20270210");
    expect(ics).toContain("STATUS:TENTATIVE");
    expect(ics.split("\r\n").every((l) => new TextEncoder().encode(l).length <= 75)).toBe(true);
  });
});
