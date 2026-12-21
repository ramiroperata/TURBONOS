import type { BondValuation, ModelTransparency } from "@/types/turbonos";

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
/** Banda de exit yields de la sensibilidad: 16% (piso) · base · 10% (techo). */
export const EXIT_YIELD_BAND_HIGH_PCT = 16;
export const EXIT_YIELD_BAND_LOW_PCT = 10;
/** Exit yield de referencia del panel (el KPI "Usar canje" y la base de la banda). */
export const HEADLINE_EXIT_YIELD_PCT = 12;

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
  /** Resultado vs precio actual (%) en exit 16% · base · 10%. */
  outcomeBandPct: { low: number; base: number; high: number };
}

export interface DistressedTable {
  recoveryPer100Claim: number[];
  rows: DistressedRow[];
  /** Exit yield base de la banda: la misma que usa el KPI del panel. */
  baseExitYieldPct: number;
  /** Índice de la exit yield base en la lista de la tabla (null si la base viene de afuera y no está en la lista). */
  baseExitIndex: number | null;
  /** Supuestos del canje y banda de recupero por exit yield. */
  transparency: ModelTransparency;
}

/**
 * Para cada soberano: cuánto se recupera si hoy hubiera un canje con esos términos.
 * Los bonos con menor precio por cada 100 de reclamo absorben mejor un escenario extremo.
 * No incluye cupones ni amortizaciones cobrados antes del evento.
 */
export function computeDistressedTable(
  valuations: BondValuation[],
  terms: RestructuringTerms,
  exitYields: number[],
  baseExitYieldPct?: number
): DistressedTable {
  const recoveryPer100Claim = exitYields.map((y) => recoveryValue(terms, y));
  const baseExit = resolveBaseExitYield(exitYields, baseExitYieldPct);
  const baseIdx = exitYields.findIndex((y) => Math.abs(y - baseExit) < 0.01);
  const bandClaim = {
    low: recoveryValue(terms, Math.max(EXIT_YIELD_BAND_HIGH_PCT, baseExit)),
    base: recoveryValue(terms, baseExit),
    high: recoveryValue(terms, Math.min(EXIT_YIELD_BAND_LOW_PCT, baseExit)),
  };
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
      outcomeBandPct: {
        low: ((bandClaim.low * claimPer100) / 100 / v.marketPrice - 1) * 100,
        base: ((bandClaim.base * claimPer100) / 100 / v.marketPrice - 1) * 100,
        high: ((bandClaim.high * claimPer100) / 100 / v.marketPrice - 1) * 100,
      },
    });
  }
  rows.sort((a, b) => a.pricePerClaim - b.pricePerClaim);
  return {
    recoveryPer100Claim,
    rows,
    baseExitYieldPct: baseExit,
    baseExitIndex: baseIdx >= 0 ? baseIdx : null,
    transparency: distressedTransparency(terms, baseExit, bandClaim, rows[0]),
  };
}

/**
 * Exit yield base: la indicada; si no, la de referencia del panel (12%) cuando está en la
 * lista; si no, la primera válida de la lista. Es la misma regla que usa el KPI
 * "Usar canje", así la banda nunca contradice lo que se ve arriba.
 */
export function resolveBaseExitYield(exitYields: number[], base?: number): number {
  if (base !== undefined && Number.isFinite(base) && base > 0) return base;
  const finite = exitYields.filter((y) => Number.isFinite(y) && y > 0);
  if (finite.length === 0) return HEADLINE_EXIT_YIELD_PCT;
  const headline = finite.find((y) => Math.abs(y - HEADLINE_EXIT_YIELD_PCT) < 0.01);
  return headline ?? finite[0];
}

const pct = (v: number) => v.toLocaleString("es-AR", { maximumFractionDigits: 1 });

function distressedTransparency(
  terms: RestructuringTerms,
  baseExit: number,
  band: { low: number; base: number; high: number },
  cheapest: DistressedRow | undefined
): ModelTransparency {
  const lowY = Math.max(EXIT_YIELD_BAND_HIGH_PCT, baseExit);
  const highY = Math.min(EXIT_YIELD_BAND_LOW_PCT, baseExit);
  const bands: ModelTransparency["bands"] = [
    {
      metricLabel: "Recupero por 100 de reclamo",
      low: band.low,
      base: band.base,
      high: band.high,
      lowLabel: `Exit ${pct(lowY)}%`,
      baseLabel: `Exit ${pct(baseExit)}%`,
      highLabel: `Exit ${pct(highY)}%`,
      unit: "usd",
    },
  ];
  if (cheapest) {
    bands.push({
      metricLabel: `${cheapest.ticker} vs precio actual`,
      low: cheapest.outcomeBandPct.low,
      base: cheapest.outcomeBandPct.base,
      high: cheapest.outcomeBandPct.high,
      lowLabel: `Exit ${pct(lowY)}%`,
      baseLabel: `Exit ${pct(baseExit)}%`,
      highLabel: `Exit ${pct(highY)}%`,
      unit: "pct",
    });
  }
  return {
    modelLabel: "Recupero en un canje hipotético",
    assumptions: [
      `Quita ${pct(terms.haircutPct)}%`,
      `Cupón nuevo ${pct(terms.couponPct)}%`,
      `Gracia ${pct(terms.graceYears)} años`,
      `Amortiza en ${pct(terms.amortYears)} años`,
      `Exit yield ${pct(highY)}%–${pct(lowY)}%`,
    ],
    bands,
    warnings: [
      "Escenario hipotético: no incluye cupones cobrados antes del evento ni el tiempo hasta el canje.",
    ],
  };
}
