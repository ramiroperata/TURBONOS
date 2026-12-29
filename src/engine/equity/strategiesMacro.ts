/**
 * Modelo Macro-Factorial para acciones argentinas en USD CCL:
 *   r_{i,w} = α_i + β_{i,EMBI} · r_{EMBI,w} + β_{i,SPY} · r_{SPY,w} + ε_{i,w}
 *
 * - Usa cambios semanales cerrados (lunes a domingo) sobre fechas comunes para evitar ruido
 *   de horario de cierre y baja liquidez, consistente con `riskProfile.ts` (`MIN_WEEKS = 30`).
 * - Calcula errores estándar robustos a heterocedasticidad (White HC1).
 * - Separa retorno reciente (últimas K semanas) en componente macro explicado + residuo idiosincrático (Z-score).
 * - Proyecta escenarios de Riesgo País objetivo (+ opcional shock de SPY) con banda ±1 SE HC1.
 *
 * Módulo puro: sin React, Next, red ni variables de entorno.
 */
import { dayNumToIso, isArgTradingDay, isoToDayNum } from "@/lib/calendarAR";
import { alignLevels, EMBI_STEP_PCT, MIN_WEEKS, type LevelPoint } from "./riskProfile";
import { invertMatrix } from "./strategiesPairs";

const DAYS = 7;
const weekOf = (dateISO: string) => Math.floor((isoToDayNum(dateISO) + 3) / DAYS);

function isWeekClosed(dateISO: string): boolean {
  const day = isoToDayNum(dateISO);
  for (let next = day + 1; weekOf(dayNumToIso(next)) === weekOf(dateISO); next++) {
    if (isArgTradingDay(dayNumToIso(next))) return false;
  }
  return true;
}

export interface MultiWeeklyReturns {
  dates: string[];
  asset: number[];
  embi: number[];
  spy: number[];
  startISO: string | null;
  endISO: string | null;
}

/** Retornos semanales consecutivos comunes de 3 series: acción (USD CCL), EMBI y SPY. */
export function alignThreeWeekly(
  assetUsd: readonly LevelPoint[],
  embi: readonly LevelPoint[],
  spy: readonly LevelPoint[],
  from?: string
): MultiWeeklyReturns {
  const { dates, returns } = alignLevels([assetUsd, embi, spy], from);
  const closes: Array<{ date: string; a: number; e: number; s: number }> = [];
  let [a, e, s] = [1, 1, 1];
  dates.forEach((date, i) => {
    if (i > 0) {
      a *= 1 + returns[0][i - 1];
      e *= 1 + returns[1][i - 1];
      s *= 1 + returns[2][i - 1];
    }
    const isLast = i === dates.length - 1;
    if (isLast ? isWeekClosed(date) : weekOf(dates[i + 1]) !== weekOf(date)) {
      closes.push({ date, a, e, s });
    }
  });
  const steps = closes
    .slice(1)
    .flatMap((now, i) => (weekOf(now.date) - weekOf(closes[i].date) === 1 ? [{ now, then: closes[i] }] : []));

  return {
    dates: steps.map(({ now }) => now.date),
    startISO: steps[0]?.then.date ?? null,
    endISO: steps.at(-1)?.now.date ?? null,
    asset: steps.map(({ now, then }) => now.a / then.a - 1),
    embi: steps.map(({ now, then }) => now.e / then.e - 1),
    spy: steps.map(({ now, then }) => now.s / then.s - 1),
  };
}

export interface OlsHc1Fit {
  /** [intercepto, beta_1, beta_2] */
  betas: number[];
  /** Errores estándar HC1 correspondientes. */
  stdErrors: number[];
  tStats: number[];
  rSquared: number;
  adjRSquared: number;
  residuals: number[];
  residualStd: number;
}

