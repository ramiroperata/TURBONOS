import { computeImpliedTEA, valuateBond, type DiscountCurveResolver } from "@/engine/dcfEngine";
import { computeFloatingMargins } from "@/engine/floatingMarginEngine";
import { atPutHorizon } from "@/engine/putHorizon";
import { ARS_METRIC_LABEL, teaToUnit } from "@/engine/yieldDisplay";
import type {
  ArsYieldMetric,
  BondCatalogItem,
  BondValuation,
  CrossCurveAnalytics,
  CrossCurveBondMetrics,
  CurveFitResult,
  CurvePoint,
  FamilyKey,
  ForwardMatrixCell,
  LecapForwardMatrix,
  LiveFxSnapshot,
  MarketQuote,
  RemDefaults,
  ScenarioAssumptions,
  SovereignCurveStats,
  UsdYieldConvention,
} from "@/types/turbonos";

function median(values: number[]): number | null {
  const valid = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (valid.length === 0) return null;
  const mid = Math.floor(valid.length / 2);
  return valid.length % 2 === 0
    ? (valid[mid - 1] + valid[mid]) / 2
    : valid[mid];
}

function fmtNumES(val: number, decimals = 2): string {
  return val.toLocaleString("es-AR", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function pickRefPrice(quote: MarketQuote | undefined): number | null {
  if (!quote) return null;
  if (quote.last !== null && quote.last > 0) return quote.last;
  if (quote.mid !== null && quote.mid > 0) return quote.mid;
  return null;
}

/** Los bonos con que se mide el dólar, en orden: especie en pesos, en MEP y en cable. */
const FX_REFERENCE_BONDS = [
  ["AL30", "AL30D", "AL30C"],
  ["GD30", "GD30D", "GD30C"],
] as const;

/**
 * Calcula MEP, CCL, Canje (%) y Brechas (%) con los precios en vivo (AL30 -> fallback GD30).
 */
export function computeLiveFxSnapshot(
  quotes: Record<string, MarketQuote>,
  fxA3500: number
): LiveFxSnapshot {
  for (const [arsTk, mepTk, cclTk] of FX_REFERENCE_BONDS) {
    const qArs = quotes[arsTk];
    const qMep = quotes[mepTk];
    const qCcl = quotes[cclTk];

    const pxArs = pickRefPrice(qArs);
    const pxMep = pickRefPrice(qMep);
    const pxCcl = pickRefPrice(qCcl);

    if (pxArs === null && pxMep === null && pxCcl === null) continue;

    const mep = pxArs !== null && pxMep !== null && pxMep > 0 ? pxArs / pxMep : null;
    const ccl = pxArs !== null && pxCcl !== null && pxCcl > 0 ? pxArs / pxCcl : null;
    const canjePct =
      mep !== null && ccl !== null && mep > 0 ? (ccl / mep - 1) * 100 : null;
    const brechaMepPct =
      mep !== null && fxA3500 > 0 ? (mep / fxA3500 - 1) * 100 : null;
    const brechaCclPct =
      ccl !== null && fxA3500 > 0 ? (ccl / fxA3500 - 1) * 100 : null;

    const mepPctChange =
      qArs?.pctChange !== undefined &&
      qArs?.pctChange !== null &&
      qMep?.pctChange !== undefined &&
      qMep?.pctChange !== null &&
      1 + qMep.pctChange / 100 > 0
        ? ((1 + qArs.pctChange / 100) / (1 + qMep.pctChange / 100) - 1) * 100
        : null;

    const cclPctChange =
      qArs?.pctChange !== undefined &&
      qArs?.pctChange !== null &&
      qCcl?.pctChange !== undefined &&
      qCcl?.pctChange !== null &&
      1 + qCcl.pctChange / 100 > 0
        ? ((1 + qArs.pctChange / 100) / (1 + qCcl.pctChange / 100) - 1) * 100
        : null;

    if (mep !== null || ccl !== null) {
      return {
        mep,
        ccl,
        canjePct,
        brechaMepPct,
        brechaCclPct,
        mepPctChange,
        cclPctChange,
        sourceTicker: arsTk,
      };
    }
  }

  return {
    mep: null,
    ccl: null,
    canjePct: null,
    brechaMepPct: null,
    brechaCclPct: null,
    mepPctChange: null,
    cclPctChange: null,
    sourceTicker: null,
  };
}

/** El CCL que da cada bono de referencia por separado, con la misma cuenta que el de la cinta. */
export const bondCclReferences = (quotes: Record<string, MarketQuote>, fxA3500: number) =>
  FX_REFERENCE_BONDS.map((species) => ({
    ticker: species[0],
    ccl: computeLiveFxSnapshot(Object.fromEntries(species.flatMap((t) => (quotes[t] ? [[t, quotes[t]]] : []))), fxA3500).ccl,
  }));

function solveLinearSystem(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const val = Math.abs(M[r][col]);
      if (val > maxAbs) {
        maxAbs = val;
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-10) return null;
    if (pivotRow !== col) {
      [M[col], M[pivotRow]] = [M[pivotRow], M[col]];
    }

    const pivot = M[col][col];
    for (let c = col; c <= n; c++) {
      M[col][c] /= pivot;
    }

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let c = col; c <= n; c++) {
        M[r][c] -= factor * M[col][c];
      }
    }
  }

  return M.map((row) => row[n]);
}

