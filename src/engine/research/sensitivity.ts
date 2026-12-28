/**
 * Análisis de sensibilidad 2D sobre parámetros clave de cada estrategia dinámica.
 * Sirve para distinguir mesetas robustas de parámetros aislados sobreajustados.
 * Módulo puro, sin React, Next, red ni variables de entorno.
 */
import { runStrategyBacktest, type StrategyRunInput } from "@/engine/research/strategies";
import type { SensitivityCell, SensitivityGrid, StrategyConfig, StrategyRebalanceFreq } from "@/types/research";

const FREQ_OPTIONS: ReadonlyArray<{ value: StrategyRebalanceFreq; label: string }> = [
  { value: "monthly", label: "Mensual" },
  { value: "quarterly", label: "Trimestral" },
  { value: "annual", label: "Anual" },
];

function medianOf(sorted: readonly number[]): number | null {
  const n = sorted.length;
  if (n === 0) return null;
  const mid = Math.floor(n / 2);
  return n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

interface AxisSpec {
  rowLabel: string;
  colLabel: string;
  rows: Array<{ label: string; patch: Partial<StrategyConfig>; matches: (c: StrategyConfig) => boolean }>;
  cols: Array<{ label: string; patch: Partial<StrategyConfig>; matches: (c: StrategyConfig) => boolean }>;
}

function axesFor(config: StrategyConfig, assetCount: number): AxisSpec {
  switch (config.kind) {
    case "walk_forward":
      return {
        rowLabel: "Frecuencia",
        colLabel: "Ventana (ruedas)",
        rows: FREQ_OPTIONS.map((f) => ({ label: f.label, patch: { rebalanceFreq: f.value }, matches: (c) => c.rebalanceFreq === f.value })),
        cols: [126, 252, 504, 756].map((d) => ({ label: `${d}d`, patch: { trainDays: d }, matches: (c) => Math.round(c.trainDays) === d })),
      };
    case "momentum": {
      const ks = [1, 2, 3].filter((k) => k <= Math.max(1, assetCount));
      return {
        rowLabel: "Top K",
        colLabel: "Lookback",
        rows: ks.map((k) => ({ label: `Top ${k}`, patch: { momentumTopK: k }, matches: (c) => Math.round(c.momentumTopK) === k })),
        cols: [63, 126, 189, 252].map((d) => ({ label: `${d}d`, patch: { momentumLookback: d }, matches: (c) => Math.round(c.momentumLookback) === d })),
      };
    }
    case "trend_sma":
      return {
        rowLabel: "Frecuencia",
        colLabel: "Media móvil",
        rows: FREQ_OPTIONS.map((f) => ({ label: f.label, patch: { rebalanceFreq: f.value }, matches: (c) => c.rebalanceFreq === f.value })),
        cols: [50, 100, 150, 200, 250].map((d) => ({ label: `${d}d`, patch: { smaDays: d }, matches: (c) => Math.round(c.smaDays) === d })),
      };
    case "inverse_vol":
      return {
        rowLabel: "Frecuencia",
        colLabel: "Ventana vol.",
        rows: FREQ_OPTIONS.map((f) => ({ label: f.label, patch: { rebalanceFreq: f.value }, matches: (c) => c.rebalanceFreq === f.value })),
        cols: [21, 63, 126, 252].map((d) => ({ label: `${d}d`, patch: { volWindowDays: d }, matches: (c) => Math.round(c.volWindowDays) === d })),
      };
    case "vol_target":
      return {
        rowLabel: "Ventana vol.",
        colLabel: "Vol. objetivo",
        rows: [21, 63, 126].map((d) => ({ label: `${d}d`, patch: { volWindowDays: d }, matches: (c) => Math.round(c.volWindowDays) === d })),
        cols: [0.08, 0.12, 0.16, 0.2].map((v) => ({
          label: `${Math.round(v * 100)}%`,
          patch: { targetVolAnnual: v },
          matches: (c) => Math.abs(c.targetVolAnnual - v) < 1e-6,
        })),
      };
  }
}

export function runParameterSensitivity(input: StrategyRunInput): SensitivityGrid {
  const { config, dataset } = input;
  const axes = axesFor(config, dataset.assetIds.length);
  const sharpes: number[] = [];
  const cagrs: number[] = [];
  let validCount = 0;

  const cells: SensitivityCell[][] = axes.rows.map((row, rowIndex) =>
    axes.cols.map((col, colIndex) => {
      const patch = { ...row.patch, ...col.patch };
      const res = runStrategyBacktest({ ...input, config: { ...config, ...patch } });
      const isCurrent = row.matches(config) && col.matches(config);
      if (!res) {
        return {
          rowIndex,
          colIndex,
          patch,
          isCurrent,
          valid: false,
          sharpe: null,
          cagr: null,
          maxDrawdown: null,
          turnover: null,
        };
      }
      validCount += 1;
      if (res.metrics.sharpe !== null) sharpes.push(res.metrics.sharpe);
      if (res.metrics.cagr !== null) cagrs.push(res.metrics.cagr);
      return {
        rowIndex,
        colIndex,
        patch,
        isCurrent,
        valid: true,
        sharpe: res.metrics.sharpe,
        cagr: res.metrics.cagr,
        maxDrawdown: res.metrics.maxDrawdown,
        turnover: res.turnoverAnnualized,
      };
    })
  );

  sharpes.sort((a, b) => a - b);
  cagrs.sort((a, b) => a - b);
  const positiveSharpePct = sharpes.length > 0 ? sharpes.filter((s) => s > 0).length / sharpes.length : null;

  return {
    kind: config.kind,
    rowLabel: axes.rowLabel,
    colLabel: axes.colLabel,
    rows: axes.rows.map((r) => r.label),
    cols: axes.cols.map((c) => c.label),
    cells,
    validCount,
    totalCells: axes.rows.length * axes.cols.length,
    minSharpe: sharpes[0] ?? null,
    medianSharpe: medianOf(sharpes),
    maxSharpe: sharpes.at(-1) ?? null,
    minCagr: cagrs[0] ?? null,
    medianCagr: medianOf(cagrs),
    maxCagr: cagrs.at(-1) ?? null,
    positiveSharpePct,
  };
}
