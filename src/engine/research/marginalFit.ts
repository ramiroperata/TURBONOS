/**
 * Analizador de encaje marginal para Investigación ("Qué sumar").
 *
 * Evalúa cada candidato por separado alineándolo de a pares con la cartera base
 * para que un candidato joven jamás recorte la muestra de uno con historia larga.
 * Reutiliza `alignSeries`, `runBacktest`, `analyzeCovariance`, `riskContribution`
 * y `correlation`. Sin puntajes opinados ni recomendaciones de compra.
 * Módulo puro: sin React, Next, red ni variables de entorno.
 */
import { correlation } from "@/engine/portfolio/stats";
import { alignSeries, type AlignRange } from "./alignSeries";
import type { RiskFree } from "@/engine/riskFreeHistory";
import { runBacktest } from "./backtest";
import { analyzeCovariance, riskContribution } from "./covariance";
import type { XrayAssetMeta } from "./xray";
import type {
  CovarianceMethod,
  PortfolioMetrics,
  ResearchAssetId,
  ResearchPortfolioSpec,
  ResearchSeries,
  StressGroupKey,
} from "@/types/research";

/** Mismo umbral que `MIN_RATIO_OBS` en stats.ts y `MIN_BRIDGE_SESSIONS` en lab.ts. */
export const MIN_FIT_SESSIONS = 60;
export const MAX_FIT_CANDIDATES = 12;

const WEIGHT_EPS = 1e-9;

const STRESS_GROUP_LABELS: Record<StressGroupKey, string> = {
  equity: "Acciones",
  bonds: "Bonos y caja",
  commodity: "Materias primas",
  argentina: "Argentina",
};

export type MarginalFunding = { kind: "pro_rata" } | { kind: "replace"; assetId: ResearchAssetId };

export interface MarginalFitFlag {
  id: string;
  tone: "pos" | "warn" | "info";
  label: string;
}

export interface MarginalFitCandidateResult {
  assetId: ResearchAssetId;
  label: string;
  status: "ok" | "missing_series" | "insufficient_history" | "zero_shift";
  reason: string | null;
  alreadyHeldWeightPct: number;
  effectiveAddWeightPct: number;
  finalCandidateWeightPct: number;
  tradingDays: number;
  startDate: string | null;
  endDate: string | null;
  shortenedByCandidate: boolean;
  isPriceOnly: boolean;
  corrWithPortfolio: number | null;
  weightedAvgCorr: number | null;
  baseSharpe: number | null;
  afterSharpe: number | null;
  deltaSharpe: number | null;
  baseVol: number | null;
  afterVol: number | null;
  deltaVol: number | null;
  baseCagr: number | null;
  afterCagr: number | null;
  deltaCagr: number | null;
  baseMaxDrawdown: number | null;
  afterMaxDrawdown: number | null;
  deltaMaxDrawdown: number | null;
  candidateRiskSharePct: number | null;
  deltaEffectiveN: number | null;
  groupLabel: string | null;
  groupWeightBeforePct: number | null;
  groupWeightAfterPct: number | null;
  economicGroup: string | null;
  economicGroupBeforePct: number | null;
  economicGroupAfterPct: number | null;
  sharesEconomicGroup: boolean;
  argentinaBeforePct: number;
  argentinaAfterPct: number;
  mergedWeights: Record<string, number>;
  flags: MarginalFitFlag[];
}

export interface MarginalFitSummary {
  baseMetrics: PortfolioMetrics | null;
  baseEffectiveN: number;
  baseTradingDays: number;
  baseStartDate: string | null;
  baseEndDate: string | null;
  rows: MarginalFitCandidateResult[];
  warnings: string[];
}

export interface MarginalFitInput {
  baseSpec: ResearchPortfolioSpec;
  candidates: readonly ResearchAssetId[];
  /** Fracción de la cartera a asignar al candidato (ej. 0.05 = 5%). */
  addWeight: number;
  funding: MarginalFunding;
  seriesById: Readonly<Record<string, ResearchSeries | undefined>>;
  rangeBounds?: AlignRange;
  covarianceMethod: CovarianceMethod;
  riskFree: RiskFree;
  labelOf: (id: ResearchAssetId) => string;
  metaOf: (id: ResearchAssetId) => XrayAssetMeta;
}

