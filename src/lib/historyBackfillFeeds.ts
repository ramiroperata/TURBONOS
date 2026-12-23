/**
 * Descarga de las series que necesita el backfill y armado de las ruedas. Lo comparten la
 * tarea diaria (/api/cron/history) y scripts/backfill-history.ts, para que las dos guarden
 * lo mismo. La cuenta vive en historyBackfill.ts.
 */
import { cerHistoryWindow, type HistoricalPricePoint } from "@/engine/relativeValueEngine";
import { fetchCerHistory } from "@/lib/bcraSeries";
import {
  BACKFILL_FEED_TICKERS,
  buildHistoricalSnapshotsFromFeeds,
  parseData912History,
  parseEmbiHistory,
  type EmbiPoint,
  type HistoryBackfillStats,
} from "@/lib/historyBackfill";
import type { BondCatalogItem, DailyMarketSnapshot, DailySeriesPoint } from "@/types/turbonos";

const EMBI_URL = "https://api.argentinadatos.com/v1/finanzas/indices/riesgo-pais";
/** Lotes de 5 para no chocar con el límite de consultas de Data912. */
const DATA912_BATCH = 5;

export interface FeedFailure {
  /** Ticker, "EMBI" o "CER". */
  source: string;
  reason: string;
}

export interface HistoryRebuild {
  snapshots: DailyMarketSnapshot[];
  stats: HistoryBackfillStats;
  /** Fuentes que no respondieron: sus datos quedan como hueco y se completan en otra corrida. */
  failures: FeedFailure[];
}

const reasonOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": "TURBONOS/1.0" },
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function rebuildHistoryFromFeeds(params: {
  catalog: BondCatalogItem[];
  /** Hoy en Buenos Aires: solo se arman ruedas anteriores. */
  today: string;
  /** Desde cuándo; por defecto, la primera rueda con alguna TIR válida. */
  minDate?: string;
}): Promise<HistoryRebuild> {
  const { catalog, today, minDate } = params;
  const failures: FeedFailure[] = [];

  async function load<T>(source: string, read: () => Promise<T[]>): Promise<T[]> {
    try {
      const rows = await read();
      if (rows.length === 0) failures.push({ source, reason: "respuesta vacía" });
      return rows;
    } catch (err) {
      failures.push({ source, reason: reasonOf(err) });
      return [];
    }
  }

  async function loadBonds(): Promise<Record<string, HistoricalPricePoint[]>> {
    const series: Record<string, HistoricalPricePoint[]> = {};
    for (let i = 0; i < BACKFILL_FEED_TICKERS.length; i += DATA912_BATCH) {
      await Promise.all(
        BACKFILL_FEED_TICKERS.slice(i, i + DATA912_BATCH).map(async (tk) => {
          const points = await load(tk, async () =>
            parseData912History(await fetchJson(`https://data912.com/historical/bonds/${tk}`))
          );
          if (points.length > 0) series[tk] = points;
        })
      );
    }
    return series;
  }

  const range = cerHistoryWindow(catalog, today);
  if (range === null) failures.push({ source: "CER", reason: "TX28 y DICP no tienen flujos en el catálogo" });
  const [bondSeriesByTicker, embiSeries, cerSeries] = await Promise.all([
    loadBonds(),
    load<EmbiPoint>("EMBI", async () => parseEmbiHistory(await fetchJson(EMBI_URL))),
    range === null
      ? Promise.resolve<DailySeriesPoint[]>([])
      : load("CER", () => fetchCerHistory(range.desde, range.hasta)),
  ]);

  const { snapshots, stats } = buildHistoricalSnapshotsFromFeeds({
    bondSeriesByTicker,
    embiSeries,
    cerSeries,
    catalog,
    referenceDate: today,
    ...(minDate !== undefined ? { minDate } : {}),
  });
  return { snapshots, stats, failures };
}
