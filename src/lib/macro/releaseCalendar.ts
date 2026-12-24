import { CALENDAR_PAGES, getReleaseDef, indecCalendarUrl, RELEASES, type ReleaseOrg } from "@/data/macro/releases";
import savedCalendar from "@/data/macro/release_calendar.json";
import { shiftMonth } from "@/engine/macro/months";
import { parseBcraCalendar, parseFiscalCalendar, parseIndecCalendar, parseReservesTemplateCalendar } from "@/lib/macro/sources/calendarPages";
import { fetchFromSource, SourceError, type SourceBreaker } from "@/lib/macro/sources/sourceFetch";
import { loadTreasuryAuctions } from "@/lib/macro/treasuryAuctions";
import type { MacroCalendar, ReleaseEvent } from "@/types/macro";

/**
 * Fechas de publicación del INDEC, del BCRA y de la Secretaría de Hacienda. Las próximas se leen de sus calendarios, porque a
 * veces se corren; las demás salen de release_calendar.json, que se arma con
 * `npm run calendar:update`. Sin las páginas, alcanza con el archivo.
 */
const LIVE_MONTHS = 3;
const REVALIDATE_SEC = 6 * 3600;

export type SavedReleaseRow = [release: string, date: string, time: string | null, period: string];

const KNOWN = new Set<string>(RELEASES.map((r) => r.id));

export const savedEvents = (): ReleaseEvent[] =>
  (savedCalendar.events as SavedReleaseRow[]).flatMap(([release, date, time, period]) =>
    KNOWN.has(release) ? [{ release: release as ReleaseEvent["release"], date, time, period }] : []
  );

/** Una página leída entera: lo que traiga reemplaza a lo guardado para ese alcance. */
interface LivePage {
  events: ReleaseEvent[];
  /** Si una fecha guardada tendría que estar en esta página. */
  covers: (event: ReleaseEvent) => boolean;
}

/** Lo leído manda: tapa la misma publicación y borra las guardadas que ya no figuran. */
export function mergeCalendar(saved: readonly ReleaseEvent[], pages: readonly LivePage[]): ReleaseEvent[] {
  const key = (e: ReleaseEvent) => `${e.release}|${e.period}`;
  const merged = new Map(saved.filter((e) => !pages.some((p) => p.covers(e))).map((e) => [key(e), e]));
  for (const event of pages.flatMap((p) => p.events)) merged.set(key(event), event);
  return [...merged.values()].sort((a, b) => a.date.localeCompare(b.date) || a.release.localeCompare(b.release));
}

async function readPage(
  url: string,
  source: string,
  breaker: SourceBreaker,
  parse: (html: string) => ReleaseEvent[] | null
): Promise<ReleaseEvent[]> {
  const events = await fetchFromSource(url, source, breaker, { next: { revalidate: REVALIDATE_SEC } }, async (res) => parse(await res.text()));
  if (!events) throw new SourceError(`${source} no trae fechas donde siempre`, false);
  return events;
}

export const fetchIndecMonth = (month: string, breaker: SourceBreaker) =>
  readPage(indecCalendarUrl(month), "El calendario del INDEC", breaker, (html) => parseIndecCalendar(html, month));
export const fetchBcraReports = (breaker: SourceBreaker) =>
  readPage(CALENDAR_PAGES.bcra, "El calendario del BCRA", breaker, parseBcraCalendar);
export const fetchReservesTemplate = (breaker: SourceBreaker) =>
  readPage(CALENDAR_PAGES.bcraReservas, "El calendario del BCRA", breaker, parseReservesTemplateCalendar);

/** El calendario de Hacienda cubre un año: lo que traiga reemplaza a lo guardado de ese año. */
export async function fetchFiscalDates(breaker: SourceBreaker): Promise<LivePage> {
  const events = await readPage(CALENDAR_PAGES.hacienda, "El calendario de Hacienda", breaker, parseFiscalCalendar);
  const years = new Set(events.map((e) => e.date.slice(0, 4)));
  return { events, covers: (e) => getReleaseDef(e.release).org === "Hacienda" && years.has(e.date.slice(0, 4)) };
}

/** Publicaciones desde `fromISO` y licitaciones desde hoy. Nunca lanza: si una página falla, quedan sus fechas guardadas. */
export async function loadReleaseCalendar(
  todayISO: string,
  fromISO: string,
  breakers: Record<"indec" | "bcra" | "tesoro" | "hacienda", SourceBreaker>
): Promise<MacroCalendar> {
  const months = Array.from({ length: LIVE_MONTHS }, (_, i) => shiftMonth(todayISO.slice(0, 7), i));
  const isOrg = (e: ReleaseEvent, org: ReleaseOrg) => getReleaseDef(e.release).org === org;
  const tasks: Array<Promise<LivePage>> = [
    ...months.map(async (month) => ({
      events: await fetchIndecMonth(month, breakers.indec),
      covers: (e: ReleaseEvent) => isOrg(e, "INDEC") && e.date.startsWith(month),
    })),
    fetchBcraReports(breakers.bcra).then((events) => {
      const years = new Set(events.map((e) => e.date.slice(0, 4)));
      return { events, covers: (e) => isOrg(e, "BCRA") && e.release !== "planilla-reservas" && years.has(e.date.slice(0, 4)) };
    }),
    fetchReservesTemplate(breakers.bcra).then((events) => ({ events, covers: () => false })),
  ];
  // El de Hacienda va aparte: si no abre, valen las fechas guardadas y no hace falta un aviso.
  const fiscal = fetchFiscalDates(breakers.hacienda).catch((err: unknown) => {
    console.warn("[macro] Calendario:", String(err));
    return null;
  });
  const [results, fiscalPage, auctions] = await Promise.all([Promise.allSettled(tasks), fiscal, loadTreasuryAuctions(todayISO, breakers.tesoro)]);
  for (const r of results) if (r.status === "rejected") console.warn("[macro] Calendario:", String(r.reason));

  const events = mergeCalendar(savedEvents(), [...results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : [])), ...(fiscalPage ? [fiscalPage] : [])]);
  // La planilla de reservas se anuncia aparte y llega más lejos que el resto del calendario del BCRA.
  const until = (org: ReleaseOrg) =>
    events.filter((e) => isOrg(e, org) && e.release !== "planilla-reservas").at(-1)?.date ?? null;
  return {
    events: events.filter((e) => e.date >= fromISO),
    auctions,
    coverage: { indec: until("INDEC"), bcra: until("BCRA"), hacienda: until("Hacienda") },
    live: results.every((r) => r.status === "fulfilled"),
    liveOrgs: {
      indec: results.slice(0, LIVE_MONTHS).every((r) => r.status === "fulfilled"),
      bcra: results.slice(LIVE_MONTHS).every((r) => r.status === "fulfilled"),
      hacienda: fiscalPage !== null,
    },
    savedOn: savedCalendar.savedOn,
  };
}
