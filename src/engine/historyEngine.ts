import { format, isWeekend, parseISO, subDays } from "date-fns";
import { diffCalendarDays } from "@/engine/dcfEngine";
import historyAnchorsData from "@/data/history_anchors.json";
import type {
  BondCatalogItem,
  BondHistoryStats,
  BondValuation,
  DailyMarketSnapshot,
  HistoricalPoint,
  HistoryApiResponse,
  HistoryRange,
  VolumeAnalytics,
} from "@/types/turbonos";

interface AnchorEntry {
  minY: number;
  maxY: number;
  dailyVolPct: number;
  avgVol20dArsM: number;
}

const ANCHORS = historyAnchorsData as {
  ggalVar95DailyPct: number;
  familyAvgVolume20dArsM: Record<string, number>;
  tickerAnchors: Record<string, AnchorEntry>;
};

const RANGE_POINTS: Record<HistoryRange, number> = {
  "1M": 21,
  "3M": 63,
  "6M": 126,
  "1A": 252,
};

function hashTicker(ticker: string): number {
  let h = 2166136261;
  for (let i = 0; i < ticker.length; i++) {
    h ^= ticker.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function getTradingDatesEnding(endISO: string, count: number): string[] {
  const dates: string[] = [];
  let cursor = parseISO(`${endISO}T12:00:00`);
  while (dates.length < count) {
    if (!isWeekend(cursor)) {
      dates.push(format(cursor, "yyyy-MM-dd"));
    }
    cursor = subDays(cursor, 1);
  }
  return dates.reverse();
}

function defaultAnchorForValuation(val: BondValuation): AnchorEntry {
  const explicit = ANCHORS.tickerAnchors[val.bond.ticker];
  if (explicit) return explicit;
  const cur = getPrimaryYieldForBond(val);
  const base = cur ?? (val.bond.type === "FIXED" ? 2.15 : val.bond.type === "CER" ? 7.0 : 12.0);
  if (val.bond.type === "FIXED") {
    return { minY: Math.max(1.2, base - 0.55), maxY: base + 1.15, dailyVolPct: 0.48, avgVol20dArsM: 18_000 };
  }
  if (val.bond.type === "CER") {
    return { minY: Math.max(1.5, base - 3.2), maxY: base + 4.8, dailyVolPct: 1.15, avgVol20dArsM: 14_000 };
  }
  if (val.bond.type === "TAMAR" || val.bond.type === "DUAL_CER_TAMAR" || val.bond.type === "DUAL_TAMAR_DL") {
    return { minY: Math.max(18, base - 7.5), maxY: base + 9.5, dailyVolPct: 0.9, avgVol20dArsM: 10_000 };
  }
  if (val.bond.type === "DOLLAR_LINKED") {
    return { minY: Math.max(0.5, base - 4.0), maxY: base + 6.0, dailyVolPct: 1.25, avgVol20dArsM: 11_000 };
  }
  return { minY: Math.max(0, base - 5.2), maxY: base + 6.8, dailyVolPct: 1.65, avgVol20dArsM: 12_000 };
}

export function getPrimaryYieldForBond(val: BondValuation): number | null {
  switch (val.bond.type) {
    case "FIXED":
      return val.impliedTEM;
    case "CER":
      return val.realTIR;
    case "DOLLAR_LINKED":
      return val.usdOfficialTIR;
    default:
      return val.impliedTEA;
  }
}

function buildSeedSeries(params: {
  ticker: string;
  dates: string[];
  anchor: AnchorEntry;
  currentYield: number | null;
  currentPrice: number | null;
  currentSpreadBps: number | null;
  md: number;
}): HistoricalPoint[] {
  const { ticker, dates, anchor, currentYield, currentPrice, currentSpreadBps, md } = params;
  const rand = mulberry32(hashTicker(ticker));
  const n = dates.length;
  const minY = Math.min(anchor.minY, currentYield ?? anchor.minY);
  const maxY = Math.max(anchor.maxY, currentYield ?? anchor.maxY);
  const endY = currentYield ?? (minY + maxY) * 0.52;
  const endPx = currentPrice ?? 100;
  const endSpread = currentSpreadBps ?? 0;

  // Deterministic mean-reverting random walk bridged to exact current observation
  const raw: number[] = [];
  let level = 0;
  for (let i = 0; i < n; i++) {
    const u1 = Math.max(1e-6, rand());
    const u2 = rand();
    const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    level = level * 0.965 + z * 0.19;
    raw.push(level);
  }
  const rawMin = Math.min(...raw);
  const rawMax = Math.max(...raw);
  const span = Math.max(0.1, rawMax - rawMin);

  const normalized = raw.map((v) => minY + ((v - rawMin) / span) * (maxY - minY));
  const lastRaw = normalized[n - 1];
  const spreadVol = Math.max(12, anchor.dailyVolPct * 22);

  const points: HistoricalPoint[] = [];
  let prevY = endY;
  for (let i = 0; i < n; i++) {
    const t = n > 1 ? i / (n - 1) : 1;
    // Smooth bridge so final point equals currentYield while preserving 1Y range
    const bridged = normalized[i] + (endY - lastRaw) * Math.pow(t, 2);
    const y = Number(Math.max(minY, Math.min(maxY, i === n - 1 ? endY : bridged)).toFixed(3));

    const dyPct = (y - endY) / 100;
    const effMd = Math.max(0.25, md);
    // Add slight return noise aligned to anchor.dailyVolPct so VaR 95% is realistic
    const noiseZ = (rand() - 0.5) * 2 * (anchor.dailyVolPct / 100) * 0.85;
    const priceRatio = Math.max(0.35, 1 - effMd * dyPct + (i === n - 1 ? 0 : noiseZ));
    const px = Number((i === n - 1 ? endPx : endPx * priceRatio).toFixed(4));

    const driftSpread = (y - prevY) * 18;
    const sp = Number(
      (i === n - 1 ? endSpread : endSpread + (rand() - 0.5) * spreadVol + driftSpread * 0.35).toFixed(1)
    );
    const volJitter = 0.55 + rand() * 0.95;
    const vol = Number((anchor.avgVol20dArsM * volJitter).toFixed(1));
    prevY = y;

    points.push({
      date: dates[i],
      price: px,
      yieldPct: y,
      spreadVsCurveBps: sp,
      volumeArsM: vol,
      isReal: false,
    });
  }

  return points;
}

export function sliceSeriesByRange(
  series: HistoricalPoint[],
  range: HistoryRange
): HistoricalPoint[] {
  const maxLen = RANGE_POINTS[range];
  if (series.length <= maxLen) return series;
  return series.slice(series.length - maxLen);
}

/** Ruedas reales mínimas para mostrar percentil 1A y VaR 95%. */
export const MIN_REAL_POINTS_FOR_STATS = 20;
/** Ruedas reales mínimas para el promedio de volumen de 20 ruedas. */
export const MIN_REAL_POINTS_FOR_VOLUME = 5;

/** Fin de semana largo como máximo: más días entre puntos es un hueco, no un retorno diario. */
const MAX_RETURN_GAP_DAYS = 5;
/** El bono cotiza ex-cupón unos días hábiles antes del pago. */
const EX_DATE_WINDOW_DAYS = 4;

/** Percentil 5 empírico de retornos diarios (%). null con menos de MIN_REAL_POINTS_FOR_STATS. */
function empiricalVar95(returns: number[]): number | null {
  if (returns.length < MIN_REAL_POINTS_FOR_STATS) return null;
  const sorted = [...returns].sort((a, b) => a - b);
  const idx = Math.max(0, Math.floor(0.05 * (sorted.length - 1)));
  return Number(sorted[idx].toFixed(2));
}

/**
 * VaR 95% diario de GGAL con los retornos reales del último año (252 ruedas) guardados
 * por el cron. Con menos de 20 observaciones rige la referencia estática.
 */
export function computeGgalVar95(snapshots: DailyMarketSnapshot[]): {
  ggalVar95DailyPct: number;
  ggalVar95IsReal: boolean;
} {
  const returns = [...snapshots]
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-252)
    .map((s) => s.ggalPctChange)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const real = empiricalVar95(returns);
  return {
    ggalVar95DailyPct: real ?? ANCHORS.ggalVar95DailyPct,
    ggalVar95IsReal: real !== null,
  };
}

function crossesExDate(d0: string, d1: string, paymentDate: string): boolean {
  return paymentDate > d0 && diffCalendarDays(d1, paymentDate) <= EX_DATE_WINDOW_DAYS;
}

/**
 * Fechas de pago del bono en la ventana histórica: las del catálogo y, como el catálogo
 * no conserva flujos vencidos, las anteriores inferidas hacia atrás con su período.
 */
export function paymentDatesForHistory(bond: BondCatalogItem, fromISO: string): string[] {
  const dates = bond.cashflows.map((f) => f.date);
  if (bond.cashflows.length >= 2) {
    const gap = diffCalendarDays(bond.cashflows[0].date, bond.cashflows[1].date);
    const months = gap <= 45 ? 1 : gap <= 120 ? 3 : 6;
    const d = new Date(`${bond.cashflows[0].date}T12:00:00Z`);
    for (let i = 0; i < 40; i++) {
      d.setUTCMonth(d.getUTCMonth() - months);
      const iso = d.toISOString().slice(0, 10);
      if (iso < fromISO) break;
      dates.push(iso);
    }
  }
  return dates.sort();
}

export function computeHistoricalBondStats(params: {
  ticker: string;
  series: HistoricalPoint[];
  currentYield: number | null;
  currentVolumeArsM: number | null;
  ggalVar95DailyPct: number;
  ggalVar95IsReal?: boolean;
  source: BondHistoryStats["source"];
  /** Fechas de pago (cupón/amortización): los retornos que cruzan un corte de cupón se descartan. */
  paymentDates?: string[];
}): BondHistoryStats {
  const { ticker, series, currentYield, currentVolumeArsM, ggalVar95DailyPct, source } = params;
  const paymentDates = params.paymentDates ?? [];
  // Solo ruedas reales: los puntos simulados (isReal === false) sirven para dibujar,
  // nunca para percentil, VaR ni volumen relativo.
  const last1Y = series.slice(-252).filter((p) => p.isReal !== false);
  const yields = last1Y
    .map((p) => p.yieldPct)
    .filter((v): v is number => v !== null && Number.isFinite(v));

  const minYield1Y = yields.length > 0 ? Math.min(...yields) : null;
  const maxYield1Y = yields.length > 0 ? Math.max(...yields) : null;
  const refYield = currentYield ?? (yields.length > 0 ? yields[yields.length - 1] : null);

  let percentile1Y: number | null = null;
  if (refYield !== null && yields.length >= MIN_REAL_POINTS_FOR_STATS) {
    const belowCount = yields.filter((y) => y < refYield).length;
    percentile1Y = Math.min(100, Math.max(0, (belowCount / yields.length) * 100));
  }

  // Retornos diarios entre ruedas reales consecutivas. Se descartan los que cruzan un
  // pago: el precio cae por el cupón/amortización cobrado, no por riesgo de mercado.
  const priced = last1Y.filter(
    (p): p is HistoricalPoint & { price: number } =>
      p.price !== null && Number.isFinite(p.price) && p.price > 0
  );
  const returns: number[] = [];
  for (let i = 1; i < priced.length; i++) {
    const d0 = priced[i - 1].date;
    const d1 = priced[i].date;
    if (diffCalendarDays(d0, d1) > MAX_RETURN_GAP_DAYS) continue;
    if (paymentDates.some((pd) => crossesExDate(d0, d1, pd))) continue;
    returns.push((priced[i].price / priced[i - 1].price - 1) * 100);
  }
  const var95DailyPct = empiricalVar95(returns);

  const vols20 = last1Y
    .slice(-20)
    .map((p) => p.volumeArsM)
    .filter((v): v is number => v !== null && Number.isFinite(v) && v > 0);
  const avgVolume20dArsM =
    vols20.length >= MIN_REAL_POINTS_FOR_VOLUME
      ? Number((vols20.reduce((sum, v) => sum + v, 0) / vols20.length).toFixed(1))
      : null;

  const relativeVolume20d =
    currentVolumeArsM !== null &&
    currentVolumeArsM > 0 &&
    avgVolume20dArsM !== null &&
    avgVolume20dArsM > 0
      ? Number((currentVolumeArsM / avgVolume20dArsM).toFixed(2))
      : null;

  const sparkline = yields.slice(-20);

  return {
    ticker,
    minYield1Y,
    maxYield1Y,
    currentYield: refYield,
    percentile1Y,
    var95DailyPct,
    ggalVar95DailyPct,
    ...(params.ggalVar95IsReal !== undefined ? { ggalVar95IsReal: params.ggalVar95IsReal } : {}),
    avgVolume20dArsM,
    relativeVolume20d,
    sparkline,
    source,
    realPoints: last1Y.length,
  };
}

export function buildHistoryPayload(params: {
  snapshots: DailyMarketSnapshot[];
  backend: HistoryApiResponse["backend"];
  valuations: BondValuation[];
  volumeAnalytics?: VolumeAnalytics | null;
  spreadByTicker?: Record<string, number | null>;
  valuationDateISO: string;
  tickers?: string[];
  range?: HistoryRange;
}): HistoryApiResponse {
  const {
    snapshots,
    backend,
    valuations,
    volumeAnalytics,
    spreadByTicker,
    valuationDateISO,
    tickers,
    range = "1A",
  } = params;

  const sortedSnaps = [...snapshots].sort((a, b) => a.date.localeCompare(b.date));
  const ggalVar = computeGgalVar95(sortedSnaps);
  const dates1Y = getTradingDatesEnding(valuationDateISO, 252);
  const volMap = new Map<string, number>();
  if (volumeAnalytics) {
    for (const row of volumeAnalytics.topBonds) {
      const key = row.isAl30 ? "AL30" : row.ticker;
      volMap.set(key, row.volumeArsM);
    }
  }

  const filterSet = tickers && tickers.length > 0 ? new Set(tickers.map((t) => t.toUpperCase())) : null;
  const statsByTicker: Record<string, BondHistoryStats> = {};
  const seriesByTicker: Record<string, HistoricalPoint[]> = {};

  for (const val of valuations) {
    const tk = val.bond.ticker;
    if (filterSet && !filterSet.has(tk)) continue;

    const anchor = defaultAnchorForValuation(val);
    const currentYield = getPrimaryYieldForBond(val);
    const currentSpreadBps = spreadByTicker?.[tk] ?? null;

    const baseSeries = buildSeedSeries({
      ticker: tk,
      dates: dates1Y,
      anchor,
      currentYield,
      currentPrice: val.marketPrice,
      currentSpreadBps,
      md: val.modifiedDuration ?? 1.5,
    });

    // Real KV / local snapshots always override seeded values by exact date
    const byDate = new Map<string, HistoricalPoint>(baseSeries.map((p) => [p.date, p]));
    let realCount = 0;
    for (const snap of sortedSnaps) {
      const entry = snap.bonds[tk];
      if (!entry) continue;
      realCount += 1;
      byDate.set(snap.date, {
        date: snap.date,
        price: entry.price,
        yieldPct: entry.yieldPct,
        spreadVsCurveBps: entry.spreadVsCurveBps,
        volumeArsM: entry.volumeArsM,
        isReal: true,
      });
    }

    const merged = Array.from(byDate.values())
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(-252);

    const pointSource: BondHistoryStats["source"] =
      realCount >= 20 ? backend : realCount > 0 ? backend : "reference_seed";

    statsByTicker[tk] = computeHistoricalBondStats({
      ticker: tk,
      series: merged,
      currentYield,
      currentVolumeArsM: volMap.get(tk) ?? null,
      ...ggalVar,
      source: pointSource,
      paymentDates: paymentDatesForHistory(val.bond, merged[0]?.date ?? valuationDateISO),
    });

    seriesByTicker[tk] = sliceSeriesByRange(merged, range);
  }

  // Merge real family 20d avg volumes when available
  const familyAvgVolume20dArsM: Record<string, number> = {
    ...ANCHORS.familyAvgVolume20dArsM,
  };
  let familyAvgVolumeSource: "real" | "reference" = "reference";
  const recentSnaps = sortedSnaps.slice(-20);
  if (recentSnaps.length >= MIN_REAL_POINTS_FOR_VOLUME) {
    const keys = new Set<string>();
    for (const s of recentSnaps) {
      for (const k of Object.keys(s.familyVolumesArsM)) keys.add(k);
    }
    for (const k of keys) {
      const vals = recentSnaps
        .map((s) => s.familyVolumesArsM[k])
        .filter((v): v is number => typeof v === "number" && v > 0);
      if (vals.length >= 5) {
        familyAvgVolume20dArsM[k] = Number(
          (vals.reduce((sum, v) => sum + v, 0) / vals.length).toFixed(1)
        );
        familyAvgVolumeSource = "real";
      }
    }
  }

  return {
    backend: sortedSnaps.length > 0 ? backend : "reference_seed",
    snapshotDays: sortedSnaps.length,
    updatedAt: new Date().toISOString(),
    ...ggalVar,
    familyAvgVolume20dArsM,
    familyAvgVolumeSource,
    statsByTicker,
    seriesByTicker,
  };
}

/**
 * Fecha del último pago anterior a hoy, inferida como el próximo pago menos un período
 * (el catálogo no conserva flujos vencidos). null si el bono no tiene pagos intermedios.
 */
export function inferLastPaymentDate(val: BondValuation): string | null {
  const flows = val.bond.cashflows;
  const nextIdx = flows.findIndex((f) => diffCalendarDays(val.settlementDate, f.date) > 0);
  if (nextIdx < 0) return null;
  if (nextIdx > 0) return flows[nextIdx - 1].date;
  if (flows.length < 2) return null; // cero cupón: sin pagos intermedios
  const gap = diffCalendarDays(flows[0].date, flows[1].date);
  const months = gap <= 45 ? 1 : gap <= 120 ? 3 : 6;
  const d = new Date(`${flows[0].date}T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - months);
  return d.toISOString().slice(0, 10);
}
