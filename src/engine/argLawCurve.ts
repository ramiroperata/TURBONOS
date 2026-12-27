/**
 * Curva de los Bonares (Ley argentina) como spread sobre la curva cero cupón de los Globales.
 *
 * Un spread único no describe lo que paga el mercado: AO27, que vence antes del cambio de
 * gobierno, rinde menos que un Global, y todo lo que vence después rinde varios puntos más.
 * Con un nivel plano esa diferencia aparecía como papeles "caros" y "baratos" que no lo son.
 *
 * El spread acumulado tiene dos tramos:
 *   S(t) = s0·min(t, T) + A(t − T)     T = asunción del próximo gobierno
 * s0 es el nivel hasta T y A una curva suave (Nelson-Siegel) que arranca recién en T. El
 * escalón tiene fecha, no plazo: al pasar el tiempo se acerca, no se corre con la curva.
 *
 * Puro: sin React ni fetch.
 */
import { fitSpreadCurve, spreadNodeVariance, type SpreadCurveFit } from "@/engine/spreadCurve";

/** Asunción del próximo gobierno nacional (art. 91 de la Constitución: 10 de diciembre, cada cuatro años). */
export const NEXT_GOVERNMENT_DATE = "2027-12-10";

export interface ArgLawNode {
  ticker: string;
  price: number;
  flows: Array<{ t: number; cf: number }>;
  weight?: number;
}

export interface ArgLawFit {
  /** Spread continuo acumulado sobre la curva NY a t años. */
  cumulativeAt: (t: number) => number;
  /** Años hasta el escalón; null si ya pasó o si ningún bono vence antes. */
  stepYears: number | null;
  /** Spread continuo (decimal) hasta el escalón; null sin escalón. */
  beforeStep: number | null;
  usedTickers: string[];
}

/** Con menos Bonares que estos la forma sería inventada: rige un nivel único. */
export const MIN_ARG_LAW_NODES = 3;
/** Desvío esperable de s0. El tramo previo al escalón suele tener un solo bono. */
const BEFORE_STEP_PRIOR_SD = 0.1;
const BEFORE_STEP_RANGE = 0.25;
/** Con el escalón a menos de un mes ya no hay tramo previo que medir. */
const MIN_STEP_YEARS = 1 / 12;

const lastFlow = (n: ArgLawNode) => Math.max(...n.flows.map((f) => f.t));

export function fitArgLawCurve(
  nodes: ArgLawNode[],
  nyDiscount: (t: number) => number,
  yearsToGovernmentChange: number
): ArgLawFit | null {
  const valid = nodes.filter((n) => n.price > 0 && (n.weight ?? 1) > 0 && n.flows.length > 0);
  if (valid.length < MIN_ARG_LAW_NODES) return null;
  const T = yearsToGovernmentChange;
  // El tramo previo se identifica sólo con un bono que termine de pagar antes del cambio.
  const hasStep =
    T > MIN_STEP_YEARS && valid.some((n) => lastFlow(n) <= T) && valid.some((n) => lastFlow(n) > T);

  // El descuento NY de cada pago no depende de s0: se calcula una sola vez.
  const prepared = valid.map((n) => ({ node: n, nyPv: n.flows.map((f) => f.cf * nyDiscount(f.t)) }));

  const evaluate = (s0: number): { fit: SpreadCurveFit; cost: number } | null => {
    const early = (t: number) => (hasStep ? s0 * Math.min(t, T) : 0);
    const late = (t: number) => (hasStep ? Math.max(0, t - T) : t);
    const fit = fitSpreadCurve(
      prepared.map(({ node: n, nyPv }) => ({
        ticker: n.ticker,
        price: n.price,
        weight: n.weight,
        flows: n.flows.map((f, i) => ({ t: late(f.t), pv0: nyPv[i] * Math.exp(-early(f.t)) })),
      }))
    );
    if (!fit) return null;
    let cost = (s0 / BEFORE_STEP_PRIOR_SD) ** 2;
    for (const { node: n, nyPv } of prepared) {
      let pv = 0;
      let tPv = 0;
      for (const [i, f] of n.flows.entries()) {
        const d = nyPv[i] * Math.exp(-early(f.t) - fit.cumulativeAt(late(f.t)));
        pv += d;
        tPv += f.t * d;
      }
      cost += ((n.weight ?? 1) * Math.log(pv / n.price) ** 2) / spreadNodeVariance(tPv / pv);
    }
    return Number.isFinite(cost) ? { fit, cost } : null;
  };

  if (!hasStep) {
    const res = evaluate(0);
    return res && { cumulativeAt: res.fit.cumulativeAt, stepYears: null, beforeStep: null, usedTickers: res.fit.usedTickers };
  }

  // Sección áurea en s0: el resto de la curva se resuelve adentro.
  const g = (Math.sqrt(5) - 1) / 2;
  const cost = (s: number) => evaluate(s)?.cost ?? Infinity;
  let lo = -BEFORE_STEP_RANGE;
  let hi = BEFORE_STEP_RANGE;
  let a = hi - g * (hi - lo);
  let b = lo + g * (hi - lo);
  let ca = cost(a);
  let cb = cost(b);
  for (let i = 0; i < 16; i++) {
    if (ca <= cb) {
      hi = b;
      b = a;
      cb = ca;
      a = hi - g * (hi - lo);
      ca = cost(a);
    } else {
      lo = a;
      a = b;
      ca = cb;
      b = lo + g * (hi - lo);
      cb = cost(b);
    }
  }
  const s0 = ca <= cb ? a : b;
  const best = evaluate(s0);
  if (!best) return null;
  return {
    cumulativeAt: (t) => (t <= 0 ? 0 : s0 * Math.min(t, T) + best.fit.cumulativeAt(Math.max(0, t - T))),
    stepYears: T,
    beforeStep: s0,
    usedTickers: best.fit.usedTickers,
  };
}
