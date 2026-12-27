import { cerGrowthFactor, cerOfficialPeriod, cerReferenceDate, lastKnownCerDate } from "@/engine/cerProjection";
import { repriceBondAtNativeYield } from "@/engine/curveSimulator";
import { a3500AnchorDate, ipcForMonth, projectA3500Fixing, tamarTnaToTea, valuateBond } from "@/engine/dcfEngine";
import { dualTimeValuePV } from "@/engine/optionMath";
import { putBondShockReturn } from "@/engine/putHorizon";
import { adjustFollowingBusinessDay } from "@/lib/calendarAR";
import { arsRiseUnit, TABLE_RATE_RISE_BPS, teaAfterRise } from "@/engine/yieldDisplay";
import type { ArsYieldMetric, BondValuation, ProjectedCashFlow, RemDefaults, ScenarioAssumptions } from "@/types/turbonos";

/**
 * Cuánto cambia el valor de un bono si se mueve un dato o una tasa. Lo usan el estrés de Cartera y
 * la pantalla "Del dato a los bonos" de Macro, para que las dos den lo mismo.
 */

export function repriceYieldDeltaPct(v: BondValuation, deltaBps: number): number {
  const type = v.bond.type;
  const basePrice = v.marketPrice ?? v.presentValue;
  if (!(basePrice > 0)) return 0;
  // Con PUT del tenedor el precio cae menos y sube más que el de un bono al mismo vencimiento.
  const withPut = v.bond.embeddedPut ? putBondShockReturn(v, deltaBps / 100) : null;
  if (withPut !== null) return Math.max(-0.9, withPut);

  let family: "SOBERANOS" | "BOPREAL" | "FIXED" | "CER" | "TAMAR" | "DUAL" | "DL" = "FIXED";
  let baseYield: number | null = null;

  if (type === "HARD_DOLLAR") {
    family = "SOBERANOS";
    baseYield = v.impliedTEA;
  } else if (type === "BOPREAL") {
    family = "BOPREAL";
    baseYield = v.impliedTEA;
  } else if (type === "FIXED") {
    family = "FIXED";
    baseYield = v.impliedTEA;
  } else if (type === "CER") {
    family = "CER";
    baseYield = v.realTIR;
  } else if (type === "TAMAR") {
    family = "TAMAR";
    baseYield = v.impliedTEA;
  } else if (type === "DUAL_CER_TAMAR" || type === "DUAL_TAMAR_DL") {
    family = "DUAL";
    baseYield = v.impliedTEA;
  } else if (type === "DOLLAR_LINKED") {
    family = "DL";
    baseYield = v.usdOfficialTIR;
  }

  if (baseYield !== null) {
    const newPx = repriceBondAtNativeYield(v, family, baseYield + deltaBps / 100, "tea");
    if (newPx !== null && newPx > 0) {
      return (newPx / basePrice - 1);
    }
  }

  // Fallback lineal por duración
  const md = v.modifiedDuration ?? 0;
  return Math.max(-0.9, -md * (deltaBps / 10_000));
}

/** Cambio de precio, en %, de un bono a tasa fija si la tasa que se muestra sube 100 pb. null sin precio o sin tasa. */
export function fixedRateRisePct(v: BondValuation, metric: ArsYieldMetric): number | null {
  if (v.bond.type !== "FIXED" || v.marketPrice === null || !(v.marketPrice > 0) || v.impliedTEA === null) return null;
  const tea = teaAfterRise(v.impliedTEA, TABLE_RATE_RISE_BPS, arsRiseUnit(metric));
  return repriceYieldDeltaPct(v, (tea - v.impliedTEA) * 100) * 100;
}

/** Lo necesario para volver a proyectar los flujos con otra TAMAR. */
export interface MacroContext {
  rem?: RemDefaults;
  globalScenario?: ScenarioAssumptions;
  valuationDateISO?: string;
}

/** Días corridos entre la última TAMAR que entra en el promedio (10 ruedas antes) y el pago. */
const TAMAR_FIXING_LAG_DAYS = 14;

/** TNA de la TAMAR cuando su TEA pasa de `tea` a `shockTea(tea)`. */
function shockTamarTna(tnaPct: number, shockTea: (teaPct: number) => number): number {
  const k = 365 / 32;
  const tea = shockTea(tamarTnaToTea(tnaPct));
  return (Math.pow(1 + tea / 100, 1 / k) - 1) * k * 100;
}

function tamarLegPayoff(v: BondValuation): number | null {
  if (v.bond.type !== "TAMAR") return v.dualPayoff?.legB.nominalAmount ?? null;
  const total = v.projectedFlows.reduce((s, f) => s + f.nominalAmount, 0);
  return total > 0 ? total : null;
}

