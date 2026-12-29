/**
 * Pairs Trading y Valor Relativo Estadístico (Stat-Arb) para acciones argentinas y CEDEARs en USD CCL.
 *
 * Econometría implementada sin cajas negras:
 * - Regresión OLS en log-precios: ln(P_A) = α + β · ln(P_B) + s_t (o β = 1 en modo dollar-neutral).
 * - Test de cointegración de Engle-Granger (ADF con rezago p = 1 sobre el residuo s_t),
 *   evaluado contra valores críticos de MacKinnon para 2 variables (más exigentes que DF simple).
 * - Vida media Ornstein-Uhlenbeck (τ½ = -ln(2) / ln(1 + λ) en ruedas).
 * - Exponente de Hurst por varianza multi-rezago (Var(Δ_τ s) ∝ τ^{2H}).
 * - Z-score rolling y chequeo de estabilidad de correlación (60 ruedas vs ventana completa).
 *
 * Módulo puro: sin React, Next, red ni variables de entorno.
 */
import type { EquityList } from "@/types/equity";
import type { LevelPoint } from "./riskProfile";

export type PairGroupId = "bancos_ar" | "energia_ar" | "holdings_ar" | "globales_cedear";

export interface EquityPairDef {
  id: string;
  group: PairGroupId;
  label: string;
  rationale: string;
  listA: EquityList;
  symbolA: string;
  listB: EquityList;
  symbolB: string;
}

export const PAIR_GROUPS: ReadonlyArray<{ id: PairGroupId; label: string }> = [
  { id: "bancos_ar", label: "Bancos AR" },
  { id: "energia_ar", label: "Energía y Utilities AR" },
  { id: "holdings_ar", label: "Holdings y Locales" },
  { id: "globales_cedear", label: "Pares Globales (CEDEARs)" },
];

export const CURATED_EQUITY_PAIRS: readonly EquityPairDef[] = [
  { id: "ggal-bma", group: "bancos_ar", label: "GGAL / BMA", rationale: "Dos mayores bancos privados locales, mismo ciclo de crédito y tasas", listA: "stocks", symbolA: "GGAL", listB: "stocks", symbolB: "BMA" },
  { id: "ggal-bbar", group: "bancos_ar", label: "GGAL / BBAR", rationale: "Bancos universales locales con ADR en NYSE", listA: "stocks", symbolA: "GGAL", listB: "stocks", symbolB: "BBAR" },
  { id: "bma-supv", group: "bancos_ar", label: "BMA / SUPV", rationale: "Banco grande vs banco mediano de mayor beta", listA: "stocks", symbolA: "BMA", listB: "stocks", symbolB: "SUPV" },
  { id: "ypfd-pamp", group: "energia_ar", label: "YPFD / PAMP", rationale: "Integrada estatal vs generadora/productora privada de gas y petróleo", listA: "stocks", symbolA: "YPFD", listB: "stocks", symbolB: "PAMP" },
  { id: "tgsu2-tgno4", group: "energia_ar", label: "TGSU2 / TGNO4", rationale: "Transportadoras de gas reguladas (Sur vs Norte)", listA: "stocks", symbolA: "TGSU2", listB: "stocks", symbolB: "TGNO4" },
  { id: "cepu-edn", group: "energia_ar", label: "CEPU / EDN", rationale: "Generación vs distribución eléctrica argentina", listA: "stocks", symbolA: "CEPU", listB: "stocks", symbolB: "EDN" },
  { id: "pamp-cepu", group: "energia_ar", label: "PAMP / CEPU", rationale: "Generación eléctrica privada y gas en Argentina", listA: "stocks", symbolA: "PAMP", listB: "stocks", symbolB: "CEPU" },
  { id: "cres-irsa", group: "holdings_ar", label: "CRES / IRSA", rationale: "Holding controlante (Cresud) vs controlada inmobiliaria (IRSA)", listA: "stocks", symbolA: "CRES", listB: "stocks", symbolB: "IRSA" },
  { id: "cvh-teco2", group: "holdings_ar", label: "CVH / TECO2", rationale: "Holding Cablevisión vs operativa Telecom Argentina", listA: "stocks", symbolA: "CVH", listB: "stocks", symbolB: "TECO2" },
  { id: "alua-txar", group: "holdings_ar", label: "ALUA / TXAR", rationale: "Industriales exportadoras ligadas al tipo de cambio real (aluminio vs acero)", listA: "stocks", symbolA: "ALUA", listB: "stocks", symbolB: "TXAR" },
  { id: "ko-pep", group: "globales_cedear", label: "KO / PEP", rationale: "Consumo masivo global, bebidas", listA: "cedears", symbolA: "KO", listB: "cedears", symbolB: "PEP" },
  { id: "v-ma", group: "globales_cedear", label: "V / MA", rationale: "Redes globales de medios de pago", listA: "cedears", symbolA: "V", listB: "cedears", symbolB: "MA" },
  { id: "googl-meta", group: "globales_cedear", label: "GOOGL / META", rationale: "Publicidad digital y plataformas de gran capitalización", listA: "cedears", symbolA: "GOOGL", listB: "cedears", symbolB: "META" },
  { id: "xom-cvx", group: "globales_cedear", label: "XOM / CVX", rationale: "Petroleras integradas de EE.UU.", listA: "cedears", symbolA: "XOM", listB: "cedears", symbolB: "CVX" },
  { id: "itub-bbd", group: "globales_cedear", label: "ITUB / BBD", rationale: "Bancos privados líderes de Brasil", listA: "cedears", symbolA: "ITUB", listB: "cedears", symbolB: "BBD" },
  { id: "pbr-vist", group: "globales_cedear", label: "PBR / VIST", rationale: "Upstream petróleo LatAm (Brasil vs Vaca Muerta)", listA: "cedears", symbolA: "PBR", listB: "cedears", symbolB: "VIST" },
  { id: "meli-nu", group: "globales_cedear", label: "MELI / NU", rationale: "Fintech y ecosistema digital líder de América Latina", listA: "cedears", symbolA: "MELI", listB: "cedears", symbolB: "NU" },
];