/**
 * Ajuste suave logarítmico ponderado por liquidez con regularización ridge.
 * Usa grado 2 sobre ln(x + shift) con >= 5 puntos, grado 1 con 3–4 puntos, e interpolación lineal con 2.
 */
export function fitYieldCurve(
  items: Array<{
    ticker: string;
    x: number;
    y: number;
    weight?: number;
    /** Factor de calidad de la cotización en (0, 1] que multiplica el peso por liquidez. */
    qualityWeight?: number;
  }>
): CurveFitResult {
  const valid = items
    .filter(
      (it) =>
        Number.isFinite(it.x) &&
        it.x > 0 &&
        Number.isFinite(it.y) &&
        it.y > -50 &&
        it.y < 300
    )
    .sort((a, b) => a.x - b.x);

  const emptyPredict = () => null;
  if (valid.length < 2) {
    return { points: [], predict: emptyPredict, spreadBpsByTicker: {} };
  }

  const minX = valid[0].x;
  const maxX = valid[valid.length - 1].x;
  const shift = maxX > 15 ? 30 : 0.3;

  let predict: (x: number) => number | null = emptyPredict;

  if (valid.length === 2 || Math.abs(maxX - minX) < 1e-6) {
    const p0 = valid[0];
    const p1 = valid[valid.length - 1];
    predict = (x: number) => {
      if (x < 0 || !Number.isFinite(x)) return null;
      if (Math.abs(p1.x - p0.x) < 1e-6) return (p0.y + p1.y) / 2;
      const slope = (p1.y - p0.y) / (p1.x - p0.x);
      return p0.y + slope * (x - p0.x);
    };
  } else {
    const degree = valid.length >= 5 ? 2 : 1;
    const dim = degree + 1;
    const XtWX = Array.from({ length: dim }, () => Array<number>(dim).fill(0));
    const XtWy = Array<number>(dim).fill(0);

    for (const pt of valid) {
      const qw = pt.qualityWeight !== undefined && pt.qualityWeight > 0 ? Math.min(1, pt.qualityWeight) : 1;
      const w = Math.max(0.25, Math.log10(10 + Math.max(0, pt.weight ?? 0))) * qw;
      const u = Math.log(pt.x + shift);
      const phi = degree === 2 ? [1, u, u * u] : [1, u];
      for (let i = 0; i < dim; i++) {
        XtWy[i] += w * phi[i] * pt.y;
        for (let j = 0; j < dim; j++) {
          XtWX[i][j] += w * phi[i] * phi[j];
        }
      }
    }

    // Regularización ridge sutil (no penalizar intercepto)
    for (let i = 1; i < dim; i++) {
      XtWX[i][i] += 1e-4;
    }

    const coeffs = solveLinearSystem(XtWX, XtWy);
    if (!coeffs) {
      return { points: [], predict: emptyPredict, spreadBpsByTicker: {} };
    }

    predict = (x: number) => {
      if (x <= 0 || !Number.isFinite(x)) return null;
      const u = Math.log(x + shift);
      const val =
        degree === 2
          ? coeffs[0] + coeffs[1] * u + coeffs[2] * u * u
          : coeffs[0] + coeffs[1] * u;
      return Number.isFinite(val) ? val : null;
    };
  }

  const points: CurvePoint[] = [];
  const steps = 24;
  for (let i = 0; i <= steps; i++) {
    const x = minX + ((maxX - minX) * i) / steps;
    const y = predict(x);
    if (y !== null) {
      points.push({ x, y });
    }
  }

  const spreadBpsByTicker: Record<string, number> = {};
  for (const pt of valid) {
    const pred = predict(pt.x);
    if (pred !== null) {
      spreadBpsByTicker[pt.ticker] = (pt.y - pred) * 100;
    }
  }

  return { points, predict, spreadBpsByTicker };
}

/**
 * Calcula tasas forward implícitas (TEM %) entre cualquier par de LECAPs / BONCAPs cero cupón.
 */
