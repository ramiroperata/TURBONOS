import { getLastArgBusinessDayOfMonth } from "@/lib/calendarAR";
import { summarizeSession } from "@/engine/futures/session";
import type { FuturesSession, RofexApiResponse, RofexFutureQuote } from "@/types/turbonos";

/**
 * Cierres diarios de Matba Rofex (API pública, sin credenciales). Trae una fila por
 * contrato y por rueda, con ajuste y cierre, sin puntas de compra ni de venta.
 */
export const MATBAROFEX_CLOSING_URL =
  "https://apicem.matbarofex.com.ar/api/v1/closing-prices";

/** Es un dato diario: 15 min alcanza para tomar el cierre nuevo sin consultar de más. */
export const ROFEX_REVALIDATE_SEC = 900;
export const ROFEX_POLL_INTERVAL_MS = ROFEX_REVALIDATE_SEC * 1000;

/** Las 20 ruedas con las que se mide el volumen normal, con feriados y fines de semana largos. */
const LOOKBACK_DAYS = 40;
/** Futuros y opciones de toda la ventana entran en una página (unas 21 filas por rueda en dic 2026). */
const PAGE_SIZE = 2000;

const MONTH_CODES = [
  "ENE", "FEB", "MAR", "ABR", "MAY", "JUN",
  "JUL", "AGO", "SEP", "OCT", "NOV", "DIC",
];

export interface MatbaRofexCurve {
  /** Rueda a la que corresponden todos los ajustes (YYYY-MM-DD). */
  date: string;
  futures: RofexFutureQuote[];
  session: FuturesSession | null;
}

/** Los cierres de DLR entre dos fechas, en una sola página. */
export const buildClosingRangeUrl = (fromISO: string, toISO: string, pageSize = PAGE_SIZE) =>
  `${MATBAROFEX_CLOSING_URL}?${new URLSearchParams({ product: "DLR", from: fromISO, to: toISO, page: "1", pageSize: String(pageSize) })}`;

/** Sin filtros la API devuelve la primera página del histórico, que es de enero de 2020. */
export function buildClosingPricesUrl(todayISO: string): string {
  const from = new Date(`${todayISO}T00:00:00Z`);
  from.setUTCDate(from.getUTCDate() - LOOKBACK_DAYS);
  return buildClosingRangeUrl(from.toISOString().slice(0, 10), todayISO);
}

/** "DLR012027" → DLR/ENE27. Opciones ("DLR122026 Call 1600") y pases devuelven null. */
export function parseDlrSymbol(
  raw: unknown
): { symbol: string; maturityDate: string } | null {
  if (typeof raw !== "string") return null;
  const m = raw.trim().match(/^DLR(\d{2})(\d{4})$/);
  if (!m) return null;
  const month = Number(m[1]);
  if (month < 1 || month > 12) return null;
  return {
    symbol: `DLR/${MONTH_CODES[month - 1]}${m[2].slice(2)}`,
    maturityDate: getLastArgBusinessDayOfMonth(Number(m[2]), month),
  };
}

function posOrNull(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 10000) / 10000 : null;
}

/** El cierre de un contrato en una rueda. */
export interface ClosingRow {
  date: string;
  symbol: string;
  maturityDate: string;
  settlement: number;
  /** null si ese día no hubo operaciones: la API informa 0. */
  close: number | null;
  high: number | null;
  low: number | null;
  /** Contratos operados. */
  volume: number | null;
  /** Contratos abiertos al cierre. Es 0 el día del vencimiento. */
  openInterest: number | null;
}

const countOrNull = (raw: unknown) => (typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : null);

/**
 * Los cierres de futuros de la respuesta, sin opciones ni filas sin ajuste. null si no es una respuesta
 * de la API o si vino cortada, porque no se sabe qué es lo que falta.
 */
export function parseClosingRows(json: unknown): ClosingRow[] | null {
  if (!json || typeof json !== "object") return null;
  const { data, totalEntries } = json as { data?: unknown; totalEntries?: unknown };
  if (!Array.isArray(data)) return null;
  if (typeof totalEntries === "number" && totalEntries > data.length) return null;
  return (data as Array<Record<string, unknown> | null>).flatMap((row) => {
    const contract = parseDlrSymbol(row?.symbol);
    const settlement = posOrNull(row?.settlement);
    const date = String(row?.dateTime ?? "").slice(0, 10);
    if (!row || !contract || settlement === null || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];
    return [
      {
        date,
        ...contract,
        settlement,
        close: posOrNull(row.close),
        high: posOrNull(row.high),
        low: posOrNull(row.low),
        volume: countOrNull(row.volume),
        openInterest: countOrNull(row.openInterest),
      },
    ];
  });
}

/**
 * Curva de la última rueda publicada. Nunca mezcla ruedas: un contrato sin ajuste en esa
 * fecha queda afuera. Devuelve null si no hay datos o si la respuesta vino cortada, porque
 * lo que falta podría ser justamente la última rueda.
 */
export function parseClosingPrices(
  json: unknown,
  todayISO: string
): MatbaRofexCurve | null {
  const rows = parseClosingRows(json)?.filter((r) => r.date <= todayISO);
  if (!rows?.length) return null;
  const date = rows.reduce((last, r) => (r.date > last ? r.date : last), "");
  const futures = rows
    // Un contrato vencido sigue en la última rueda hasta que se publica la siguiente.
    .filter((r) => r.date === date && r.maturityDate >= todayISO)
    // Sin operaciones en el día, vale el ajuste.
    .map(({ symbol, maturityDate, close, settlement }): RofexFutureQuote => ({ symbol, maturityDate, bid: null, ask: null, last: close ?? settlement, settlement }))
    .sort((a, b) => a.maturityDate.localeCompare(b.maturityDate));
  return futures.length === 0 ? null : { date, futures, session: summarizeSession(rows, date) };
}

/** El A3500 de la rueda de los futuros, o el último anterior. `rows`: del más nuevo al más viejo. */
export const spotOfSession = <T extends { date: string }>(rows: readonly T[], futuresDate: string): T | null =>
  rows.find((r) => r.date <= futuresDate) ?? null;

/** El A3500 contra el que se miden los futuros: el de su rueda, no el último publicado. */
export const futuresSpotOf = (data: RofexApiResponse) => data.futuresSpot ?? data.spotA3500;

/** Si la API falla después de haber cargado cierres reales, los conserva y solo actualiza el A3500. */
export function mergeRofexResponse(
  prev: RofexApiResponse,
  next: RofexApiResponse
): RofexApiResponse {
  if (!next?.futures?.length) return prev;
  if (prev.source === "matbarofex" && next.source !== "matbarofex") {
    return { ...prev, spotA3500: next.spotA3500 };
  }
  return next;
}
