import { addDaysISO } from "@/engine/curveEngine";
import { BCRA_SERIES, buildBcraSeriesUrl, parseBcraSeries } from "@/lib/bcraSeries";
import { isA3TradingDay } from "@/lib/futures/a3Calendar";
import type { ContractHistory } from "@/lib/futures/futuresHistory";
import { buildClosingRangeUrl, parseClosingRows, type ClosingRow } from "@/lib/matbaRofex";

/** Baja los cierres de A3 y los controla antes de guardarlos. Lo usan el cron diario y `futures:backfill`. */

/** Primera rueda que publica la API. */
export const FIRST_SESSION = "2020-01-02";
/** Un año trae menos de 5.000 filas, contando las opciones. */
const YEAR_PAGE_SIZE = 10_000;
/** Se le piden hasta 1.000 datos por consulta al BCRA: así nunca viene cortado. */
const BCRA_CHUNK_DAYS = 1000;
/** Desde acá el calendario de la app tiene los feriados completos. */
const CALENDAR_FROM = "2022-01-01";
/** A3 publica el ajuste con hasta cuatro decimales; desde 2024, con dos. */
const EXPIRY_TOLERANCE = 0.011;

const HEADERS = { Accept: "application/json", "User-Agent": "TURBONOS/1.0 (+https://turbonos.vercel.app)" };

const earlier = (a: string, b: string) => (a < b ? a : b);

async function fetchJson(url: string, source: string, timeoutMs: number): Promise<unknown> {
  const res = await fetch(url, { headers: HEADERS, cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`${source} respondió HTTP ${res.status}`);
  return res.json();
}

/** Los cierres entre dos fechas, en una consulta por año. Lanza si alguna falla o viene cortada. */
export async function fetchClosings(fromISO: string, toISO: string): Promise<ClosingRow[]> {
  const rows: ClosingRow[] = [];
  for (let from = fromISO; from <= toISO; from = `${Number(from.slice(0, 4)) + 1}-01-01`) {
    const to = earlier(`${from.slice(0, 4)}-12-31`, toISO);
    const page = parseClosingRows(await fetchJson(buildClosingRangeUrl(from, to, YEAR_PAGE_SIZE), "A3", 20_000));
    if (!page) throw new Error(`A3 mandó una respuesta cortada o con otra forma, del ${from} al ${to}`);
    rows.push(...page);
  }
  return rows;
}

/** A3500 por fecha. */
export async function fetchOfficialDollar(fromISO: string, toISO: string): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (let from = fromISO; from <= toISO; from = addDaysISO(from, BCRA_CHUNK_DAYS)) {
    const to = earlier(addDaysISO(from, BCRA_CHUNK_DAYS - 1), toISO);
    for (const p of parseBcraSeries(await fetchJson(buildBcraSeriesUrl(BCRA_SERIES.A3500, from, to), "BCRA", 10_000))) out.set(p.date, p.value);
  }
  return out;
}

/**
 * Qué no cierra en los datos. Vacío si todo coincide: cada contrato vencido tiene que haberse liquidado al
 * A3500 de ese día, y las ruedas tienen que ser las del calendario de A3.
 */
export function findClosingProblems(input: {
  histories: readonly ContractHistory[];
  sessions: ReadonlySet<string>;
  spot: ReadonlyMap<string, number>;
  fromISO: string;
  toISO: string;
}): string[] {
  const { histories, sessions, spot, fromISO, toISO } = input;
  const problems: string[] = [];
  for (const { symbol, maturityDate, sessions: rows } of histories) {
    const [date, settlement, , , , openInterest] = rows[rows.length - 1];
    if (openInterest !== 0 || date !== maturityDate) continue;
    const official = spot.get(date);
    if (official && Math.abs(settlement - official) > EXPIRY_TOLERANCE) problems.push(`${symbol}: venció a ${settlement} y el A3500 fue ${official}`);
  }
  for (let day = fromISO > CALENDAR_FROM ? fromISO : CALENDAR_FROM; day <= toISO; day = addDaysISO(day, 1)) {
    if (isA3TradingDay(day) !== sessions.has(day)) problems.push(`${day}: ${sessions.has(day) ? "hay cierres y el calendario no la espera" : "falta la rueda"}`);
  }
  return problems;
}
