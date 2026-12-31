/**
 * Persistencia local del borrador de Investigación (Laboratorio) en `localStorage`.
 *
 * Nunca lanza ante datos corruptos, cuotas llenas ni modo incógnito: valida cada campo y descarta
 * solo lo que no cierra.
 */
import { MAX_FIT_CANDIDATES, type MarginalFunding } from "@/engine/research/marginalFit";
import { DEFAULT_STRATEGY_CONFIG } from "@/engine/research/strategies";
import type { OptimizerSettings } from "@/components/research/ResearchOptimizerTab";
import {
  initialLab,
  MAX_PORTFOLIOS,
  type LabOrigin,
  type LabPortfolio,
  type LabRange,
  type LabSettings,
  type LabState,
  type LabWeight,
} from "./lab";
import type {
  CovarianceMethod,
  ExpectedReturnMode,
  OptimizedPortfolioKind,
  ResearchAssetId,
  ResearchContributionFreq,
  ResearchRebalance,
  StrategyBaseWeightsMode,
  StrategyConfig,
  StrategyKind,
  StrategyRebalanceFreq,
  WalkForwardWindowType,
} from "@/types/research";

export const LAB_STORAGE_KEY = "turbonos:research:lab:v1";

export interface LabDraft {
  lab: LabState;
  method: CovarianceMethod;
  optimizer: OptimizerSettings;
  strategy: StrategyConfig;
  preferForeignUsd: boolean;
  fitCandidates: ResearchAssetId[];
  fitWeightPct: number;
  fitFunding: MarginalFunding;
}

const VALID_REBALANCES = new Set<ResearchRebalance>([
  "none",
  "monthly",
  "quarterly",
  "annual",
  "band_3pct",
  "band_5pct",
  "band_10pct",
  "cashflow_only",
]);
const VALID_ORIGINS = new Set<LabOrigin>(["manual", "cartera", "optimizer"]);
const VALID_RANGES = new Set<LabRange>(["all", "10", "5", "3", "1", "custom"]);
const VALID_CONTRIB_FREQS = new Set<ResearchContributionFreq>(["none", "monthly", "quarterly", "annual"]);
const VALID_COV_METHODS = new Set<CovarianceMethod>(["ledoit_wolf", "sample"]);
const VALID_RETURN_MODES = new Set<ExpectedReturnMode>(["historical", "hybrid_tir", "custom"]);
const VALID_STRATEGY_KINDS = new Set<StrategyKind>(["walk_forward", "momentum", "trend_sma", "inverse_vol", "vol_target"]);
const VALID_STRATEGY_REBALANCES = new Set<StrategyRebalanceFreq>(["monthly", "quarterly", "annual"]);
const VALID_OPTIMIZER_KINDS = new Set<OptimizedPortfolioKind>(["max_sharpe", "gmv", "erc", "hrp"]);
const VALID_WINDOW_TYPES = new Set<WalkForwardWindowType>(["rolling", "expanding"]);
const VALID_BASE_WEIGHT_MODES = new Set<StrategyBaseWeightsMode>(["portfolio", "equal"]);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isFiniteNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isAssetId = (v: unknown): v is ResearchAssetId =>
  typeof v === "string" && (v.startsWith("yahoo:") || v.startsWith("turbonos:"));

function parseWeights(raw: unknown): LabWeight[] | null {
  if (!Array.isArray(raw)) return null;
  const weights: LabWeight[] = [];
  for (const item of raw) {
    if (!isRecord(item) || !isAssetId(item.id) || !isFiniteNum(item.pct) || item.pct < 0 || item.pct > 1000) continue;
    weights.push({ id: item.id, pct: item.pct });
  }
  return weights;
}