export const MIN_PAIR_OBSERVATIONS = 60;
export const RECOMMENDED_PAIR_OBSERVATIONS = 120;

export type HedgeMode = "ols" | "dollar_neutral";
export type CointegrationLevel = "1%" | "5%" | "10%" | "no";

export interface PairPoint {
  date: string;
  /** Spread logarítmico expresado en % aproximado (`s_t * 100`). */
  spreadPct: number;
  zScore: number | null;
  priceA: number;
  priceB: number;
}

export interface PairAnalysis {
  id: string;
  label: string;
  group?: PairGroupId;
  rationale?: string;
  symbolA: string;
  symbolB: string;
  listA: EquityList;
  listB: EquityList;
  hedgeMode: HedgeMode;
  zWindow: number;
  observations: number;
  startDate: string;
  endDate: string;
  alpha: number;
  /** Razón de cobertura β: 1 unidad de A se cubre con β unidades (en dólares) de B. */
  hedgeBeta: number;
  rSquaredPrice: number | null;
  /** Último Z-score sobre la ventana rolling `zWindow`. Positivo = A caro vs B. */
  currentZ: number | null;
  /** Desvío porcentual del último spread respecto a la media rolling. */
  currentSpreadDevPct: number | null;
  /** Estadístico t del test ADF (p=1) sobre el residuo de cointegración. */
  adfTStat: number | null;
  /** Nivel de significancia Engle-Granger (MacKinnon 2 variables): 1%, 5%, 10% o "no". */
  cointegration: CointegrationLevel;
  /** Vida media Ornstein-Uhlenbeck en ruedas. null si no revierte (λ ≥ 0). */
  halfLifeDays: number | null;
  /** Exponente de Hurst (< 0.45 reversión, ~0.5 caminata aleatoria, > 0.55 tendencia). */
  hurst: number | null;
  /** Correlación de retornos diarios en toda la muestra y en las últimas 60 ruedas. */
  corrFull: number | null;
  corr60: number | null;
  /** Alerta de quiebre si la correlación reciente cayó fuerte frente a la histórica. */
  correlationBreak: boolean;
  /** Volatilidad anualizada del spread en %. */
  spreadAnnualVolPct: number | null;
  /** Puntos alineados para graficar el spread y su Z-score. */
  series: PairPoint[];
  warnings: string[];
}

