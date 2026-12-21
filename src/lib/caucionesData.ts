import { addArgBusinessDays, subArgBusinessDays } from "@/lib/calendarAR";
import type { CaucionRates } from "@/types/turbonos";

/**
 * Curva de cauciones colocadoras en pesos (ArgentinaDatos, tomada de IOL), compartida por
 * /api/market-extra y /api/cron/snapshot.
 *
 * Después del cierre la fuente ya muestra la rueda siguiente (`fechaOperacion` = próximo
 * día hábil), y puede quedar congelada varios días: por eso siempre se controla la fecha.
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
    });
  }
  return out;
}

/** La de 1 día vence el próximo hábil: un viernes son 3 corridos y antes de un feriado, más. */
function isOvernight(row: CaucionRow): boolean {
  return row.maturityDate === addArgBusinessDays(row.operationDate, 1);
}

/** Entre plazos parecidos, el de mayor monto: los que no tienen plata dan tasas erráticas. */
function deepest(rows: CaucionRow[]): number | null {
  return rows.reduce<CaucionRow | null>((best, r) => (best && best.amount >= r.amount ? best : r), null)?.tna ?? null;
}

/** Tasas vigentes para `todayISO`: solo de la rueda anterior, la de hoy o la siguiente. */
export function parseCaucionRates(data: unknown, todayISO: string): ObservedCaucionRates {
  const from = subArgBusinessDays(todayISO, 1);
  const to = addArgBusinessDays(todayISO, 1);
  const rows = parseRows(data).filter((r) => r.operationDate >= from && r.operationDate <= to);
  const term = rows.filter((r) => !isOvernight(r));
  return {
    d1: deepest(rows.filter(isOvernight)),
    d7: deepest(term.filter((r) => r.days >= 5 && r.days <= 10)),
    d30: deepest(term.filter((r) => r.days >= 25 && r.days <= 35)),
  };
}

/** Tasas para mostrar: completa plazos faltantes con vecinos y, sin datos, estima desde TAMAR. */
export function buildCaucionRates(data: unknown, fallbackTna: number, todayISO: string): CaucionRates {
  const { d1, d7, d30 } = parseCaucionRates(data, todayISO);
  if (d1 !== null || d7 !== null || d30 !== null) {
    return {
      d1Tna: d1 ?? d7,
      d7Tna: d7 ?? d1,
      d30Tna: d30 ?? d7 ?? d1,
      source: "argentinadatos",
    };
  }

  // Fallback conservador estimado desde TAMAR - 3,0 / 2,4 / 1,8 pp
  return {
    d1Tna: Number(Math.max(12, fallbackTna - 3.0).toFixed(2)),
    d7Tna: Number(Math.max(12, fallbackTna - 2.4).toFixed(2)),
    d30Tna: Number(Math.max(12, fallbackTna - 1.8).toFixed(2)),
    source: "estimated",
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
 * TNA de la caución a 1 día para guardar en el histórico de `dateISO`: solo si la fuente
 * la actualizó ese mismo día, sin estimaciones ni plazos vecinos. Nunca lanza: ante
 * cualquier falla devuelve null.
 */
export async function fetchCaucion1dTna(dateISO: string, timeoutMs = 5000): Promise<number | null> {
  try {
    const rows = parseRows(await fetchCaucionRows({ cache: "no-store" }, timeoutMs));
    const next = addArgBusinessDays(dateISO, 1);
    return deepest(
      rows.filter(
        (r) =>
          isOvernight(r) &&
          r.updatedDate === dateISO &&
          (r.operationDate === dateISO || r.operationDate === next)
      )
    );
  } catch {
    return null;
  }
}
