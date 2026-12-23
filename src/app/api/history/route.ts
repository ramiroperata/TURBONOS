import { NextResponse } from "next/server";
import { computeQuoteMid } from "@/lib/quoteMid";
import bondsCatalogData from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import { buildDiscountTermStructure } from "@/engine/curveEngine";
import {
  computeCrossCurveAnalytics,
  computeLiveFxSnapshot,
} from "@/engine/analyticsEngine";
import {
  applyLiveMacroAnchor,
  computeImpliedTEA,
  createGlobalFromRem,
  diffCalendarDays,
  getSettlementDateTPlus1,
  getTodayBuenosAiresISO,
  valuateCatalog,
} from "@/engine/dcfEngine";
import { buildHistoryPayload, inferLastPaymentDate } from "@/engine/historyEngine";
import { fetchLiveMacro } from "@/lib/bcraMacro";
import { getLatestSessionISO, getMarketSessionAR } from "@/lib/calendarAR";
import { computeVolumeAnalytics } from "@/engine/volumeEngine";
import { buildFxHistory } from "@/lib/historyBackfill";
import {
  mergeStoredWithBackfill,
  readStoredSnapshots,
  storedCoversFx,
  storedCoversHistoryWindow,
} from "@/lib/historyStore";
import type {
  BondValuation,
  BondsCatalogFile,
  DailyMarketSnapshot,
  HistoryRange,
  MarketQuote,
  RemDefaults,
} from "@/types/turbonos";
import { withRateLimit } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

interface RawData912Quote {
  symbol?: string;
  px_bid?: number | string | null;
  px_ask?: number | string | null;
  v?: number | string | null;
  c?: number | string | null;
  pct_change?: number | string | null;
}