/** Resuelve un sistema lineal A·x = b por eliminación gaussiana con pivoteo parcial. */
export function solveLinearSystem(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    }
    if (Math.abs(M[pivot][col]) < 1e-12) return null;
    if (pivot !== col) [M[col], M[pivot]] = [M[pivot], M[col]];
    const diag = M[col][col];
    for (let j = col; j <= n; j++) M[col][j] /= diag;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let j = col; j <= n; j++) M[r][j] -= factor * M[col][j];
    }
  }
  return M.map((row) => row[n]);
}

/** Invierte una matriz cuadrada n×n por Gauss-Jordan con pivoteo parcial. */
export function invertMatrix(A: number[][]): number[][] | null {
  const n = A.length;
  const M = A.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    }
    if (Math.abs(M[pivot][col]) < 1e-12) return null;
    if (pivot !== col) [M[col], M[pivot]] = [M[pivot], M[col]];
    const diag = M[col][col];
    for (let j = 0; j < 2 * n; j++) M[col][j] /= diag;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let j = 0; j < 2 * n; j++) M[r][j] -= factor * M[col][j];
    }
  }
  return M.map((row) => row.slice(n));
}

function pearson(xs: readonly number[], ys: readonly number[]): number | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 10) return null;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += xs[i];
    my += ys[i];
  }
  mx /= n;
  my /= n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  if (sxx <= 0 || syy <= 0) return null;
  return sxy / Math.sqrt(sxx * syy);
}

/**
 * Test ADF (p = 1) sobre el spread `s`:
 *   Δs_t = c + γ · s_{t-1} + δ · Δs_{t-1} + u_t
 * Devuelve el estadístico t de γ y la clasificación según valores críticos de MacKinnon (2010)
 * para residuos de cointegración de 2 variables (con constante, sin tendencia).
 */
export function adfTestResidual(spread: readonly number[]): { tStat: number | null; level: CointegrationLevel } {
  const n = spread.length;
  if (n < 25) return { tStat: null, level: "no" };

  // Filas para t = 2 .. n-1
  const m = n - 2;
  const X: number[][] = [];
  const y: number[] = [];
  for (let t = 2; t < n; t++) {
    const ds = spread[t] - spread[t - 1];
    const dsPrev = spread[t - 1] - spread[t - 2];
    X.push([1, spread[t - 1], dsPrev]);
    y.push(ds);
  }

  // XtX (3x3) y Xty (3)
  const XtX = Array.from({ length: 3 }, () => [0, 0, 0]);
  const Xty = [0, 0, 0];
  for (let i = 0; i < m; i++) {
    for (let r = 0; r < 3; r++) {
      Xty[r] += X[i][r] * y[i];
      for (let c = 0; c < 3; c++) XtX[r][c] += X[i][r] * X[i][c];
    }
  }

  const inv = invertMatrix(XtX);
  if (!inv) return { tStat: null, level: "no" };
  const beta = [0, 1, 2].map((r) => inv[r][0] * Xty[0] + inv[r][1] * Xty[1] + inv[r][2] * Xty[2]);

  let rss = 0;
  for (let i = 0; i < m; i++) {
    const fitted = beta[0] + beta[1] * X[i][1] + beta[2] * X[i][2];
    const e = y[i] - fitted;
    rss += e * e;
  }
  const dof = m - 3;
  if (dof <= 0) return { tStat: null, level: "no" };
  const sigma2 = rss / dof;
  const varGamma = sigma2 * inv[1][1];
  if (!(varGamma > 0)) return { tStat: null, level: "no" };

  const tStat = beta[1] / Math.sqrt(varGamma);
  // Valores críticos aproximados de MacKinnon (2010) para Engle-Granger (N=2, constante, T≈m):
  // c(p) = β_∞ + β_1 / T + β_2 / T^2
  const crit1 = -3.8964 - 10.9519 / m - 22.527 / (m * m);
  const crit5 = -3.3361 - 6.1101 / m - 6.823 / (m * m);
  const crit10 = -3.0445 - 4.2412 / m - 2.720 / (m * m);

  const level: CointegrationLevel =
    tStat <= crit1 ? "1%" : tStat <= crit5 ? "5%" : tStat <= crit10 ? "10%" : "no";

  return { tStat, level };
}

