import { BCRA_BASE_URL } from "@/lib/bcraSeries";
import { fetchSourceJson, type SourceBreaker } from "@/lib/macro/sources/sourceFetch";
import type { MacroPoint } from "@/types/macro";

/**
 * Lector de la API de Estadísticas Monetarias del BCRA (v4.0) para el monitor macro.
 *
 * bcraSeries.ts descarta todo lo que no sea positivo, porque alimenta índices y tasas. Acá los
 * ceros y los negativos importan: hay días sin compras y el saldo de REPO puede ser negativo.
 */
const SOURCE = "El BCRA";
const LISTING_PAGE = 1000;
/** La API responde 400 si se piden más filas. */
const DETAIL_PAGE = 3000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface BcraListingEntry {
  lastDate: string;
  lastValue: number;
}

export type BcraListing = Map<number, BcraListingEntry>;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function toNumber(raw: unknown): number | null {
  if (typeof raw !== "number" && typeof raw !== "string") return null;
  if (raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.round(n * 1e6) / 1e6 : null;
}

function resultCount(json: unknown): number {
  const metadata = isRecord(json) ? json.metadata : null;
  const resultset = isRecord(metadata) ? metadata.resultset : null;
  return isRecord(resultset) && typeof resultset.count === "number" ? resultset.count : 0;
}

/** Listado de variables: último dato publicado de cada una. */
export function parseBcraListing(json: unknown): BcraListing {
  const out: BcraListing = new Map();
  const rows = isRecord(json) ? json.results : null;
  if (!Array.isArray(rows)) return out;
  for (const row of rows) {
    if (!isRecord(row) || typeof row.idVariable !== "number") continue;
    const lastDate = typeof row.ultFechaInformada === "string" ? row.ultFechaInformada.slice(0, 10) : "";
    const lastValue = toNumber(row.ultValorInformado);
    if (!ISO_DATE.test(lastDate) || lastValue === null) continue;
    out.set(row.idVariable, { lastDate, lastValue });
  }
  return out;
}

/** Detalle de una variable, ascendente y sin fechas repetidas. */
export function parseBcraPoints(json: unknown, allowsNonPositive: boolean): MacroPoint[] {
  const results = isRecord(json) ? json.results : null;
  const first: unknown = Array.isArray(results) ? results[0] : null;
  const rows = isRecord(first) ? first.detalle : null;
  if (!Array.isArray(rows)) return [];
  const byDate = new Map<string, number>();
  for (const row of rows) {
    if (!isRecord(row) || typeof row.fecha !== "string") continue;
    const date = row.fecha.slice(0, 10);
    const value = toNumber(row.valor);
    if (!ISO_DATE.test(date) || value === null || (!allowsNonPositive && value <= 0)) continue;
    byDate.set(date, value);
  }
  return [...byDate].sort(([a], [b]) => a.localeCompare(b));
}

/**
 * Último dato de las variables pedidas. Hoy están todas en las dos primeras páginas; si el BCRA
 * intercala variables nuevas y alguna se corre, sigue buscando en las demás.
 */
export async function fetchBcraListing(ids: readonly number[], breaker: SourceBreaker): Promise<BcraListing> {
  const page = (offset: number) =>
    fetchSourceJson(`${BCRA_BASE_URL}?limit=${LISTING_PAGE}&offset=${offset}`, SOURCE, breaker, { cache: "no-store" });

  const firstPages = await Promise.allSettled([page(0), page(LISTING_PAGE)]);
  const ok = firstPages.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  if (ok.length === 0) throw (firstPages[0] as PromiseRejectedResult).reason;

  const listing: BcraListing = new Map();
  const merge = (json: unknown) => {
    for (const [id, entry] of parseBcraListing(json)) listing.set(id, entry);
  };
  ok.forEach(merge);

  const count = Math.max(...ok.map(resultCount));
  for (let offset = 2 * LISTING_PAGE; offset < count && ids.some((id) => !listing.has(id)); offset += LISTING_PAGE) {
    try {
      merge(await page(offset));
    } catch {
      break; // Lo que falte se pide por su detalle.
    }
  }
  return new Map([...listing].filter(([id]) => ids.includes(id)));
}

export interface BcraPointsQuery {
  desde: string;
  hasta: string;
  allowsNonPositive: boolean;
  /** Segundos de caché. La URL lleva la última fecha publicada: un dato nuevo es otra URL. */
  revalidateSec: number;
}

/** Historia de una variable entre dos fechas, con todas las páginas que hagan falta. */
export async function fetchBcraPoints(id: number, query: BcraPointsQuery, breaker: SourceBreaker): Promise<MacroPoint[]> {
  const page = (offset: number) =>
    fetchSourceJson(
      `${BCRA_BASE_URL}/${id}?desde=${query.desde}&hasta=${query.hasta}&limit=${DETAIL_PAGE}${offset > 0 ? `&offset=${offset}` : ""}`,
      SOURCE,
      breaker,
      { next: { revalidate: query.revalidateSec } }
    );

  const first = await page(0);
  const offsets: number[] = [];
  for (let offset = DETAIL_PAGE; offset < resultCount(first); offset += DETAIL_PAGE) offsets.push(offset);
  const rest = await Promise.all(offsets.map(page));

  const byDate = new Map<string, number>();
  for (const json of [first, ...rest]) {
    for (const [date, value] of parseBcraPoints(json, query.allowsNonPositive)) byDate.set(date, value);
  }
  return [...byDate].sort(([a], [b]) => a.localeCompare(b));
}
