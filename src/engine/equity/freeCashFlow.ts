import type { EquityModel } from "@/types/equityData";
import { fundamentalYearBefore, type AccountPoint, type CompanyAccounts } from "./fundamentals";

/**
 * Cuánta caja deja el negocio después de invertir, y cuánto rinde el capital que usa.
 *
 * - Flujo libre = flujo operativo − inversión en bienes de uso e intangibles − intereses pagados que van en financiación.
 *   Con normas de EE.UU. los intereses ya están restados en el flujo operativo; con las internacionales, cada empresa
 *   elige: sin ese ajuste, dos empresas iguales darían flujos distintos.
 * - ROIC = resultado operativo menos impuestos, sobre el patrimonio más la deuda neta.
 */

type CashLines = Readonly<Record<"operatingCashFlow" | "capex" | "interestInFinancing", number | null | undefined>>;

/** null si falta cualquiera de los tres: nunca se supone cero. */
export const freeCashFlowOf = ({ operatingCashFlow, capex, interestInFinancing }: CashLines): number | null =>
  operatingCashFlow == null || capex == null || interestInFinancing == null ? null : operatingCashFlow - capex - interestInFinancing;

export const FREE_CASH_FLOW_GAPS = {
  "sin-operativo": "Falta el flujo operativo de los últimos 12 meses.",
  "sin-inversion": "Falta la inversión en bienes de uso e intangibles de los últimos 12 meses: la empresa no la publica aparte o no se pudo controlar contra su balance.",
  "sin-intereses": "El balance no separa los intereses que paga: van junto con los préstamos y el flujo operativo no los resta.",
} as const;
export type FreeCashFlowGap = keyof typeof FREE_CASH_FLOW_GAPS;

const gapOf = ({ operatingCashFlow, capex, interestInFinancing }: CashLines): FreeCashFlowGap | null =>
  operatingCashFlow == null ? "sin-operativo" : capex == null ? "sin-inversion" : interestInFinancing == null ? "sin-intereses" : null;

/** Importes de 12 meses, en millones de la base de la empresa. */
export interface FreeCashFlow {
  closeISO: string;
  operatingCashFlow: number | null;
  /** Positiva: es lo que gastó. */
  capex: number | null;
  /** Positivos. Cero si el flujo operativo ya los resta. */
  interestInFinancing: number | null;
  value: number | null;
  gap: FreeCashFlowGap | null;
  /** Pagos con acciones: no salen de la caja, así que el flujo libre no los resta. */
  stockCompensation: number | null;
  /** Inversión sobre ventas, en %. */
  capexToSalesPct: number | null;
  /** Flujo libre sobre ventas, en %. */
  marginPct: number | null;
}

const pctOf = (value: number | null, by: number | null) => (value === null || by === null || by <= 0 ? null : (value / by) * 100);

const cashLinesOf = ({ operatingCashFlow, detail }: AccountPoint): CashLines => ({ operatingCashFlow, capex: detail?.capex, interestInFinancing: detail?.interestInFinancing });

export function freeCashFlowAt(point: AccountPoint): FreeCashFlow {
  const lines = cashLinesOf(point);
  const value = freeCashFlowOf(lines);
  const capex = lines.capex ?? null;
  return {
    closeISO: point.closeISO,
    operatingCashFlow: point.operatingCashFlow,
    capex,
    interestInFinancing: lines.interestInFinancing ?? null,
    value,
    gap: gapOf(lines),
    stockCompensation: point.detail?.stockCompensation ?? null,
    capexToSalesPct: pctOf(capex, point.revenue),
    marginPct: pctOf(value, point.revenue),
  };
}

/**
 * En un banco y en una aseguradora la caja es la plata de los clientes, y en una empresa de mercado también: el flujo
 * operativo no dice lo que gana el accionista.
 */
export const hasFreeCashFlow = (model: EquityModel): boolean => model === "no_financiera" || model === "inmobiliaria";

export interface FreeCashFlowReport {
  now: FreeCashFlow;
  yearBefore: FreeCashFlow | null;
  /** Todos los cierres con flujo libre de 12 meses en la moneda de hoy, del más viejo al más nuevo. */
  history: Array<{ closeISO: string; value: number }>;
}