export function computeLecapForwardMatrix(
  fixedValuations: BondValuation[]
): LecapForwardMatrix {
  const zeros = fixedValuations
    .filter(
      (v) =>
        v.bond.type === "FIXED" &&
        v.bond.cashflows.length === 1 &&
        v.daysToMaturity > 0 &&
        v.impliedTEA !== null &&
        !v.isAnomalousQuote
    )
    .sort((a, b) => a.daysToMaturity - b.daysToMaturity);

  const orderedTickers = zeros.map((v) => v.bond.ticker);
  const consecutiveForwardByTicker: Record<string, number | null> = {};
  const matrix: Record<string, Record<string, ForwardMatrixCell>> = {};

  for (let i = 0; i < zeros.length; i++) {
    const from = zeros[i];
    matrix[from.bond.ticker] = {};
    if (i === 0) {
      consecutiveForwardByTicker[from.bond.ticker] = null;
    } else {
      const prev = zeros[i - 1];
      const dDiff = from.daysToMaturity - prev.daysToMaturity;
      if (dDiff > 0) {
        const f1 = Math.pow(1 + (prev.impliedTEA ?? 0) / 100, prev.daysToMaturity / 365);
        const f2 = Math.pow(1 + (from.impliedTEA ?? 0) / 100, from.daysToMaturity / 365);
        const fwdTea = Math.pow(f2 / f1, 365 / dDiff) - 1;
        const fwdTemPct = (Math.pow(1 + fwdTea, 1 / 12) - 1) * 100;
        consecutiveForwardByTicker[from.bond.ticker] = Number.isFinite(fwdTemPct)
          ? fwdTemPct
          : null;
      } else {
        consecutiveForwardByTicker[from.bond.ticker] = null;
      }
    }

    for (let j = i + 1; j < zeros.length; j++) {
      const to = zeros[j];
      const dDiff = to.daysToMaturity - from.daysToMaturity;
      if (dDiff <= 0) continue;
      const f1 = Math.pow(1 + (from.impliedTEA ?? 0) / 100, from.daysToMaturity / 365);
      const f2 = Math.pow(1 + (to.impliedTEA ?? 0) / 100, to.daysToMaturity / 365);
      const fwdTea = Math.pow(f2 / f1, 365 / dDiff) - 1;
      const forwardTemPct = (Math.pow(1 + fwdTea, 1 / 12) - 1) * 100;
      if (Number.isFinite(forwardTemPct)) {
        matrix[from.bond.ticker][to.bond.ticker] = {
          fromTicker: from.bond.ticker,
          toTicker: to.bond.ticker,
          daysDiff: dDiff,
          forwardTemPct,
        };
      }
    }
  }

  return { orderedTickers, consecutiveForwardByTicker, matrix };
}

/**
 * Calcula tasa real forward anualizada (%) entre vencimientos consecutivos de LECER / BONCER cero cupón.
 */
export function computeCerConsecutiveForwards(
  cerValuations: BondValuation[]
): Record<string, number | null> {
  const zeros = cerValuations
    .filter(
      (v) =>
        v.bond.type === "CER" &&
        (v.bond.subType === "LECER" || v.bond.subType === "BONCER_ZERO") &&
        v.daysToMaturity > 0 &&
        v.realTIR !== null &&
        !v.isAnomalousQuote
    )
    .sort((a, b) => a.daysToMaturity - b.daysToMaturity);

  const result: Record<string, number | null> = {};
  for (let i = 0; i < zeros.length; i++) {
    const cur = zeros[i];
    if (i === 0) {
      result[cur.bond.ticker] = cur.realTIR;
      continue;
    }
    const prev = zeros[i - 1];
    const dDiff = cur.daysToMaturity - prev.daysToMaturity;
    if (dDiff <= 0) {
      result[cur.bond.ticker] = null;
      continue;
    }
    const f1 = Math.pow(1 + (prev.realTIR ?? 0) / 100, prev.daysToMaturity / 365);
    const f2 = Math.pow(1 + (cur.realTIR ?? 0) / 100, cur.daysToMaturity / 365);
    const fwdReal = (Math.pow(f2 / f1, 365 / dDiff) - 1) * 100;
    result[cur.bond.ticker] = Number.isFinite(fwdReal) ? fwdReal : null;
  }

  return result;
}

// Los breakevens se resuelven por bisección (hasta 26 valuaciones completas por
// bono), y antes se recalculaban en cada tick de precios. Se cachean por
// identidad de (REM efectivo, escenario global): TurbonosApp los memoiza, así
// que mientras el escenario no cambie, la caché sirve tick tras tick. Al cambiar
// el escenario se crea un objeto nuevo y la caché vieja queda para el GC.
const breakevenCaches = new WeakMap<
  RemDefaults,
  WeakMap<ScenarioAssumptions, Map<string, unknown>>
>();
const BREAKEVEN_CACHE_LIMIT = 2_000;

function getBreakevenCache(
  rem: RemDefaults,
  globalScenario: ScenarioAssumptions
): Map<string, unknown> {
  let byScenario = breakevenCaches.get(rem);
  if (!byScenario) {
    byScenario = new WeakMap();
    breakevenCaches.set(rem, byScenario);
  }
  let cache = byScenario.get(globalScenario);
  if (!cache) {
    cache = new Map();
    byScenario.set(globalScenario, cache);
  }
  if (cache.size >= BREAKEVEN_CACHE_LIMIT) cache.clear();
  return cache;
}

function solveTamarBreakevenCached(
  v: BondValuation,
  targetFixedTeaPct: number,
  rem: RemDefaults,
  globalScenario: ScenarioAssumptions,
  valuationDateISO: string
): number | null {
  const q = v.quote;
  const key = [
    "tamar",
    v.bond.ticker,
    valuationDateISO,
    targetFixedTeaPct,
    v.marketPriceField,
    v.marketPrice,
    q?.bid,
    q?.ask,
    q?.mid,
    q?.last,
  ].join("|");
  const cache = getBreakevenCache(rem, globalScenario);
  if (cache.has(key)) return cache.get(key) as number | null;
  const res = solveTamarBreakeven(
    v,
    targetFixedTeaPct,
    rem,
    globalScenario,
    valuationDateISO
  );
  cache.set(key, res);
  return res;
}

