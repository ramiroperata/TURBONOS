import type { BondValuation } from "@/types/turbonos";

/**
 * Métricas de deuda distressed (Sturzenegger y Zettelmeyer; Cruces y Trebesch):
 * en un default con aceleración se negocia sobre el capital residual impago, y el recupero
 * es el valor presente de los bonos nuevos del canje descontados a la Exit Yield.
 * Todos los escenarios son hipotéticos.
 */

export interface RestructuringTerms {
  /** Quita de capital nominal (%): por cada 100 de reclamo se recibe 100 − quita de VN nuevo. */
  haircutPct: number;
  /** Cupón anual del bono nuevo (%), pago semestral. */
  couponPct: number;
  /** Años de gracia antes de empezar a amortizar. */
  graceYears: number;
  /** Años de amortización lineal (semestral) después de la gracia. */
  amortYears: number;
}

export const DEFAULT_RESTRUCTURING: RestructuringTerms = {
  haircutPct: 20,
  couponPct: 4,
  graceYears: 5,
  amortYears: 5,
};

export const DEFAULT_EXIT_YIELDS = [10, 12, 14, 16];

/** Flujos del bono nuevo por cada 100 de reclamo: { años, monto }. */
export function restructuredFlows(terms: RestructuringTerms): Array<{ years: number; amount: number }> {
  const faceNew = Math.max(0, 100 - terms.haircutPct);
  const periods = Math.max(1, Math.round((terms.graceYears + terms.amortYears) * 2));
  const amortStart = Math.round(terms.graceYears * 2) + 1;
  const amortPeriods = Math.max(1, periods - amortStart + 1);
  const amortPerPeriod = faceNew / amortPeriods;
  const flows: Array<{ years: number; amount: number }> = [];
  let outstanding = faceNew;
  for (let k = 1; k <= periods; k++) {
    const coupon = (outstanding * terms.couponPct) / 100 / 2;
    const amort = k >= amortStart ? Math.min(outstanding, amortPerPeriod) : 0;
    flows.push({ years: k / 2, amount: coupon + amort });
    outstanding -= amort;
  }
  return flows;
}

/** Valor de recupero por cada 100 de reclamo, descontando a la exit yield (TIR semestral, convención de canjes). */
export function recoveryValue(terms: RestructuringTerms, exitYieldPct: number): number {
  const y = exitYieldPct / 100 / 2;
  return restructuredFlows(terms).reduce((pv, f) => pv + f.amount / Math.pow(1 + y, f.years * 2), 0);
}

export interface DistressedRow {
  ticker: string;
  quoteTicker: string;
  price: number;
  /** Capital residual reclamable por cada 100 VN originales. */
  claimPer100: number;
  /** Precio pagado por cada 100 de reclamo (precio / residual). */
  pricePerClaim: number;
  /** Recupero por cada 100 VN originales, por exit yield. */
  recoveryPer100: number[];
  /** Resultado vs precio actual (%), por exit yield. */
  outcomePct: number[];
}

/**
 * Para cada soberano: cuánto se recupera si hoy hubiera un canje con esos términos.
 * Los bonos con menor precio por cada 100 de reclamo absorben mejor un escenario extremo.
 * No incluye cupones ni amortizaciones cobrados antes del evento.
 */
export function computeDistressedTable(
  valuations: BondValuation[],
  terms: RestructuringTerms,
  exitYields: number[]
): { recoveryPer100Claim: number[]; rows: DistressedRow[] } {
  const recoveryPer100Claim = exitYields.map((y) => recoveryValue(terms, y));
  const rows: DistressedRow[] = [];
  for (const v of valuations) {
    if (v.bond.type !== "HARD_DOLLAR" || v.isAnomalousQuote) continue;
    if (v.marketPrice === null || !(v.marketPrice > 0)) continue;
    const res = v.bond.residualPct;
    const futurePrincipalSum = v.projectedFlows
      .filter((f) => f.daysFromSettlement > 0)
      .reduce((a, f) => a + Math.max(0, f.nominalPrincipal), 0);
    const claimPer100 =
      futurePrincipalSum > 0
        ? futurePrincipalSum
        : res !== undefined && res > 0
          ? res <= 1
            ? res * 100
            : res
          : 0;
    if (!(claimPer100 > 0)) continue;
    const recoveryPer100 = recoveryPer100Claim.map((rv) => (rv * claimPer100) / 100);
    rows.push({
      ticker: v.bond.ticker,
      quoteTicker: v.quoteTicker,
      price: v.marketPrice,
      claimPer100,
      pricePerClaim: (v.marketPrice / claimPer100) * 100,
      recoveryPer100,
      outcomePct: recoveryPer100.map((r) => (r / v.marketPrice! - 1) * 100),
    });
  }
  rows.sort((a, b) => a.pricePerClaim - b.pricePerClaim);
  return { recoveryPer100Claim, rows };
}
