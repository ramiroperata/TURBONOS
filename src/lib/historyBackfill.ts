/**
 * Reconstrucción histórica de snapshots diarios (soberanos USD, TX28 y DICP en TIR real,
 * MEP, CCL y EMBI) a partir de los cierres de Data912, el CER del BCRA y la serie de riesgo
 * país de argentinadatos. Módulo puro: no
 * hace red ni escribe; lo usa scripts/backfill-history.ts.
 *
 * Las TIR salen solo de ruedas en las que los flujos del catálogo están completos (ver
 * catalogFlowsValidFrom). Por eso conviene guardarlas antes de cada corte de cupón: una
 * vez que el catálogo pierde el flujo cobrado, ya no se pueden recalcular.
 */
import {
  CER_PAIR_TICKERS,
  catalogFlowsValidFrom,
  cerRealYieldAtDate,
  usdYieldAtDate,
  type HistoricalPricePoint,
} from "@/engine/relativeValueEngine";
import { countArgBusinessDays, isArgBusinessDay } from "@/lib/calendarAR";
import { inScenarioRange } from "@/lib/scenarioLimits";
import type { BondCatalogItem, DailyMarketSnapshot, MarketHistoryPoint } from "@/types/turbonos";

/** Soberanos hard dollar en especie D (dólar MEP), como los publica Data912. */
export const BACKFILL_SOVEREIGNS_D = [
  "AL29D",
  "GD29D",
  "AL30D",
  "GD30D",
  "AL35D",
  "GD35D",
  "AE38D",
  "GD38D",
  "AL41D",
  "GD41D",
  "GD46D",
] as const;

/** Series de precios que necesita el backfill: soberanos, AL30 en pesos y cable, y el par CER. */
export const BACKFILL_FEED_TICKERS: readonly string[] = [
  ...BACKFILL_SOVEREIGNS_D,
  "AL30",
  "AL30C",
  ...CER_PAIR_TICKERS,
];

/** Canje CCL/MEP admisible (%): fuera de esto, algún cierre de AL30 está mal. */
export const CANJE_SANE_RANGE_PCT = [-15, 30] as const;

export type FxHistoryPoint = Pick<MarketHistoryPoint, "date" | "mep" | "ccl">;

export interface EmbiPoint {
  date: string;
  value: number;
}

