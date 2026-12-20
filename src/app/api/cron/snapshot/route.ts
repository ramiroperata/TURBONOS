import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import bondsCatalogData from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import {
  computeCrossCurveAnalytics,
  computeLiveFxSnapshot,
} from "@/engine/analyticsEngine";
import {
  applyLiveMacroAnchor,
  createGlobalFromRem,
  getTodayBuenosAiresISO,
  valuateCatalog,
} from "@/engine/dcfEngine";
import { fetchLiveMacro } from "@/lib/bcraMacro";
import { isArgBusinessDay } from "@/lib/calendarAR";
import { getPrimaryYieldForBond } from "@/engine/historyEngine";
import { computeVolumeAnalytics } from "@/engine/volumeEngine";
import { upsertDailySnapshot } from "@/lib/historyStore";
import type {
  BondsCatalogFile,
  DailyMarketSnapshot,
  DailySnapshotBondEntry,
  MarketQuote,
  RemDefaults,
} from "@/types/turbonos";

export const dynamic = "force-dynamic";

interface RawData912Quote {
  symbol?: string;
  px_bid?: number | string | null;
  px_ask?: number | string | null;
  q_bid?: number | string | null;
  q_ask?: number | string | null;
  q_op?: number | string | null;
  v?: number | string | null;
  c?: number | string | null;
  pct_change?: number | string | null;
}

function posOrNull(v: unknown): number | null {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function finOrNull(v: unknown): number | null {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function isValidBearerToken(authHeader: string | null, secret: string): boolean {
  if (!authHeader) return false;
  const expected = Buffer.from(`Bearer ${secret}`, "utf8");
  const received = Buffer.from(authHeader, "utf8");
  if (expected.length !== received.length) return false;
  return timingSafeEqual(expected, received);
}

async function fetchJsonArray(url: string): Promise<RawData912Quote[]> {
  const res = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": "TURBONOS/1.0" },
    cache: "no-store",
    signal: AbortSignal.timeout(7000),
  });
  if (!res.ok) throw new Error(`${url} HTTP ${res.status}`);
  const data: unknown = await res.json();
  return Array.isArray(data) ? (data as RawData912Quote[]) : [];
}

function normalizeMap(rows: RawData912Quote[]): Record<string, MarketQuote> {
  const out: Record<string, MarketQuote> = {};
  for (const r of rows) {
    if (!r.symbol || typeof r.symbol !== "string") continue;
    const ticker = r.symbol.trim().toUpperCase();
    const bid = posOrNull(r.px_bid);
    const ask = posOrNull(r.px_ask);
    const last = posOrNull(r.c);
    const mid =
      bid !== null && ask !== null
        ? bid > ask * 1.05
          ? last ?? ask
          : (bid + ask) / 2
        : last ?? ask ?? bid;
    out[ticker] = {
      ticker,
      bid,
      ask,
      last,
      mid,
      bidSize: posOrNull(r.q_bid),
      askSize: posOrNull(r.q_ask),
      volume: posOrNull(r.v),
      pctChange: finOrNull(r.pct_change),
      operationsCount: posOrNull(r.q_op),
    };
  }
  return out;
}

