import { addDays, format, parseISO } from "date-fns";
import { NextResponse } from "next/server";
import bondsCatalogData from "@/data/bonds_catalog.json";
import { parseData912History, parseEmbiHistory } from "@/lib/historyBackfill";
import { readStoredSnapshots } from "@/lib/historyStore";
import { fetchCerHistory } from "@/lib/bcraSeries";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import type { BondCatalogItem, DailySeriesPoint } from "@/types/turbonos";
import {
  catalogFlowsValidFrom,
  computeRelativeValueUniverse,
  storedYieldsFromSnapshots,
  type HistoricalPricePoint,
  type RelativeValueApiResponse,
} from "@/engine/relativeValueEngine";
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

async function fetchBondHistory(ticker: string): Promise<HistoricalPricePoint[]> {
  try {
    const res = await fetch(`https://data912.com/historical/bonds/${ticker}`, {
      headers: { Accept: "application/json", "User-Agent": "TURBONOS/1.0" },
      next: { revalidate: 3600 },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return [];
    return parseData912History(await res.json()).slice(-520);
  } catch {
    return [];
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

/** Días corridos previos al primer corte útil: cubren el lag de 10 hábiles más feriados. */
const CER_LOOKBACK_DAYS = 25;
/** El BCRA publica el CER hasta el 15 del mes siguiente. */
const CER_LOOKAHEAD_DAYS = 45;

function shiftIsoDate(isoDate: string, days: number): string {
  return format(addDays(parseISO(`${isoDate}T12:00:00`), days), "yyyy-MM-dd");
}

/** CER oficial para recalcular TX28 y DICP. Vacío si el BCRA falla: el resto sigue igual. */
async function fetchCerForPair(
  catalogByTicker: Record<string, BondCatalogItem>
): Promise<DailySeriesPoint[]> {
  const from = ["TX28", "DICP"]
    .flatMap((tk) => {
      const bond = catalogByTicker[tk];
      return bond ? (catalogFlowsValidFrom(bond) ?? []) : [];
    })
    .sort()[0];
  if (from === undefined) return [];
  try {
    return await fetchCerHistory(
      shiftIsoDate(from, -CER_LOOKBACK_DAYS),
      shiftIsoDate(getTodayBuenosAiresISO(), CER_LOOKAHEAD_DAYS)
    );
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
  for (const b of (bondsCatalogData as { bonds: BondCatalogItem[] }).bonds) {
    catalogByTicker[b.ticker] = b;
  }

  const embiPromise = fetchEmbiHistory();
  const cerPromise = fetchCerForPair(catalogByTicker);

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

  const payload: RelativeValueApiResponse = {
    source,
    updatedAt: new Date().toISOString(),
    windowDays,
    series,
    tickersLoaded,
  };

  // Sin CER, caché corta: una caída breve del BCRA no debe dejar el par sin datos por horas.
  const cacheControl =
    cerSeries.length > 0
      ? "public, s-maxage=3600, stale-while-revalidate=7200"
      : "public, s-maxage=300, stale-while-revalidate=300";
  return NextResponse.json(payload, {
    headers: { "Cache-Control": cacheControl },
  });
}

/** Rate limit por IP: 30 consultas cada 60 s (ver src/lib/rateLimit.ts). */
export const GET = withRateLimit({ routeKey: "relative-value", limit: 30, windowSec: 60 }, handleGet);
