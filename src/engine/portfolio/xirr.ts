import { isoToDayNum } from "@/lib/calendarAR";

/**
 * Cálculo determinístico de XIRR / Money-Weighted Return sobre base ACT/365 (Fase 1, RFC §4.2).
 * Convención: aportes negativos, retiros positivos y NAV final positivo.
 */

export interface XirrCashFlow {
  date: string;
  amount: number;
}

export type XirrStatus = "ok" | "too_short" | "invalid_signs" | "no_solution";

export interface XirrResult {
  status: XirrStatus;
  rate: number | null;
  hasMultipleSignChanges: boolean;
  signChanges: number;
  spanDays: number;
  warning: string | null;
}

const MIN_SPAN_DAYS = 30;
const MIN_RATE = -0.9999;
const MAX_RATE = 100;
const ZERO_FLOW_EPS = 1e-12;
const MAX_NEWTON_ITERS = 80;
const MAX_BISECT_ITERS = 100;
const TOL_X = 1e-9;

function aggregateByDate(flows: readonly XirrCashFlow[]): Array<{ dayNum: number; amount: number }> {
  const byDate = new Map<string, number>();
  for (const f of flows) {
    if (!Number.isFinite(f.amount)) continue;
    byDate.set(f.date, (byDate.get(f.date) ?? 0) + f.amount);
  }
  return Array.from(byDate.entries())
    .filter(([, amount]) => Math.abs(amount) >= ZERO_FLOW_EPS)
    .map(([date, amount]) => ({ dayNum: isoToDayNum(date), amount }))
    .filter((row) => Number.isFinite(row.dayNum))
    .sort((a, b) => a.dayNum - b.dayNum);
}

function buildSearchGrid(): number[] {
  const grid: number[] = [];
  // Zona negativa muy empinada cerca de -100%.
  for (const r of [-0.9999, -0.999, -0.99, -0.95, -0.9, -0.8, -0.7, -0.6, -0.5]) {
    grid.push(r);
  }
  // Grilla lineal fina en [-0.49, 2.00] para separar raíces cercanas (ej. 10% y 20%).
  for (let i = -49; i <= 200; i++) {
    grid.push(Number((i / 100).toFixed(4)));
  }
  // Grilla logarítmica hasta 10.000% anual.
  let cur = 2.0;
  while (cur < MAX_RATE) {
    cur *= 1.15;
    grid.push(Math.min(MAX_RATE, cur));
  }
  return grid;
}

const SEARCH_GRID = buildSearchGrid();

function bisectRoot(
  npv: (r: number) => number,
  left: number,
  right: number,
  fLeft: number,
  tolF: number
): number | null {
  let lo = left;
  let hi = right;
  let fLo = fLeft;
  for (let i = 0; i < MAX_BISECT_ITERS; i++) {
    const mid = (lo + hi) / 2;
    const fMid = npv(mid);
    if (!Number.isFinite(fMid)) return null;
    if (Math.abs(fMid) < tolF || Math.abs(hi - lo) < TOL_X) return mid;
    if ((fLo > 0 && fMid > 0) || (fLo < 0 && fMid < 0)) {
      lo = mid;
      fLo = fMid;
    } else {
      hi = mid;
    }
  }
  return (lo + hi) / 2;
}

function solveBracketRoots(npv: (r: number) => number, tolF: number): number[] {
  const roots: number[] = [];
  let prevR = SEARCH_GRID[0];
  let prevF = npv(prevR);
  for (let i = 1; i < SEARCH_GRID.length; i++) {
    const curR = SEARCH_GRID[i];
    const curF = npv(curR);
    if (!Number.isFinite(prevF) || !Number.isFinite(curF)) {
      prevR = curR;
      prevF = curF;
      continue;
    }
    if (Math.abs(curF) < tolF) {
      roots.push(curR);
    } else if ((prevF > 0 && curF < 0) || (prevF < 0 && curF > 0)) {
      const root = bisectRoot(npv, prevR, curR, prevF, tolF);
      if (root !== null) roots.push(root);
    }
    prevR = curR;
    prevF = curF;
  }
  // Deduplicar raíces muy próximas.
  const unique: number[] = [];
  for (const r of roots.sort((a, b) => a - b)) {
    if (unique.length === 0 || Math.abs(r - unique[unique.length - 1]) > 1e-5) {
      unique.push(r);
    }
  }
  return unique;
}

