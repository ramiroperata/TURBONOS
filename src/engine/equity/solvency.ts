import { daysBetween } from "@/engine/calendar/dates";
import type { EquityModel } from "@/types/equityData";
import { fundamentalYearBefore, netDebtToEbitda, type AccountPoint, type CompanyAccounts, type ShareCount } from "./fundamentals";

/** Si la empresa puede pagar lo que debe, y si el accionista tiene hoy una parte más grande o más chica que antes. */
export interface Solvency {
  closeISO: string;
  /** Resultado operativo de 12 meses sobre costos financieros, en veces. Negativa si la operación perdió. */
  ebitToFinanceCosts: number | null;
  ebitdaToFinanceCosts: number | null;
  netDebtToEbitda: number | null;
  /** Deuda que vence en 12 meses sobre la total, en %. */
  shortDebtPct: number | null;
  /** Activo corriente menos pasivo corriente, en millones de la base de la empresa. */
  workingCapital: number | null;
  /** Activo corriente sobre pasivo corriente, en veces. */
  currentRatio: number | null;
}

/** Hasta acá, sobre el activo, no hay deuda que mirar: Ternium debe centavos. */
const NO_DEBT = 0.0001;

/** Sin costos financieros positivos no hay nada que cubrir: null. */
const over = (value: number | null | undefined, by: number | null | undefined) => (value == null || by == null || by <= 0 ? null : value / by);

/** Activo corriente sobre pasivo corriente. */
export const currentRatioOf = (point: AccountPoint | null): number | null => over(point?.detail?.currentAssets, point?.detail?.currentLiabilities);

export function solvencyAt(point: AccountPoint): Solvency {
  const { detail } = point;
  const { debtShort = null, debtLong = null, currentAssets = null, currentLiabilities = null, financeCosts = null } = detail ?? {};
  const debt = debtShort === null || debtLong === null ? null : debtShort + debtLong;
  return {
    closeISO: point.closeISO,
    ebitToFinanceCosts: over(point.operatingResult, financeCosts),
    ebitdaToFinanceCosts: over(point.ebitda, financeCosts),
    netDebtToEbitda: netDebtToEbitda(point),
    shortDebtPct: debt === null || debt <= (point.assets ?? 0) * NO_DEBT ? null : (debtShort! / debt) * 100,
    workingCapital: currentAssets === null || currentLiabilities === null ? null : currentAssets - currentLiabilities,
    currentRatio: currentRatioOf(point),
  };
}

/**
 * null en un banco, donde los intereses son su costo de ventas y los depósitos su materia prima, y en una empresa de
 * mercado, que tiene en su balance la plata de los clientes.
 */
export const buildSolvency = ({ issuer, latest }: CompanyAccounts, model: EquityModel): Solvency | null =>
  issuer.isBank || model === "banco" || model === "mercado" || model === "aseguradora" || !latest ? null : solvencyAt(latest);

export interface SolvencyRow {
  key: Exclude<keyof Solvency, "closeISO">;
  label: string;
  unit: "veces" | "pct" | "importe";
  now: number | null;
  before: number | null;
  /** Por qué falta el dato de hoy. */
  missing: string | null;
}

const LABELS: ReadonlyArray<Pick<SolvencyRow, "key" | "label" | "unit">> = [
  { key: "ebitToFinanceCosts", label: "Resultado operativo / costos financieros", unit: "veces" },
  { key: "ebitdaToFinanceCosts", label: "EBITDA / costos financieros", unit: "veces" },
  { key: "netDebtToEbitda", label: "Deuda neta / EBITDA", unit: "veces" },
  { key: "shortDebtPct", label: "Deuda que vence en 12 meses", unit: "pct" },
  { key: "currentRatio", label: "Liquidez corriente", unit: "veces" },
  { key: "workingCapital", label: "Capital de trabajo", unit: "importe" },
];

function missingReason(key: SolvencyRow["key"], point: AccountPoint): string {
  const { detail, ebitda, debt } = point;
  if (key === "workingCapital" || key === "currentRatio") return "el balance no separa lo corriente";
  if (key === "shortDebtPct") return debt !== null && debt <= (point.assets ?? 0) * NO_DEBT ? "sin deuda" : "el balance no separa la deuda por plazo";
  if (key !== "netDebtToEbitda" && !((detail?.financeCosts ?? 0) > 0)) return "no informa los costos financieros aparte en los 12 meses";
  if (key === "ebitToFinanceCosts") return "no publica resultado operativo";
  if (key === "netDebtToEbitda" && point.netDebt === null) return "falta la deuda o la caja";
  return ebitda === null ? "sin EBITDA de 12 meses" : "EBITDA negativo";
}

/** Los mismos indicadores contra un año antes, con el motivo de lo que falta. Vacío donde no se aplican. */
export function solvencyRows(data: CompanyAccounts, model: EquityModel): SolvencyRow[] {
  const now = buildSolvency(data, model);
  if (!now) return [];
  const past = fundamentalYearBefore(data);
  const before = past && solvencyAt(past);
  return LABELS.map((spec) => ({ ...spec, now: now[spec.key], before: before?.[spec.key] ?? null, missing: now[spec.key] === null ? missingReason(spec.key, data.latest!) : null }));
}

export interface ShareTrend {
  /** Del más viejo al más nuevo, en acciones de hoy. */
  points: Array<{ closeISO: string; sharesM: number }>;
  /** Contra un año antes, en %. Positiva: hay más acciones y cada una es una parte más chica. */
  yearChangePct: number | null;
  direction: "recompra" | "emision" | "sin-cambios" | null;
}

/** Hasta acá es el redondeo con que se informa el capital. */
const FLAT_PCT = 0.1;
const CLOSE_TOLERANCE_DAYS = 10;

/** La cantidad de acciones cierre por cierre. Los importes tienen que venir en acciones de hoy: sin splits ni capitalizaciones. */
export function buildShareTrend(counts: readonly ShareCount[]): ShareTrend {
  const points = counts.flatMap(({ closeISO, sharesM }) => (sharesM !== null && sharesM > 0 ? [{ closeISO, sharesM }] : [])).sort((a, b) => a.closeISO.localeCompare(b.closeISO));
  const last = points.at(-1);
  const before = last && points.find((p) => Math.abs(daysBetween(p.closeISO, last.closeISO) - 365) <= CLOSE_TOLERANCE_DAYS);
  const yearChangePct = last && before ? (last.sharesM / before.sharesM - 1) * 100 : null;
  return {
    points,
    yearChangePct,
    direction: yearChangePct === null ? null : Math.abs(yearChangePct) < FLAT_PCT ? "sin-cambios" : yearChangePct < 0 ? "recompra" : "emision",
  };
}
