import { isArgBusinessDay } from "@/lib/calendarAR";
import type { RofexApiResponse, RofexFutureQuote } from "@/types/turbonos";

/**
 * Cierres diarios de Matba Rofex (API pública, sin credenciales). Trae una fila por
 * contrato y por rueda, con ajuste y cierre, sin puntas de compra ni de venta.
 */
export const MATBAROFEX_CLOSING_URL =
  "https://apicem.matbarofex.com.ar/api/v1/closing-prices";

/** Es un dato diario: 15 min alcanza para tomar el cierre nuevo sin consultar de más. */
export const ROFEX_REVALIDATE_SEC = 900;
export const ROFEX_POLL_INTERVAL_MS = ROFEX_REVALIDATE_SEC * 1000;

/** Cubre fines de semana largos (Navidad, Carnaval, Semana Santa). */
const LOOKBACK_DAYS = 10;
/** Futuros y opciones de toda la ventana entran en una página (147 filas en 7 ruedas de dic 2026). */
const PAGE_SIZE = 500;

const MONTH_CODES = [
  "ENE", "FEB", "MAR", "ABR", "MAY", "JUN",
  "JUL", "AGO", "SEP", "OCT", "NOV", "DIC",
];

export interface MatbaRofexCurve {
  /** Rueda a la que corresponden todos los ajustes (YYYY-MM-DD). */
  date: string;
  futures: RofexFutureQuote[];
}

/** Sin filtros la API devuelve la primera página del histórico, que es de enero de 2020. */
export function buildClosingPricesUrl(todayISO: string): string {
  const from = new Date(`${todayISO}T00:00:00Z`);
  from.setUTCDate(from.getUTCDate() - LOOKBACK_DAYS);
  const params = new URLSearchParams({
    product: "DLR",
    from: from.toISOString().slice(0, 10),
    to: todayISO,
    page: "1",
    pageSize: String(PAGE_SIZE),
  });
  return `${MATBAROFEX_CLOSING_URL}?${params}`;
}

function lastBusinessDayOfMonthAR(year: number, month: number): string {
  const prefix = `${year}-${String(month).padStart(2, "0")}`;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  for (let d = lastDay; d >= 1; d--) {
    const iso = `${prefix}-${String(d).padStart(2, "0")}`;
    if (isArgBusinessDay(iso)) return iso;
  }
  return `${prefix}-${lastDay}`;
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
    maturityDate: lastBusinessDayOfMonthAR(Number(m[2]), month),
  };
}

function posOrNull(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 10000) / 10000 : null;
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
  if (!json || typeof json !== "object") return null;
  const { data, totalEntries } = json as { data?: unknown; totalEntries?: unknown };
  if (!Array.isArray(data)) return null;
  if (typeof totalEntries === "number" && totalEntries > data.length) return null;

  let date = "";
  let futures: RofexFutureQuote[] = [];
  for (const row of data as Array<Record<string, unknown> | null>) {
    const contract = parseDlrSymbol(row?.symbol);
    const settlement = posOrNull(row?.settlement);
    const rowDate = String(row?.dateTime ?? "").slice(0, 10);
    if (!contract || settlement === null) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(rowDate) || rowDate > todayISO || rowDate < date) continue;
    if (rowDate > date) {
      date = rowDate;
      futures = [];
    }
    // Un contrato vencido sigue en la última rueda hasta que se publica la siguiente.
    if (contract.maturityDate < todayISO) continue;
    futures.push({
      ...contract,
      bid: null,
      ask: null,
      // Sin operaciones en el día, la API informa close = 0.
      last: posOrNull(row?.close) ?? settlement,
      settlement,
    });
  }

  if (futures.length === 0) return null;
  futures.sort((a, b) => a.maturityDate.localeCompare(b.maturityDate));
  return { date, futures };
}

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