export function computeXirr(flows: readonly XirrCashFlow[]): XirrResult {
  const agg = aggregateByDate(flows);
  if (agg.length < 2) {
    return {
      status: "invalid_signs",
      rate: null,
      hasMultipleSignChanges: false,
      signChanges: 0,
      spanDays: 0,
      warning: "Hacen falta al menos un flujo negativo y uno positivo en fechas distintas.",
    };
  }

  const d0 = agg[0].dayNum;
  const spanDays = agg[agg.length - 1].dayNum - d0;

  let hasNegative = false;
  let hasPositive = false;
  let signChanges = 0;
  let prevSign = Math.sign(agg[0].amount);
  let absSum = 0;
  for (const row of agg) {
    absSum += Math.abs(row.amount);
    if (row.amount < 0) hasNegative = true;
    if (row.amount > 0) hasPositive = true;
    const s = Math.sign(row.amount);
    if (s !== 0 && prevSign !== 0 && s !== prevSign) signChanges += 1;
    if (s !== 0) prevSign = s;
  }

  // Regla de Descartes: 2 o más cambios de signo permiten raíces reales múltiples (ej. G-13).
  const hasMultipleSignChanges = signChanges >= 2;

  if (!hasNegative || !hasPositive) {
    return {
      status: "invalid_signs",
      rate: null,
      hasMultipleSignChanges: false,
      signChanges,
      spanDays,
      warning: "Los flujos deben incluir al menos un aporte (negativo) y un retiro o NAV final (positivo).",
    };
  }

  if (spanDays < MIN_SPAN_DAYS) {
    return {
      status: "too_short",
      rate: null,
      hasMultipleSignChanges,
      signChanges,
      spanDays,
      warning: `Ventana demasiado corta (${spanDays} días): se requieren al menos ${MIN_SPAN_DAYS} días para informar XIRR.`,
    };
  }

  const terms = agg.map((row) => ({
    t: (row.dayNum - d0) / 365,
    cf: row.amount,
  }));
  const tolF = 1e-8 * absSum;

  const npv = (r: number): number => {
    const base = 1 + r;
    if (!(base > 0)) return Number.NaN;
    let total = 0;
    for (const term of terms) {
      const denom = Math.pow(base, term.t);
      if (!Number.isFinite(denom) || denom === 0) return Number.NaN;
      total += term.cf / denom;
    }
    return total;
  };

  const dNpv = (r: number): number => {
    const base = 1 + r;
    if (!(base > 0)) return Number.NaN;
    let total = 0;
    for (const term of terms) {
      if (term.t === 0) continue;
      const denom = Math.pow(base, term.t + 1);
      if (!Number.isFinite(denom) || denom === 0) return Number.NaN;
      total -= (term.t * term.cf) / denom;
    }
    return total;
  };

  const multiWarning = hasMultipleSignChanges
    ? `Los flujos tienen ${signChanges} cambios de signo: pueden existir múltiples soluciones de XIRR; se informa la raíz más cercana a 0%.`
    : null;

  if (hasMultipleSignChanges) {
    const roots = solveBracketRoots(npv, tolF);
    if (roots.length === 0) {
      return {
        status: "no_solution",
        rate: null,
        hasMultipleSignChanges,
        signChanges,
        spanDays,
        warning: "No se encontró una raíz real para la TIR en el rango operativo.",
      };
    }
    const closestToZero = roots.reduce((best, r) => (Math.abs(r) < Math.abs(best) ? r : best), roots[0]);
    return {
      status: "ok",
      rate: closestToZero,
      hasMultipleSignChanges,
      signChanges,
      spanDays,
      warning: multiWarning,
    };
  }

  // Un solo cambio de signo: raíz positiva/real única. Intentar Newton-Raphson acotado primero.
  let r = 0.1;
  for (let i = 0; i < MAX_NEWTON_ITERS; i++) {
    const f = npv(r);
    if (!Number.isFinite(f)) break;
    if (Math.abs(f) < tolF) {
      return { status: "ok", rate: r, hasMultipleSignChanges: false, signChanges, spanDays, warning: null };
    }
    const df = dNpv(r);
    if (!Number.isFinite(df) || Math.abs(df) < 1e-14) break;
    const next = r - f / df;
    if (!Number.isFinite(next) || next <= MIN_RATE || next >= MAX_RATE) break;
    if (Math.abs(next - r) < TOL_X && Math.abs(npv(next)) < tolF * 100) {
      return { status: "ok", rate: next, hasMultipleSignChanges: false, signChanges, spanDays, warning: null };
    }
    r = next;
  }

  // Fallback robusto por bisección sobre grilla logarítmica.
  const roots = solveBracketRoots(npv, tolF);
  if (roots.length === 0) {
    return {
      status: "no_solution",
      rate: null,
      hasMultipleSignChanges: false,
      signChanges,
      spanDays,
      warning: "No se encontró una raíz real para la TIR en el rango operativo.",
    };
  }
  const closest = roots.reduce((best, cand) => (Math.abs(cand) < Math.abs(best) ? cand : best), roots[0]);
  return {
    status: "ok",
    rate: closest,
    hasMultipleSignChanges: false,
    signChanges,
    spanDays,
    warning: null,
  };
}
