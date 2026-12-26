import type { HistoricalPricePoint } from "@/engine/relativeValueEngine";
import { parseData912History } from "@/lib/historyBackfill";
import type { FeedKind } from "@/types/portfolio";

/** Pausas antes de reintentar: Data912 corta por unos segundos cuando recibe muchos pedidos juntos. */
const RETRY_DELAYS_MS = [400, 1200];
/** Lotes de 5 para no chocar con el límite de consultas. */
const BATCH = 5;
const TIMEOUT_MS = 6000;

/** Solo letras y números, con un punto opcional (BA.C): el ticker va adentro de la dirección. */
export const DATA912_TICKER = /^[A-Z0-9]{1,9}(?:\.[A-Z]{1,2})?$/;

export interface Data912Point extends HistoricalPricePoint {
  open?: number;
}

export interface Data912History {
  /** Vacío: Data912 no tiene el papel, o no contestó. */
  points: Data912Point[];
  /** No contestó: el papel puede tener historia. */
  failed: boolean;
}

export interface Data912Request {
  kind: FeedKind;
  ticker: string;
}

function parsePoints(json: unknown): Data912Point[] {
  if (!Array.isArray(json)) return [];
  const opens = new Map(
    (json as Array<{ date?: unknown; o?: unknown } | null>).flatMap((row): Array<[string, number]> =>
      typeof row?.date === "string" && typeof row.o === "number" && row.o > 0 ? [[row.date, row.o]] : []
    )
  );
  return parseData912History(json).map((p) => {
    const open = opens.get(p.date);
    return open === undefined ? p : { ...p, open };
  });
}

async function fetchHistory({ kind, ticker }: Data912Request, deadlineMs: number): Promise<Data912History> {
  if (!DATA912_TICKER.test(ticker)) return { points: [], failed: false };
  for (let attempt = 0; ; attempt++) {
    const left = deadlineMs - Date.now();
    if (left <= 0) return { points: [], failed: true };
    try {
      const res = await fetch(`https://data912.com/historical/${kind}/${ticker}`, {
        headers: { Accept: "application/json", "User-Agent": "TURBONOS/1.0" },
        next: { revalidate: 3600 },
        signal: AbortSignal.timeout(Math.min(TIMEOUT_MS, left)),
      });
      if (res.ok) {
        const json: unknown = await res.json();
        const points = parsePoints(json);
        // Un papel que no tiene viene con 200 y un objeto { Error }: insistir no sirve.
        if (points.length > 0 || !Array.isArray(json)) return { points, failed: false };
      } else if (res.status < 500 && res.status !== 429) {
        return { points: [], failed: false };
      }
    } catch {
      // Corte de red o timeout: se reintenta.
    }
    if (attempt >= RETRY_DELAYS_MS.length) return { points: [], failed: true };
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
  }
}

/** Historias en el mismo orden en que se piden. Lo que no entra en `budgetMs` vuelve como falla. */
export async function fetchData912Histories(
  requests: readonly Data912Request[],
  budgetMs = Number.POSITIVE_INFINITY
): Promise<Data912History[]> {
  const deadlineMs = Date.now() + budgetMs;
  const out: Data912History[] = [];
  for (let i = 0; i < requests.length; i += BATCH) {
    out.push(...(await Promise.all(requests.slice(i, i + BATCH).map((r) => fetchHistory(r, deadlineMs)))));
  }
  return out;
}

/** Cierres diarios de cada bono en Data912. Falta el que no respondió. */
export async function fetchBondHistories(tickers: readonly string[]): Promise<Record<string, HistoricalPricePoint[]>> {
  const histories = await fetchData912Histories(tickers.map((ticker) => ({ kind: "bonds", ticker })));
  const byTicker: Record<string, HistoricalPricePoint[]> = {};
  histories.forEach(({ points }, i) => {
    if (points.length > 0) byTicker[tickers[i]] = points;
  });
  return byTicker;
}