/** null donde la cuenta no corresponde, por el tipo de empresa o por lo que dice `noFreeCashFlow`. */
export function buildFreeCashFlow(data: CompanyAccounts, model: EquityModel): FreeCashFlowReport | null {
  const { latest, points, issuer } = data;
  if (!latest || !hasFreeCashFlow(model) || issuer.noFreeCashFlow) return null;
  const before = fundamentalYearBefore(data);
  return {
    now: freeCashFlowAt(latest),
    yearBefore: before && freeCashFlowAt(before),
    history: points.flatMap((p) => {
      const value = p.base === latest.base ? freeCashFlowOf(cashLinesOf(p)) : null;
      return value === null ? [] : [{ closeISO: p.closeISO, value }];
    }),
  };
}

// ---------------------------------------------------------------------------
// Rendimiento del capital invertido
// ---------------------------------------------------------------------------

export const ROIC_GAPS = {
  "sin-operativo": "La empresa no publica un resultado operativo de 12 meses.",
  "cambio-de-moneda": "Cambió de moneda funcional: no hay un cierre de un año antes en la misma moneda para promediar el capital.",
  "sin-capital": "Falta la deuda, la caja o el patrimonio de este cierre o del de un año antes.",
  "capital-negativo": "Tiene más caja que patrimonio y deuda juntos, o patrimonio negativo: el capital invertido no es positivo.",
  "sin-impuesto": "El impuesto de los últimos 12 meses no sirve para calcular una tasa: perdió plata, tuvo impuesto a favor o pagó más de la mitad de lo que ganó. Queda el rendimiento antes de impuestos.",
} as const;
export type RoicGap = keyof typeof ROIC_GAPS;

export interface Roic {
  closeISO: string;
  /** Resultado operativo menos el impuesto a la tasa efectiva, sobre el capital invertido promedio, en %. */
  roicPct: number | null;
  preTaxPct: number | null;
  /** Impuesto sobre resultado antes de impuestos, en %. */
  taxRatePct: number | null;
  operatingResult: number | null;
  /** Patrimonio más deuda menos caja y participaciones en otras empresas; promedio entre este cierre y el de un año antes. */
  investedCapital: number | null;
  gap: RoicGap | null;
}

/** Fuera de ese rango, el impuesto del año trae ajustes de otros años o de la inflación. */
const MAX_TAX_RATE = 0.5;

function taxRateOf({ detail }: AccountPoint): number | null {
  const { pretaxResult = null, incomeTax = null } = detail ?? {};
  if (pretaxResult === null || incomeTax === null || pretaxResult <= 0) return null;
  const rate = incomeTax / pretaxResult;
  return rate >= 0 && rate <= MAX_TAX_RATE ? rate : null;
}

const investedCapitalOf = ({ equity, netDebt, associates }: AccountPoint): number | null => (equity === null || netDebt === null ? null : equity + netDebt - (associates ?? 0));

function roicAt(point: AccountPoint, before: AccountPoint | null, hasOtherBase: boolean): Roic {
  // Las participaciones se leen solo del último balance: restarlas de un lado y no del otro cambiaría el promedio.
  const sameLines = before && (point.associates == null) !== (before.associates == null) ? { ...before, associates: point.associates } : before;
  const [now, then] = [investedCapitalOf(point), sameLines && investedCapitalOf(sameLines)];
  const investedCapital = now === null || then === null ? null : (now + then) / 2;
  const { operatingResult } = point;
  const preTaxPct = operatingResult === null || investedCapital === null || investedCapital <= 0 ? null : (operatingResult / investedCapital) * 100;
  const rate = taxRateOf(point);
  const gap: RoicGap | null =
    operatingResult === null ? "sin-operativo" : investedCapital === null ? (before === null && hasOtherBase ? "cambio-de-moneda" : "sin-capital") : investedCapital <= 0 ? "capital-negativo" : rate === null ? "sin-impuesto" : null;
  return {
    closeISO: point.closeISO,
    roicPct: preTaxPct === null || rate === null ? null : preTaxPct * (1 - rate),
    preTaxPct,
    taxRatePct: rate === null ? null : rate * 100,
    operatingResult,
    investedCapital,
    gap,
  };
}

/** null en las financieras: ahí la deuda es la materia prima y no capital invertido. */
export function buildRoic(data: CompanyAccounts, model: EquityModel): { now: Roic; yearBefore: Roic | null } | null {
  const { latest, points } = data;
  if (!latest || !hasFreeCashFlow(model)) return null;
  const before = fundamentalYearBefore(data);
  const twoBefore = before && fundamentalYearBefore({ ...data, latest: before });
  const hasOtherBase = points.some((p) => p.base !== latest.base);
  return { now: roicAt(latest, before, hasOtherBase), yearBefore: before && twoBefore ? roicAt(before, twoBefore, hasOtherBase) : null };
}
