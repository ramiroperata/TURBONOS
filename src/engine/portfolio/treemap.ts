/**
 * Mapa de composición y rendimiento (Squarified Treemap) para Cartera.
 *
 * Algoritmo Bruls–Huizing–van Wijk sobre el área normalizada [0, 100] × [0, 100].
 * Reutiliza `allocationBars` para los cortes, `holdingReturns` para los retornos
 * históricos y `quantile` para la escala cromática. Sin colores fijos ni ceros
 * inventados: lo que no tiene dato va en null con su motivo.
 * Módulo puro: sin React, Next ni red.
 */
import { allocationBars, type AllocationCut, type TaggedHolding } from "./allocation";
import type { ReturnPanel } from "./returnPanel";
import { holdingReturns, quantile } from "./risk";
import type { BookHolding } from "@/types/portfolio";

export type TreemapMetric = "day" | "m1" | "ytd" | "y1" | "unrealized";
export type TreemapCurrency = "ARS" | "MEP";

export interface TreemapRect<T> {
  item: T;
  /** Coordenadas en porcentaje [0, 100]. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TreemapLeaf {
  key: string;
  symbol: string;
  name: string;
  label: string;
  group: string;
  holdingClass: BookHolding["holdingClass"];
  isBondOrOn: boolean;
  valueArs: number;
  valueUsd: number | null;
  weightPct: number;
  metricPct: number | null;
  metricMissingReason: string | null;
  dayPnlArs: number | null;
  dayPnlUsd: number | null;
  pnlArs: number | null;
  pnlUsd: number | null;
}

export interface TreemapGroup {
  label: string;
  valueArs: number;
  valueUsd: number | null;
  weightPct: number;
  metricPct: number | null;
  leaves: TreemapLeaf[];
}

export interface PortfolioTreemapData {
  groups: TreemapGroup[];
  scalePct: number;
  metricCoveragePct: number;
  missingCount: number;
  historyRange: { from: string; to: string } | null;
}

const MAX_STALE = 10;
const METRIC_SESSIONS: Partial<Record<TreemapMetric, number>> = { m1: 21, y1: 252 };
const MIN_SCALE: Record<TreemapMetric, number> = { day: 2, m1: 8, ytd: 15, y1: 15, unrealized: 15 };
const MAX_SCALE: Record<TreemapMetric, number> = { day: 12, m1: 40, ytd: 100, y1: 100, unrealized: 100 };

function worstAspectRatio(areas: readonly number[], side: number): number {
  if (areas.length === 0 || side <= 0) return Infinity;
  let sum = 0;
  let max = -Infinity;
  let min = Infinity;
  for (const a of areas) {
    sum += a;
    if (a > max) max = a;
    if (a < min) min = a;
  }
  if (!(sum > 0) || !(min > 0)) return Infinity;
  const sideSq = side * side;
  return Math.max((sideSq * max) / (sum * sum), (sum * sum) / (sideSq * min));
}

/**
 * Distribuye ítems con `value > 0` dentro de [0, 100] × [0, 100] minimizando el
 * estiramiento de los rectángulos según el `aspectRatio` (ancho / alto) del lienzo.
 */
export function layoutSquarified<T extends { value: number }>(
  items: readonly T[],
  aspectRatio = 1.6
): TreemapRect<T>[] {
  const valid = items
    .filter((item) => Number.isFinite(item.value) && item.value > 0)
    .sort((a, b) => b.value - a.value);
  if (valid.length === 0) return [];

  const ratio = Number.isFinite(aspectRatio) && aspectRatio > 0 ? aspectRatio : 1.6;
  const width = 100 * ratio;
  const height = 100;
  const totalValue = valid.reduce((sum, item) => sum + item.value, 0);
  const scale = (width * height) / totalValue;

  const rects: Array<TreemapRect<T>> = [];
  let box = { x: 0, y: 0, w: width, h: height };
  let row: Array<{ item: T; area: number }> = [];

  const commitRow = () => {
    if (row.length === 0) return;
    const rowSum = row.reduce((sum, entry) => sum + entry.area, 0);
    if (box.w >= box.h) {
      const colW = box.h > 0 ? rowSum / box.h : 0;
      let cy = box.y;
      for (const entry of row) {
        const ch = colW > 0 ? entry.area / colW : 0;
        rects.push({
          item: entry.item,
          x: box.x / ratio,
          y: cy,
          w: Math.max(0, colW / ratio),
          h: Math.max(0, ch),
        });
        cy += ch;
      }
      box = { x: box.x + colW, y: box.y, w: Math.max(0, box.w - colW), h: box.h };
    } else {
      const rowH = box.w > 0 ? rowSum / box.w : 0;
      let cx = box.x;
      for (const entry of row) {
        const cw = rowH > 0 ? entry.area / rowH : 0;
        rects.push({
          item: entry.item,
          x: cx / ratio,
          y: box.y,
          w: Math.max(0, cw / ratio),
          h: Math.max(0, rowH),
        });
        cx += cw;
      }
      box = { x: box.x, y: box.y + rowH, w: box.w, h: Math.max(0, box.h - rowH) };
    }
    row = [];
  };

  for (const item of valid) {
    const area = item.value * scale;
    const side = Math.min(box.w, box.h);
    if (row.length === 0) {
      row.push({ item, area });
      continue;
    }
    const currentAreas = row.map((entry) => entry.area);
    const nextAreas = [...currentAreas, area];
    if (worstAspectRatio(nextAreas, side) <= worstAspectRatio(currentAreas, side)) {
      row.push({ item, area });
    } else {
      commitRow();
      row.push({ item, area });
    }
  }
  commitRow();

  return rects;
}

const holdingLabel = (h: BookHolding): string => {
  if (h.holdingClass === "cash") return h.currency === "USD" ? "USD" : "ARS";
  return h.species === "mep" ? `${h.symbol} (D)` : h.species === "ccl" ? `${h.symbol} (C)` : h.symbol;
};

function resolveHistoryAnchor(panel: ReturnPanel | null, metric: TreemapMetric): number | null {
  if (!panel || panel.dates.length < 2) return null;
  const n = panel.dates.length;
  if (metric === "ytd") {
    const currentYear = panel.dates[n - 1].slice(0, 4);
    let idx = -1;
    for (let i = n - 2; i >= 0; i--) {
      if (panel.dates[i].slice(0, 4) < currentYear) {
        idx = i;
        break;
      }
    }
    return idx >= 0 ? idx : null;
  }
  const sessions = METRIC_SESSIONS[metric];
  if (sessions === undefined) return null;
  return n - 1 >= sessions ? n - 1 - sessions : null;
}

function historyReturnPct(
  panel: ReturnPanel,
  holding: BookHolding,
  currency: TreemapCurrency,
  anchorIdx: number
): { value: number | null; reason: string | null } {
  const n = panel.dates.length;
  const raw = holdingReturns(panel, holding, currency === "ARS" ? "ARS" : "MEP");
  if (raw === null) return { value: null, reason: "sin historia de precios" };

  const last = raw.findLastIndex((r) => r !== null);
  if (last < 0 || n - 1 - last > MAX_STALE) return { value: null, reason: "sin precios recientes" };

  if (holding.holdingClass !== "cash" && holding.feedKey !== null) {
    const closes = panel.history.prices[holding.feedKey];
    const hadPriceAtAnchor = closes?.slice(0, anchorIdx + 1).some((p) => p !== null) ?? false;
    if (!hadPriceAtAnchor) return { value: null, reason: "sin historia suficiente" };
  } else {
    const first = raw.findIndex((r) => r !== null);
    if (first < 0 || first > anchorIdx + 1) return { value: null, reason: "sin historia suficiente" };
  }

  let level = 1;
  let count = 0;
  for (let i = anchorIdx + 1; i < n; i++) {
    const r = raw[i];
    if (r === null) continue;
    level *= 1 + r;
    count += 1;
  }
  if (count === 0) return { value: null, reason: "sin historia suficiente" };
  const pct = (level - 1) * 100;
  return Number.isFinite(pct) ? { value: pct, reason: null } : { value: null, reason: "sin historia suficiente" };
}

function metricOfHolding(
  holding: BookHolding,
  metric: TreemapMetric,
  currency: TreemapCurrency,
  panel: ReturnPanel | null,
  anchorIdx: number | null
): { value: number | null; reason: string | null } {
  if (metric === "day") {
    if (holding.dayChangePct !== null && Number.isFinite(holding.dayChangePct)) {
      return { value: holding.dayChangePct, reason: null };
    }
    return {
      value: null,
      reason: holding.holdingClass === "cash" ? "efectivo" : "sin variación del día",
    };
  }

  if (metric === "unrealized") {
    const value = currency === "ARS" ? holding.pnlArsPct : holding.pnlUsdPct;
    if (value !== null && Number.isFinite(value)) return { value, reason: null };
    return { value: null, reason: "sin costo cargado" };
  }

  if (!panel || anchorIdx === null) {
    return { value: null, reason: "sin historia suficiente" };
  }
  return historyReturnPct(panel, holding, currency, anchorIdx);
}

function weightedAverageMetric(leaves: readonly TreemapLeaf[]): number | null {
  let num = 0;
  let den = 0;
  for (const leaf of leaves) {
    if (leaf.metricPct === null || !(leaf.valueArs > 0)) continue;
    num += leaf.metricPct * leaf.valueArs;
    den += leaf.valueArs;
  }
  return den > 0 ? num / den : null;
}

export function buildPortfolioTreemap(input: {
  rows: readonly TaggedHolding[];
  cut: AllocationCut;
  metric: TreemapMetric;
  currency: TreemapCurrency;
  panel: ReturnPanel | null;
}): PortfolioTreemapData {
  const { rows, cut, metric, currency, panel } = input;
  const bars = allocationBars(rows, cut);
  const anchorIdx = metric === "day" || metric === "unrealized" ? null : resolveHistoryAnchor(panel, metric);
  const historyRange =
    panel && anchorIdx !== null ? { from: panel.dates[anchorIdx], to: panel.dates[panel.dates.length - 1] } : null;

  const totalArs = rows.reduce((sum, r) => sum + r.holding.valueArs, 0);
  let coveredArs = 0;
  let missingCount = 0;
  const absValues: number[] = [];

  const groups: TreemapGroup[] = bars.map((bar) => {
    const leaves: TreemapLeaf[] = bar.members.map((h) => {
      const m = metricOfHolding(h, metric, currency, panel, anchorIdx);
      if (m.value !== null) {
        coveredArs += h.valueArs;
        absValues.push(Math.abs(m.value));
      } else {
        missingCount += 1;
      }
      return {
        key: h.key,
        symbol: h.symbol,
        name: h.name,
        label: holdingLabel(h),
        group: bar.label,
        holdingClass: h.holdingClass,
        isBondOrOn: h.species !== null,
        valueArs: h.valueArs,
        valueUsd: h.valueUsd,
        weightPct: h.weightPct,
        metricPct: m.value,
        metricMissingReason: m.reason,
        dayPnlArs: h.dayPnlArs,
        dayPnlUsd: h.dayPnlUsd,
        pnlArs: h.pnlArs,
        pnlUsd: h.pnlUsd,
      };
    });

    return {
      label: bar.label,
      valueArs: bar.valueArs,
      valueUsd: bar.valueUsd,
      weightPct: bar.weightPct,
      metricPct: weightedAverageMetric(leaves),
      leaves,
    };
  });

  const p90 = quantile(absValues, 0.9);
  const rawScale = p90 !== null && p90 > 0 ? p90 : MIN_SCALE[metric];
  const scalePct = Math.min(MAX_SCALE[metric], Math.max(MIN_SCALE[metric], rawScale));

  return {
    groups,
    scalePct,
    metricCoveragePct: totalArs > 0 ? (coveredArs / totalArs) * 100 : 0,
    missingCount,
    historyRange,
  };
}
