import { computeBondRiskMetrics, computeImpliedTEA, diffCalendarDays } from "@/engine/dcfEngine";
import { valueEmbeddedPut } from "@/engine/optionMath";
import { computeEmbeddedPutAnalysis } from "@/engine/optionsEngine";
import { ARS_METRIC_LABEL, teaToUnit } from "@/engine/yieldDisplay";
import { adjustFollowingBusinessDay } from "@/lib/calendarAR";
import { formatDateAR, formatPct } from "@/lib/format";
import type { ArsYieldMetric, BondValuation, ProjectedCashFlow } from "@/types/turbonos";

/**
 * Un bono con PUT del tenedor (TY30P) termina, a efectos de comparar tasas, en la fecha del PUT:
 * ahí se cobra el strike más el cupón. Medido a su vencimiento final queda años más lejos que las
 * letras con las que compite, con una tasa que supone renunciar a la opción.
 *
 * Vale mientras el PUT esté por delante y no depende del escenario: si no, el mismo precio
 * saltaría de un plazo a otro al cambiar una proyección.
 */
const cache = new WeakMap<BondValuation, BondValuation>();

export function atPutHorizon(v: BondValuation): BondValuation {
  if (!v.bond.embeddedPut || v.bond.type !== "FIXED" || v.putHorizon) return v;
  const hit = cache.get(v);
  if (hit) return hit;
  const view = buildView(v);
  cache.set(v, view);
  return view;
}

function buildView(v: BondValuation): BondValuation {
  const put = computeEmbeddedPutAnalysis(v);
  if (!put || put.ytpPct === null || v.marketPrice === null) return v;
  const flows = put.putFlows;
  const teaAt = (price: number | null | undefined) =>
    price != null && price > 0 ? computeImpliedTEA(flows, price) : null;
  const toPut = computeBondRiskMetrics(flows, v.marketPrice, put.ytpPct);
  const modifiedDuration = effectiveDuration(v) ?? toPut.modifiedDuration;
  const risk = {
    ...toPut,
    modifiedDuration,
    dv01: modifiedDuration !== null ? v.marketPrice * modifiedDuration * 0.0001 : null,
  };
  const askTea = teaAt(v.quote?.ask);
  // La tasa del modelo también va al PUT: su valor presente ya incluye la opción.
  const modelTea = teaAt(v.presentValue);
  return {
    ...v,
    daysToMaturity: put.daysToPut,
    impliedTEA: put.ytpPct,
    impliedTEM: teaToUnit(put.ytpPct, "tem"),
    impliedTNA: teaToUnit(put.ytpPct, "tna"),
    impliedTeaAsk: askTea,
    impliedTeaBid: teaAt(v.quote?.bid),
    ...risk,
    edgeBps: modelTea !== null ? ((askTea ?? put.ytpPct) - modelTea) * 100 : null,
    edgePerDuration:
      v.longEdgePct !== null && risk.modifiedDuration ? v.longEdgePct / risk.modifiedDuration : null,
    putHorizon: {
      date: put.putDate,
      flows,
      maturityTeaPct: v.impliedTEA,
      maturityDays: v.daysToMaturity,
      exerciseExpected: put.isPutInTheMoney,
    },
  };
}

/** Valor del bono con su opción si toda la curva de descuento se mueve `shiftPp` puntos de TEA. */
function valueWithRateShift(v: BondValuation, shiftPp: number): number | null {
  const put = v.bond.embeddedPut;
  if (!put) return null;
  const flows = v.projectedFlows
    .filter((f) => f.daysFromSettlement > 0 && f.discountFactor > 0)
    .map((f) => {
      const t = f.daysFromSettlement / 365;
      const growth = Math.pow(f.discountFactor, -1 / t) + shiftPp / 100;
      return { ...f, discountFactor: Math.pow(Math.max(0.05, growth), -t) };
    });
  const option = valueEmbeddedPut({
    flows,
    putDate: put.date,
    daysToPut: diffCalendarDays(v.settlementDate, adjustFollowingBusinessDay(put.date)),
    strike: put.strikePrice,
  });
  if (!option) return null;
  return flows.reduce((sum, f) => sum + f.nominalAmount * f.discountFactor, 0) + option.optionPV;
}

/** Cambio de valor (fracción) de un bono con PUT ante un movimiento de tasas, opción incluida. */
export function putBondShockReturn(v: BondValuation, shiftPp: number): number | null {
  if (v.bond.type !== "FIXED") return null;
  const base = valueWithRateShift(v, 0);
  const shocked = valueWithRateShift(v, shiftPp);
  return base !== null && base > 0 && shocked !== null ? shocked / base - 1 : null;
}

/**
 * Duration efectiva: cuánto cambia el valor, con la opción, si la curva se mueve. Va entre la
 * duration al PUT (si se ejerce seguro) y la del vencimiento (si seguro que no).
 */
function effectiveDuration(v: BondValuation): number | null {
  const bump = 0.1;
  const up = putBondShockReturn(v, bump);
  const down = putBondShockReturn(v, -bump);
  return up !== null && down !== null ? (down - up) / (2 * (bump / 100)) : null;
}

/** Flujos hasta la fecha en que termina la vista: el PUT si se mide ahí, si no el vencimiento. */
export function horizonFlows(
  v: BondValuation
): Array<Pick<ProjectedCashFlow, "daysFromSettlement" | "nominalAmount">> {
  return v.putHorizon?.flows ?? v.projectedFlows;
}

/** Ticker para gráficos y listas: aclara cuando la tasa es al PUT (espacio duro: no se corta en los ejes). */
export function horizonTicker(v: BondValuation): string {
  return v.putHorizon ? `${v.quoteTicker}\u00a0(put)` : v.quoteTicker;
}

/** Explicación para tooltips, con la tasa a vencimiento que reemplaza. */
export function putHorizonNote(v: BondValuation, metric: ArsYieldMetric): string | null {
  const h = v.putHorizon;
  if (!h) return null;
  const toMaturity =
    h.maturityTeaPct !== null
      ? ` A vencimiento (${formatDateAR(v.bond.maturityDate)}) rinde ${formatPct(teaToUnit(h.maturityTeaPct, metric), 2)} ${ARS_METRIC_LABEL[metric]}.`
      : "";
  const decision = h.exerciseExpected ? "conviene pedirla" : "conviene seguir hasta el vencimiento";
  return `Plazo y tasa al PUT: el ${formatDateAR(h.date)} el tenedor puede cobrar la par más el cupón; con la curva del escenario ${decision}.${toMaturity}`;
}