export async function GET(req: Request) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    if (process.env.NODE_ENV !== "development") {
      return NextResponse.json(
        { ok: false, error: "CRON_SECRET not configured" },
        { status: 500 }
      );
    }
  } else if (!isValidBearerToken(req.headers.get("authorization"), cronSecret)) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  // En feriados Data912 sigue mostrando la rueda anterior: guardarla duplicaría
  // el día, aplanando volatilidad, percentiles y promedios de volumen.
  const valuationDateISO = getTodayBuenosAiresISO();
  if (!isArgBusinessDay(valuationDateISO)) {
    return NextResponse.json({
      ok: true,
      skipped: true,
      date: valuationDateISO,
      reason: "Día no hábil bursátil: no hay rueda que capturar",
    });
  }

  const [bondsRes, notesRes, stocksRes, embiRes] = await Promise.allSettled([
    fetchJsonArray("https://data912.com/live/arg_bonds"),
    fetchJsonArray("https://data912.com/live/arg_notes"),
    fetchJsonArray("https://data912.com/live/arg_stocks"),
    fetch("https://api.argentinadatos.com/v1/finanzas/indices/riesgo-pais/ultimo", {
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    }).then((r) => (r.ok ? r.json() : null)),
  ]);

  const quotes: Record<string, MarketQuote> = {
    ...(bondsRes.status === "fulfilled" ? normalizeMap(bondsRes.value) : {}),
    ...(notesRes.status === "fulfilled" ? normalizeMap(notesRes.value) : {}),
  };

  if (Object.keys(quotes).length === 0) {
    return NextResponse.json(
      { ok: false, error: "No live quotes available from Data912" },
      { status: 502 }
    );
  }

  let ggalPctChange: number | null = null;
  if (stocksRes.status === "fulfilled") {
    const ggal = stocksRes.value.find(
      (s) => typeof s.symbol === "string" && s.symbol.toUpperCase() === "GGAL"
    );
    ggalPctChange = finOrNull(ggal?.pct_change);
  }

  let embiBps: number | null = null;
  if (embiRes.status === "fulfilled" && embiRes.value && typeof embiRes.value === "object") {
    const v = finOrNull((embiRes.value as { valor?: unknown }).valor);
    if (v !== null && v > 0) embiBps = Math.round(v);
  }

  const catalog = (bondsCatalogData as BondsCatalogFile).bonds;
  // Mismo ancla macro en vivo (CER, TAMAR y A3500 del BCRA) que usa la app: con el
  // REM estático las TIR reales guardadas se sesgarían cada mes que envejece el archivo.
  const { payload: macro } = await fetchLiveMacro(valuationDateISO);
  const rem = applyLiveMacroAnchor(remDefaultsData as RemDefaults, macro, valuationDateISO);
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
  const cross = computeCrossCurveAnalytics(valuations, rem, globalScenario, valuationDateISO, quotes);
  const vol = computeVolumeAnalytics({ catalog, quotes, liveFx });

  const volByTicker = new Map<string, number>();
  for (const row of vol.topBonds) {
    volByTicker.set(row.isAl30 ? "AL30" : row.ticker, row.volumeArsM);
  }

  const bonds: Record<string, DailySnapshotBondEntry> = {};
  for (const v of valuations) {
    const tk = v.bond.ticker;
    bonds[tk] = {
      price: v.marketPrice,
      yieldPct: getPrimaryYieldForBond(v),
      spreadVsCurveBps: cross.metricsByTicker[tk]?.spreadVsCurveBps ?? null,
      volumeArsM: volByTicker.get(tk) ?? null,
    };
  }

  const familyVolumesArsM: Record<string, number> = {
    AL30: vol.al30TotalArsM,
  };
  for (const fam of vol.families) {
    familyVolumesArsM[fam.key] = fam.volumeArsM;
  }

  const snapshot: DailyMarketSnapshot = {
    date: valuationDateISO,
    capturedAt: new Date().toISOString(),
    mep: liveFx.mep,
    ccl: liveFx.ccl,
    embiBps,
    caucion1dTna: null,
    ggalPctChange,
    familyVolumesArsM,
    bonds,
  };

  const saved = await upsertDailySnapshot(snapshot);
  if (!saved.persisted) {
    return NextResponse.json(
      {
        ok: false,
        date: snapshot.date,
        bondsCaptured: Object.keys(bonds).length,
        macroSource: macro.source ?? "fallback",
        ...saved,
      },
      { status: 503 }
    );
  }

  return NextResponse.json({
    ok: true,
    date: snapshot.date,
    bondsCaptured: Object.keys(bonds).length,
    macroSource: macro.source ?? "fallback",
    ...saved,
  });
}
