/**
 * Dispersión Riesgo / Retorno de las tenencias actuales de la Cartera.
 *
 * Reutiliza `RiskSample`, `annualVolPct`, `readDrawdown` de `risk.ts`, `cagrOf` de
 * `engine/research/stats.ts`, `isoToDayNum` de `calendarAR.ts` y `ASSET_COLOR` de
 * `assetColors.ts`. Módulo puro: sin React, Next, red ni colores hexadecimales.
 */
import { ASSET_COLOR } from "@/engine/assetColors";
import { cagrOf } from "@/engine/research/stats";
import { isoToDayNum } from "@/lib/calendarAR";
import { annualVolPct, readDrawdown, type RiskContribution, type RiskSample } from "./risk";
import type { BookHolding } from "@/types/portfolio";
import type { BondCatalogItem } from "@/types/turbonos";

export type RiskQuadrant = "all" | "efficient" | "aggressive" | "defensive" | "drag";
export type ActiveQuadrant = Exclude<RiskQuadrant, "all">;

export interface RiskScatterPoint {
  key: string;
  symbol: string;
  name: string;
  kind: "asset" | "portfolio" | "benchmark";
  isBond: boolean;
  equityList: "stocks" | "cedears" | null;
  categoryKey: string;
  categoryLabel: string;
  color: string;
  volPct: number;
  annReturnPct: number;
  totalReturnPct: number;
  maxDrawdownPct: number;
  weightPct: number;
  volSharePct: number | null;
  beta: number | null;
  quadrant: ActiveQuadrant | null;
}

export interface RiskScatterData {
  points: RiskScatterPoint[];
  portfolio: RiskScatterPoint | null;
  benchmark: RiskScatterPoint | null;
  omittedSymbols: string[];
  calendarDays: number;
}

export interface SelectionSummary {
  count: number;
  totalWeightPct: number;
  totalVolSharePct: number | null;
  weightedReturnPct: number | null;
  weightedVolPct: number | null;
}

export interface HoldingCategory {
  key: string;
  label: string;
  color: string;
}

const MIN_BENCHMARK_SHARE = 0.75;

const BOND_TYPE_CATEGORY: Record<Exclude<BondCatalogItem["type"], "HARD_DOLLAR">, HoldingCategory> = {
  FIXED: { key: "fija", label: "Tasa fija", color: ASSET_COLOR.fija },
  CER: { key: "cer", label: "CER", color: ASSET_COLOR.cer },
  TAMAR: { key: "tamar", label: "TAMAR", color: ASSET_COLOR.tamar },
  DUAL_CER_TAMAR: { key: "dual", label: "Duales", color: ASSET_COLOR.dual },
  DUAL_TAMAR_DL: { key: "dual", label: "Duales", color: ASSET_COLOR.dual },
  DOLLAR_LINKED: { key: "linked", label: "Dólar linked", color: ASSET_COLOR.linked },
  BOPREAL: { key: "bopreal", label: "BOPREAL", color: ASSET_COLOR.bopreal },
};

export function categoryOfHolding(
  holding: Pick<BookHolding, "holdingClass" | "symbol">,
  bondByTicker: ReadonlyMap<string, Pick<BondCatalogItem, "type" | "law">>
): HoldingCategory {
  switch (holding.holdingClass) {
    case "bond": {
      const bond = bondByTicker.get(holding.symbol);
      if (!bond) return { key: "leyArg", label: "Bonos", color: ASSET_COLOR.leyArg };
      if (bond.type === "HARD_DOLLAR") {
        return bond.law === "NY"
          ? { key: "leyNy", label: "Soberanos Ley NY", color: ASSET_COLOR.leyNy }
          : { key: "leyArg", label: "Soberanos Ley ARG", color: ASSET_COLOR.leyArg };
      }
      return BOND_TYPE_CATEGORY[bond.type];
    }
    case "on":
      return { key: "on", label: "ONs", color: "var(--data-series-6)" };
    case "stock":
      return { key: "stock", label: "Acciones", color: "var(--data-series-3)" };
    case "cedear":
      return { key: "cedear", label: "CEDEARs", color: "var(--data-series-4)" };
    case "fci":
    case "cash":
      return { key: "cash", label: "Fondos y efectivo", color: "var(--data-series-5)" };
    case "other":
      return { key: "other", label: "Otros", color: "var(--ink-muted)" };
  }
}

function growthOf(returns: readonly number[]): number {
  let level = 1;
  for (const r of returns) level *= 1 + r;
  return level;
}

function statsOfSeries(
  baseDate: string,
  dates: readonly string[],
  returns: readonly number[],
  calendarDays: number
): { volPct: number; annReturnPct: number; totalReturnPct: number; maxDrawdownPct: number } | null {
  const volPct = annualVolPct(returns);
  const growth = growthOf(returns);
  const cagr = cagrOf(growth, calendarDays);
  if (volPct === null || cagr === null || !Number.isFinite(volPct) || !Number.isFinite(cagr)) return null;
  return {
    volPct,
    annReturnPct: cagr * 100,
    totalReturnPct: (growth - 1) * 100,
    maxDrawdownPct: readDrawdown(baseDate, dates, returns).maxPct,
  };
}

function quadrantOf(
  point: { volPct: number; annReturnPct: number },
  portfolio: { volPct: number; annReturnPct: number } | null
): ActiveQuadrant | null {
  if (!portfolio) return null;
  if (point.volPct <= portfolio.volPct) {
    return point.annReturnPct >= portfolio.annReturnPct ? "efficient" : "defensive";
  }
  return point.annReturnPct >= portfolio.annReturnPct ? "aggressive" : "drag";
}

