import { diffCalendarDays } from "@/engine/dcfEngine";
import { atPutHorizon } from "@/engine/putHorizon";
import { isArgBusinessDay } from "@/lib/calendarAR";
import { isUnreliableQuote } from "@/lib/quoteMid";
import historyAnchorsData from "@/data/history_anchors.json";
import type {
  BondCatalogItem,
  BondHistoryStats,
  BondValuation,
  DailyMarketSnapshot,
  HistoricalPoint,
  HistoryApiResponse,
  HistoryRange,
  MarketHistoryPoint,
  VolumeAnalytics,
} from "@/types/turbonos";

const ANCHORS = historyAnchorsData as {
  ggalVar95DailyPct: number;
  familyAvgVolume20dArsM: Record<string, number>;
};

const RANGE_POINTS: Record<HistoryRange, number> = {
  "1M": 21,
  "3M": 63,
  "6M": 126,
  "1A": 252,
};
/** Días corridos de cada rango: con ruedas faltantes, N puntos cubrirían más tiempo del pedido. */
const RANGE_DAYS: Record<HistoryRange, number> = { "1M": 31, "3M": 92, "6M": 184, "1A": 366 };

export function getPrimaryYieldForBond(val: BondValuation): number | null {
  switch (val.bond.type) {
    case "FIXED":
      return atPutHorizon(val).impliedTEM;
    case "CER":
      return val.realTIR;
    case "DOLLAR_LINKED":
      return val.usdOfficialTIR;
    default:
      return val.impliedTEA;
  }
}

/**
 * Punto de hoy con el precio en vivo, hasta que el cron guarde el cierre. null si no hay
 * rueda, el precio es de cierre anterior o la cotización no es confiable.
 */
function liveTodayPoint(
  val: BondValuation,
  dateISO: string,
  spreadVsCurveBps: number | null
): HistoricalPoint | null {
  const yieldPct = getPrimaryYieldForBond(val);
  const q = val.quoteQuality;
  if (
    !isArgBusinessDay(dateISO) ||
    yieldPct === null ||
    val.marketPrice === null ||
    val.isAnomalousQuote ||
    q === undefined ||
    q.status === "CLOSED_REF" ||
    isUnreliableQuote(q)
  ) {
    return null;
  }
  return { date: dateISO, price: val.marketPrice, yieldPct, spreadVsCurveBps, volumeArsM: null, isReal: false };
}

/**
 * Pone en la serie la valuación que muestra la app en lugar del punto de hoy del servidor, que
 * puede tener unos minutos y otro escenario. No toca cierres guardados. Quedan afuera TAMAR y
 * duales, cuya serie se guarda con la TAMAR del REM, y los bonos en USD cuando se mira CCL.
 */
export function withAppValuationToday(
  history: HistoryApiResponse,
  valuations: BondValuation[],
  spreadByTicker: Record<string, number | null>,
  valuationDateISO: string,
  usdPriceBasis: "mep" | "ccl"
): HistoryApiResponse {
  const seriesByTicker = { ...history.seriesByTicker };
  for (const v of valuations) {
    const { ticker, type } = v.bond;
    const series = seriesByTicker[ticker];
    if (!series || type === "TAMAR" || type === "DUAL_CER_TAMAR" || type === "DUAL_TAMAR_DL") continue;
    if ((type === "HARD_DOLLAR" || type === "BOPREAL") && usdPriceBasis !== "mep") continue;
    const last = series[series.length - 1];
    if (last && (last.date > valuationDateISO || (last.date === valuationDateISO && last.isReal !== false))) continue;
    const live = liveTodayPoint(v, valuationDateISO, spreadByTicker[ticker] ?? null);
    if (!live) continue;
    seriesByTicker[ticker] = [...(last?.date === valuationDateISO ? series.slice(0, -1) : series), live];
  }
  return { ...history, seriesByTicker };
}

