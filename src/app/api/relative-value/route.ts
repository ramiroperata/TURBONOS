import { NextResponse } from "next/server";
import bondsCatalogData from "@/data/bonds_catalog.json";
import { readStoredSnapshots } from "@/lib/historyStore";
import type { BondCatalogItem } from "@/types/turbonos";
import {
  computeRelativeValueUniverse,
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

interface RawHistRow {
  date?: string;
  c?: number | string | null;
}

interface RawEmbiRow {
  fecha?: string;
  valor?: number | string | null;
}

async function fetchBondHistory(ticker: string): Promise<HistoricalPricePoint[]> {
  try {
    const res = await fetch(`https://data912.com/historical/bonds/${ticker}`, {
      headers: { Accept: "application/json", "User-Agent": "TURBONOS/1.0" },
      next: { revalidate: 3600 },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return [];
    const data: unknown = await res.json();
    if (!Array.isArray(data)) return [];
    const out: HistoricalPricePoint[] = [];
    for (const row of data as RawHistRow[]) {
      if (typeof row?.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(row.date)) continue;
      const close = typeof row.c === "number" ? row.c : Number(row.c);
      if (!Number.isFinite(close) || close <= 0) continue;
      out.push({ date: row.date, close });
    }
    return out.slice(-520);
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
    const data: unknown = await res.json();
    if (!Array.isArray(data)) return [];
    const out: Array<{ date: string; value: number }> = [];
    for (const row of data as RawEmbiRow[]) {
      if (typeof row?.fecha !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(row.fecha)) continue;
      const val = typeof row.valor === "number" ? row.valor : Number(row.valor);
      if (!Number.isFinite(val) || val <= 0 || val > 10_000) continue;
      out.push({ date: row.fecha, value: val });
    }
    return out.slice(-600);
  } catch {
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

  const embiPromise = fetchEmbiHistory();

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

  const embiSeries = await embiPromise;

  const catalogByTicker: Record<string, BondCatalogItem> = {};
  for (const b of (bondsCatalogData as { bonds: BondCatalogItem[] }).bonds) {
    catalogByTicker[b.ticker] = b;
  }
  // TIR diarias del cron: válidas aunque haya habido pagos en el medio.
  const storedYieldsByTicker: Record<string, Array<{ date: string; value: number }>> = {};
  try {
    const stored = await readStoredSnapshots();
    for (const snap of stored.snapshots) {
      for (const [tk, b] of Object.entries(snap.bonds ?? {})) {
        if (b?.yieldPct === null || b?.yieldPct === undefined) continue;
        (storedYieldsByTicker[tk] ??= []).push({ date: snap.date, value: b.yieldPct });
      }
    }
  } catch {
    // Sin histórico guardado: solo TIR calculadas desde el último pago.
  }

  const series = computeRelativeValueUniverse({
    pricesByTicker,
    embiSeries,
    windowDays,
    catalogByTicker,
    storedYieldsByTicker,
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

  return NextResponse.json(payload, {
    headers: { "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=7200" },
  });
}

/** Rate limit por IP: 30 consultas cada 60 s (ver src/lib/rateLimit.ts). */
export const GET = withRateLimit({ routeKey: "relative-value", limit: 30, windowSec: 60 }, handleGet);