/** El umbral de switch de un dual no depende del precio (valúa con quote: null). */
function solveDualSwitchThresholdCached(
  v: BondValuation,
  rem: RemDefaults,
  globalScenario: ScenarioAssumptions,
  valuationDateISO: string
): { threshold: number | null; condition: string } {
  const key = ["dual", v.bond.ticker, valuationDateISO].join("|");
  const cache = getBreakevenCache(rem, globalScenario);
  const hit = cache.get(key) as
    | { threshold: number | null; condition: string }
    | undefined;
  if (hit) return hit;
  const res = solveDualSwitchThreshold(v, rem, globalScenario, valuationDateISO);
  cache.set(key, res);
  return res;
}

function solveTamarBreakeven(
  v: BondValuation,
  targetFixedTeaPct: number,
  rem: RemDefaults,
  globalScenario: ScenarioAssumptions,
  valuationDateISO: string
): number | null {
  if (!v.quote || v.marketPrice === null || v.marketPrice <= 0) return null;

  const evalTeaAtFlatTamar = (tamarTna: number): number | null => {
    const flatScenario: ScenarioAssumptions = {
      ...globalScenario,
      monthly: globalScenario.monthly.map((m) => ({ ...m, tamarTNA: tamarTna })),
      longTerm: { ...globalScenario.longTerm, tamarTNA: tamarTna },
    };
    const res = valuateBond({
      bond: v.bond,
      rem,
      globalScenario: flatScenario,
      quote: v.quote,
      priceMode: v.marketPriceField === "bid" ? "bid" : v.marketPriceField === "mid" ? "mid" : "ask",
      valuationDateISO,
    });
    return res.impliedTEA;
  };

  let lo = 0;
  let hi = 150;
  const fLo = evalTeaAtFlatTamar(lo);
  const fHi = evalTeaAtFlatTamar(hi);
  if (fLo === null || fHi === null) return null;
  if (fLo > targetFixedTeaPct || fHi < targetFixedTeaPct) return null;

  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    const fMid = evalTeaAtFlatTamar(mid);
    if (fMid === null) return null;
    if (Math.abs(fMid - targetFixedTeaPct) < 0.01) return mid;
    if (fMid < targetFixedTeaPct) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  return (lo + hi) / 2;
}

function solveDualSwitchThreshold(
  v: BondValuation,
  rem: RemDefaults,
  globalScenario: ScenarioAssumptions,
  valuationDateISO: string
): { threshold: number | null; condition: string } {
  const isCerDual = v.bond.type === "DUAL_CER_TAMAR";
  const evalDiff = (monthlyPct: number): number | null => {
    const scenario: ScenarioAssumptions = {
      ...globalScenario,
      monthly: globalScenario.monthly.map((m) =>
        isCerDual
          ? { ...m, inflationMonthlyPct: monthlyPct }
          : { ...m, devalMonthlyPct: monthlyPct }
      ),
      longTerm: isCerDual
        ? { ...globalScenario.longTerm, inflationMonthlyPct: monthlyPct }
        : { ...globalScenario.longTerm, devalMonthlyPct: monthlyPct },
    };
    const res = valuateBond({
      bond: v.bond,
      rem,
      globalScenario: scenario,
      quote: null,
      priceMode: "ask",
      valuationDateISO,
    });
    if (!res.dualPayoff) return null;
    return res.dualPayoff.legA.nominalAmount - res.dualPayoff.legB.nominalAmount;
  };

  let lo = -2;
  let hi = 25;
  const fLo = evalDiff(lo);
  const fHi = evalDiff(hi);
  if (fLo === null || fHi === null) {
    return { threshold: null, condition: "—" };
  }
  if (fLo >= 0) {
    return {
      threshold: lo,
      condition: isCerDual
        ? "CER gana incluso con deflación"
        : "Dólar gana incluso sin devaluación",
    };
  }
  if (fHi <= 0) {
    return {
      threshold: null,
      condition: isCerDual
        ? "TAMAR gana salvo IPC > 25% mens."
        : "TAMAR gana salvo deval. > 25% mens.",
    };
  }

  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    const fMid = evalDiff(mid);
    if (fMid === null) break;
    if (Math.abs(fMid) < 1e-3) {
      lo = mid;
      hi = mid;
      break;
    }
    if (fMid < 0) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const threshold = (lo + hi) / 2;
  const condition = isCerDual
    ? `la inflación pase de ${fmtNumES(threshold, 2)}% por mes`
    : `el dólar suba más de ${fmtNumES(threshold, 2)}% por mes`;

  return { threshold, condition };
}

/** Bonares emitidos en 2026 (AO27, AO28, AO29, AN29): cupón de mercado y pago único al final. */
export const isNewBonar = (bond: BondCatalogItem) => bond.subType === "BONAR_2026";

/**
 * Plazo de un bono CER sobre su curva: la duration, que en un cero cupón es el plazo. TX28 y
 * DICP devuelven capital en cuotas; a su vencimiento se los comparaba con ceros mucho más largos.
 */
export function durationDays(v: Pick<BondValuation, "daysToMaturity" | "macaulayDuration" | "bond">): number {
  return v.bond.cashflows.length > 1 && v.macaulayDuration !== null && v.macaulayDuration > 0
    ? Math.round(v.macaulayDuration * 365)
    : v.daysToMaturity;
}