/**
 * Cambio de valor (cociente) de la pata TAMAR cuando se mueven juntas la TAMAR futura y la
 * tasa de descuento. Estos bonos capitalizan la TAMAR hasta el vencimiento: el pago final
 * sube con la tasa y compensa casi todo el descuento. Queda expuesto solo lo que ya no
 * recibe la tasa nueva: los días posteriores a la última TAMAR que entra en el promedio.
 */
export function tamarLegRatio(
  v: BondValuation,
  shockTea: (teaPct: number) => number,
  ctx: MacroContext
): number {
  const last = v.projectedFlows[v.projectedFlows.length - 1];
  const days = last?.daysFromSettlement ?? v.daysToMaturity;
  const y = v.impliedTEA ?? v.effectiveDiscountRateTEA;
  const perYear = (1 + shockTea(y) / 100) / (1 + y / 100);
  const discountRatio = Math.pow(perYear, -days / 365);

  if (ctx.rem && ctx.globalScenario) {
    const project = (globalScenario: ScenarioAssumptions) =>
      tamarLegPayoff(
        valuateBond({
          bond: v.bond,
          rem: ctx.rem!,
          globalScenario,
          quote: null,
          priceMode: "mid",
          valuationDateISO: ctx.valuationDateISO,
        })
      );
    const base = project(ctx.globalScenario);
    const shocked = project({
      ...ctx.globalScenario,
      monthly: ctx.globalScenario.monthly.map((m) => ({ ...m, tamarTNA: shockTamarTna(m.tamarTNA, shockTea) })),
      longTerm: {
        ...ctx.globalScenario.longTerm,
        tamarTNA: shockTamarTna(ctx.globalScenario.longTerm.tamarTNA, shockTea),
      },
    });
    if (base !== null && shocked !== null && base > 0) return (shocked / base) * discountRatio;
  }
  // Sin escenario: capitaliza la tasa nueva hasta la última TAMAR observada.
  return Math.pow(perYear, Math.max(0, days - TAMAR_FIXING_LAG_DAYS) / 365) * discountRatio;
}

/**
 * P&L relativo de un dual cuando cada pata cambia de valor: vuelve a valuar el máximo entre
 * las dos patas, con el valor temporal de la opción.
 */
export function dualShockPct(v: BondValuation, ratioIndexed: number, ratioTamar: number): number {
  const type = v.bond.type;
  if (!v.dualPayoff || (type !== "DUAL_CER_TAMAR" && type !== "DUAL_TAMAR_DL")) return 0;
  const years = (v.projectedFlows[v.projectedFlows.length - 1]?.daysFromSettlement ?? v.daysToMaturity) / 365;
  const value = (a: number, b: number) => Math.max(a, b) + dualTimeValuePV(type, a, b, years);
  const a = v.dualPayoff.legA.presentValue;
  const b = v.dualPayoff.legB.presentValue;
  const base = value(a, b);
  return base > 0 ? value(a * ratioIndexed, b * ratioTamar) / base - 1 : 0;
}

/** Cociente de valor de la pata CER de un dual si la tasa real sube `bps`. */
export function cerLegRatio(v: BondValuation, bps: number, rem?: RemDefaults): number {
  const years = Math.max(0, v.daysToMaturity) / 365;
  const pv = v.dualPayoff?.legA.presentValue ?? 0;
  const cerBase = v.bond.cerBase ?? 0;
  const parity = rem && cerBase > 0 && pv > 0 ? pv / ((100 * rem.cerCurrent) / cerBase) : null;
  // Tasa real implícita en el descuento de la pata; muy cerca del vencimiento no es informativa.
  const real = parity !== null && years > 0.1 ? Math.pow(parity, -1 / years) - 1 : 0;
  return Math.pow((1 + real) / (1 + real + bps / 10_000), years);
}

/** Un movimiento de los datos, todos a la vez. */
export interface MacroShock {
  /** Puntos que se suman a la inflación de cada mes de `ipcMonths`. */
  ipcPp: number;
  /** Meses (yyyy-MM) en los que la inflación da distinto. */
  ipcMonths: readonly string[];
  /** Salto del dólar oficial, en %. */
  fxPct: number;
  /** Suba pareja de las tasas en pesos, en pb de TEA. */
  arsRateBps: number;
  /** Suba de la TIR de los bonos en dólares, en pb. */
  countryRiskBps: number;
}

export const NO_SHOCK: MacroShock = { ipcPp: 0, ipcMonths: [], fxPct: 0, arsRateBps: 0, countryRiskBps: 0 };

export type ShockContext = Required<Pick<MacroContext, "rem" | "globalScenario" | "valuationDateISO">>;

const isDual = (v: BondValuation) => v.bond.type === "DUAL_CER_TAMAR" || v.bond.type === "DUAL_TAMAR_DL";
const paidOn = (flow: ProjectedCashFlow) => flow.paymentDate ?? adjustFollowingBusinessDay(flow.date);

/**
 * Último mes de inflación que entra en el pago final de un bono CER o de un dual con pata CER.
 * null si el CER de ese pago ya se conoce: ahí el bono es un papel a tasa fija.
 */
