import { UST_SCHEDULE_URL, type UsAuction } from "@/engine/calendar/events";
import { fetchFromSource, SourceError, type SourceBreaker } from "@/lib/macro/sources/sourceFetch";
import type { OfficialHoliday } from "@/types/calendar";

/** Fuentes que solo usa el calendario: los feriados del Poder Ejecutivo y las licitaciones del Tesoro de EE.UU. */

const REVALIDATE_SEC = 6 * 3600;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

export const HOLIDAYS_PAGE = "https://www.argentina.gob.ar/jefatura/feriados-nacionales";
export const holidaysUrl = (year: number) => `https://www.argentina.gob.ar/sites/default/files/holidays-${year}-es.json`;

const HOLIDAY_TYPES = new Set<OfficialHoliday["type"]>(["inamovible", "trasladable", "turistico", "no_laborable", "especial"]);

/** El archivo del año, con las fechas ya trasladadas. null si no tiene el formato de siempre. */
export function parseOfficialHolidays(json: unknown): OfficialHoliday[] | null {
  const list = (json as { mainEntity?: { itemListElement?: unknown } } | null)?.mainEntity?.itemListElement;
  if (!Array.isArray(list)) return null;
  const days = list.flatMap((entry): OfficialHoliday[] => {
    const item = (entry as { item?: { startDate?: unknown; name?: unknown; additionalProperty?: unknown } } | null)?.item;
    const properties = [item?.additionalProperty].flat() as Array<{ value?: unknown } | undefined>;
    const type = properties.map((p) => p?.value).find((v): v is OfficialHoliday["type"] => HOLIDAY_TYPES.has(v as OfficialHoliday["type"]));
    const date = String(item?.startDate ?? "").slice(0, 10);
    return type && ISO.test(date) && typeof item?.name === "string" ? [{ date, type, name: item.name.trim() }] : [];
  });
  return days.length > 0 ? days : null;
}

/** null si el año todavía no está publicado: es lo normal para el que viene. */
export async function fetchOfficialHolidays(year: number, breaker: SourceBreaker): Promise<OfficialHoliday[] | null> {
  const source = "La lista oficial de feriados";
  try {
    const days = await fetchFromSource(holidaysUrl(year), source, breaker, { next: { revalidate: REVALIDATE_SEC } }, async (res) => parseOfficialHolidays(await res.json()));
    if (!days) throw new SourceError(`${source} cambió de formato`, false);
    return days.filter((d) => d.date.startsWith(String(year)));
  } catch (err) {
    if (err instanceof SourceError && err.status === 404) return null;
    throw err;
  }
}

/** Notas a 10 años y bonos a 30, a tasa fija: los que se miran contra la deuda argentina. */
export function parseUsAuctions(xml: string): { auctions: UsAuction[]; until: string | null } | null {
  const rows = [...xml.matchAll(/<AuctionCalendarDate>([\s\S]*?)<\/AuctionCalendarDate>/g)];
  if (rows.length === 0) return null;
  const auctions = rows.flatMap(([, row]): UsAuction[] => {
    const get = (tag: string) => new RegExp(`<${tag}>\\s*([^<]*?)\\s*</${tag}>`).exec(row)?.[1] ?? "";
    const term = get("SecurityTermWeekYear");
    const [announced, date, settlement] = ["AnnouncementDate", "AuctionDate", "SettlementDate"].map(get);
    if ((term !== "10-Year" && term !== "30-Year") || get("TIPS") === "Y" || get("FloatingRate") === "Y") return [];
    if (![announced, date, settlement].every((d) => ISO.test(d))) return [];
    return [{ term, reopening: get("ReOpeningIndicator") === "Y", announced, date, settlement }];
  });
  return { auctions, until: /<EndDate>\s*(\d{4}-\d{2}-\d{2})/.exec(xml)?.[1] ?? auctions.map((a) => a.date).sort().at(-1) ?? null };
}

export async function fetchUsAuctions(breaker: SourceBreaker) {
  const source = "El calendario del Tesoro de EE.UU.";
  const parsed = await fetchFromSource(UST_SCHEDULE_URL, source, breaker, { next: { revalidate: REVALIDATE_SEC } }, async (res) => parseUsAuctions(await res.text()));
  if (!parsed) throw new SourceError(`${source} cambió de formato`, false);
  return parsed;
}