/** TIR de mercado menos la TIR que tendría el bono si cada flujo valiera lo que dice la curva (pb). */
function spreadToUsdCurveBps(
  v: BondValuation,
  curve: Pick<DiscountCurveResolver, "getUsdDiscountFactor">
): number | null {
  if (v.isAnomalousQuote || v.impliedTEA === null) return null;
  const flows = v.projectedFlows.filter((f) => f.daysFromSettlement > 0);
  const pv = flows.reduce(
    (s, f) => s + f.nominalAmount * curve.getUsdDiscountFactor(f.daysFromSettlement, v.bond.law, false).discountFactor,
    0
  );
  const model = pv > 0 ? computeImpliedTEA(flows, pv) : null;
  return model === null ? null : (v.impliedTEA - model) * 100;
}

/**
 * Orquesta toda la analítica cross-curva, breakevens, curvas ajustadas, spread de legislación y titulares.
 */
export function computeCrossCurveAnalytics(
  valuations: BondValuation[],
  rem: RemDefaults,
  globalScenario: ScenarioAssumptions,
  valuationDateISO: string,
  quotes?: Record<string, MarketQuote>,
  /** Unidades de los titulares. Las curvas y métricas no cambian. */
  display: { usd?: UsdYieldConvention; ars?: ArsYieldMetric } = {},
  /** Curva de mercado: con ella, el spread de cada soberano se mide flujo por flujo. */
  marketCurve?: Pick<DiscountCurveResolver, "getUsdDiscountFactor" | "getUsdHorizonDiscountFactor">
): CrossCurveAnalytics {
  const usdUnit = display.usd ?? "tea";
  const usdUnitText = usdUnit === "sa" ? "semestral" : "TEA";
  const valid = valuations.filter((v) => !v.isAnomalousQuote);

  const fixedVals = valid.filter((v) => v.bond.type === "FIXED");
  const cerVals = valid.filter((v) => v.bond.type === "CER");
  const tamarVals = valid.filter((v) => v.bond.type === "TAMAR");
  const dualVals = valid.filter(
    (v) => v.bond.type === "DUAL_CER_TAMAR" || v.bond.type === "DUAL_TAMAR_DL"
  );
  const dlVals = valid.filter((v) => v.bond.type === "DOLLAR_LINKED");
  const sovVals = valid.filter((v) => v.bond.type === "HARD_DOLLAR");
  const boprealVals = valid.filter((v) => v.bond.type === "BOPREAL");

  // Curvas ajustadas por familia
  const fixedTemCurve = fitYieldCurve(
    fixedVals
      .filter(
        (v) =>
          v.bond.cashflows.length === 1 &&
          v.impliedTEM !== null &&
          v.daysToMaturity > 0
      )
      .map((v) => ({
        ticker: v.bond.ticker,
        x: v.daysToMaturity,
        y: v.impliedTEM!,
        weight: v.tradedVolumeMoney ?? v.quote?.volume ?? 0,
      }))
  );

  const fixedTeaCurve = fitYieldCurve(
    fixedVals
      .filter(
        (v) =>
          v.bond.cashflows.length === 1 &&
          v.impliedTEA !== null &&
          v.daysToMaturity > 0
      )
      .map((v) => ({
        ticker: v.bond.ticker,
        x: v.daysToMaturity,
        y: v.impliedTEA!,
        weight: v.tradedVolumeMoney ?? v.quote?.volume ?? 0,
      }))
  );

  const cerRealCurve = fitYieldCurve(
    cerVals
      .filter((v) => v.realTIR !== null && v.daysToMaturity > 0)
      .map((v) => ({
        ticker: v.bond.ticker,
        x: durationDays(v),
        y: v.realTIR!,
        weight: v.tradedVolumeMoney ?? v.quote?.volume ?? 0,
      }))
  );

  const sovereignArgCurve = fitYieldCurve(
    sovVals
      .filter(
        (v) =>
          v.bond.law === "ARG" &&
          !isNewBonar(v.bond) &&
          v.impliedTEA !== null &&
          v.modifiedDuration !== null &&
          v.modifiedDuration > 0
      )
      .map((v) => ({
        ticker: v.bond.ticker,
        x: v.modifiedDuration!,
        y: v.impliedTEA!,
        weight: v.tradedVolumeMoney ?? v.quote?.volume ?? 0,
      }))
  );

  const sovereignNyCurve = fitYieldCurve(
    sovVals
      .filter(
        (v) =>
          v.bond.law === "NY" &&
          v.impliedTEA !== null &&
          v.modifiedDuration !== null &&
          v.modifiedDuration > 0
      )
      .map((v) => ({
        ticker: v.bond.ticker,
        x: v.modifiedDuration!,
        y: v.impliedTEA!,
        weight: v.tradedVolumeMoney ?? v.quote?.volume ?? 0,
      }))
  );

  const boprealCurve = fitYieldCurve(
    boprealVals
      .filter(
        (v) =>
          v.impliedTEA !== null &&
          v.modifiedDuration !== null &&
          v.modifiedDuration > 0
      )
      .map((v) => ({
        ticker: v.bond.ticker,
        x: v.modifiedDuration!,
        y: v.impliedTEA!,
        weight: v.tradedVolumeMoney ?? v.quote?.volume ?? 0,
      }))
  );

  const tamarCurve = fitYieldCurve(
    tamarVals
      .filter((v) => v.impliedTEA !== null && v.daysToMaturity > 0)
      .map((v) => ({
        ticker: v.bond.ticker,
        x: v.daysToMaturity,
        y: v.impliedTEA!,
        weight: v.tradedVolumeMoney ?? v.quote?.volume ?? 0,
      }))
  );

  const dualCurve = fitYieldCurve(
    dualVals
      .filter((v) => v.impliedTEA !== null && v.daysToMaturity > 0)
      .map((v) => ({
        ticker: v.bond.ticker,
        x: v.daysToMaturity,
        y: v.impliedTEA!,
        weight: v.tradedVolumeMoney ?? v.quote?.volume ?? 0,
      }))
  );

  const dlCurve = fitYieldCurve(
    dlVals
      .filter((v) => v.usdOfficialTIR !== null && v.daysToMaturity > 0)
      .map((v) => ({
        ticker: v.bond.ticker,
        x: v.daysToMaturity,
        y: v.usdOfficialTIR!,
        weight: v.tradedVolumeMoney ?? v.quote?.volume ?? 0,
      }))
  );

  const lecapForwards = computeLecapForwardMatrix(fixedVals);
  const cerConsecutiveForwards = computeCerConsecutiveForwards(cerVals);

  const fixedZeros = fixedVals.filter(
    (v) => v.bond.cashflows.length === 1 && v.impliedTEA !== null
  );
  const maxFixedDays =
    fixedZeros.length > 0
      ? Math.max(...fixedZeros.map((v) => v.daysToMaturity))
      : 0;

  // Spread de legislación AL vs GD
  const pairs: Array<[string, string]> = [
    ["AL29", "GD29"],
    ["AL30", "GD30"],
    ["AL35", "GD35"],
    ["AE38", "GD38"],
    ["AL41", "GD41"],
  ];
  const byTicker = new Map(valuations.map((v) => [v.bond.ticker, v]));
  const legislationSpreads: number[] = [];
  const legSpreadByTicker: Record<string, number> = {};

  for (const [argTk, nyTk] of pairs) {
    const a = byTicker.get(argTk);
    const n = byTicker.get(nyTk);
    if (a?.impliedTEA != null && n?.impliedTEA != null) {
      const bps = (a.impliedTEA - n.impliedTEA) * 100;
      legislationSpreads.push(bps);
      legSpreadByTicker[argTk] = bps;
      legSpreadByTicker[nyTk] = -bps;
    }
  }
  const medianLegislationSpreadBps = median(legislationSpreads);

  const floatingMargins = computeFloatingMargins(valuations, rem, valuationDateISO);

  const metricsByTicker: Record<string, CrossCurveBondMetrics> = {};

  for (const v of valuations) {
    const tk = v.bond.ticker;
    let spreadVsCurveBps: number | null = null;
    let forwardToNextPct: number | null = null;
    let breakevenPct: number | null = null;
    let spreadVsFixedPct: number | null = null;
    let dualSwitchCondition: string | undefined;
    let dualSwitchThresholdPct: number | null | undefined;

    if (v.bond.type === "FIXED") {
      spreadVsCurveBps = fixedTemCurve.spreadBpsByTicker[tk] ?? null;
      const atPut = atPutHorizon(v);
      if (atPut.putHorizon && atPut.impliedTEM !== null && atPut.daysToMaturity <= maxFixedDays) {
        const curveTem = fixedTemCurve.predict(atPut.daysToMaturity);
        if (curveTem !== null) spreadVsCurveBps = (atPut.impliedTEM - curveTem) * 100;
      }
      forwardToNextPct = lecapForwards.consecutiveForwardByTicker[tk] ?? null;
    } else if (v.bond.type === "CER") {
      spreadVsCurveBps = cerRealCurve.spreadBpsByTicker[tk] ?? null;
      forwardToNextPct = cerConsecutiveForwards[tk] ?? null;
      if (maxFixedDays > 0 && v.daysToMaturity <= maxFixedDays + 45 && v.realTIR !== null) {
        const fixedTea = fixedTeaCurve.predict(v.daysToMaturity);
        if (fixedTea !== null && 1 + v.realTIR / 100 > 0) {
          breakevenPct =
            (Math.pow((1 + fixedTea / 100) / (1 + v.realTIR / 100), 1 / 12) - 1) *
            100;
          if (v.impliedTEA !== null) {
            spreadVsFixedPct = v.impliedTEA - fixedTea;
          }
        }
      }
    } else if (v.bond.type === "TAMAR") {
      spreadVsCurveBps = tamarCurve.spreadBpsByTicker[tk] ?? null;
      if (maxFixedDays > 0 && v.daysToMaturity <= maxFixedDays + 45) {
        const fixedTea = fixedTeaCurve.predict(v.daysToMaturity);
        if (fixedTea !== null) {
          breakevenPct = solveTamarBreakevenCached(
            v,
            fixedTea,
            rem,
            globalScenario,
            valuationDateISO
          );
          if (v.impliedTEA !== null) {
            spreadVsFixedPct = v.impliedTEA - fixedTea;
          }
        }
      }
    } else if (v.bond.type === "DUAL_CER_TAMAR" || v.bond.type === "DUAL_TAMAR_DL") {
      spreadVsCurveBps = dualCurve.spreadBpsByTicker[tk] ?? null;
      const dualRes = solveDualSwitchThresholdCached(
        v,
        rem,
        globalScenario,
        valuationDateISO
      );
      dualSwitchCondition = dualRes.condition;
      dualSwitchThresholdPct = dualRes.threshold;
      breakevenPct = dualRes.threshold;
    } else if (v.bond.type === "DOLLAR_LINKED") {
      spreadVsCurveBps = dlCurve.spreadBpsByTicker[tk] ?? null;
      if (
        maxFixedDays > 0 &&
        v.daysToMaturity <= maxFixedDays + 45 &&
        v.usdOfficialTIR !== null
      ) {
        const fixedTea = fixedTeaCurve.predict(v.daysToMaturity);
        if (fixedTea !== null && 1 + v.usdOfficialTIR / 100 > 0) {
          breakevenPct =
            (Math.pow(
              (1 + fixedTea / 100) / (1 + v.usdOfficialTIR / 100),
              1 / 12
            ) -
              1) *
            100;
          if (v.impliedTEA !== null) {
            spreadVsFixedPct = v.impliedTEA - fixedTea;
          }
        }
      }
    } else if (v.bond.type === "HARD_DOLLAR") {
      spreadVsCurveBps = marketCurve?.getUsdHorizonDiscountFactor
        ? spreadToUsdCurveBps(v, marketCurve)
        : v.bond.law === "NY"
          ? (sovereignNyCurve.spreadBpsByTicker[tk] ?? null)
          : (sovereignArgCurve.spreadBpsByTicker[tk] ?? null);
    } else if (v.bond.type === "BOPREAL") {
      spreadVsCurveBps = boprealCurve.spreadBpsByTicker[tk] ?? null;
    }

    metricsByTicker[tk] = {
      ticker: tk,
      spreadVsCurveBps,
      forwardToNextPct,
      breakevenPct,
      spreadVsFixedPct,
      dualSwitchCondition,
      dualSwitchThresholdPct,
      legislationSpreadBps: legSpreadByTicker[tk] ?? null,
      marketMarginPct: floatingMargins[tk]?.marginPct ?? null,
      cerLegRealPct: floatingMargins[tk]?.cerLegRealPct ?? null,
    };
  }

  // Estadísticas curva Soberana
  const sovWithTir = sovVals.filter((v) => v.impliedTEA !== null);
  const shortSov = sovWithTir.filter(
    (v) => v.modifiedDuration !== null && v.modifiedDuration < 2.5
  );
  const longSov = sovWithTir.filter(
    (v) => v.modifiedDuration !== null && v.modifiedDuration >= 2.5
  );
  let totalVolumeARS = 0;
  for (const v of sovVals) {
    const qArs = quotes?.[v.bond.ticker];
    const pxArs = pickRefPrice(qArs);
    if (qArs?.volume && pxArs !== null) {
      totalVolumeARS += (qArs.volume * pxArs) / 100;
    } else if (v.tradedVolumeMoney !== null) {
      totalVolumeARS += v.tradedVolumeMoney;
    }
  }

  const sovereignStats: SovereignCurveStats = {
    medianTirPct: median(sovWithTir.map((v) => v.impliedTEA!)),
    medianDuration: median(
      sovVals
        .filter((v) => v.modifiedDuration !== null)
        .map((v) => v.modifiedDuration!)
    ),
    medianParityPct: median(
      sovVals.filter((v) => v.parityPct !== null).map((v) => v.parityPct!)
    ),
    totalVolumeARS,
    shortLegTirPct: median(shortSov.map((v) => v.impliedTEA!)),
    longLegTirPct: median(longSov.map((v) => v.impliedTEA!)),
    medianLegislationSpreadBps,
  };

  // Titulares editoriales automáticos
  const sovUp = sovVals.filter((v) => (v.quote?.pctChange ?? 0) > 0).length;
  const sovCount = sovVals.filter((v) => v.quote?.pctChange != null).length;
  const sovHeadline =
    sovereignStats.medianTirPct !== null
      ? `TIR mediana ${fmtNumES(teaToUnit(sovereignStats.medianTirPct, usdUnit), 2)}% ${usdUnitText} · Spread Ley ARG/NY ${medianLegislationSpreadBps !== null ? `${Math.round(medianLegislationSpreadBps)} pb` : "—"}${sovCount > 0 ? ` · subieron ${sovUp} de ${sovCount}` : ""}`
      : "Cargando cotizaciones soberanas en vivo…";

  const bopTirs = boprealVals
    .filter((v) => v.impliedTEA !== null)
    .map((v) => teaToUnit(v.impliedTEA!, usdUnit));
  const bopHeadline =
    bopTirs.length > 0
      ? `Rinden entre ${fmtNumES(Math.min(...bopTirs), 2)}% y ${fmtNumES(Math.max(...bopTirs), 2)}% ${usdUnitText} · comparados contra curva Tesoro Ley ARG`
      : "Cargando cotizaciones BOPREAL en vivo…";

  const fixedUnit = display.ars ?? "tem";
  const fixedRates = fixedZeros
    .filter((v) => v.impliedTEA !== null)
    .map((v) => teaToUnit(v.impliedTEA!, fixedUnit));
  const fixedUp = fixedZeros.filter((v) => (v.quote?.pctChange ?? 0) > 0).length;
  const fixedHeadline =
    fixedRates.length > 0
      ? `Curva en ${fmtNumES(Math.min(...fixedRates), 2)}%–${fmtNumES(Math.max(...fixedRates), 2)}% ${ARS_METRIC_LABEL[fixedUnit]} · subieron ${fixedUp} de ${fixedZeros.length} letras`
      : "Cargando curva de LECAP y BONCAP en vivo…";

  // El empate no depende del escenario. Contar cuántos "le ganan a la fija" sí: con la curva de
  // mercado, la inflación sale de estos mismos bonos y la cuenta no decía nada.
  const breakevenRange = (vals: BondValuation[]) => {
    const be = vals.map((v) => metricsByTicker[v.bond.ticker]?.breakevenPct).filter((x) => x != null);
    if (be.length === 0) return "—";
    const [lo, hi] = [fmtNumES(Math.min(...be), 2), fmtNumES(Math.max(...be), 2)];
    return lo === hi ? `de ${lo}% mensual` : `de ${lo}% a ${hi}% mensual`;
  };
  const cerComp = cerVals.filter(
    (v) => metricsByTicker[v.bond.ticker]?.spreadVsFixedPct != null
  );
  const cerLongTirs = cerVals
    .filter((v) => v.daysToMaturity > 365 && v.realTIR !== null)
    .map((v) => v.realTIR!);
  const cerHeadline =
    cerComp.length > 0
      ? `Empatan con la tasa fija con inflación ${breakevenRange(cerComp)}${cerLongTirs.length > 0 ? ` · tramo largo en ${fmtNumES(median(cerLongTirs) ?? 0, 2)}% real` : ""}`
      : cerLongTirs.length > 0
        ? `Tramo largo rinde ${fmtNumES(median(cerLongTirs) ?? 0, 2)}% real sobre CER`
        : "Cargando curva CER en vivo…";

  const tamarUnit = display.ars ?? "tea";
  const tamarTirs = tamarVals
    .filter((v) => v.impliedTEA !== null)
    .map((v) => teaToUnit(v.impliedTEA!, tamarUnit));
  const tamarBe = tamarVals
    .map((v) => ({
      tk: v.bond.ticker,
      be: metricsByTicker[v.bond.ticker]?.breakevenPct,
    }))
    .filter((x): x is { tk: string; be: number } => x.be != null)
    .slice(0, 3);
  const tamarHeadline =
    tamarTirs.length > 0
      ? `Rinden entre ${fmtNumES(Math.min(...tamarTirs), 1)}% y ${fmtNumES(Math.max(...tamarTirs), 1)}% ${ARS_METRIC_LABEL[tamarUnit]}${tamarBe.length > 0 ? ` · empate fija: ${tamarBe.map((x) => `${x.tk} ${fmtNumES(x.be, 1)}%`).join(" / ")}` : ""}`
      : "Cargando curva TAMAR en vivo…";

  const cerDualBe = dualVals
    .filter(
      (v) =>
        v.bond.type === "DUAL_CER_TAMAR" &&
        metricsByTicker[v.bond.ticker]?.dualSwitchThresholdPct != null
    )
    .map((v) => metricsByTicker[v.bond.ticker].dualSwitchThresholdPct!);
  const dlDual = dualVals.find((v) => v.bond.type === "DUAL_TAMAR_DL");
  const dlDualBe = dlDual
    ? metricsByTicker[dlDual.bond.ticker]?.dualSwitchThresholdPct
    : null;
  const dualHeadline =
    cerDualBe.length > 0
      ? `Duales CER/TAMAR pagan TAMAR hasta ~${fmtNumES(median(cerDualBe) ?? 0, 2)}% IPC mens.${dlDualBe != null ? ` · TMVE8 hasta ${fmtNumES(dlDualBe, 2)}% deval.` : ""}`
      : "Cargando bonos Duales en vivo…";

  const dlComp = dlVals.filter(
    (v) => metricsByTicker[v.bond.ticker]?.spreadVsFixedPct != null
  );
  const dlHeadline =
    dlComp.length > 0
      ? `Empatan con la tasa fija si el dólar oficial sube ${breakevenRange(dlComp)}`
      : dlVals.some((v) => v.usdOfficialTIR !== null)
        ? "Curva Dólar Linked sobre TC Mayorista A3500 en vivo"
        : "Cargando curva Dólar Linked en vivo…";

  const headlinesByFamily: Record<FamilyKey, string> = {
    SOBERANOS: sovHeadline,
    BOPREAL: bopHeadline,
    PROVINCIALES: "17 bonos provinciales líquidos · cotizaciones en vivo (ARS / USD MEP)",
    CORPORATES: "TIR, peor caso por rescate y spread contra el Tesoro de EE.UU.",
    FIXED: fixedHeadline,
    TAMAR: tamarHeadline,
    DUAL: dualHeadline,
    CER: cerHeadline,
    DL: dlHeadline,
  };

  return {
    metricsByTicker,
    fixedTemCurve,
    fixedTeaCurve,
    cerRealCurve,
    sovereignArgCurve,
    sovereignNyCurve,
    boprealCurve,
    tamarCurve,
    dualCurve,
    dlCurve,
    lecapForwards,
    cerConsecutiveForwards,
    sovereignStats,
    headlinesByFamily,
  };
}
