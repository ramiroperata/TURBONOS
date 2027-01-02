import { addArgBusinessDays, getLatestSessionISO, isTradingOnlyDay, subArgBusinessDays } from "@/lib/calendarAR";
import { fetchIol, isIolLive } from "@/lib/iolClient";
import type { CaucionRates } from "@/types/turbonos";

/**
 * Curva de cauciones colocadoras en pesos, compartida por /api/market-extra, /api/cron/caucion y
 * /api/cron/snapshot. Con la rueda abierta sale del libro de IOL; si no, de ArgentinaDatos,
 * que la toma de IOL.
 *
 * ArgentinaDatos: después del cierre la fuente ya muestra la rueda siguiente (`fechaOperacion` = próximo
 * día hábil), y puede quedar congelada varios días: por eso siempre se controla la fecha. Desde la
 * medianoche y hasta que abre, lo que trae son puntas para una rueda que todavía no operó.
 */
export const CAUCIONES_ARS_URL = "https://api.argentinadatos.com/v1/finanzas/cauciones/ars";

/** TNA máxima creíble (%); más que esto es un dato roto. */
const MAX_TNA_PCT = 250;

interface CaucionRow {
  days: number;
  tna: number;
  /** Monto en la punta: distingue una tasa con plata detrás de una suelta. */
  amount: number;
  operationDate: string;
  maturityDate: string;
  /** Fecha de Buenos Aires en que la fuente actualizó el dato. */
  updatedDate: string | null;
  /** true si ese día la rueda todavía no había abierto: la punta no es de ninguna rueda. */
  beforeOpen: boolean;
}

/** Tasas por plazo tal como las informa la fuente (null = plazo sin dato). */
export interface ObservedCaucionRates {
  d1: number | null;
  d7: number | null;
  d30: number | null;
}