/** Regresión lineal múltiple OLS con covarianza White HC1: (n / (n - k)) (X'X)^-1 (Σ e_i² x_i x_i') (X'X)^-1. */
export function fitOlsHc1(X: readonly (readonly number[])[], y: readonly number[]): OlsHc1Fit | null {
  const n = y.length;
  const k = X[0]?.length ?? 0;
  if (k === 0 || n <= k + 2) return null;

  const XtX = Array.from({ length: k }, () => Array<number>(k).fill(0));
  const Xty = Array<number>(k).fill(0);
  for (let i = 0; i < n; i++) {
    for (let r = 0; r < k; r++) {
      Xty[r] += X[i][r] * y[i];
      for (let c = 0; c < k; c++) XtX[r][c] += X[i][r] * X[i][c];
    }
  }
  const inv = invertMatrix(XtX);
  if (!inv) return null;

  const betas = Array.from({ length: k }, (_, r) =>
    inv[r].reduce((sum, val, c) => sum + val * Xty[c], 0)
  );

  const meanY = y.reduce((s, v) => s + v, 0) / n;
  let tss = 0;
  let rss = 0;
  const residuals: number[] = [];
  for (let i = 0; i < n; i++) {
    let fitted = 0;
    for (let j = 0; j < k; j++) fitted += betas[j] * X[i][j];
    const e = y[i] - fitted;
    residuals.push(e);
    rss += e * e;
    tss += (y[i] - meanY) ** 2;
  }
  if (!(tss > 0)) return null;

  // Meat matrix: Σ e_i² x_i x_i'
  const meat = Array.from({ length: k }, () => Array<number>(k).fill(0));
  for (let i = 0; i < n; i++) {
    const e2 = residuals[i] * residuals[i];
    for (let r = 0; r < k; r++) {
      for (let c = 0; c < k; c++) meat[r][c] += e2 * X[i][r] * X[i][c];
    }
  }

  // Sandwich: (n / (n - k)) · inv · meat · inv
  const scale = n / (n - k);
  const tmp = Array.from({ length: k }, (_, r) =>
    Array.from({ length: k }, (_, c) =>
      inv[r].reduce((sum, val, m) => sum + val * meat[m][c], 0)
    )
  );
  const stdErrors = Array.from({ length: k }, (_, r) => {
    const diag = tmp[r].reduce((sum, val, m) => sum + val * inv[m][r], 0) * scale;
    return diag > 0 ? Math.sqrt(diag) : 0;
  });
  const tStats = betas.map((b, i) => (stdErrors[i] > 0 ? b / stdErrors[i] : 0));
  const rSquared = Math.max(0, 1 - rss / tss);
  const adjRSquared = 1 - ((1 - rSquared) * (n - 1)) / (n - k);
  const residualStd = Math.sqrt(rss / (n - k));

  return { betas, stdErrors, tStats, rSquared, adjRSquared, residuals, residualStd };
}

export interface MacroFactorStockRow {
  symbol: string;
  name: string;
  sector: string | null;
  isMerval: boolean;
  isThin: boolean;
  weeksCount: number;
  startISO: string | null;
  endISO: string | null;
  /** Elasticidad % de la acción en USD CCL por cada +10% del riesgo país (negativa = cae si sube EMBI). */
  embiElasticityPct: number | null;
  embiSePct: number | null;
  embiTStat: number | null;
  /** Beta semanal contra SPY en USD. */
  spyBeta: number | null;
  spySe: number | null;
  spyTStat: number | null;
  /** R² conjunto (EMBI + SPY). */
  rSquared: number | null;
  adjRSquared: number | null;
  /** Ventana reciente evaluada (en semanas cerradas). */
  horizonWeeks: number;
  /** Retorno real acumulado en las últimas `horizonWeeks` semanas, en %. */
  actualReturnPct: number | null;
  /** Retorno explicado por EMBI + SPY en esas mismas semanas, en %. */
  macroExpectedPct: number | null;
  /** Diferencia geométrica real vs explicado macro, en %. Negativo = rezagada respecto a la macro. */
  residualPct: number | null;
  /** Z-score estandarizado del residuo acumulado (Σ ε / (σ_ε · √K)). */
  residualZ: number | null;
  /** Retorno proyectado bajo el escenario de EMBI objetivo (+ shock SPY), en %. */
  scenarioReturnPct: number | null;
  /** Banda inferior (-1 SE HC1) y superior (+1 SE HC1) del escenario, en %. */
  scenarioLowPct: number | null;
  scenarioHighPct: number | null;
  /** true cuando R² ≥ 0.20 y la muestra alcanza MIN_WEEKS y el papel no es ilíquido. */
  isReliable: boolean;
}

