import {
  isMonthlyRate,
  simulateCurve,
  type CurveFamilyKey,
  type FamilyCurveRow,
  type FixedYieldMetric,
} from "./curveSimulator";
import { atPutHorizon, horizonTicker } from "./putHorizon";
import type { BondValuation, CorporateBondRow } from "@/types/turbonos";

/**
 * Mapa de calor del simulador: cuánto cambia el precio de cada bono si pasa a rendir cada nivel
 * de tasa nativa. La cuenta es la misma de "Tasa objetivo" (`simulateCurve`), un nivel por columna.
 */

export const HEATMAP_STEPS_PCT = [0.5, 1, 2] as const;
export type HeatmapStepPct = (typeof HEATMAP_STEPS_PCT)[number];

export type HeatmapFamilyKey = CurveFamilyKey | "CORPORATES";

export interface HeatmapConfig {
  steps: readonly number[];
  defaultStep: number;
  /** null = estrictamente > 0; número = piso mínimo permitido (permite negativos en CER/DL). */
  minLevelPct: number | null;
  centerPrecision: number;
  /** Nivel de variación porcentual en el que la escala de color llega al máximo. */
  fullColorPct: number;
  currencyLabel: "US$" | "$";
  caveat: string | null;
}

/** Seis niveles a cada lado del centro. */
const COLUMNS_PER_SIDE = 6;

const USD_STEPS = [0.5, 1, 2] as const;
const MONTHLY_STEPS = [0.1, 0.25, 0.5] as const;
const ANNUAL_PESO_STEPS = [1, 2, 5] as const;

export function heatmapConfigFor(
  family: HeatmapFamilyKey,
  fixedMetric?: FixedYieldMetric
): HeatmapConfig {
  switch (family) {
    case "SOBERANOS":
      return {
        steps: USD_STEPS,
        defaultStep: 1,
        minLevelPct: null,
        centerPrecision: 1,
        fullColorPct: 40,
        currencyLabel: "US$",
        caveat: null,
      };
    case "BOPREAL":
      return {
        steps: USD_STEPS,
        defaultStep: 1,
        minLevelPct: null,
        centerPrecision: 1,
        fullColorPct: 20,
        currencyLabel: "US$",
        caveat: null,
      };
    case "CORPORATES":
      return {
        steps: USD_STEPS,
        defaultStep: 1,
        minLevelPct: null,
        centerPrecision: 1,
        fullColorPct: 20,
        currencyLabel: "US$",
        caveat:
          "Valúa a vencimiento sobre los flujos contractuales (no modela rescates anticipados opcionales).",
      };
    case "CER":
      return {
        steps: USD_STEPS,
        defaultStep: 1,
        minLevelPct: -10,
        centerPrecision: 1,
        fullColorPct: 40,
        currencyLabel: "$",
        caveat: "Mantiene constante la inflación implícita del escenario.",
      };
    case "DL":
      return {
        steps: USD_STEPS,
        defaultStep: 1,
        minLevelPct: -10,
        centerPrecision: 1,
        fullColorPct: 20,
        currencyLabel: "$",
        caveat: "Mantiene constante la devaluación implícita del escenario.",
      };
    case "FIXED":
    case "TAMAR":
    case "DUAL": {
      const monthly = isMonthlyRate(family, fixedMetric);
      return {
        steps: monthly ? MONTHLY_STEPS : ANNUAL_PESO_STEPS,
        defaultStep: monthly ? 0.25 : 2,
        minLevelPct: null,
        centerPrecision: monthly ? 0.25 : 1,
        fullColorPct: family === "DUAL" && !monthly ? 20 : 15,
        currencyLabel: "$",
        caveat:
          family === "FIXED"
            ? null
            : "Descuenta los flujos proyectados del escenario actual a la tasa objetivo de cada columna.",
      };
    }
  }
}

export interface YieldHeatmapCell {
  levelPct: number;
  /** De la tasa de hoy a la de la columna, en pb. */
  deltaBps: number;
  price: number | null;
  priceChangePct: number | null;
}

export interface YieldHeatmapRow {
  row: FamilyCurveRow;
  cells: YieldHeatmapCell[];
  /** Columna más cercana a la tasa de hoy; null si queda fuera del rango. */
  currentIndex: number | null;
}