export function lastIpcMonthOf(v: BondValuation, rem: RemDefaults): string | null {
  const last = v.projectedFlows.at(-1);
  if (!last || (v.bond.type !== "CER" && v.bond.type !== "DUAL_CER_TAMAR")) return null;
  const reference = cerReferenceDate(paidOn(last), v.bond.cerLagBusinessDays);
  return reference > lastKnownCerDate(rem) ? cerOfficialPeriod(reference).ipcMonth : null;
}

/**
 * Cambio de valor de un bono, en fracción y medido en pesos, si pasa todo lo de `shock` a la vez.
 *
 * - Inflación: cambian los pagos atados al CER que todavía no se conoce. Las tasas nominales quedan
 *   quietas; si también se mueven, eso va en `arsRateBps`.
 * - Dólar: suben el A3500 y, con la misma brecha, el MEP con el que un bono en dólares se pasa a pesos.
 * - Tasa en pesos: sube la tasa nominal de todos con la misma inflación y devaluación esperadas. La
 *   TAMAR futura sube igual, así que el pago de un bono TAMAR compensa casi todo el descuento.
 * - Riesgo país: sube la TIR de cada bono en dólares.
 *
 * null si el bono no tiene precio.
 */
export function createBondShocker(shock: MacroShock, ctx: ShockContext): (v: BondValuation) => number | null {
  const { rem, globalScenario, valuationDateISO } = ctx;
  const fx = 1 + shock.fxPct / 100;
  const ratePp = shock.arsRateBps / 100;
  const months = new Set(shock.ipcMonths);
  const knownCer = lastKnownCerDate(rem);
  const fxAnchor = a3500AnchorDate(rem, valuationDateISO);
  const inflation = (month: string) => ipcForMonth(month, rem, globalScenario);
  const shockedInflation = (month: string) => inflation(month) + (months.has(month) ? shock.ipcPp : 0);

  const cerRatios = new Map<string, number>();
  const cerRatio = (v: BondValuation, paymentDate: string): number => {
    const reference = cerReferenceDate(paymentDate, v.bond.cerLagBusinessDays);
    if (shock.ipcPp === 0 || reference <= knownCer) return 1;
    const hit = cerRatios.get(reference);
    if (hit !== undefined) return hit;
    const ratio = cerGrowthFactor(knownCer, reference, shockedInflation) / cerGrowthFactor(knownCer, reference, inflation);
    cerRatios.set(reference, ratio);
    return ratio;
  };
  /** El dólar de un pago que ya se fijó no cambia. */
  const fxRatio = (paymentDate: string): number =>
    projectA3500Fixing(rem, globalScenario, paymentDate, valuationDateISO).fxFixDate > fxAnchor ? fx : 1;
  const discountRatio = (teaPct: number, days: number): number =>
    ratePp === 0 ? 1 : Math.pow(Math.max(0.05, 1 + (teaPct + ratePp) / 100) / (1 + teaPct / 100), -days / 365);

  return (v) => {
    const { type } = v.bond;
    if (v.marketPrice === null || !(v.marketPrice > 0) || v.projectedFlows.length === 0) return null;
    if (type === "HARD_DOLLAR" || type === "BOPREAL") {
      const inDollars = shock.countryRiskBps === 0 ? 0 : repriceYieldDeltaPct(v, shock.countryRiskBps);
      return fx * (1 + inDollars) - 1;
    }
    if (type === "FIXED") return ratePp === 0 ? 0 : repriceYieldDeltaPct(v, shock.arsRateBps);

    const tamar = () => (ratePp === 0 ? 1 : tamarLegRatio(v, (tea) => tea + ratePp, ctx));
    if (type === "TAMAR") return tamar() - 1;

    const indexRatio = (paymentDate: string) =>
      type === "CER" || type === "DUAL_CER_TAMAR" ? cerRatio(v, paymentDate) : fxRatio(paymentDate);
    if (isDual(v)) {
      const last = v.projectedFlows[v.projectedFlows.length - 1];
      const leg = v.dualPayoff?.legA;
      if (!leg || !(leg.presentValue > 0) || !(leg.nominalAmount > 0)) return null;
      const legTea = (Math.pow(leg.nominalAmount / leg.presentValue, 365 / last.daysFromSettlement) - 1) * 100;
      return dualShockPct(v, indexRatio(paidOn(last)) * discountRatio(legTea, last.daysFromSettlement), tamar());
    }

    const tea = v.impliedTEA;
    if (tea === null) return null;
    let base = 0;
    let shocked = 0;
    for (const f of v.projectedFlows) {
      const value = f.nominalAmount * Math.pow(1 + tea / 100, -f.daysFromSettlement / 365);
      base += value;
      shocked += value * indexRatio(paidOn(f)) * discountRatio(tea, f.daysFromSettlement);
    }
    return base > 0 ? shocked / base - 1 : null;
  };
}