export interface MacroFactorDashboard {
  embiSpot: number | null;
  embiDateISO: string | null;
  targetEmbi: number;
  spyShockPct: number;
  horizonWeeks: number;
  /** Cambio del EMBI y de SPY durante la ventana reciente `horizonWeeks`, en %. */
  horizonEmbiChangePct: number | null;
  horizonSpyChangePct: number | null;
  rows: MacroFactorStockRow[];
}

export interface MacroFactorInputItem {
  symbol: string;
  name: string;
  sector: string | null;
  isMerval: boolean;
  isThin: boolean;
  seriesUsdCcl: readonly LevelPoint[];
}

/** Proyección log-proporcional con banda ±1 SE HC1 en la sensibilidad al EMBI. */
export function projectMacroScenario(params: {
  embiBeta: number;
  embiSe: number;
  spyBeta: number;
  embiSpot: number;
  targetEmbi: number;
  spyShockPct: number;
}): { centralPct: number; lowPct: number; highPct: number } | null {
  const { embiBeta, embiSe, spyBeta, embiSpot, targetEmbi, spyShockPct } = params;
  if (!(embiSpot > 0) || !(targetEmbi > 0) || !(1 + spyShockPct / 100 > 0)) return null;
  const dEmbi = Math.log(targetEmbi / embiSpot);
  const dSpy = Math.log(1 + spyShockPct / 100);
  const logRet = (bEmbi: number) => Math.max(-3, Math.min(3, bEmbi * dEmbi + spyBeta * dSpy));
  const central = (Math.exp(logRet(embiBeta)) - 1) * 100;
  const a = (Math.exp(logRet(embiBeta - embiSe)) - 1) * 100;
  const b = (Math.exp(logRet(embiBeta + embiSe)) - 1) * 100;
  return {
    centralPct: central,
    lowPct: Math.min(a, b),
    highPct: Math.max(a, b),
  };
}