function cleanBenchmarkReturns(raw: ReadonlyArray<number | null> | null | undefined, expectedLength: number): number[] | null {
  if (!raw || raw.length !== expectedLength || expectedLength === 0) return null;
  const known = raw.filter((r): r is number => r !== null && Number.isFinite(r)).length;
  if (known < expectedLength * MIN_BENCHMARK_SHARE) return null;
  let started = false;
  return raw.map((r) => {
    if (r !== null && Number.isFinite(r)) {
      started = true;
      return r;
    }
    return started ? 0 : 0;
  });
}

export function buildRiskScatter(input: {
  sample: RiskSample;
  contributions: readonly RiskContribution[];
  betasByKey: ReadonlyMap<string, number | null>;
  portfolioBeta: number | null;
  benchmarkReturns?: ReadonlyArray<number | null> | null;
  benchmarkLabel?: string | null;
  catalog: readonly Pick<BondCatalogItem, "ticker" | "tickerMEP" | "tickerCCL" | "type" | "law">[];
}): RiskScatterData {
  const { sample, contributions, betasByKey, portfolioBeta, benchmarkReturns, benchmarkLabel, catalog } = input;
  const calendarDays =
    sample.dates.length > 0 ? isoToDayNum(sample.dates[sample.dates.length - 1]) - isoToDayNum(sample.baseDate) : 0;

  const bondByTicker = new Map<string, Pick<BondCatalogItem, "type" | "law">>();
  for (const bond of catalog) {
    bondByTicker.set(bond.ticker, bond);
    if (bond.tickerMEP) bondByTicker.set(bond.tickerMEP, bond);
    if (bond.tickerCCL) bondByTicker.set(bond.tickerCCL, bond);
  }

  const contribByKey = new Map(contributions.map((c) => [c.key, c]));

  const portStats = statsOfSeries(sample.baseDate, sample.dates, sample.portfolio, calendarDays);
  const portfolio: RiskScatterPoint | null = portStats
    ? {
        key: "portfolio",
        symbol: "Cartera",
        name: "Cartera actual",
        kind: "portfolio",
        isBond: false,
        equityList: null,
        categoryKey: "portfolio",
        categoryLabel: "Cartera",
        color: "var(--brand-accent)",
        ...portStats,
        weightPct: 100,
        volSharePct: 100,
        beta: portfolioBeta,
        quadrant: null,
      }
    : null;

  const benchClean = cleanBenchmarkReturns(benchmarkReturns, sample.dates.length);
  const benchStats = benchClean ? statsOfSeries(sample.baseDate, sample.dates, benchClean, calendarDays) : null;
  const benchmark: RiskScatterPoint | null =
    benchStats && benchmarkLabel
      ? {
          key: "benchmark",
          symbol: benchmarkLabel,
          name: `Referencia: ${benchmarkLabel}`,
          kind: "benchmark",
          isBond: false,
          equityList: null,
          categoryKey: "benchmark",
          categoryLabel: "Benchmark",
          color: "var(--ink-secondary)",
          ...benchStats,
          weightPct: 0,
          volSharePct: null,
          beta: 1,
          quadrant: null,
        }
      : null;

  const omittedSymbols: string[] = [];
  const points: RiskScatterPoint[] = [];

  for (const asset of sample.assets) {
    const stats = statsOfSeries(sample.baseDate, sample.dates, asset.returns, calendarDays);
    if (!stats) {
      omittedSymbols.push(asset.holding.symbol);
      continue;
    }
    const cat = categoryOfHolding(asset.holding, bondByTicker);
    const contrib = contribByKey.get(asset.holding.key);
    const equityList =
      asset.holding.holdingClass === "stock"
        ? "stocks"
        : asset.holding.holdingClass === "cedear"
          ? "cedears"
          : null;
    points.push({
      key: asset.holding.key,
      symbol: asset.holding.symbol,
      name: asset.holding.name,
      kind: "asset",
      isBond: asset.holding.holdingClass === "bond" || asset.holding.holdingClass === "on",
      equityList,
      categoryKey: cat.key,
      categoryLabel: cat.label,
      color: cat.color,
      ...stats,
      weightPct: contrib?.weightPct ?? asset.weight * 100,
      volSharePct: contrib?.volSharePct ?? null,
      beta: betasByKey.get(asset.holding.key) ?? null,
      quadrant: quadrantOf(stats, portfolio),
    });
  }

  return { points, portfolio, benchmark, omittedSymbols, calendarDays };
}

export function summarizeSelection(points: readonly RiskScatterPoint[]): SelectionSummary {
  const totalWeightPct = points.reduce((sum, p) => sum + p.weightPct, 0);
  const withShare = points.filter((p) => p.volSharePct !== null);
  const totalVolSharePct = withShare.length > 0 ? withShare.reduce((sum, p) => sum + (p.volSharePct ?? 0), 0) : null;
  const weightedReturnPct =
    totalWeightPct > 0 ? points.reduce((sum, p) => sum + p.annReturnPct * p.weightPct, 0) / totalWeightPct : null;
  const weightedVolPct =
    totalWeightPct > 0 ? points.reduce((sum, p) => sum + p.volPct * p.weightPct, 0) / totalWeightPct : null;

  return {
    count: points.length,
    totalWeightPct,
    totalVolSharePct,
    weightedReturnPct,
    weightedVolPct,
  };
}