export interface HistoryBackfillStats {
  totalDates: number;
  dateMin: string | null;
  dateMax: string | null;
  /** TIR calculadas por ticker de catálogo (AL30, GD35, TX28…). */
  yieldsByTicker: Record<string, number>;
  mepCount: number;
  cclCount: number;
  embiCount: number;
  /** Ruedas cuyo MEP/CCL se descartó por absurdo. */
  skippedOutliers: number;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function positiveNumber(v: unknown): number | null {
  if (typeof v !== "number" && typeof v !== "string") return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Cierres diarios de `data912.com/historical/bonds/<ticker>`. */
export function parseData912History(data: unknown): HistoricalPricePoint[] {
  if (!Array.isArray(data)) return [];
  const out: HistoricalPricePoint[] = [];
  for (const row of data as Array<{ date?: unknown; c?: unknown; v?: unknown } | null>) {
    const close = positiveNumber(row?.c);
    if (typeof row?.date !== "string" || !ISO_DATE.test(row.date) || close === null) continue;
    out.push(typeof row.v === "number" ? { date: row.date, close, volume: row.v } : { date: row.date, close });
  }
  return out;
}

/** Serie diaria de riesgo país de argentinadatos.com. */
export function parseEmbiHistory(data: unknown): EmbiPoint[] {
  if (!Array.isArray(data)) return [];
  const out: EmbiPoint[] = [];
  for (const row of data as Array<{ fecha?: unknown; valor?: unknown } | null>) {
    const value = positiveNumber(row?.valor);
    if (typeof row?.fecha !== "string" || !ISO_DATE.test(row.fecha)) continue;
    if (value === null || value > 10_000) continue;
    out.push({ date: row.fecha, value });
  }
  return out;
}

/** MEP y CCL implícitos en AL30. `outlier` indica que se descartaron por absurdos. */
function impliedFx(
  ars: number | undefined,
  usdMep: number | undefined,
  usdCable: number | undefined
): { mep: number | null; ccl: number | null; outlier: boolean } {
  const ratio = (usd: number | undefined) =>
    ars !== undefined && ars > 0 && usd !== undefined && usd > 0 ? ars / usd : null;
  const mep = ratio(usdMep);
  const ccl = ratio(usdCable);
  const inRange = (v: number | null) => v === null || inScenarioRange("fxA3500Current", v);
  const discard = { mep: null, ccl: null, outlier: true };
  if (mep !== null && ccl !== null) {
    // Con el canje fuera de rango no se sabe cuál de las patas falló: se descartan las dos.
    const canjePct = (ccl / mep - 1) * 100;
    if (canjePct < CANJE_SANE_RANGE_PCT[0] || canjePct > CANJE_SANE_RANGE_PCT[1]) return discard;
  }
  if (!inRange(mep) || !inRange(ccl)) return discard;
  return { mep, ccl, outlier: false };
}

const roundFx = (value: number | null) => (value !== null ? Number(value.toFixed(4)) : null);

/** MEP y CCL de cada rueda anterior a `referenceDate`, con los cierres de las tres especies de AL30. */
export function buildFxHistory(
  closes: Record<"ars" | "mep" | "cable", ReadonlyArray<{ date: string; close: number }>>,
  referenceDate: string
): FxHistoryPoint[] {
  const mepLeg = new Map(closes.mep.map((p) => [p.date, p.close]));
  const cableLeg = new Map(closes.cable.map((p) => [p.date, p.close]));
  return closes.ars
    .filter(({ date }) => date < referenceDate && isArgBusinessDay(date))
    .map(({ date, close }) => {
      const { mep, ccl } = impliedFx(close, mepLeg.get(date), cableLeg.get(date));
      return { date, mep: roundFx(mep), ccl: roundFx(ccl) };
    })
    .filter((p) => p.mep !== null || p.ccl !== null)
    .sort((a, b) => a.date.localeCompare(b.date));
}

export function buildHistoricalSnapshotsFromFeeds(params: {
  /** Cierres por ticker de Data912 (AL30D, GD35D…, AL30 y AL30C). */
  bondSeriesByTicker: Record<string, HistoricalPricePoint[]>;
  embiSeries: EmbiPoint[];
  /** CER oficial diario (BCRA, serie 30). Sin CER no se generan TX28 ni DICP. */
  cerSeries?: Array<{ date: string; value: number }>;
  catalog: BondCatalogItem[];
  /** Hoy: solo se generan ruedas anteriores. La de hoy puede estar abierta y es del cron. */
  referenceDate: string;
  /** Desde cuándo generar. Por defecto, la primera rueda con alguna TIR válida. */
  minDate?: string;
}): { snapshots: DailyMarketSnapshot[]; stats: HistoryBackfillStats } {
  const { bondSeriesByTicker, embiSeries, catalog, referenceDate, minDate } = params;

  const closesByTicker = new Map(
    BACKFILL_FEED_TICKERS.map((tk) => [
      tk,
      new Map((bondSeriesByTicker[tk] ?? []).filter((p) => p.close > 0).map((p) => [p.date, p.close])),
    ])
  );
  const closeOf = (tk: string, date: string) => closesByTicker.get(tk)?.get(date);
  const embiByDate = new Map(embiSeries.map((p) => [p.date, p.value]));

  const sovereigns = BACKFILL_SOVEREIGNS_D.flatMap((feedTicker) => {
    const bond = catalog.find((b) => b.ticker === feedTicker.replace(/D$/, ""));
    return bond ? [{ feedTicker, bond, validFrom: catalogFlowsValidFrom(bond) }] : [];
  });

  const cerByDate = new Map((params.cerSeries ?? []).map((p) => [p.date, p.value]));
  const cerBonds = CER_PAIR_TICKERS.flatMap((tk) => catalog.find((b) => b.ticker === tk) ?? []);

  const dates = new Set<string>();
  for (const { feedTicker } of sovereigns) {
    for (const date of closesByTicker.get(feedTicker)?.keys() ?? []) {
      if (ISO_DATE.test(date) && date < referenceDate && isArgBusinessDay(date)) dates.add(date);
    }
  }

  const all = Array.from(dates)
    .sort()
    .map((date) => {
      const fx = impliedFx(closeOf("AL30", date), closeOf("AL30D", date), closeOf("AL30C", date));
      const embi = embiByDate.get(date);
      const bonds: DailyMarketSnapshot["bonds"] = {};
      for (const { feedTicker, bond, validFrom } of sovereigns) {
        const price = closeOf(feedTicker, date);
        if (price === undefined) continue;
        const y = validFrom !== null && date >= validFrom ? usdYieldAtDate(bond, date, price) : null;
        bonds[bond.ticker] = {
          price,
          yieldPct: y !== null ? Number(y.toFixed(3)) : null,
          spreadVsCurveBps: null,
          // El cron guarda el volumen de las tres especies (ARS + D + C); acá no se puede
          // reconstruir comparable, así que queda sin dato.
          volumeArsM: null,
        };
      }
      // Solo entran con TIR válida: antes del corte, o sin CER, la rueda queda como hueco.
      for (const bond of cerBonds) {
        const price = closeOf(bond.ticker, date);
        const y = price !== undefined ? cerRealYieldAtDate(bond, date, price, cerByDate) : null;
        if (price === undefined || y === null) continue;
        bonds[bond.ticker] = {
          price,
          yieldPct: Number(y.toFixed(3)),
          spreadVsCurveBps: null,
          volumeArsM: null,
        };
      }
      const snapshot: DailyMarketSnapshot = {
        date,
        capturedAt: `${date}T20:00:00.000Z`,
        mep: roundFx(fx.mep),
        ccl: roundFx(fx.ccl),
        embiBps: embi !== undefined ? Math.round(embi) : null,
        caucion1dTna: null,
        ggalPctChange: null,
        familyVolumesArsM: {},
        bonds,
      };
      return { snapshot, outlier: fx.outlier };
    });

  const hasYield = (s: DailyMarketSnapshot) => Object.values(s.bonds).some((b) => b.yieldPct !== null);
  const from = minDate ?? all.find((r) => hasYield(r.snapshot))?.snapshot.date;
  const kept = from === undefined ? [] : all.filter((r) => r.snapshot.date >= from);
  const snapshots = kept.map((r) => r.snapshot);

  const yieldsByTicker: Record<string, number> = {};
  for (const bond of [...sovereigns.map((s) => s.bond), ...cerBonds]) {
    yieldsByTicker[bond.ticker] = snapshots.filter((s) => (s.bonds[bond.ticker]?.yieldPct ?? null) !== null).length;
  }

  return {
    snapshots,
    stats: {
      totalDates: snapshots.length,
      dateMin: snapshots[0]?.date ?? null,
      dateMax: snapshots[snapshots.length - 1]?.date ?? null,
      yieldsByTicker,
      mepCount: snapshots.filter((s) => s.mep !== null).length,
      cclCount: snapshots.filter((s) => s.ccl !== null).length,
      embiCount: snapshots.filter((s) => s.embiBps !== null).length,
      skippedOutliers: kept.filter((r) => r.outlier).length,
    },
  };
}

export interface HistoryCoverage {
  count: number;
  dateMin: string | null;
  dateMax: string | null;
  /** Días hábiles sin snapshot entre la primera y la última fecha guardada. */
  missingBusinessDays: string[];
}

export function summarizeHistoryCoverage(snapshots: DailyMarketSnapshot[]): HistoryCoverage {
  const dates = snapshots.map((s) => s.date).sort();
  const missingBusinessDays: string[] = [];
  for (let i = 1; i < dates.length; i++) {
    if (countArgBusinessDays(dates[i - 1], dates[i]) <= 1) continue;
    const end = Date.parse(`${dates[i]}T12:00:00Z`);
    for (let t = Date.parse(`${dates[i - 1]}T12:00:00Z`) + 86_400_000; t < end; t += 86_400_000) {
      const iso = new Date(t).toISOString().slice(0, 10);
      if (isArgBusinessDay(iso)) missingBusinessDays.push(iso);
    }
  }
  return {
    count: dates.length,
    dateMin: dates[0] ?? null,
    dateMax: dates[dates.length - 1] ?? null,
    missingBusinessDays,
  };
}
