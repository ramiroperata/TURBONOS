import globalEvents from "@/data/calendar/global_events.json";
import marketDays from "@/data/calendar/market_days.json";
import regulatory from "@/data/calendar/regulatory.json";
import { CALENDAR_PAGES, type ReleaseOrg } from "@/data/macro/releases";
import cronograma from "@/data/macro/treasury_calendar.json";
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
  UST_SCHEDULE_URL,
  type Range,
} from "@/engine/calendar/events";
import { findNewHolidays } from "@/engine/calendar/marketStatus";
import { trackChanges, type CalendarSnapshot, type SourceBatch } from "@/engine/calendar/tracking";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { getCalendarBackend, readSnapshot, type CalendarBackend } from "@/lib/calendar/calendarStore";
import { fetchOfficialHolidays, fetchUsAuctions, HOLIDAYS_PAGE } from "@/lib/calendar/sources";
import { loadReleaseCalendar } from "@/lib/macro/releaseCalendar";
import { SourceBreaker } from "@/lib/macro/sources/sourceFetch";
import type { CalendarResponse, OfficialHoliday, SourceStatus } from "@/types/calendar";

/** El calendario entero menos los pagos, que dependen de las valuaciones y se arman en el navegador. */

/** El año en curso y el que viene. */
export const calendarRange = (todayISO: string): Range => ({
  from: `${todayISO.slice(0, 4)}-01-01`,
  until: `${Number(todayISO.slice(0, 4)) + 1}-12-31`,
});

const breakers = {
  indec: new SourceBreaker(),
  bcra: new SourceBreaker(),
  tesoro: new SourceBreaker(1, 10 * 60_000),
  hacienda: new SourceBreaker(1, 10 * 60_000),
  feriados: new SourceBreaker(),
  ust: new SourceBreaker(),
};

const warn = (what: string) => (err: unknown) => {
  console.warn(`[calendario] ${what}:`, String(err));
  return null;
};

type Holidays = NonNullable<CalendarSnapshot["holidays"]>;

/** null si no se pudo leer. Un año sin publicar no figura en `years`. */
async function loadHolidays(todayISO: string): Promise<Holidays | null> {
  const thisYear = Number(todayISO.slice(0, 4));
  try {
    const years = await Promise.all([thisYear, thisYear + 1].map(async (year) => ({ year, days: await fetchOfficialHolidays(year, breakers.feriados) })));
    const published = years.filter((y): y is { year: number; days: OfficialHoliday[] } => y.days !== null);
    return { years: published.map((y) => y.year), days: published.flatMap((y) => y.days) };
  } catch (err) {
    return warn("Feriados")(err);
  }
}

export interface CalendarLoad {
  calendar: CalendarResponse;
  changes: number;
  /** Guarda lo leído, para comparar la próxima vez. null si no se pudo leer lo anterior. */
  save: (() => Promise<void>) | null;
}