/** Vida media Ornstein-Uhlenbeck (en ruedas) a partir de Δs_t = c + λ·s_{t-1} + ε_t. */
export function ornsteinUhlenbeckHalfLife(spread: readonly number[]): number | null {
  const n = spread.length;
  if (n < 15) return null;
  let mx = 0;
  let my = 0;
  const m = n - 1;
  for (let t = 1; t < n; t++) {
    mx += spread[t - 1];
    my += spread[t] - spread[t - 1];
  }
  mx /= m;
  my /= m;
  let sxx = 0;
  let sxy = 0;
  for (let t = 1; t < n; t++) {
    const dx = spread[t - 1] - mx;
    const dy = spread[t] - spread[t - 1] - my;
    sxx += dx * dx;
    sxy += dx * dy;
  }
  if (!(sxx > 0)) return null;
  const lambda = sxy / sxx;
  if (!(lambda < -1e-6)) return null;
  const phi = 1 + lambda;
  if (!(phi > 0 && phi < 1)) return null;
  const hl = -Math.log(2) / Math.log(phi);
  return Number.isFinite(hl) && hl > 0 && hl < 10_000 ? hl : null;
}

/**
 * Exponente de Hurst por varianza multi-rezago: Var(s_{t+τ} - s_t) ∝ τ^{2H}.
 * Estable en muestras de 60 a 500 ruedas diarias.
 */
export function hurstExponent(spread: readonly number[]): number | null {
  const n = spread.length;
  const maxLag = Math.min(32, Math.floor(n / 4));
  const candidateLags = [2, 3, 4, 6, 8, 12, 16, 24, 32].filter((l) => l <= maxLag);
  if (candidateLags.length < 4) return null;

  const xs: number[] = [];
  const ys: number[] = [];
  for (const lag of candidateLags) {
    const count = n - lag;
    let sum = 0;
    for (let i = lag; i < n; i++) sum += spread[i] - spread[i - lag];
    const mean = sum / count;
    let varSum = 0;
    for (let i = lag; i < n; i++) {
      const d = spread[i] - spread[i - lag] - mean;
      varSum += d * d;
    }
    const variance = varSum / count;
    if (!(variance > 1e-18)) continue;
    xs.push(Math.log(lag));
    ys.push(Math.log(variance));
  }
  if (xs.length < 4) return null;

  const mx = xs.reduce((s, v) => s + v, 0) / xs.length;
  const my = ys.reduce((s, v) => s + v, 0) / ys.length;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < xs.length; i++) {
    sxx += (xs[i] - mx) ** 2;
    sxy += (xs[i] - mx) * (ys[i] - my);
  }
  if (!(sxx > 0)) return null;
  const h = sxy / sxx / 2;
  return Number.isFinite(h) ? Math.max(0, Math.min(1, h)) : null;
}

