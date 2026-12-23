/**
 * Tasas forward de los Globales: lo que la curva cero Ley NY paga por cada tramo entre dos
 * vencimientos. Incluyen el riesgo de default de cada tramo: no son un pronóstico de tasas.
 *
 *   f(T1,T2) = (DF(T1) / DF(T2))^(1 / (T2 − T1)) − 1   (TEA)
 *
 * Es la misma forward que (z2·T2 − z1·T1) / (T2 − T1) con tasas cero continuas, en otra unidad.
 *
 * Una forward amplifica el error de la curva, así que cada una lleva su rango: la mínima y la
 * máxima al reajustar la curva sacando un Global por vez.
 */
import { fitNelsonSiegelZeroCurve, type ZeroCurveBond, type ZeroCurveFit } from "@/engine/zeroCurve";

export interface GlobalForwardNode {
  ticker: string;
  /** Vencimiento contractual (YYYY-MM-DD) */
  maturityDate: string;
  /** Años desde la liquidación hasta el último pago */
  years: number;
}

export interface GlobalForwardCell {
  forwardTeaPct: number;
  /** Rango al sacar un Global por vez. null si no se pudo reajustar la curva sin alguno. */
  range: { minTeaPct: number; maxTeaPct: number } | null;
}

export interface GlobalForwards {
  nodes: GlobalForwardNode[];
  /** cells[i][j]: tramo que termina en nodes[j]. i = 0 empieza hoy (tasa cero); i ≥ 1, en nodes[i − 1]. */
  cells: Array<Array<GlobalForwardCell | null>>;
  rmseBps: number;
  degraded: boolean;
}

/** Forward efectiva anual (%) entre dos plazos en años, a partir de sus factores de descuento. */
export function forwardTeaPct(dfFrom: number, dfTo: number, yearsFrom: number, yearsTo: number): number | null {
  if (!(dfFrom > 0) || !(dfTo > 0) || !(yearsTo > yearsFrom)) return null;
  const f = (Math.pow(dfFrom / dfTo, 1 / (yearsTo - yearsFrom)) - 1) * 100;
  return Number.isFinite(f) ? f : null;
}

export function computeGlobalForwards(
  bonds: ZeroCurveBond[],
  fit: ZeroCurveFit,
  maturityByTicker: ReadonlyMap<string, string>
): GlobalForwards {
  const used = new Set(fit.usedTickers);
  const nodes = bonds
    .filter((b) => used.has(b.ticker) && maturityByTicker.has(b.ticker))
    .map((b) => ({
      ticker: b.ticker,
      maturityDate: maturityByTicker.get(b.ticker)!,
      years: Math.max(...b.flows.map((f) => f.t)),
    }))
    .sort((a, b) => a.years - b.years);

  const refits = fit.usedTickers.map((tk) => fitNelsonSiegelZeroCurve(bonds.filter((b) => b.ticker !== tk)));
  const forwardOn = (f: ZeroCurveFit, from: number, to: number) =>
    forwardTeaPct(f.discountFactor(from), f.discountFactor(to), from, to);

  const starts = [0, ...nodes.slice(0, -1).map((n) => n.years)];
  const cells = starts.map((from) =>
    nodes.map((node): GlobalForwardCell | null => {
      const forward = forwardOn(fit, from, node.years);
      if (forward === null) return null;
      const alternatives = refits.map((r) => (r ? forwardOn(r, from, node.years) : null));
      const complete = alternatives.filter((x): x is number => x !== null);
      return {
        forwardTeaPct: forward,
        range:
          complete.length === refits.length
            ? { minTeaPct: Math.min(forward, ...complete), maxTeaPct: Math.max(forward, ...complete) }
            : null,
      };
    })
  );
  return { nodes, cells, rmseBps: fit.rmseBps, degraded: fit.calibrationQuality === "DEGRADED" };
}