export function buildMacroFactorDashboard(input: {
  items: readonly MacroFactorInputItem[];
  embi: readonly LevelPoint[];
  spy: readonly LevelPoint[];
  targetEmbi: number;
  spyShockPct?: number;
  horizonWeeks?: number;
}): MacroFactorDashboard {
  const { items, embi, spy, targetEmbi } = input;
  const spyShockPct = input.spyShockPct ?? 0;
  const horizonWeeks = Math.max(2, Math.min(16, Math.round(input.horizonWeeks ?? 4)));

  const validEmbi = embi.filter((p): p is { date: string; value: number } => p.value !== null && p.value > 0);
  const lastEmbi = validEmbi.at(-1) ?? null;
  const embiSpot = lastEmbi?.value ?? null;
  const embiDateISO = lastEmbi?.date ?? null;

  let horizonEmbiChangePct: number | null = null;
  let horizonSpyChangePct: number | null = null;
  const rows: MacroFactorStockRow[] = [];

  for (const item of items) {
    const aligned = alignThreeWeekly(item.seriesUsdCcl, embi, spy);
    const n = aligned.asset.length;

    if (n < MIN_WEEKS) {
      rows.push({
        symbol: item.symbol,
        name: item.name,
        sector: item.sector,
        isMerval: item.isMerval,
        isThin: item.isThin,
        weeksCount: n,
        startISO: aligned.startISO,
        endISO: aligned.endISO,
        embiElasticityPct: null,
        embiSePct: null,
        embiTStat: null,
        spyBeta: null,
        spySe: null,
        spyTStat: null,
        rSquared: null,
        adjRSquared: null,
        horizonWeeks,
        actualReturnPct: null,
        macroExpectedPct: null,
        residualPct: null,
        residualZ: null,
        scenarioReturnPct: null,
        scenarioLowPct: null,
        scenarioHighPct: null,
        isReliable: false,
      });
      continue;
    }

    const X = aligned.asset.map((_, i) => [1, aligned.embi[i], aligned.spy[i]]);
    const fit = fitOlsHc1(X, aligned.asset);
    if (!fit) continue;

    const [alpha, betaEmbi, betaSpy] = fit.betas;
    const [, seEmbi, seSpy] = fit.stdErrors;
    const [, tEmbi, tSpy] = fit.tStats;

    // Ventana reciente de K semanas cerradas
    const k = Math.min(horizonWeeks, n);
    let actualGrowth = 1;
    let expectedGrowth = 1;
    let embiGrowth = 1;
    let spyGrowth = 1;
    let sumResid = 0;
    for (let i = n - k; i < n; i++) {
      actualGrowth *= 1 + aligned.asset[i];
      const pred = alpha + betaEmbi * aligned.embi[i] + betaSpy * aligned.spy[i];
      expectedGrowth *= Math.max(0.05, 1 + pred);
      embiGrowth *= 1 + aligned.embi[i];
      spyGrowth *= 1 + aligned.spy[i];
      sumResid += fit.residuals[i];
    }

    if (horizonEmbiChangePct === null) {
      horizonEmbiChangePct = (embiGrowth - 1) * 100;
      horizonSpyChangePct = (spyGrowth - 1) * 100;
    }

    const actualReturnPct = (actualGrowth - 1) * 100;
    const macroExpectedPct = (expectedGrowth - 1) * 100;
    const residualPct = (actualGrowth / expectedGrowth - 1) * 100;
    const residualZ = fit.residualStd > 1e-8 ? sumResid / (fit.residualStd * Math.sqrt(k)) : null;

    const scenario =
      embiSpot !== null
        ? projectMacroScenario({
            embiBeta: betaEmbi,
            embiSe: seEmbi,
            spyBeta: betaSpy,
            embiSpot,
            targetEmbi,
            spyShockPct,
          })
        : null;

    const isReliable = !item.isThin && fit.rSquared >= 0.2;

    rows.push({
      symbol: item.symbol,
      name: item.name,
      sector: item.sector,
      isMerval: item.isMerval,
      isThin: item.isThin,
      weeksCount: n,
      startISO: aligned.startISO,
      endISO: aligned.endISO,
      embiElasticityPct: betaEmbi * EMBI_STEP_PCT,
      embiSePct: seEmbi * EMBI_STEP_PCT,
      embiTStat: tEmbi,
      spyBeta: betaSpy,
      spySe: seSpy,
      spyTStat: tSpy,
      rSquared: fit.rSquared,
      adjRSquared: fit.adjRSquared,
      horizonWeeks: k,
      actualReturnPct,
      macroExpectedPct,
      residualPct,
      residualZ,
      scenarioReturnPct: scenario?.centralPct ?? null,
      scenarioLowPct: scenario?.lowPct ?? null,
      scenarioHighPct: scenario?.highPct ?? null,
      isReliable,
    });
  }

  // Ordenar: confiables y Merval primero, luego por |residualZ| descendente
  rows.sort((a, b) => {
    const aReady = a.residualZ !== null ? 1 : 0;
    const bReady = b.residualZ !== null ? 1 : 0;
    if (bReady !== aReady) return bReady - aReady;
    if (a.isMerval !== b.isMerval) return a.isMerval ? -1 : 1;
    return Math.abs(b.residualZ ?? 0) - Math.abs(a.residualZ ?? 0);
  });

  return {
    embiSpot,
    embiDateISO,
    targetEmbi,
    spyShockPct,
    horizonWeeks,
    horizonEmbiChangePct,
    horizonSpyChangePct,
    rows,
  };
}
