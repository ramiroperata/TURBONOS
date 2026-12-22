import { NextResponse } from "next/server";
import bondsCatalogData from "@/data/bonds_catalog.json";
import { parseData912History, parseEmbiHistory } from "@/lib/historyBackfill";
import { readStoredSnapshots } from "@/lib/historyStore";
import { fetchCerHistory } from "@/lib/bcraSeries";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import type { BondCatalogItem, DailySeriesPoint } from "@/types/turbonos";
import {
  cerHistoryWindow,
  computeRelativeValueUniverse,
  storedYieldsFromSnapshots,
  type HistoricalPricePoint,
  type RelativeValueApiResponse,
} from "@/engine/relativeValueEngine";
import { computeSignalEvidence } from "@/engine/signalBacktestEngine";
import { withRateLimit } from "@/lib/rateLimit";

export const revalidate = 3600;

const RV_TICKERS = [
  "AL29D",
  "GD29D",
  "AL30D",
  "GD30D",
  "AL30",
  "AL30C",
  "AL35D",
  "GD35D",
  "AE38D",
  "GD38D",
  "AL41D",
  "GD41D",
  "GD46D",
  "TX28",
  "DICP",
];

/** Pausas antes de reintentar: Data912 corta por unos segundos cuando recibe muchos pedidos juntos. */
const RETRY_DELAYS_MS = [400, 1200];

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

async function fetchEmbiHistory(): Promise<Array<{ date: string; value: number }>> {
  try {
    const res = await fetch("https://api.argentinadatos.com/v1/finanzas/indices/riesgo-pais", {
      headers: { Accept: "application/json", "User-Agent": "TURBONOS/1.0" },
      next: { revalidate: 3600 },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return [];
    return parseEmbiHistory(await res.json()).slice(-600);
  } catch {
    return [];
  }
}

/** CER oficial para recalcular TX28 y DICP. Vacío si el BCRA falla: el resto sigue igual. */
async function fetchCerForPair(catalog: BondCatalogItem[]): Promise<DailySeriesPoint[]> {
  const range = cerHistoryWindow(catalog, getTodayBuenosAiresISO());
  if (range === null) return [];
  try {
    return await fetchCerHistory(range.desde, range.hasta);
  } catch (err) {
    console.warn("[/api/relative-value] CER histórico no disponible:", String(err));
    return [];
  }
}

async function handleGet(req: Request) {
  const url = new URL(req.url);
  const wParam = Number(url.searchParams.get("window"));
  const windowDays = wParam === 60 || wParam === 252 ? wParam : 120;

  // Lotes de 5 para evitar rate limiting en data912
  const pricesByTicker: Record<string, HistoricalPricePoint[]> = {};
  const tickersLoaded: string[] = [];

  const catalogByTicker: Record<string, BondCatalogItem> = {};
  const catalog = (bondsCatalogData as { bonds: BondCatalogItem[] }).bonds;
  for (const b of catalog) {
    catalogByTicker[b.ticker] = b;
  }

  const embiPromise = fetchEmbiHistory();
  const cerPromise = fetchCerForPair(catalog);

  for (let i = 0; i < RV_TICKERS.length; i += 5) {
    const batch = RV_TICKERS.slice(i, i + 5);
    const results = await Promise.all(
      batch.map(async (tk) => ({ tk, points: await fetchBondHistory(tk) }))
    );
    for (const { tk, points } of results) {
      if (points.length > 0) {
        pricesByTicker[tk] = points;
        tickersLoaded.push(tk);
      }
    }
  }

  const [embiSeries, cerSeries] = await Promise.all([embiPromise, cerPromise]);

  // TIR diarias del cron: válidas aunque haya habido pagos en el medio.
  let storedYieldsByTicker: ReturnType<typeof storedYieldsFromSnapshots> = {};
  try {
    storedYieldsByTicker = storedYieldsFromSnapshots((await readStoredSnapshots()).snapshots);
  } catch {
    // Sin histórico guardado: solo TIR calculadas desde el último pago.
  }

  const series = computeRelativeValueUniverse({
    pricesByTicker,
    embiSeries,
    windowDays,
    catalogByTicker,
    storedYieldsByTicker,
    cerSeries,
  });

  const source: RelativeValueApiResponse["source"] =
    tickersLoaded.length >= 10
      ? "data912_historical"
      : tickersLoaded.length > 0 || embiSeries.length > 0
        ? "partial"
        : "empty";

  const evidence = computeSignalEvidence({ series, pricesByTicker, catalogByTicker, windowDays });
  const payload: RelativeValueApiResponse = {
    source,
    updatedAt: new Date().toISOString(),
    windowDays,
    series,
    tickersLoaded,
    evidence,
  };

  // Con algo faltante, caché corta: una caída breve de una fuente no debe durar horas.
  const cacheControl =
    cerSeries.length > 0 && embiSeries.length > 0 && tickersLoaded.length === RV_TICKERS.length
      ? "public, s-maxage=3600, stale-while-revalidate=7200"
      : "public, s-maxage=300, stale-while-revalidate=300";
  // El semáforo solo necesita la prueba de la regla de legislación: unos pocos KB.
  if (url.searchParams.get("view") === "rotation") {
    const rotation = Object.fromEntries(
      Object.entries(evidence).flatMap(([id, e]) => (e.rotation ? [[id, e.rotation]] : []))
    );
    return NextResponse.json({ rotation }, { headers: { "Cache-Control": cacheControl } });
  }
  return NextResponse.json(payload, {
    headers: { "Cache-Control": cacheControl },
  });
}

/** Rate limit por IP: 30 consultas cada 60 s (ver src/lib/rateLimit.ts). */
export const GET = withRateLimit({ routeKey: "relative-value", limit: 30, windowSec: 60 }, handleGet);