export function analyzeEquityPair(input: {
  id: string;
  label: string;
  group?: PairGroupId;
  rationale?: string;
  symbolA: string;
  symbolB: string;
  listA: EquityList;
  listB: EquityList;
  seriesA: readonly LevelPoint[];
  seriesB: readonly LevelPoint[];
  hedgeMode?: HedgeMode;
  zWindow?: number;
}): PairAnalysis | null {
  const { id, label, group, rationale, symbolA, symbolB, listA, listB, seriesA, seriesB } = input;
  const hedgeMode = input.hedgeMode ?? "ols";
  const requestedWindow = input.zWindow ?? 60;

  const mapB = new Map<string, number>();
  for (const p of seriesB) {
    if (p.value !== null && Number.isFinite(p.value) && p.value > 0) mapB.set(p.date, p.value);
  }
  const common: Array<{ date: string; a: number; b: number; la: number; lb: number }> = [];
  for (const p of seriesA) {
    if (p.value === null || !Number.isFinite(p.value) || !(p.value > 0)) continue;
    const bVal = mapB.get(p.date);
    if (bVal === undefined) continue;
    common.push({ date: p.date, a: p.value, b: bVal, la: Math.log(p.value), lb: Math.log(bVal) });
  }

  const n = common.length;
  if (n < MIN_PAIR_OBSERVATIONS) return null;

  // OLS en log-precios o hedge dollar-neutral (β = 1)
  const mA = common.reduce((s, p) => s + p.la, 0) / n;
  const mB = common.reduce((s, p) => s + p.lb, 0) / n;
  let sBB = 0;
  let sAA = 0;
  let sAB = 0;
  for (const p of common) {
    const da = p.la - mA;
    const db = p.lb - mB;
    sBB += db * db;
    sAA += da * da;
    sAB += da * db;
  }

  let hedgeBeta = 1;
  let alpha = mA - mB;
  let rSquaredPrice: number | null = null;
  if (hedgeMode === "ols" && sBB > 0) {
    hedgeBeta = sAB / sBB;
    alpha = mA - hedgeBeta * mB;
  }
  if (sAA > 0) {
    const rss = common.reduce((s, p) => {
      const r = p.la - (alpha + hedgeBeta * p.lb);
      return s + r * r;
    }, 0);
    rSquaredPrice = Math.max(0, 1 - rss / sAA);
  }

  const spread = common.map((p) => p.la - (alpha + hedgeBeta * p.lb));
  const zWindow = Math.max(20, Math.min(requestedWindow, n));

  let lastMean = 0;
  const points: PairPoint[] = common.map((p, i) => {
    let zScore: number | null = null;
    if (i + 1 >= zWindow) {
      let sum = 0;
      for (let k = i - zWindow + 1; k <= i; k++) sum += spread[k];
      const mean = sum / zWindow;
      let varSum = 0;
      for (let k = i - zWindow + 1; k <= i; k++) varSum += (spread[k] - mean) ** 2;
      const sd = Math.sqrt(varSum / (zWindow - 1));
      if (sd > 1e-10) zScore = (spread[i] - mean) / sd;
      if (i === n - 1) lastMean = mean;
    }
    return {
      date: p.date,
      spreadPct: spread[i] * 100,
      zScore,
      priceA: p.a,
      priceB: p.b,
    };
  });

  // Retornos diarios para correlación y volatilidad anualizada del spread
  const retA: number[] = [];
  const retB: number[] = [];
  const dSpread: number[] = [];
  for (let i = 1; i < n; i++) {
    retA.push(common[i].la - common[i - 1].la);
    retB.push(common[i].lb - common[i - 1].lb);
    dSpread.push(spread[i] - spread[i - 1]);
  }

  const corrFull = pearson(retA, retB);
  const corr60 = retA.length >= 60 ? pearson(retA.slice(-60), retB.slice(-60)) : corrFull;
  const correlationBreak =
    corr60 !== null && corrFull !== null && (corr60 < corrFull - 0.25 || (corrFull >= 0.5 && corr60 < 0.35));

  const dMean = dSpread.reduce((s, v) => s + v, 0) / dSpread.length;
  const dVar = dSpread.reduce((s, v) => s + (v - dMean) ** 2, 0) / Math.max(1, dSpread.length - 1);
  const spreadAnnualVolPct = Math.sqrt(dVar * 252) * 100;

  const { tStat: adfTStat, level: cointegration } = adfTestResidual(spread);
  const halfLifeDays = ornsteinUhlenbeckHalfLife(spread);
  const hurst = hurstExponent(spread);

  const warnings: string[] = [];
  if (n < RECOMMENDED_PAIR_OBSERVATIONS) {
    warnings.push(`Muestra corta (${n} ruedas): el test de cointegración pierde potencia por debajo de ${RECOMMENDED_PAIR_OBSERVATIONS} ruedas.`);
  }
  if (cointegration === "no") {
    warnings.push("No supera el test de cointegración Engle-Granger al 10%: el spread puede derivar sin revertir.");
  }
  if (hurst !== null && hurst > 0.55) {
    warnings.push(`Hurst elevado (${hurst.toFixed(2).replace(".", ",")}): el spread muestra persistencia de tendencia, no reversión.`);
  }
  if (correlationBreak) {
    warnings.push("Quiebre reciente de correlación: la relación de las últimas 60 ruedas cayó frente al histórico.");
  }
  if (hedgeMode === "ols" && hedgeBeta <= 0) {
    warnings.push("Beta OLS negativa o nula: las series no se movieron en el mismo sentido en el período.");
  }

  const lastSpread = spread[n - 1];
  return {
    id,
    label,
    group,
    rationale,
    symbolA,
    symbolB,
    listA,
    listB,
    hedgeMode,
    zWindow,
    observations: n,
    startDate: common[0].date,
    endDate: common[n - 1].date,
    alpha,
    hedgeBeta,
    rSquaredPrice,
    currentZ: points[n - 1].zScore,
    currentSpreadDevPct: (lastSpread - lastMean) * 100,
    adfTStat,
    cointegration,
    halfLifeDays,
    hurst,
    corrFull,
    corr60,
    correlationBreak,
    spreadAnnualVolPct,
    series: points,
    warnings,
  };
}