function parseLabState(raw: unknown): LabState | null {
  if (!isRecord(raw) || !Array.isArray(raw.portfolios) || !isRecord(raw.settings)) return null;
  const seenSlots = new Set<number>();
  const portfolios: LabPortfolio[] = [];
  for (const p of raw.portfolios) {
    if (!isRecord(p)) continue;
    if (!isFiniteNum(p.slot) || !Number.isInteger(p.slot) || p.slot < 0 || p.slot >= MAX_PORTFOLIOS || seenSlots.has(p.slot)) continue;
    const weights = parseWeights(p.weights);
    if (!weights) continue;
    const name = typeof p.name === "string" ? p.name.slice(0, 60) : `Cartera ${p.slot + 1}`;
    const rebalance = VALID_REBALANCES.has(p.rebalance as ResearchRebalance) ? (p.rebalance as ResearchRebalance) : "quarterly";
    const origin = VALID_ORIGINS.has(p.origin as LabOrigin) ? (p.origin as LabOrigin) : "manual";
    seenSlots.add(p.slot);
    portfolios.push({ slot: p.slot, name, weights, rebalance, origin });
  }
  if (portfolios.length === 0) return null;
  portfolios.sort((a, b) => a.slot - b.slot);

  const fallback = initialLab().settings;
  const s = raw.settings;
  const settings: LabSettings = {
    initialCapital: isFiniteNum(s.initialCapital) && s.initialCapital > 0 ? s.initialCapital : fallback.initialCapital,
    periodicContribution: isFiniteNum(s.periodicContribution) ? s.periodicContribution : fallback.periodicContribution,
    contributionFreq: VALID_CONTRIB_FREQS.has(s.contributionFreq as ResearchContributionFreq)
      ? (s.contributionFreq as ResearchContributionFreq)
      : fallback.contributionFreq,
    transactionCostBps: isFiniteNum(s.transactionCostBps) && s.transactionCostBps >= 0 ? s.transactionCostBps : fallback.transactionCostBps,
    annualFeeBps: isFiniteNum(s.annualFeeBps) && s.annualFeeBps >= 0 ? s.annualFeeBps : fallback.annualFeeBps,
    benchmark: s.benchmark === null ? null : isAssetId(s.benchmark) ? s.benchmark : fallback.benchmark,
    range: VALID_RANGES.has(s.range as LabRange) ? (s.range as LabRange) : fallback.range,
    customFrom: typeof s.customFrom === "string" ? s.customFrom : "",
    customTo: typeof s.customTo === "string" ? s.customTo : "",
  };

  const activeSlot =
    isFiniteNum(raw.activeSlot) && portfolios.some((p) => p.slot === raw.activeSlot) ? raw.activeSlot : portfolios[0].slot;

  return { portfolios, activeSlot, settings };
}

function parseOptimizer(raw: unknown): OptimizerSettings | null {
  if (!isRecord(raw)) return null;
  const minPct = isFiniteNum(raw.minPct) && raw.minPct >= 0 && raw.minPct <= 100 ? raw.minPct : 0;
  const maxPct = isFiniteNum(raw.maxPct) && raw.maxPct >= minPct && raw.maxPct <= 100 ? raw.maxPct : 100;
  const mode = VALID_RETURN_MODES.has(raw.mode as ExpectedReturnMode) ? (raw.mode as ExpectedReturnMode) : "historical";
  const groupPct: OptimizerSettings["groupPct"] = {};
  if (isRecord(raw.groupPct)) {
    for (const [key, val] of Object.entries(raw.groupPct)) {
      if (isFiniteNum(val) && val >= 0 && val <= 100) {
        (groupPct as Record<string, number>)[key] = val;
      }
    }
  }
  const customPct: Record<string, number> = {};
  if (isRecord(raw.customPct)) {
    for (const [key, val] of Object.entries(raw.customPct)) {
      if (isFiniteNum(val)) customPct[key] = val;
    }
  }
  return { minPct, maxPct, groupPct, mode, customPct };
}