export function sliceSeriesByRange(
  series: HistoricalPoint[],
  range: HistoryRange,
  endISO: string | undefined = series[series.length - 1]?.date
): HistoricalPoint[] {
  if (endISO === undefined) return [];
  return series
    .filter((p) => diffCalendarDays(p.date, endISO) <= RANGE_DAYS[range])
    .slice(-RANGE_POINTS[range]);
}

/** Más días corridos que estos sin dato (ni el feriado más largo) son un hueco en la historia. */
const SERIES_GAP_DAYS = 7;

/** Parte la serie en tramos sin huecos, para no unir con una línea días que no se conocen. */
export function splitSeriesAtGaps(series: HistoricalPoint[]): HistoricalPoint[][] {
  const segments: HistoricalPoint[][] = [];
  for (const p of series) {
    const current = segments[segments.length - 1];
    const prev = current?.[current.length - 1];
    if (prev && diffCalendarDays(prev.date, p.date) <= SERIES_GAP_DAYS) current.push(p);
    else segments.push([p]);
  }
  return segments;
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
  // Solo ruedas guardadas: el punto en vivo de hoy (isReal === false) sirve para dibujar,
  // no para percentil, VaR ni volumen relativo.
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
  /** MEP y CCL con cierres públicos, para las ruedas que la base no tenga. Lo guardado gana. */
  publicFx?: ReadonlyArray<Pick<MarketHistoryPoint, "date" | "mep" | "ccl">>;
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
    publicFx = [],
  } = params;

  const sortedSnaps = [...snapshots].sort((a, b) => a.date.localeCompare(b.date));
  const ggalVar = computeGgalVar95(sortedSnaps);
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

    const currentYield = getPrimaryYieldForBond(val);

    // Solo ruedas guardadas del último año. Los días que faltan quedan como hueco.
    const merged: HistoricalPoint[] = [];
    for (const snap of sortedSnaps) {
      const entry = snap.bonds[tk];
      if (!entry || snap.date > valuationDateISO) continue;
      if (diffCalendarDays(snap.date, valuationDateISO) > RANGE_DAYS["1A"]) continue;
      merged.push({ date: snap.date, ...entry, isReal: true });
    }
    const hasStored = merged.length > 0;
    if (merged[merged.length - 1]?.date !== valuationDateISO) {
      const live = liveTodayPoint(val, valuationDateISO, spreadByTicker?.[tk] ?? null);
      if (live) merged.push(live);
    }

    statsByTicker[tk] = computeHistoricalBondStats({
      ticker: tk,
      series: merged,
      currentYield,
      currentVolumeArsM: volMap.get(tk) ?? null,
      ...ggalVar,
      source: hasStored ? backend : "none",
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
    backend: sortedSnaps.length > 0 ? backend : "none",
    snapshotDays: sortedSnaps.length,
    updatedAt: new Date().toISOString(),
    ...ggalVar,
    familyAvgVolume20dArsM,
    familyAvgVolumeSource,
    statsByTicker,
    seriesByTicker,
    marketSeries: buildMarketSeries(sortedSnaps, publicFx, valuationDateISO),
  };
}

function buildMarketSeries(
  snapshots: readonly DailyMarketSnapshot[],
  publicFx: ReadonlyArray<Pick<MarketHistoryPoint, "date" | "mep" | "ccl">>,
  todayISO: string
): MarketHistoryPoint[] {
  const byDate = new Map<string, MarketHistoryPoint>(publicFx.map((p) => [p.date, { ...p, caucion1dTna: null }]));
  for (const { date, mep, ccl, caucion1dTna } of snapshots) {
    const other = byDate.get(date);
    byDate.set(date, { date, mep: mep ?? other?.mep ?? null, ccl: ccl ?? other?.ccl ?? null, caucion1dTna });
  }
  return [...byDate.values()]
    .filter((p) => p.date <= todayISO && diffCalendarDays(p.date, todayISO) <= RANGE_DAYS["1A"])
    .filter((p) => p.mep !== null || p.ccl !== null || p.caucion1dTna !== null)
    .sort((a, b) => a.date.localeCompare(b.date));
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