function normalizePositive(weights: Readonly<Record<string, number>>): Record<string, number> {
  const entries = Object.entries(weights).filter(([, w]) => Number.isFinite(w) && w > WEIGHT_EPS);
  const sum = entries.reduce((acc, [, w]) => acc + w, 0);
  if (!(sum > 0)) return {};
  return Object.fromEntries(entries.map(([id, w]) => [id, w / sum]));
}

function effectiveNOf(weights: Readonly<Record<string, number>>): number {
  const sumSq = Object.values(weights).reduce((acc, w) => acc + w * w, 0);
  return sumSq > 0 ? 1 / sumSq : 0;
}

function diffOrNull(after: number | null, before: number | null): number | null {
  if (after === null || before === null) return null;
  const d = after - before;
  return Number.isFinite(d) ? d : null;
}

function formatPctLabel(fraction: number): string {
  return `${(fraction * 100).toLocaleString("es-AR", { maximumFractionDigits: 1 })}%`;
}

/**
 * Calcula los pesos normalizados resultantes al sumar `addWeight` al candidato,
 * prorrateando el resto o sacándolo de un activo puntual.
 */
export function buildMergedWeights(
  baseWeights: Readonly<Record<string, number>>,
  candidateId: ResearchAssetId,
  addWeight: number,
  funding: MarginalFunding,
  labelOf: (id: ResearchAssetId) => string = (id) => id
): {
  weights: Record<string, number>;
  effectiveAddWeight: number;
  alreadyHeldWeight: number;
  warning: string | null;
} {
  const base = normalizePositive(baseWeights);
  const alreadyHeldWeight = base[candidateId] ?? 0;
  const requested = Math.max(0, Math.min(1, Number.isFinite(addWeight) ? addWeight : 0));

  if (Object.keys(base).length === 0) {
    return { weights: {}, effectiveAddWeight: 0, alreadyHeldWeight: 0, warning: "La cartera base no tiene pesos positivos." };
  }
  if (!(requested > WEIGHT_EPS)) {
    return { weights: base, effectiveAddWeight: 0, alreadyHeldWeight, warning: "Elegí un peso mayor a 0%." };
  }

  if (funding.kind === "pro_rata") {
    const scale = 1 - requested;
    const next: Record<string, number> = {};
    for (const [id, w] of Object.entries(base)) {
      const scaled = w * scale;
      if (scaled > WEIGHT_EPS) next[id] = scaled;
    }
    next[candidateId] = (next[candidateId] ?? 0) + requested;
    return { weights: normalizePositive(next), effectiveAddWeight: requested, alreadyHeldWeight, warning: null };
  }

  const sourceId = funding.assetId;
  if (sourceId === candidateId) {
    return {
      weights: base,
      effectiveAddWeight: 0,
      alreadyHeldWeight,
      warning: "El candidato es el mismo activo del que se descontaría el peso.",
    };
  }
  const sourceWeight = base[sourceId] ?? 0;
  if (!(sourceWeight > WEIGHT_EPS)) {
    return {
      weights: base,
      effectiveAddWeight: 0,
      alreadyHeldWeight,
      warning: `${labelOf(sourceId)} no tiene peso en la cartera base.`,
    };
  }

  const shift = Math.min(requested, sourceWeight);
  const next: Record<string, number> = { ...base };
  const remaining = sourceWeight - shift;
  if (remaining > WEIGHT_EPS) next[sourceId] = remaining;
  else delete next[sourceId];
  next[candidateId] = (next[candidateId] ?? 0) + shift;

  const warning =
    shift < requested - WEIGHT_EPS
      ? `Solo se pudo reasignar el ${formatPctLabel(shift)} disponible de ${labelOf(sourceId)}.`
      : null;

  return {
    weights: normalizePositive(next),
    effectiveAddWeight: shift,
    alreadyHeldWeight,
    warning,
  };
}

function sumWeightWhere(
  weights: Readonly<Record<string, number>>,
  predicate: (id: ResearchAssetId) => boolean
): number {
  let sum = 0;
  for (const [id, w] of Object.entries(weights)) {
    if (w > 0 && predicate(id as ResearchAssetId)) sum += w;
  }
  return sum;
}