function parseStrategy(raw: unknown): StrategyConfig | null {
  if (!isRecord(raw)) return null;
  const d = DEFAULT_STRATEGY_CONFIG;
  return {
    kind: VALID_STRATEGY_KINDS.has(raw.kind as StrategyKind) ? (raw.kind as StrategyKind) : d.kind,
    rebalanceFreq: VALID_STRATEGY_REBALANCES.has(raw.rebalanceFreq as StrategyRebalanceFreq)
      ? (raw.rebalanceFreq as StrategyRebalanceFreq)
      : d.rebalanceFreq,
    optimizerKind: VALID_OPTIMIZER_KINDS.has(raw.optimizerKind as OptimizedPortfolioKind)
      ? (raw.optimizerKind as OptimizedPortfolioKind)
      : d.optimizerKind,
    trainDays: isFiniteNum(raw.trainDays) && raw.trainDays >= 20 ? Math.round(raw.trainDays) : d.trainDays,
    windowType: VALID_WINDOW_TYPES.has(raw.windowType as WalkForwardWindowType) ? (raw.windowType as WalkForwardWindowType) : d.windowType,
    momentumLookback: isFiniteNum(raw.momentumLookback) && raw.momentumLookback >= 10 ? Math.round(raw.momentumLookback) : d.momentumLookback,
    momentumTopK: isFiniteNum(raw.momentumTopK) && raw.momentumTopK >= 1 ? Math.round(raw.momentumTopK) : d.momentumTopK,
    absoluteFilter: typeof raw.absoluteFilter === "boolean" ? raw.absoluteFilter : d.absoluteFilter,
    smaDays: isFiniteNum(raw.smaDays) && raw.smaDays >= 10 ? Math.round(raw.smaDays) : d.smaDays,
    volWindowDays: isFiniteNum(raw.volWindowDays) && raw.volWindowDays >= 5 ? Math.round(raw.volWindowDays) : d.volWindowDays,
    maxWeightCap: isFiniteNum(raw.maxWeightCap) && raw.maxWeightCap > 0 && raw.maxWeightCap <= 1 ? raw.maxWeightCap : d.maxWeightCap,
    targetVolAnnual: isFiniteNum(raw.targetVolAnnual) && raw.targetVolAnnual > 0 && raw.targetVolAnnual <= 2 ? raw.targetVolAnnual : d.targetVolAnnual,
    baseWeightsMode: VALID_BASE_WEIGHT_MODES.has(raw.baseWeightsMode as StrategyBaseWeightsMode)
      ? (raw.baseWeightsMode as StrategyBaseWeightsMode)
      : d.baseWeightsMode,
    defensiveAssetId:
      raw.defensiveAssetId === "cash:USD" || isAssetId(raw.defensiveAssetId) ? raw.defensiveAssetId : d.defensiveAssetId,
  };
}

function parseFunding(raw: unknown): MarginalFunding | null {
  if (!isRecord(raw)) return null;
  if (raw.kind === "pro_rata") return { kind: "pro_rata" };
  if (raw.kind === "replace" && isAssetId(raw.assetId)) return { kind: "replace", assetId: raw.assetId };
  return null;
}

export function parseLabDraft(raw: string | null): Partial<LabDraft> | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const out: Partial<LabDraft> = {};
  const lab = parseLabState(parsed.lab);
  if (lab) out.lab = lab;
  if (VALID_COV_METHODS.has(parsed.method as CovarianceMethod)) out.method = parsed.method as CovarianceMethod;
  const optimizer = parseOptimizer(parsed.optimizer);
  if (optimizer) out.optimizer = optimizer;
  const strategy = parseStrategy(parsed.strategy);
  if (strategy) out.strategy = strategy;
  if (typeof parsed.preferForeignUsd === "boolean") out.preferForeignUsd = parsed.preferForeignUsd;
  if (Array.isArray(parsed.fitCandidates)) {
    const candidates = [...new Set(parsed.fitCandidates.filter(isAssetId))].slice(0, MAX_FIT_CANDIDATES);
    out.fitCandidates = candidates;
  }
  if (isFiniteNum(parsed.fitWeightPct) && parsed.fitWeightPct >= 1 && parsed.fitWeightPct <= 50) {
    out.fitWeightPct = parsed.fitWeightPct;
  }
  const funding = parseFunding(parsed.fitFunding);
  if (funding) out.fitFunding = funding;
  return Object.keys(out).length > 0 ? out : null;
}

export function loadLabDraft(): Partial<LabDraft> | null {
  if (typeof window === "undefined") return null;
  try {
    return parseLabDraft(window.localStorage.getItem(LAB_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function saveLabDraft(draft: LabDraft): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LAB_STORAGE_KEY, JSON.stringify(draft));
  } catch {
    // Almacenamiento lleno o restringido: sigue funcionando en memoria.
  }
}

export function clearLabDraft(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(LAB_STORAGE_KEY);
  } catch {
    // Ignorar errores de almacenamiento.
  }
}

export function isDefaultLab(lab: LabState): boolean {
  return JSON.stringify(lab) === JSON.stringify(initialLab());
}