/**
 * Centro de las columnas: la mediana de las tasas, redondeada a `precision`. Con `previous`,
 * el centro no se mueve hasta que la mediana se aleja más de `precision`: si no, las columnas
 * saltarían con cada precio.
 */
export function heatmapCenterPct(
  rows: readonly FamilyCurveRow[],
  previous: number | null = null,
  precision = 1
): number | null {
  if (rows.length === 0) return previous;
  const yields = rows.map((r) => r.yieldPct).sort((a, b) => a - b);
  const mid = yields.length >> 1;
  const median = yields.length % 2 ? yields[mid] : (yields[mid - 1] + yields[mid]) / 2;
  if (previous !== null && Math.abs(median - previous) <= precision) return previous;
  return Number((Math.round(median / precision) * precision).toFixed(4));
}

/** Niveles de tasa de las columnas, de menor a mayor (positivos salvo que `minLevelPct` admita negativos). */
export function heatmapLevels(
  centerPct: number,
  stepPct: number,
  minLevelPct: number | null = null
): number[] {
  let first = centerPct - COLUMNS_PER_SIDE * stepPct;
  if (minLevelPct === null) {
    while (first <= 1e-9) first += stepPct;
  } else {
    while (first < minLevelPct - 1e-9) first += stepPct;
  }
  return Array.from({ length: 2 * COLUMNS_PER_SIDE + 1 }, (_, i) =>
    Number((first + i * stepPct).toFixed(4))
  );
}

/** Una fila por bono, ordenada por vencimiento. */
export function buildYieldHeatmap(
  rows: readonly FamilyCurveRow[],
  family: HeatmapFamilyKey,
  levels: readonly number[],
  fixedMetric?: FixedYieldMetric
): YieldHeatmapRow[] {
  const ordered = [...rows].sort(
    (a, b) => a.daysToMaturity - b.daysToMaturity || a.ticker.localeCompare(b.ticker)
  );
  const simFamily: CurveFamilyKey = family === "CORPORATES" ? "BOPREAL" : family;
  const byLevel = levels.map((level) =>
    simulateCurve(ordered, simFamily, "target", level, fixedMetric).items
  );
  const halfStep = levels.length > 1 ? (levels[1] - levels[0]) / 2 : 0;

  return ordered.map((row, i) => {
    const cells = byLevel.map((items, j) => ({
      levelPct: levels[j],
      deltaBps: items[i].deltaBps,
      price: items[i].simulatedPrice,
      priceChangePct: items[i].priceChangePct,
    }));
    const nearest = cells.reduce(
      (best, cell, j) =>
        best < 0 || Math.abs(cell.deltaBps) < Math.abs(cells[best].deltaBps) ? j : best,
      -1
    );
    const inRange = nearest >= 0 && Math.abs(cells[nearest].deltaBps) <= halfStep * 100 + 1e-6;
    return { row, cells, currentIndex: inRange ? nearest : null };
  });
}

/** Adapta las ONs filtradas al formato del mapa de calor usando la especie/precio visible en tabla. */
export function buildCorporateHeatmapRows(
  rows: readonly CorporateBondRow[],
  valuations: Readonly<Record<string, BondValuation>>
): FamilyCurveRow[] {
  const out: FamilyCurveRow[] = [];
  for (const row of rows) {
    const raw = valuations[row.item.ticker];
    if (!raw) continue;
    const v = atPutHorizon(raw);
    const price = row.price ?? v.marketPrice;
    const yieldPct = row.impliedTirTeaPct ?? v.impliedTEA;
    const md = row.modifiedDuration ?? v.modifiedDuration;
    if (
      price === null ||
      !Number.isFinite(price) ||
      price <= 0 ||
      yieldPct === null ||
      !Number.isFinite(yieldPct) ||
      v.daysToMaturity <= 0 ||
      v.projectedFlows.length === 0
    ) {
      continue;
    }
    out.push({
      ticker: v.bond.ticker,
      quoteTicker: row.displayTicker || horizonTicker(v),
      name: v.bond.name,
      family: "BOPREAL",
      group: "SINGLE",
      x: md ?? v.daysToMaturity / 365,
      yieldPct,
      price,
      pv: v.presentValue,
      displayCurrency: "USD",
      edgePct: v.presentValue > 0 ? (v.presentValue / price - 1) * 100 : 0,
      spreadBps: null,
      modifiedDuration: md,
      daysToMaturity: v.daysToMaturity,
      valuation: v,
    });
  }
  return out;
}