function emptyRow(
  assetId: ResearchAssetId,
  label: string,
  status: Exclude<MarginalFitCandidateResult["status"], "ok">,
  reason: string,
  extras: Partial<MarginalFitCandidateResult> = {}
): MarginalFitCandidateResult {
  return {
    assetId,
    label,
    status,
    reason,
    alreadyHeldWeightPct: 0,
    effectiveAddWeightPct: 0,
    finalCandidateWeightPct: 0,
    tradingDays: 0,
    startDate: null,
    endDate: null,
    shortenedByCandidate: false,
    isPriceOnly: false,
    corrWithPortfolio: null,
    weightedAvgCorr: null,
    baseSharpe: null,
    afterSharpe: null,
    deltaSharpe: null,
    baseVol: null,
    afterVol: null,
    deltaVol: null,
    baseCagr: null,
    afterCagr: null,
    deltaCagr: null,
    baseMaxDrawdown: null,
    afterMaxDrawdown: null,
    deltaMaxDrawdown: null,
    candidateRiskSharePct: null,
    deltaEffectiveN: null,
    groupLabel: null,
    groupWeightBeforePct: null,
    groupWeightAfterPct: null,
    economicGroup: null,
    economicGroupBeforePct: null,
    economicGroupAfterPct: null,
    sharesEconomicGroup: false,
    argentinaBeforePct: 0,
    argentinaAfterPct: 0,
    mergedWeights: {},
    flags: [],
    ...extras,
  };
}

/**
 * Evalúa el encaje marginal de cada candidato contra la cartera base.
 * Cada par `(base + candidato)` se alinea de manera independiente.
 */
