import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import bondsCatalogData from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import { buildDiscountTermStructure } from "@/engine/curveEngine";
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
import { fetchCaucion1dTna } from "@/lib/caucionesData";
import { captureCorporateSnapshot } from "@/lib/corporateHistory";
import { getPrimaryYieldForBond } from "@/engine/historyEngine";
import { computeVolumeAnalytics } from "@/engine/volumeEngine";
import { upsertDailySnapshot } from "@/lib/historyStore";
import { captureMacro } from "@/lib/macro/captureMacro";
import { resolvePriceFeed } from "@/lib/priceFeedResilience";
import { fetchBymaQuotes, fetchData912Quotes, fetchData912Rows } from "@/lib/publicPriceFeeds";
import type {
  BondsCatalogFile,
  DailyMarketSnapshot,
  DailySnapshotBondEntry,
  RemDefaults,
} from "@/types/turbonos";

export const dynamic = "force-dynamic";
/** Alcanza para agotar los reintentos de Data912, el respaldo de BYMA y el ancla del BCRA. */
export const maxDuration = 60;

/** La rueda del día no se puede volver a pedir mañana: tres intentos antes de ir a BYMA. */
const DATA912_OPTIONS = {
  init: { cache: "no-store" as const },
  retryDelaysMs: [2_000, 4_000],
  attemptTimeoutMs: 6_000,
};
/** Mayor que los tres intentos juntos (24 s), para no perder el feed que sí respondió. */
const PROVIDER_BUDGET_MS = 26_000;

const catalog = (bondsCatalogData as BondsCatalogFile).bonds;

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

  // Se guardan aparte: ni las ONs ni las series macro frenan a los soberanos, ni al revés.
  const corporatesPromise = captureCorporateSnapshot(valuationDateISO, DATA912_OPTIONS);
  const macroSeriesPromise = captureMacro();

  const [feed, [stocksRes, embiRes, caucionRes]] = await Promise.all([
    // BYMA entra solo si Data912 falló o respondió en parte.
    resolvePriceFeed({
      providers: [
        {
          source: "DATA912",
          enabled: true,
          fetchQuotes: (signal) => fetchData912Quotes(signal, DATA912_OPTIONS),
        },
        {
          source: "BYMA",
          enabled: true,
          fallbackOnly: true,
          fetchQuotes: (signal) =>
            fetchBymaQuotes(signal, { init: { cache: "no-store" }, attemptTimeoutMs: 7_000 }),
        },
      ],
      breakers: {},
      catalogTickers: catalog.map((b) => b.ticker),
      lastKnownGood: null,
      timeoutMs: PROVIDER_BUDGET_MS,
    }),
    Promise.allSettled([
      fetchData912Rows("https://data912.com/live/arg_stocks", DATA912_OPTIONS),
      fetch("https://api.argentinadatos.com/v1/finanzas/indices/riesgo-pais/ultimo", {
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      }).then((r) => (r.ok ? r.json() : null)),
      fetchCaucion1dTna(valuationDateISO),
    ]),
  ]);

  if (!feed.ok) {
    console.error("[cron/snapshot] Rueda sin guardar:", feed.errors.join(" · "));
    return NextResponse.json(
      {
        ok: false,
        error: "No live quotes available from Data912 or BYMA",
        details: feed.errors,
        corporates: await corporatesPromise,
        macroSeries: await macroSeriesPromise,
      },
      { status: 502 }
    );
  }
  const { quotes } = feed;
  const { activeSources: priceSources, coveragePct } = feed.meta;
  if (feed.errors.length > 0) {
    console.warn(`[cron/snapshot] Cobertura ${coveragePct}%:`, feed.errors.join(" · "));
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
  const vol = computeVolumeAnalytics({ catalog, quotes, liveFx });

  const bonds: Record<string, DailySnapshotBondEntry> = {};
  for (const v of valuations) {
    const tk = v.bond.ticker;
    bonds[tk] = {
      price: v.marketPrice,
      yieldPct: getPrimaryYieldForBond(v),
      spreadVsCurveBps: cross.metricsByTicker[tk]?.spreadVsCurveBps ?? null,
      volumeArsM: vol.volumeArsMByTicker[tk] ?? null,
      ...(v.bidAskSpreadPct !== null && v.bidAskSpreadPct > 0
        ? { bidAskPct: Number(v.bidAskSpreadPct.toFixed(3)) }
        : {}),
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
    caucion1dTna: caucionRes.status === "fulfilled" ? caucionRes.value : null,
    ggalPctChange,
    familyVolumesArsM,
    bonds,
  };

  const [saved, corporates, macroSeries] = await Promise.all([
    upsertDailySnapshot(snapshot),
    corporatesPromise,
    macroSeriesPromise,
  ]);
  if (!saved.persisted) {
    return NextResponse.json(
      {
        ok: false,
        date: snapshot.date,
        bondsCaptured: Object.keys(bonds).length,
        priceSources,
        coveragePct,
        macroSource: macro.source ?? "fallback",
        corporates,
        macroSeries,
        ...saved,
      },
      { status: 503 }
    );
  }

  return NextResponse.json({
    ok: true,
    date: snapshot.date,
    bondsCaptured: Object.keys(bonds).length,
    priceSources,
    coveragePct,
    macroSource: macro.source ?? "fallback",
    corporates,
    macroSeries,
    ...saved,
  });
}
