import { CALENDAR_PAGES } from "@/data/macro/releases";
import cronograma from "@/data/macro/treasury_calendar.json";
import { fetchFromSource, SourceError, type SourceBreaker } from "@/lib/macro/sources/sourceFetch";
import { isAuctionCall, parseAuctionCall, parseTreasuryNews } from "@/lib/macro/sources/treasuryPages";
import type { MacroCalendar, TreasuryAuction } from "@/types/macro";
import { addDaysISO } from "@/engine/curveEngine";

/**
 * Licitaciones del Tesoro. Las fechas del año salen del cronograma oficial, que es un PDF y se carga a
 * mano en treasury_calendar.json. El llamado, que sale unos dos días hábiles antes y trae qué se ofrece,
 * se lee de las noticias de la Secretaría de Finanzas y manda sobre el cronograma.
 */
const SOURCE = "La página de la Secretaría de Finanzas";
const REVALIDATE_SEC = 3600;
/** Un llamado más viejo ya se licitó: el de noviembre de 2026 salió seis días antes. */
const CALL_DAYS = 12;

const planned = (): TreasuryAuction[] =>
  cronograma.auctions.map(([, date, settlement]) => ({ date, closes: null, settlement, instruments: [], url: cronograma.sourceUrl }));

async function readPage<T>(url: string, breaker: SourceBreaker, parse: (html: string) => T | null): Promise<T> {
  const value = await fetchFromSource(url, SOURCE, breaker, { next: { revalidate: REVALIDATE_SEC } }, async (res) => parse(await res.text()));
  if (value === null) throw new SourceError(`${SOURCE} cambió de formato: ${url}`, false);
  return value;
}

async function fetchCalls(todayISO: string, breaker: SourceBreaker): Promise<TreasuryAuction[]> {
  const news = await readPage(CALENDAR_PAGES.tesoro, breaker, parseTreasuryNews);
  const recent = news.filter((n) => isAuctionCall(n.title) && n.date >= addDaysISO(todayISO, -CALL_DAYS));
  return Promise.all(recent.map(({ url }) => readPage(url, breaker, (html) => parseAuctionCall(html, url))));
}

/** Licitaciones de hoy en adelante. Nunca lanza: sin la página, queda el cronograma. */
export async function loadTreasuryAuctions(todayISO: string, breaker: SourceBreaker): Promise<MacroCalendar["auctions"]> {
  const calls = await fetchCalls(todayISO, breaker).catch((err: unknown) => {
    console.warn("[macro] Licitaciones:", String(err));
    return null;
  });
  // Un llamado reemplaza a la fecha del cronograma con la misma liquidación, aunque se haya corrido el día.
  const events = [...planned().filter((p) => !calls?.some((c) => c.date === p.date || c.settlement === p.settlement)), ...(calls ?? [])];
  return {
    events: events.filter((e) => e.date >= todayISO).sort((a, b) => a.date.localeCompare(b.date)),
    until: cronograma.until,
    live: calls !== null,
  };
}