export function evaluateMarginalFit(input: MarginalFitInput): MarginalFitSummary {
  const {
    baseSpec,
    candidates,
    addWeight,
    funding,
    seriesById,
    rangeBounds = {},
    covarianceMethod,
    riskFree,
    labelOf,
    metaOf,
  } = input;

  const warnings: string[] = [];
  const baseWeights = normalizePositive(baseSpec.weights);
  const baseIds = Object.keys(baseWeights) as ResearchAssetId[];
  const baseEffectiveN = effectiveNOf(baseWeights);

  if (baseIds.length === 0) {
    return {
      baseMetrics: null,
      baseEffectiveN: 0,
      baseTradingDays: 0,
      baseStartDate: null,
      baseEndDate: null,
      rows: [],
      warnings: ["La cartera activa no tiene activos con peso mayor a 0%."],
    };
  }

  const missingBase = baseIds.filter((id) => !seriesById[id]);
  if (missingBase.length > 0) {
    return {
      baseMetrics: null,
      baseEffectiveN,
      baseTradingDays: 0,
      baseStartDate: null,
      baseEndDate: null,
      rows: [],
      warnings: [`Falta la historia de la cartera base: ${missingBase.map(labelOf).join(", ")}.`],
    };
  }

  const baseSeries = baseIds.map((id) => seriesById[id]!);
  const baseDataset = alignSeries(baseSeries, rangeBounds);
  const baseResult = runBacktest(baseDataset, { ...baseSpec, weights: baseWeights }, { riskFree });
  const baseTradingDays = baseDataset.tradingDays;
  const baseMetrics = baseResult?.metrics ?? null;

  if (!baseResult || baseDataset.returns[0]?.length < MIN_FIT_SESSIONS) {
    warnings.push(
      `La cartera base tiene ${Math.max(0, baseDataset.tradingDays - 1)} ruedas comunes en el período (mínimo ${MIN_FIT_SESSIONS}).`
    );
  }

  const metaCache = new Map<ResearchAssetId, XrayAssetMeta>();
  const getMeta = (id: ResearchAssetId) => {
    const cached = metaCache.get(id);
    if (cached) return cached;
    const m = metaOf(id);
    metaCache.set(id, m);
    return m;
  };

  const uniqueCandidates = [...new Set(candidates)].slice(0, MAX_FIT_CANDIDATES);
  const rows: MarginalFitCandidateResult[] = uniqueCandidates.map((candidateId) => {
    const label = labelOf(candidateId);
    const candidateSeries = seriesById[candidateId];
    if (!candidateSeries) {
      return emptyRow(candidateId, label, "missing_series", "Sin serie histórica descargada.");
    }

    const merged = buildMergedWeights(baseWeights, candidateId, addWeight, funding, labelOf);
    const alreadyHeldWeight = merged.alreadyHeldWeight;
    const isPriceOnly = candidateSeries.returnType === "price_return";
    const meta = getMeta(candidateId);
    const groupLabel = meta.stressGroup ? STRESS_GROUP_LABELS[meta.stressGroup] : null;

    const groupBefore = meta.stressGroup ? sumWeightWhere(baseWeights, (id) => getMeta(id).stressGroup === meta.stressGroup) : null;
    const groupAfter = meta.stressGroup ? sumWeightWhere(merged.weights, (id) => getMeta(id).stressGroup === meta.stressGroup) : null;
    const econBefore = meta.economicGroup ? sumWeightWhere(baseWeights, (id) => getMeta(id).economicGroup === meta.economicGroup) : null;
    const econAfter = meta.economicGroup ? sumWeightWhere(merged.weights, (id) => getMeta(id).economicGroup === meta.economicGroup) : null;
    const argBefore = sumWeightWhere(baseWeights, (id) => getMeta(id).region === "argentina");
    const argAfter = sumWeightWhere(merged.weights, (id) => getMeta(id).region === "argentina");
    const sharesEconomicGroup = Boolean(meta.economicGroup && econBefore !== null && econBefore > WEIGHT_EPS && alreadyHeldWeight < econBefore - 1e-6);

    if (!(merged.effectiveAddWeight > WEIGHT_EPS)) {
      return emptyRow(candidateId, label, "zero_shift", merged.warning ?? "No cambia la cartera.", {
        alreadyHeldWeightPct: alreadyHeldWeight * 100,
        finalCandidateWeightPct: (merged.weights[candidateId] ?? 0) * 100,
        isPriceOnly,
        groupLabel,
        groupWeightBeforePct: groupBefore === null ? null : groupBefore * 100,
        groupWeightAfterPct: groupAfter === null ? null : groupAfter * 100,
        economicGroup: meta.economicGroup,
        economicGroupBeforePct: econBefore === null ? null : econBefore * 100,
        economicGroupAfterPct: econAfter === null ? null : econAfter * 100,
        sharesEconomicGroup,
        argentinaBeforePct: argBefore * 100,
        argentinaAfterPct: argAfter * 100,
        mergedWeights: merged.weights,
      });
    }

    const alreadyInBase = baseIds.includes(candidateId);
    const pairSeries = alreadyInBase ? baseSeries : [...baseSeries, candidateSeries];
    const pairDataset = alignSeries(pairSeries, rangeBounds);
    const obsCount = pairDataset.returns[0]?.length ?? 0;

    if (obsCount < MIN_FIT_SESSIONS) {
      return emptyRow(
        candidateId,
        label,
        "insufficient_history",
        `Solo ${obsCount} ${obsCount === 1 ? "rueda común" : "ruedas comunes"} con la cartera (mínimo ${MIN_FIT_SESSIONS}).`,
        {
          alreadyHeldWeightPct: alreadyHeldWeight * 100,
          effectiveAddWeightPct: merged.effectiveAddWeight * 100,
          finalCandidateWeightPct: (merged.weights[candidateId] ?? 0) * 100,
          tradingDays: pairDataset.tradingDays,
          startDate: pairDataset.effectiveStartDate,
          endDate: pairDataset.effectiveEndDate,
          isPriceOnly,
          groupLabel,
          groupWeightBeforePct: groupBefore === null ? null : groupBefore * 100,
          groupWeightAfterPct: groupAfter === null ? null : groupAfter * 100,
          economicGroup: meta.economicGroup,
          economicGroupBeforePct: econBefore === null ? null : econBefore * 100,
          economicGroupAfterPct: econAfter === null ? null : econAfter * 100,
          sharesEconomicGroup,
          argentinaBeforePct: argBefore * 100,
          argentinaAfterPct: argAfter * 100,
          mergedWeights: merged.weights,
        }
      );
    }

    const pairBaseResult = runBacktest(pairDataset, { ...baseSpec, weights: baseWeights }, { riskFree });
    const pairAfterResult = runBacktest(pairDataset, { ...baseSpec, weights: merged.weights }, { riskFree });

    if (!pairBaseResult || !pairAfterResult) {
      return emptyRow(candidateId, label, "insufficient_history", "No se pudo simular el par sobre el período común.");
    }

    const candIdx = pairDataset.assetIds.indexOf(candidateId);
    const candReturns = pairDataset.returns[candIdx];
    const corrWithPortfolio = correlation(candReturns, pairBaseResult.dailyReturns);

    const cov = analyzeCovariance(pairDataset.assetIds, pairDataset.returns, covarianceMethod);
    let weightedAvgCorr: number | null = null;
    let candidateRiskSharePct: number | null = null;
    if (cov) {
      let num = 0;
      let den = 0;
      for (let j = 0; j < pairDataset.assetIds.length; j++) {
        if (j === candIdx) continue;
        const w = baseWeights[pairDataset.assetIds[j]] ?? 0;
        const rho = cov.correlation[candIdx]?.[j] ?? null;
        if (w > WEIGHT_EPS && rho !== null) {
          num += w * rho;
          den += w;
        }
      }
      weightedAvgCorr = den > WEIGHT_EPS ? num / den : null;

      const afterVector = pairDataset.assetIds.map((id) => merged.weights[id] ?? 0);
      const rc = riskContribution(pairDataset.assetIds, cov.matrix, afterVector);
      if (rc) {
        const share = rc.percent[candIdx];
        candidateRiskSharePct = Number.isFinite(share) ? share * 100 : null;
      }
    }

    const baseSharpe = pairBaseResult.metrics.sharpe;
    const afterSharpe = pairAfterResult.metrics.sharpe;
    const deltaSharpe = diffOrNull(afterSharpe, baseSharpe);
    const baseVol = pairBaseResult.metrics.volatility;
    const afterVol = pairAfterResult.metrics.volatility;
    const deltaVol = diffOrNull(afterVol, baseVol);
    const baseCagr = pairBaseResult.metrics.cagr;
    const afterCagr = pairAfterResult.metrics.cagr;
    const deltaCagr = diffOrNull(afterCagr, baseCagr);
    const baseMaxDrawdown = pairBaseResult.metrics.maxDrawdown;
    const afterMaxDrawdown = pairAfterResult.metrics.maxDrawdown;
    const deltaMaxDrawdown = diffOrNull(afterMaxDrawdown, baseMaxDrawdown);
    const deltaEffectiveN = effectiveNOf(merged.weights) - baseEffectiveN;
    const shortenedByCandidate = !alreadyInBase && pairDataset.limitingAssetId === candidateId && pairDataset.tradingDays < baseTradingDays;

    const flags: MarginalFitFlag[] = [];
    if (deltaVol !== null && deltaVol < -0.001) flags.push({ id: "lowers_vol", tone: "pos", label: "Baja vol." });
    if (deltaSharpe !== null && deltaSharpe > 0.01) flags.push({ id: "raises_sharpe", tone: "pos", label: "Sube Sharpe" });
    if (sharesEconomicGroup) flags.push({ id: "same_group", tone: "warn", label: "Mismo grupo" });
    if (shortenedByCandidate) flags.push({ id: "shortens_sample", tone: "info", label: "Acorta muestra" });
    if (alreadyHeldWeight > WEIGHT_EPS) flags.push({ id: "already_held", tone: "info", label: "Ya en cartera" });
    if (isPriceOnly) flags.push({ id: "price_only", tone: "warn", label: "Solo precio" });

    return {
      assetId: candidateId,
      label,
      status: "ok",
      reason: merged.warning,
      alreadyHeldWeightPct: alreadyHeldWeight * 100,
      effectiveAddWeightPct: merged.effectiveAddWeight * 100,
      finalCandidateWeightPct: (merged.weights[candidateId] ?? 0) * 100,
      tradingDays: pairDataset.tradingDays,
      startDate: pairDataset.effectiveStartDate,
      endDate: pairDataset.effectiveEndDate,
      shortenedByCandidate,
      isPriceOnly,
      corrWithPortfolio,
      weightedAvgCorr,
      baseSharpe,
      afterSharpe,
      deltaSharpe,
      baseVol,
      afterVol,
      deltaVol,
      baseCagr,
      afterCagr,
      deltaCagr,
      baseMaxDrawdown,
      afterMaxDrawdown,
      deltaMaxDrawdown,
      candidateRiskSharePct,
      deltaEffectiveN,
      groupLabel,
      groupWeightBeforePct: groupBefore === null ? null : groupBefore * 100,
      groupWeightAfterPct: groupAfter === null ? null : groupAfter * 100,
      economicGroup: meta.economicGroup,
      economicGroupBeforePct: econBefore === null ? null : econBefore * 100,
      economicGroupAfterPct: econAfter === null ? null : econAfter * 100,
      sharesEconomicGroup,
      argentinaBeforePct: argBefore * 100,
      argentinaAfterPct: argAfter * 100,
      mergedWeights: merged.weights,
      flags,
    };
  });

  return {
    baseMetrics,
    baseEffectiveN,
    baseTradingDays,
    baseStartDate: baseDataset.effectiveStartDate,
    baseEndDate: baseDataset.effectiveEndDate,
    rows,
    warnings,
  };
}