function posOrNull(v: unknown): number | null {
  if (typeof v !== "number" && typeof v !== "string") return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function isoDateOrNull(v: unknown): string | null {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null;
}

/** Fecha de Buenos Aires (UTC−3, sin horario de verano) de un timestamp ISO. */
function buenosAiresDate(v: unknown): string | null {
  const t = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? new Date(t - 3 * 3_600_000).toISOString().slice(0, 10) : null;
}

/** Actualizado un día sin cauciones, o antes de que abra. */
const isBeforeOpen = (v: unknown): boolean => {
  const date = buenosAiresDate(v);
  return date !== null && (isTradingOnlyDay(date) || getLatestSessionISO(new Date(v as string)) !== date);
};

function parseRows(data: unknown): CaucionRow[] {
  if (!Array.isArray(data)) return [];
  const out: CaucionRow[] = [];
  for (const r of data as Array<Record<string, unknown> | null>) {
    const days = posOrNull(r?.plazo);
    const tna = posOrNull(r?.tasaActual);
    const operationDate = isoDateOrNull(r?.fechaOperacion);
    const maturityDate = isoDateOrNull(r?.fechaVencimiento);
    if (days === null || tna === null || tna > MAX_TNA_PCT || !operationDate || !maturityDate) continue;
    out.push({
      days,
      tna,
      amount: posOrNull(r?.montoContado) ?? 0,
      operationDate,
      maturityDate,
      updatedDate: buenosAiresDate(r?.fechaActualizacion),
      beforeOpen: isBeforeOpen(r?.fechaActualizacion),
    });
  }
  return out;
}

/** La de 1 día vence el próximo hábil: un viernes son 3 corridos y antes de un feriado, más. */
function isOvernight(row: CaucionRow): boolean {
  return row.maturityDate === addArgBusinessDays(row.operationDate, 1);
}

/** Entre plazos parecidos, el de mayor monto: los que no tienen plata dan tasas erráticas. */
function deepest(rows: CaucionRow[]): CaucionRow | null {
  return rows.reduce<CaucionRow | null>((best, r) => (best && best.amount >= r.amount ? best : r), null);
}

/** Plazos que cuentan como "7 días" y "30 días". */
const TERM_RANGE = { d7: [5, 10], d30: [25, 35] } as const;

/** La fila que representa a cada plazo. */
function pickTerms(rows: CaucionRow[]): Record<keyof ObservedCaucionRates, CaucionRow | null> {
  const term = rows.filter((r) => !isOvernight(r));
  const inRange = ([min, max]: readonly [number, number]) =>
    deepest(term.filter((r) => r.days >= min && r.days <= max));
  return {
    d1: deepest(rows.filter(isOvernight)),
    d7: inRange(TERM_RANGE.d7),
    d30: inRange(TERM_RANGE.d30),
  };
}

function ratesFromRows(rows: CaucionRow[]): ObservedCaucionRates {
  const { d1, d7, d30 } = pickTerms(rows);
  return { d1: d1?.tna ?? null, d7: d7?.tna ?? null, d30: d30?.tna ?? null };
}

/** Filas vigentes para `todayISO`: solo de la rueda anterior, la de hoy o la siguiente. */
function currentRows(data: unknown, todayISO: string): CaucionRow[] {
  const from = subArgBusinessDays(todayISO, 1);
  const to = addArgBusinessDays(todayISO, 1);
  return parseRows(data).filter((r) => r.operationDate >= from && r.operationDate <= to);
}

/** Tasas vigentes para `todayISO`. */
export function parseCaucionRates(data: unknown, todayISO: string): ObservedCaucionRates {
  return ratesFromRows(currentRows(data, todayISO));
}

/** El plazo más corto que publica ArgentinaDatos, con su rueda. null si son puntas previas a la apertura. */
function shortestPublished(data: unknown, todayISO: string): CaucionRates["shortest"] {
  const terms = pickTerms(currentRows(data, todayISO).filter((r) => !r.beforeOpen));
  const found = ([[1, terms.d1], [7, terms.d7], [30, terms.d30]] as const).find(([, row]) => row !== null);
  return found?.[1] ? { days: found[0], tna: found[1].tna, date: found[1].updatedDate } : null;
}

const IOL_TERMS_TTL_MS = 10 * 60_000;
const IOL_BOOK_TTL_MS = 60_000;
/** Plazos que se consultan por tramo: cada uno es un pedido a IOL. */
const IOL_TERMS_PER_RANGE = 2;
/** Con las puntas más separadas que esto (pp), no hay una tasa de mercado. */
const IOL_MAX_BOOK_GAP_PP = 5;

interface IolCaucionTerm {
  id: number;
  days: number;
  maturityDate: string;
}

function parseIolTerms(data: unknown, todayISO: string): IolCaucionTerm[] {
  if (!Array.isArray(data)) return [];
  const out: IolCaucionTerm[] = [];
  for (const r of data as Array<Record<string, unknown> | null>) {
    const id = posOrNull(r?.term_id);
    const days = posOrNull(r?.term_days);
    if (id === null || days === null) continue;
    const maturityDate =
      isoDateOrNull(r?.due_date) ??
      new Date(Date.parse(`${todayISO}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
    out.push({ id, days, maturityDate });
  }
  return out;
}

/**
 * Tasa colocadora del libro de IOL: la que consigue ya quien coloca, es decir, la más baja de
 * las dos mejores puntas (la otra es la que paga quien toma). null sin las dos puntas.
 */
export function parseIolCaucionBook(data: unknown): { tna: number; amount: number } | null {
  if (!Array.isArray(data) || data.length === 0) return null;
  type Side = { rate?: unknown; amount?: unknown } | null | undefined;
  type Level = { position?: unknown; bid?: Side; ask?: Side } | null;
  const best = (data as Level[]).reduce((a, b) =>
    (posOrNull(b?.position) ?? Infinity) < (posOrNull(a?.position) ?? Infinity) ? b : a
  );
  const sides = [best?.bid, best?.ask].map((s) => ({
    tna: posOrNull(s?.rate),
    amount: posOrNull(s?.amount),
  }));
  const valid = sides.filter(
    (s): s is { tna: number; amount: number } =>
      s.tna !== null && s.tna <= MAX_TNA_PCT && s.amount !== null
  );
  if (valid.length < 2 || Math.abs(valid[0].tna - valid[1].tna) > IOL_MAX_BOOK_GAP_PP) return null;
  return valid[0].tna <= valid[1].tna ? valid[0] : valid[1];
}

/** Tasas del libro de cauciones de IOL. Solo sirve con la rueda abierta (ver `isIolLive`). */
export async function fetchIolCaucionRates(todayISO: string): Promise<ObservedCaucionRates> {
  const terms = parseIolTerms(
    await fetchIol("/broker/market-data/repos/terms", { currency: "ARS" }, IOL_TERMS_TTL_MS),
    todayISO
  );
  const overnightDate = addArgBusinessDays(todayISO, 1);
  const nearest = (target: number, [min, max]: readonly [number, number]) =>
    terms
      .filter((t) => t.maturityDate !== overnightDate && t.days >= min && t.days <= max)
      .sort((a, b) => Math.abs(a.days - target) - Math.abs(b.days - target))
      .slice(0, IOL_TERMS_PER_RANGE);
  const used = [
    ...terms.filter((t) => t.maturityDate === overnightDate).slice(0, 1),
    ...nearest(7, TERM_RANGE.d7),
    ...nearest(30, TERM_RANGE.d30),
  ];
  const books = await Promise.allSettled(
    used.map((t) =>
      fetchIol(
        "/broker/market-data/repos/quotes",
        { term_id: String(t.id), currency: "ARS" },
        IOL_BOOK_TTL_MS
      )
    )
  );
  const rows = books.flatMap((res, i): CaucionRow[] => {
    const book = res.status === "fulfilled" ? parseIolCaucionBook(res.value) : null;
    if (!book) return [];
    const { days, maturityDate } = used[i];
    return [{ days, ...book, operationDate: todayISO, maturityDate, updatedDate: todayISO, beforeOpen: false }];
  });
  return ratesFromRows(rows);
}

/**
 * Tasas para mostrar: completa plazos faltantes con vecinos y, sin datos, estima desde TAMAR.
 * `iol` manda si trae la de 1 día; ArgentinaDatos completa los plazos que le falten.
 */
export function buildCaucionRates(
  data: unknown,
  fallbackTna: number,
  todayISO: string,
  iol: ObservedCaucionRates | null = null
): CaucionRates {
  const published = parseCaucionRates(data, todayISO);
  const useIol = iol !== null && iol.d1 !== null;
  const d1 = useIol ? iol.d1 : published.d1;
  const d7 = (useIol ? iol.d7 : null) ?? published.d7;
  const d30 = (useIol ? iol.d30 : null) ?? published.d30;
  if (d1 !== null || d7 !== null || d30 !== null) {
    return {
      d1Tna: d1 ?? d7,
      d7Tna: d7 ?? d1,
      d30Tna: d30 ?? d7 ?? d1,
      source: useIol ? "iol" : "argentinadatos",
      shortest: useIol && d1 !== null ? { days: 1, tna: d1, date: todayISO } : shortestPublished(data, todayISO),
    };
  }

  // Fallback conservador estimado desde TAMAR - 3,0 / 2,4 / 1,8 pp
  return {
    d1Tna: Number(Math.max(12, fallbackTna - 3.0).toFixed(2)),
    d7Tna: Number(Math.max(12, fallbackTna - 2.4).toFixed(2)),
    d30Tna: Number(Math.max(12, fallbackTna - 1.8).toFixed(2)),
    source: "estimated",
    shortest: null,
  };
}

export async function fetchCaucionRows(
  init: RequestInit & { next?: { revalidate?: number } },
  timeoutMs = 6000
): Promise<unknown> {
  const res = await fetch(CAUCIONES_ARS_URL, {
    headers: { Accept: "application/json", "User-Agent": "TURBONOS/1.0" },
    signal: AbortSignal.timeout(timeoutMs),
    ...init,
  });
  if (!res.ok) throw new Error(`${CAUCIONES_ARS_URL} HTTP ${res.status}`);
  return res.json();
}

/**
 * TNA de la caución a 1 día para guardar en el histórico de `dateISO`, sin estimaciones ni plazos
 * vecinos: el libro de IOL si la rueda está abierta y, si no, ArgentinaDatos. De ArgentinaDatos sirve
 * solo lo de la rueda de ese día: después del cierre ya trae puntas para la siguiente, que no son una
 * tasa a la que se haya operado y muchas veces no tienen plazo de 1 día. null los días sin cauciones y
 * ante cualquier falla: nunca lanza.
 */
export async function fetchCaucion1dTna(dateISO: string, timeoutMs = 5000): Promise<number | null> {
  if (isTradingOnlyDay(dateISO)) return null;
  if (isIolLive()) {
    try {
      const { d1 } = await fetchIolCaucionRates(dateISO);
      if (d1 !== null) return d1;
      console.warn("[cauciones] IOL respondió sin tasa a 1 día");
    } catch (err) {
      console.warn("[cauciones] IOL no disponible:", String(err));
    }
  }
  try {
    const rows = parseRows(await fetchCaucionRows({ cache: "no-store" }, timeoutMs));
    const row = deepest(rows.filter((r) => isOvernight(r) && r.updatedDate === dateISO && r.operationDate === dateISO));
    if (!row) console.warn(`[cauciones] ArgentinaDatos no trae la de 1 día del ${dateISO}`);
    return row?.tna ?? null;
  } catch (err) {
    console.warn("[cauciones] ArgentinaDatos no disponible:", String(err));
    return null;
  }
}