function posOrNull(v: unknown): number | null {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function fetchLiveQuotes(): Promise<Record<string, MarketQuote>> {
  const urls = [
    "https://data912.com/live/arg_bonds",
    "https://data912.com/live/arg_notes",
  ];
  const results = await Promise.allSettled(
    urls.map((u) =>
      fetch(u, {
        headers: { Accept: "application/json", "User-Agent": "TURBONOS/1.0" },
        next: { revalidate: 30 },
        signal: AbortSignal.timeout(5000),
      }).then((r) => (r.ok ? r.json() : []))
    )
  );
  const session = getMarketSessionAR(new Date());
  const quotes: Record<string, MarketQuote> = {};
  for (const res of results) {
    if (res.status !== "fulfilled" || !Array.isArray(res.value)) continue;
    for (const raw of res.value as RawData912Quote[]) {
      if (!raw?.symbol) continue;
      const ticker = raw.symbol.trim().toUpperCase();
      const bid = posOrNull(raw.px_bid);
      const ask = posOrNull(raw.px_ask);
      const last = posOrNull(raw.c);
      quotes[ticker] = {
        ticker,
        bid,
        ask,
        last,
        mid: computeQuoteMid(bid, ask, last, session),
        bidSize: null,
        askSize: null,
        volume: posOrNull(raw.v),
        pctChange: null,
      };
    }
  }
  return quotes;
}

const BACKFILL_MAP: Array<{ catalogTicker: string; data912Ticker: string; isUsd: boolean }> = [
  { catalogTicker: "AL29", data912Ticker: "AL29D", isUsd: true },
  { catalogTicker: "GD29", data912Ticker: "GD29D", isUsd: true },
  { catalogTicker: "AL30", data912Ticker: "AL30D", isUsd: true },
  { catalogTicker: "GD30", data912Ticker: "GD30D", isUsd: true },
  { catalogTicker: "AL35", data912Ticker: "AL35D", isUsd: true },
  { catalogTicker: "GD35", data912Ticker: "GD35D", isUsd: true },
  { catalogTicker: "AE38", data912Ticker: "AE38D", isUsd: true },
  { catalogTicker: "GD38", data912Ticker: "GD38D", isUsd: true },
  { catalogTicker: "AL41", data912Ticker: "AL41D", isUsd: true },
  { catalogTicker: "GD41", data912Ticker: "GD41D", isUsd: true },
  { catalogTicker: "GD46", data912Ticker: "GD46D", isUsd: true },
  { catalogTicker: "TX28", data912Ticker: "TX28", isUsd: false },
  { catalogTicker: "DICP", data912Ticker: "DICP", isUsd: false },
  { catalogTicker: "CUAP", data912Ticker: "CUAP", isUsd: false },
];

interface RawData912HistPoint {
  date?: string;
  c?: number | string | null;
  v?: number | string | null;
}

async function fetchBackfillSeries(
  data912Ticker: string
): Promise<Array<{ date: string; close: number; volumeArsM: number | null }>> {
  try {
    const res = await fetch(`https://data912.com/historical/bonds/${data912Ticker}`, {
      headers: { Accept: "application/json", "User-Agent": "TURBONOS/1.0" },
      next: { revalidate: 3600 },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return [];
    const data: unknown = await res.json();
    if (!Array.isArray(data)) return [];
    const out: Array<{ date: string; close: number; volumeArsM: number | null }> = [];
    for (const row of data as RawData912HistPoint[]) {
      if (typeof row?.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(row.date)) continue;
      const close = posOrNull(row.c);
      if (close === null) continue;
      // Data912 informa `v` en valor nominal: monto = VN × precio / 100.
      const volVN = posOrNull(row.v);
      out.push({
        date: row.date,
        close,
        volumeArsM: volVN !== null ? Number(((volVN * close) / 100 / 1_000_000).toFixed(2)) : null,
      });
    }
    return out.slice(-252);
  } catch {
    return [];
  }
}

async function buildBackfillSnapshots(
  valuations: BondValuation[]
): Promise<DailyMarketSnapshot[]> {
  const valMap = new Map(valuations.map((v) => [v.bond.ticker, v]));
  const byDate = new Map<string, DailyMarketSnapshot>();

  for (let i = 0; i < BACKFILL_MAP.length; i += 5) {
    const batch = BACKFILL_MAP.slice(i, i + 5);
    const results = await Promise.all(
      batch.map(async (item) => ({
        item,
        pts: await fetchBackfillSeries(item.data912Ticker),
      }))
    );

    for (const { item, pts } of results) {
      const val = valMap.get(item.catalogTicker);
      if (!val || pts.length === 0) continue;

      // El catálogo solo trae flujos futuros: antes del último pago el precio incluía
      // cupones/amortizaciones que ya no figuran, así que la TIR de esas fechas no es calculable.
      const lastPaymentDate = inferLastPaymentDate(val);
      for (const pt of pts) {
        let yieldPct: number | null = null;
        const flowsStillValid = lastPaymentDate === null || pt.date >= lastPaymentDate;
        if (item.isUsd && val.projectedFlows.length > 0 && flowsStillValid) {
          // Días exactos entre la liquidación de esa rueda y la de hoy (base de projectedFlows)
          const daysBack = Math.max(
            0,
            diffCalendarDays(getSettlementDateTPlus1(pt.date), val.settlementDate)
          );
          const shiftedFlows = val.projectedFlows.map((f) => ({
            daysFromSettlement: f.daysFromSettlement + daysBack,
            nominalAmount: f.nominalAmount,
          }));
          const solved = computeImpliedTEA(shiftedFlows, pt.close);
          if (solved !== null && Number.isFinite(solved) && solved > -20 && solved < 120) {
            yieldPct = Number(solved.toFixed(3));
          }
        }

        let snap = byDate.get(pt.date);
        if (!snap) {
          snap = {
            date: pt.date,
            capturedAt: `${pt.date}T20:00:00.000Z`,
            mep: null,
            ccl: null,
            embiBps: null,
            caucion1dTna: null,
            ggalPctChange: null,
            familyVolumesArsM: {},
            bonds: {},
          };
          byDate.set(pt.date, snap);
        }
        snap.bonds[item.catalogTicker] = {
          price: pt.close,
          yieldPct,
          spreadVsCurveBps: null,
          // Especies en USD (…D): sin MEP histórico no hay conversión fiel a pesos.
          volumeArsM: item.isUsd ? null : pt.volumeArsM,
        };
      }
    }
  }

  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
}

/** MEP y CCL de AL30 con los cierres de Data912, con la misma cuenta que llena la base. */
async function fetchPublicFx(todayISO: string) {
  const [ars, mep, cable] = await Promise.all(["AL30", "AL30D", "AL30C"].map(fetchBackfillSeries));
  return buildFxHistory({ ars, mep, cable }, todayISO);
}

async function handleGet(req: Request) {
  const url = new URL(req.url);
  const rangeParam = url.searchParams.get("range");
  const range: HistoryRange =
    rangeParam === "1M" || rangeParam === "3M" || rangeParam === "6M" || rangeParam === "1A"
      ? rangeParam
      : "1A";
  const tickersParam = url.searchParams.get("tickers");
  const tickers = tickersParam
    ? tickersParam
        .split(",")
        .map((t) => t.trim().toUpperCase())
        .filter(Boolean)
    : undefined;

  const catalog = (bondsCatalogData as BondsCatalogFile).bonds;
  const todayISO = getTodayBuenosAiresISO();
  const valuationDateISO = getLatestSessionISO(new Date());

  const [stored, quotes, liveMacro] = await Promise.all([
    readStoredSnapshots(),
    fetchLiveQuotes(),
    fetchLiveMacro(todayISO),
  ]);
  // Mismo ancla macro en vivo que la app (CER/TAMAR/A3500 del BCRA)
  const rem = applyLiveMacroAnchor(
    remDefaultsData as RemDefaults,
    liveMacro.payload,
    valuationDateISO
  );
  const globalScenario = createGlobalFromRem(rem);

  const valuations = valuateCatalog({
    catalog,
    rem,
    globalScenario,
    overridesByTicker: {},
    quotes,
    priceMode: "mid",
    valuationDateISO,
    usdPriceBasis: "mep",
  });
  const liveFx = computeLiveFxSnapshot(quotes, rem.fxA3500Current);
  const marketCurve = buildDiscountTermStructure({
    catalog,
    quotes,
    rem,
    scenario: globalScenario,
    valuationDateISO,
    usdPriceBasis: "mep",
    overrideMode: "market_curve",
  });
  const cross = computeCrossCurveAnalytics(
    valuations,
    rem,
    globalScenario,
    valuationDateISO,
    quotes,
    {},
    marketCurve
  );
  const volumeAnalytics = computeVolumeAnalytics({ catalog, quotes, liveFx });

  const spreadByTicker: Record<string, number | null> = {};
  for (const v of valuations) {
    spreadByTicker[v.bond.ticker] = cross.metricsByTicker[v.bond.ticker]?.spreadVsCurveBps ?? null;
  }

  // Data912 completa la cola histórica hasta que lo guardado cubra las 252 ruedas de cada
  // bono; en fechas solapadas siempre gana Redis. Las series se cachean 1 h.
  const covered = storedCoversHistoryWindow(
    stored.snapshots,
    BACKFILL_MAP.map((m) => m.catalogTicker),
    valuationDateISO
  );
  const [backfill, publicFx] = await Promise.all([
    covered ? null : buildBackfillSnapshots(valuations),
    storedCoversFx(stored.snapshots, todayISO) ? [] : fetchPublicFx(todayISO),
  ]);
  const mergedSnapshots = backfill === null ? stored.snapshots : mergeStoredWithBackfill(stored.snapshots, backfill);

  const payload = buildHistoryPayload({
    snapshots: mergedSnapshots,
    backend: stored.backend,
    valuations,
    volumeAnalytics,
    spreadByTicker,
    valuationDateISO,
    tickers,
    range,
    publicFx,
  });

  return NextResponse.json(payload, {
    status: 200,
    headers: {
      "Cache-Control": "public, s-maxage=120, stale-while-revalidate=300",
    },
  });
}

/** Rate limit por IP: 30 consultas cada 60 s (ver src/lib/rateLimit.ts). */
export const GET = withRateLimit({ routeKey: "history", limit: 30, windowSec: 60 }, handleGet);
