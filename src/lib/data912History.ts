import type { HistoricalPricePoint } from "@/engine/relativeValueEngine";
import { parseData912History } from "@/lib/historyBackfill";

/** Pausas antes de reintentar: Data912 corta por unos segundos cuando recibe muchos pedidos juntos. */
const RETRY_DELAYS_MS = [400, 1200];
/** Lotes de 5 para no chocar con el límite de consultas. */
const BATCH = 5;

async function fetchBondHistory(ticker: string): Promise<HistoricalPricePoint[]> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(`https://data912.com/historical/bonds/${ticker}`, {
        headers: { Accept: "application/json", "User-Agent": "TURBONOS/1.0" },
        next: { revalidate: 3600 },
        signal: AbortSignal.timeout(6000),
      });
      if (res.ok) {
        const points = parseData912History(await res.json());
        if (points.length > 0) return points;
      } else if (res.status < 500 && res.status !== 429) {
        return [];
      }
    } catch {
      // Corte de red o timeout: se reintenta.
    }
    if (attempt >= RETRY_DELAYS_MS.length) return [];
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
  }
}

/** Cierres diarios de cada bono en Data912. Falta el que no respondió. */
export async function fetchBondHistories(tickers: readonly string[]): Promise<Record<string, HistoricalPricePoint[]>> {
  const byTicker: Record<string, HistoricalPricePoint[]> = {};
  for (let i = 0; i < tickers.length; i += BATCH) {
    const batch = tickers.slice(i, i + BATCH);
    const results = await Promise.all(batch.map(fetchBondHistory));
    batch.forEach((ticker, j) => {
      if (results[j].length > 0) byTicker[ticker] = results[j];
    });
  }
  return byTicker;
}