export async function loadCalendar({
  backend = getCalendarBackend(),
  now = new Date(),
}: { backend?: CalendarBackend; now?: Date } = {}): Promise<CalendarLoad> {
  const todayISO = getTodayBuenosAiresISO(now);
  const nowISO = now.toISOString();
  const range = calendarRange(todayISO);

  const [macro, liveHolidays, ust, previous] = await Promise.all([
    loadReleaseCalendar(todayISO, range.from, breakers),
    loadHolidays(todayISO),
    fetchUsAuctions(breakers.ust).catch(warn("Tesoro de EE.UU.")),
    readSnapshot(backend).catch((err: unknown) => {
      console.warn("[calendario] No se pudo leer lo guardado:", String(err));
      return "fallo" as const;
    }),
  ]);
  const snapshot = previous === "fallo" ? null : previous;
  const holidays = liveHolidays ?? snapshot?.holidays ?? { years: [], days: [] };
  const added = findNewHolidays(holidays.days);

  const live = macro.liveOrgs ?? { indec: macro.live, bcra: macro.live, hacienda: macro.live };
  const readAt = (isLive: boolean, savedOn: string) => (isLive ? nowISO : savedOn);
  const inRange = macro.events.filter((e) => e.date <= range.until);
  const releases = (org: ReleaseOrg, isLive: boolean) =>
    buildReleases(inRange, readAt(isLive, macro.savedOn)).filter((e) => e.org === org);

  const batches: SourceBatch[] = [
    { id: "indec", live: live.indec, until: macro.coverage.indec, events: releases("INDEC", live.indec) },
    { id: "bcra", live: live.bcra, until: macro.coverage.bcra, events: releases("BCRA", live.bcra) },
    { id: "hacienda", live: live.hacienda, until: macro.coverage.hacienda, events: releases("Hacienda", live.hacienda) },
    {
      id: "tesoro",
      live: macro.auctions.live,
      until: macro.auctions.until,
      events: buildAuctions(macro.auctions.events, todayISO, readAt(macro.auctions.live, cronograma.readOn)),
    },
    { id: "ust", live: ust !== null, until: ust?.until ?? null, events: ust ? buildUsAuctions(ust.auctions, todayISO, nowISO) : [] },
    // Un puente nuevo aparece acá; los días ya cargados no cambian solos.
    { id: "feriados", live: liveHolidays !== null, until: range.until, events: buildMarketDays(range, added, marketDays.byma.readOn) },
  ];
  const tracked = trackChanges(snapshot, batches, todayISO, nowISO);
  const events = sortEvents([
    ...tracked.events.filter((e) => (e.endDate ?? e.date) >= range.from && e.date <= range.until),
    ...buildUsHolidays(range, added, marketDays.nyse.readOn),
    ...buildGlobal(range),
    ...buildDerivatives(range, added),
    ...buildPolitics(range, regulatory.readOn),
    ...buildBalanceDeadlines(range),
    ...buildRegulatory(range),
  ]);

  const auto = (id: string, name: string, url: string, ok: boolean, savedOn: string, until: string | null, note: string): SourceStatus => ({
    id,
    name,
    url,
    mode: "automatica",
    ok,
    checkedAt: readAt(ok, savedOn),
    until,
    note,
  });
  const manual = (id: string, name: string, url: string, checkedAt: string, until: string | null, note: string): SourceStatus => ({
    id,
    name,
    url,
    mode: "manual",
    ok: null,
    checkedAt,
    until,
    note,
  });
  const latest = (kind: string) => globalEvents.events.filter((e) => e.kind === kind).map((e) => e.date).sort().at(-1) ?? null;
  const savedNote = "No respondió: se usan las últimas fechas guardadas.";
  const nextYear = Number(todayISO.slice(0, 4)) + 1;
  const sources: SourceStatus[] = [
    auto("indec", "INDEC, Calendario de difusión", "https://www.indec.gob.ar/Calendario/Fecha/0", live.indec, macro.savedOn, macro.coverage.indec, live.indec ? "Se leen los próximos tres meses; más adelante, lo guardado." : savedNote),
    auto("bcra", "BCRA, Calendario de informes", CALENDAR_PAGES.bcra, live.bcra, macro.savedOn, macro.coverage.bcra, live.bcra ? "REM, mercado de cambios y planilla de reservas." : savedNote),
    auto("hacienda", "Secretaría de Hacienda, Calendario de publicación", CALENDAR_PAGES.hacienda, live.hacienda, macro.savedOn, macro.coverage.hacienda, live.hacienda ? "Resultado fiscal de cada mes." : savedNote),
    auto(
      "tesoro",
      "Secretaría de Finanzas, llamados y cronograma",
      CALENDAR_PAGES.tesoro,
      macro.auctions.live,
      cronograma.readOn,
      cronograma.until,
      `${macro.auctions.live ? "Los llamados se leen solos." : "No respondió: queda el cronograma."} El cronograma del año se carga a mano${cronograma.until < `${nextYear}-01-01` ? ` y el de ${nextYear} todavía no está: hasta entonces solo aparecen las licitaciones ya llamadas` : ""}.`
    ),
    auto(
      "feriados",
      "Argentina.gob.ar, Feriados nacionales",
      HOLIDAYS_PAGE,
      liveHolidays !== null,
      snapshot?.holidays ? snapshot.savedAt : marketDays.byma.readOn,
      holidays.years.length > 0 ? `${Math.max(...holidays.years)}-12-31` : null,
      liveHolidays === null
        ? "No respondió: se usa la ley de feriados."
        : holidays.years.includes(nextYear)
          ? "Incluye los puentes turísticos."
          : `Falta el archivo de ${nextYear}: los feriados de ley ya están, los puentes turísticos no.`
    ),
    auto("ust", "Tesoro de EE.UU., calendario de licitaciones", UST_SCHEDULE_URL, ust !== null, nowISO, ust?.until ?? null, ust ? "Notas a 10 años y bonos a 30." : "No respondió."),
    manual("byma", "BYMA, Calendario bursátil", marketDays.byma.source.url, marketDays.byma.readOn, `${Math.max(...marketDays.byma.years)}-12-31`, "Ruedas, liquidación y vencimientos. Sin el calendario del año, los días van como estimados."),
    manual("bcra-feriados", "BCRA, Feriados bancarios", marketDays.bcra.source.url, marketDays.bcra.readOn, `${Math.max(...marketDays.bcra.years)}-12-31`, "Define qué días trabajan los bancos."),
    manual("fed-nyse", "Reserva Federal y NYSE, feriados", marketDays.fed.source.url, marketDays.fed.readOn, `${Math.max(...marketDays.fed.years)}-12-31`, "Días sin cable y sin rueda en Nueva York."),
    manual("fomc", "Reserva Federal, reuniones", globalEvents.sources.fomc.url, globalEvents.readOn, latest("fomc"), "Fechas tentativas, según el comunicado del 12/11/2026."),
    manual("bls-bea-usda", "BLS, BEA y USDA", globalEvents.sources.cpi.url, globalEvents.readOn, latest("cpi"), "Empleo, inflación y granos."),
    manual("copom", "Copom, por la prensa", globalEvents.sources.copom.url, globalEvents.readOn, latest("copom"), "No pudimos leer la página del banco central de Brasil."),
    manual("normas", "CNV, BCRA y BYMA, normas", "https://www.boletinoficial.gob.ar/", regulatory.readOn, null, "Selección cargada a mano. El Boletín Oficial no admite lectura automática."),
    {
      id: "reglas",
      name: "Vencimientos de derivados, balances y elecciones",
      url: marketDays.byma.source.url,
      mode: "regla",
      ok: null,
      checkedAt: marketDays.byma.readOn,
      until: range.until,
      note: "Se calculan con la regla publicada; si no hay calendario oficial, van como estimados.",
    },
  ];

  const hasNews = previous !== "fallo";
  return {
    calendar: { updatedAt: nowISO, todayISO, events, holidays, sources, tracking: hasNews && snapshot !== null },
    changes: tracked.changes,
    save: hasNews ? () => backend.write(JSON.stringify({ ...tracked.snapshot, ...(holidays.years.length > 0 ? { holidays } : {}) })) : null,
  };
}

export interface CalendarCapture {
  ok: boolean;
  liveSources: number;
  totalSources: number;
  changes: number;
  error?: string;
}

/** Lee y guarda el calendario aunque nadie lo abra. Nunca lanza: corre junto al cierre diario. */
export async function captureCalendar(): Promise<CalendarCapture> {
  try {
    const { calendar, changes, save } = await loadCalendar();
    await save?.();
    const automatic = calendar.sources.filter((s) => s.mode === "automatica");
    const liveSources = automatic.filter((s) => s.ok).length;
    return { ok: save !== null && liveSources === automatic.length, liveSources, totalSources: automatic.length, changes };
  } catch (err) {
    console.warn("[calendario] Falló la captura diaria:", String(err));
    return { ok: false, liveSources: 0, totalSources: 0, changes: 0, error: String(err) };
  }
}
