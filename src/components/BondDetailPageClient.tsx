"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { mergeRofexResponse, ROFEX_POLL_INTERVAL_MS } from "@/lib/matbaRofex";
import { usePolledJson } from "@/lib/usePolledJson";
import { useScenarioPipeline } from "@/lib/useScenarioPipeline";
import { getLatestSessionISO, getMarketSessionAR, type MarketSessionAR } from "@/lib/calendarAR";
import rofexDefaultsData from "@/data/rofex_defaults.json";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowDownRight,
  ArrowLeft,
  ArrowUpRight,
  RefreshCw,
  Star,
} from "lucide-react";
import { atPutHorizon } from "@/engine/putHorizon";
import { sideYieldForBond } from "@/engine/yieldDisplay";
import type {
  BondCatalogItem,
  CalculatorSpecies,
  HistoryApiResponse,
  MacroApiResponse,
  MarketQuote,
  PriceMode,
  PricesApiResponse,
  RemDefaults,
  RofexApiResponse,
  TickerOverride,
  UsdPriceBasis,
  ArsYieldMetric,
  UsdYieldConvention,
} from "@/types/turbonos";
import {
  applyLiveMacroAnchor,
  getTodayBuenosAiresISO,
  valuateCatalog,
} from "@/engine/dcfEngine";
import {
  computeCrossCurveAnalytics,
  computeLiveFxSnapshot,
} from "@/engine/analyticsEngine";
import { buildDiscountTermStructure } from "@/engine/curveEngine";
import {
  parseFavorites,
  parseOverridesByTicker,
  parseSyntheticsOverrides,
  readPriceMode,
  readRawFavorites,
  readRawGlobalScenario,
  readRawOverridesByTicker,
  readRawSyntheticsOverrides,
  saveOverridesByTicker,
  savePriceMode,
  subscribeStorage,
  toggleFavorite,
} from "@/lib/storage";
import {
  formatCompactVolume,
  formatDateAR,
  formatMoney,
  formatNumberAR,
  formatPct,
  formatTimeAR,
} from "@/lib/format";
import { isMidFromLast } from "@/lib/quoteMid";
import { BondTypeBadge, SourceBadge } from "./Badges";
import { BondCalculatorPanel } from "./BondCalculatorPanel";
import { CouponCutBadge, CouponCutCard } from "./CouponCut";
import { BondOverridesAndFlows } from "./BondOverridesAndFlows";
import { SettlementChip } from "./SettlementChip";
import { withCableFallbackQuotes } from "@/engine/marketSignalsEngine";

interface BondDetailPageClientProps {
  initialTicker: string;
  initialSpecies?: CalculatorSpecies;
  remDefaults: RemDefaults;
  catalog: BondCatalogItem[];
  initialValuationDateISO: string;
}

const POLL_INTERVAL_MS = 15_000;
const ROFEX_FALLBACK_DETAIL: RofexApiResponse = {
  source: "rofex_defaults",
  updatedAt: new Date(0).toISOString(),
  spotA3500: rofexDefaultsData.spotA3500,
  futuresDate: rofexDefaultsData._metadata.asOfDate,
  futures: rofexDefaultsData.futures,
} as RofexApiResponse;
const getServerNull = () => null;
const getServerPriceMode = (): PriceMode => "ask";
const subscribeNoop = () => () => {};
const getServerMarketSession = (): MarketSessionAR => "CLOSED";

export function BondDetailPageClient({
  initialTicker,
  initialSpecies,
  remDefaults,
  catalog,
  initialValuationDateISO,
}: BondDetailPageClientProps) {
  const router = useRouter();

  const rawGlobal = useSyncExternalStore(
    subscribeStorage,
    readRawGlobalScenario,
    getServerNull
  );
  const rawOverrides = useSyncExternalStore(
    subscribeStorage,
    readRawOverridesByTicker,
    getServerNull
  );
  const rawFavorites = useSyncExternalStore(
    subscribeStorage,
    readRawFavorites,
    getServerNull
  );
  const priceMode = useSyncExternalStore(
    subscribeStorage,
    readPriceMode,
    getServerPriceMode
  );
  const todayISO = useSyncExternalStore(
    subscribeNoop,
    () => getTodayBuenosAiresISO(),
    () => initialValuationDateISO
  );
  const valuationDateISO = useSyncExternalStore(
    subscribeNoop,
    () => getLatestSessionISO(new Date()),
    () => initialValuationDateISO
  );

  const [macroData, setMacroData] = useState<MacroApiResponse | null>(null);
  const [historyData, setHistoryData] = useState<HistoryApiResponse | null>(null);
  const [usdYieldConvention, setUsdYieldConvention] =
    useState<UsdYieldConvention>("tea");
  const [arsYieldMetric, setArsYieldMetric] = useState<ArsYieldMetric>("tna");
  const [rawQuotes, setQuotes] = useState<Record<string, MarketQuote>>({});
  // Completa especies C (Cable) sin cotización derivándolas de la D por canje.
  const quotes = useMemo(
    () => withCableFallbackQuotes(rawQuotes, catalog),
    [rawQuotes, catalog]
  );
  const [feedSource, setFeedSource] = useState<string>("data912");
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [isLoadingQuotes, setIsLoadingQuotes] = useState<boolean>(true);
  const [feedError, setFeedError] = useState<string | null>(null);

  // Cable por defecto (comparable con EMBI); MEP solo si se pidió explícitamente la especie D.
  const usdPriceBasis: UsdPriceBasis =
    initialSpecies === "mep" ? "mep" : "ccl";

  const effectiveRem = useMemo(
    () => applyLiveMacroAnchor(remDefaults, macroData, valuationDateISO),
    [remDefaults, macroData, valuationDateISO]
  );

  // Futuros ROFEX y overrides de sintéticos: los mismos insumos que usa Renta fija para
  // la curva de mercado implícita.
  const [rofexData, setRofexData] = useState<RofexApiResponse>(ROFEX_FALLBACK_DETAIL);
  usePolledJson<RofexApiResponse>("/api/rofex", {
    intervalMs: ROFEX_POLL_INTERVAL_MS,
    onData: (data) => setRofexData((prev) => mergeRofexResponse(prev, data)),
  });
  const rawSyntheticsOverrides = useSyncExternalStore(
    subscribeStorage,
    readRawSyntheticsOverrides,
    getServerNull
  );
  const syntheticsOverrides = useMemo(
    () => parseSyntheticsOverrides(rawSyntheticsOverrides),
    [rawSyntheticsOverrides]
  );

  const marketSession = useSyncExternalStore(
    subscribeNoop,
    () => getMarketSessionAR(new Date()),
    getServerMarketSession
  );
  const { globalScenario, quoteQualityByTicker } = useScenarioPipeline({
    catalog,
    quotes,
    effectiveRem,
    rawGlobal,
    rofexData,
    syntheticsOverrides,
    valuationDateISO,
    marketSession,
  });

  const overridesByTicker = useMemo(
    () => parseOverridesByTicker(rawOverrides),
    [rawOverrides]
  );

  const favorites = useMemo(
    () => new Set(parseFavorites(rawFavorites)),
    [rawFavorites]
  );

  // Precios: polling ordenado (sin superposición; una respuesta vieja no pisa una nueva).
  const { refresh: loadPricesFromApi } = usePolledJson<PricesApiResponse>("/api/prices", {
    intervalMs: POLL_INTERVAL_MS,
    init: { cache: "no-store" },
    onData: (data) => {
      setQuotes(data.quotes ?? {});
      setFeedSource(data.source ?? "data912");
      setUpdatedAt(data.updatedAt ?? new Date().toISOString());
      setFeedError(null);
    },
    onError: (err) =>
      setFeedError(
        err instanceof Error ? err.message : "No se pudieron actualizar precios"
      ),
    onSettled: () => setIsLoadingQuotes(false),
  });

  // Ancla macro BCRA, refrescada cada 5 minutos.
  usePolledJson<MacroApiResponse>("/api/macro", {
    intervalMs: 5 * 60_000,
    onData: (data) => {
      if (data?.cer?.value && data?.tamarTNA?.value) setMacroData(data);
    },
  });

  useEffect(() => {
    let cancelled = false;
    const runFetchHistory = async () => {
      try {
        const res = await fetch(
          `/api/history?range=1A&tickers=${encodeURIComponent(initialTicker)}`
        );
        if (!res.ok) return;
        const data = (await res.json()) as HistoryApiResponse;
        if (!cancelled && data?.seriesByTicker) {
          setHistoryData(data);
        }
      } catch {
        // Silencioso si no hay histórico
      }
    };
    void runFetchHistory();
    return () => {
      cancelled = true;
    };
  }, [initialTicker]);

  const discountTermStructure = useMemo(
    () =>
      buildDiscountTermStructure({
        catalog,
        quotes,
        rem: effectiveRem,
        scenario: globalScenario,
        valuationDateISO,
        usdPriceBasis,
        // La curva se calibra siempre con mid, como en Renta fija.
        priceMode: "mid",
        quoteQuality: quoteQualityByTicker,
      }),
    [
      catalog,
      quotes,
      quoteQualityByTicker,
      effectiveRem,
      globalScenario,
      valuationDateISO,
      usdPriceBasis,
    ]
  );

  // La curva de mercado hace falta aunque el usuario descuente con tasa fija o Fisher.
  const marketTermStructure = useMemo(
    () =>
      discountTermStructure.mode === "market_curve"
        ? discountTermStructure
        : buildDiscountTermStructure({
            catalog,
            quotes,
            rem: effectiveRem,
            scenario: globalScenario,
            valuationDateISO,
            usdPriceBasis,
            priceMode: "mid",
            overrideMode: "market_curve",
            quoteQuality: quoteQualityByTicker,
          }),
    [discountTermStructure, catalog, quotes, effectiveRem, globalScenario, valuationDateISO, usdPriceBasis, quoteQualityByTicker]
  );

  const valuations = useMemo(
    () =>
      valuateCatalog({
        catalog,
        rem: effectiveRem,
        globalScenario,
        overridesByTicker,
        quotes,
        priceMode,
        valuationDateISO,
        usdPriceBasis,
        discountCurve: discountTermStructure,
        quoteQualityByTicker,
        marketSession,
      }),
    [
      quoteQualityByTicker,
      marketSession,
      catalog,
      effectiveRem,
      globalScenario,
      overridesByTicker,
      quotes,
      priceMode,
      valuationDateISO,
      usdPriceBasis,
      discountTermStructure,
    ]
  );

  const liveFx = useMemo(
    () => computeLiveFxSnapshot(quotes, effectiveRem.fxA3500Current),
    [quotes, effectiveRem.fxA3500Current]
  );

  const analytics = useMemo(
    () =>
      computeCrossCurveAnalytics(
        valuations,
        effectiveRem,
        globalScenario,
        valuationDateISO,
        quotes,
        {},
        marketTermStructure
      ),
    [valuations, effectiveRem, globalScenario, valuationDateISO, quotes, marketTermStructure]
  );

  const valuation = useMemo(
    () => valuations.find((v) => v.bond.ticker === initialTicker) ?? null,
    [valuations, initialTicker]
  );

  const handleUpdateOverride = useCallback(
    (ticker: string, nextOverride: TickerOverride | undefined) => {
      const current = parseOverridesByTicker(readRawOverridesByTicker());
      const next = { ...current };
      if (nextOverride === undefined) {
        delete next[ticker];
      } else {
        next[ticker] = nextOverride;
      }
      saveOverridesByTicker(next);
    },
    []
  );

  const handleClearOverride = useCallback(
    (ticker: string) => {
      handleUpdateOverride(ticker, undefined);
    },
    [handleUpdateOverride]
  );

  const handleSelectBond = useCallback(
    (ticker: string) => {
      router.push(`/bono/${ticker}`);
    },
    [router]
  );

  if (!valuation) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-12 text-center">
        <p className="text-sm text-[var(--ink-secondary)]">
          No se encontró el bono <span className="font-mono font-bold">{initialTicker}</span>.
        </p>
        <Link
          href="/"
          className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[var(--brand-accent)] px-4 py-2 text-xs font-semibold text-[var(--brand-ink-on)]"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Volver a Renta fija
        </Link>
      </div>
    );
  }

  const { bond, displayCurrency, quote } = valuation;
  const rated = atPutHorizon(valuation);
  const sideYield = (teaPct: number | null) => {
    const side = sideYieldForBond(bond.type, teaPct, usdYieldConvention, arsYieldMetric);
    return rated.putHorizon ? { ...side, label: `${side.label} al put` } : side;
  };
  const isFav = favorites.has(bond.ticker);
  const spreadVsCurveBps =
    analytics.metricsByTicker[bond.ticker]?.spreadVsCurveBps ?? null;

  return (
    <div className="turbonos-shell min-h-screen flex flex-col bg-[var(--surface-canvas)] text-[var(--ink-primary)]">
      {/* Header sticky limpio */}
      <header className="sticky top-0 z-30 border-b border-[var(--border-hairline)] bg-[var(--surface-panel)] backdrop-blur-sm">
        <div className="mx-auto flex w-full max-w-7xl flex-wrap items-center justify-between gap-2.5 px-4 py-3 sm:px-6">
          <div className="flex flex-wrap items-center gap-2.5 min-w-0">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-xs font-semibold text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Renta fija
            </Link>

            <div className="flex items-center gap-2">
              <h1 className="font-mono text-lg font-bold tracking-tight text-[var(--ink-primary)]">
                {valuation.quoteTicker}
              </h1>
              <button
                type="button"
                aria-label={
                  isFav
                    ? `Quitar ${bond.ticker} de favoritos`
                    : `Marcar ${bond.ticker} como favorito`
                }
                onClick={() => toggleFavorite(bond.ticker)}
                className="rounded p-1 hover:bg-[var(--surface-hover)] cursor-pointer"
              >
                <Star
                  className={`h-4 w-4 ${
                    isFav ? "fill-[var(--signal-warn)] text-[var(--signal-warn)]" : "text-[var(--ink-muted)]"
                  }`}
                />
              </button>
              <BondTypeBadge type={bond.type} />
              <CouponCutBadge valuation={valuation} />
              <SourceBadge source={valuation.source} />
            </div>

            <span className="hidden max-w-[16.25rem] truncate text-xs text-[var(--ink-muted)] lg:inline">
              {bond.name}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {liveFx.mep !== null && (
              <div className="hidden items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2 py-1 font-mono text-[0.6875rem] text-[var(--ink-secondary)] xl:flex">
                <span className="text-[var(--ink-muted)]">MEP</span>
                <span className="font-semibold text-[var(--ink-primary)]">
                  ${formatNumberAR(liveFx.mep, 0)}
                </span>
              </div>
            )}

            <div
              className="inline-flex items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-xs"
              role="group"
              aria-label="Precio de mercado de referencia"
            >
              {(
                [
                  { key: "ask" as const, label: "ASK", active: "bg-[var(--signal-pos)] text-[var(--signal-ink-on)]" },
                  { key: "mid" as const, label: "MID", active: "bg-[var(--surface-panel)] text-[var(--ink-primary)] shadow-xs" },
                  { key: "bid" as const, label: "BID", active: "bg-[var(--signal-neg)] text-[var(--signal-ink-on)]" },
                ] as const
              ).map((m) => (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => savePriceMode(m.key)}
                  className={`rounded-md px-2 py-1 font-mono text-[0.6875rem] font-semibold transition-colors cursor-pointer ${
                    priceMode === m.key
                      ? m.active
                      : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <SettlementChip valuationDateISO={valuationDateISO} todayISO={todayISO} className="md:flex" />

            <div className="flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2 py-1 text-xs">
              <span
                className={`h-2 w-2 rounded-full ${
                  feedError
                    ? "bg-[var(--signal-neg)]"
                    : isLoadingQuotes
                      ? "bg-[var(--signal-warn)]"
                      : "bg-[var(--signal-pos)]"
                }`}
              />
              <span className="font-mono text-[0.6875rem] uppercase text-[var(--ink-secondary)]">
                {feedSource}
              </span>
              <span className="font-mono text-[0.6875rem] tabular-nums text-[var(--ink-muted)]">
                {updatedAt ? formatTimeAR(updatedAt) : "cargando…"}
              </span>
              <button
                type="button"
                onClick={() => {
                  setIsLoadingQuotes(true);
                  void loadPricesFromApi();
                }}
                disabled={isLoadingQuotes}
                aria-label="Actualizar cotizaciones ahora"
                className="ml-0.5 rounded p-0.5 text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${isLoadingQuotes ? "motion-safe:animate-spin" : ""}`}
                />
              </button>
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-5 px-4 py-5 sm:px-6">
        {feedError && (
          <div
            role="alert"
            className="flex items-center justify-between rounded-lg border border-[var(--border-strong)] bg-[var(--signal-neg-soft)] px-4 py-2.5 text-xs text-[var(--signal-neg)]"
          >
            <span>
              No se pudo actualizar el feed de precios ({feedError}). Mostrando última valuación disponible.
            </span>
          </div>
        )}

        {/* Sub-header con identidad y puntas ejecutables */}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          <div className="flex flex-col justify-between rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] lg:col-span-6">
            <div>
              <div className="text-[0.6875rem] font-medium text-[var(--ink-muted)]">
                {bond.name}
                {rated.putHorizon
                ? ` · Put ${formatDateAR(rated.putHorizon.date)} (${rated.daysToMaturity} días)`
                : ""}
              {bond.law ? ` · Ley ${bond.law}` : ""}
              </div>
              <div className="mt-1 flex flex-wrap items-baseline gap-2.5">
                <span className="font-mono text-2xl font-bold tabular-nums text-[var(--ink-primary)]">
                  {formatMoney(
                    quote?.last ?? quote?.mid ?? null,
                    displayCurrency
                  )}
                </span>
                {quote?.pctChange !== undefined && quote.pctChange !== null && (
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-xs font-semibold tabular-nums ${
                      quote.pctChange > 0
                        ? "bg-[var(--signal-pos-soft)] text-[var(--signal-pos)]"
                        : quote.pctChange < 0
                          ? "bg-[var(--signal-neg-soft)] text-[var(--signal-neg)]"
                          : "bg-[var(--surface-muted)] text-[var(--ink-secondary)]"
                    }`}
                  >
                    {formatPct(quote.pctChange, 2, true)}
                  </span>
                )}
                <span className="font-mono text-xs text-[var(--ink-muted)]">
                  Vto. {formatDateAR(bond.maturityDate)} ({valuation.daysToMaturity}d)
                  {rated.putHorizon &&
                    ` · Put ${formatDateAR(rated.putHorizon.date)} (${rated.daysToMaturity}d)`}
                </span>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-4 border-t border-[var(--border-hairline)] pt-2.5 font-mono text-[0.6875rem] text-[var(--ink-muted)]">
              <span>
                Spread{" "}
                <strong className="text-[var(--ink-primary)]">
                  {formatPct(valuation.bidAskSpreadPct, 2)}
                </strong>
              </span>
              <span>
                Vol.{" "}
                <strong className="text-[var(--ink-primary)]">
                  {formatCompactVolume(quote?.volume)}
                </strong>
              </span>
              <span>
                {isMidFromLast(quote) ? "Cierre" : "Mid"}{" "}
                <strong className="text-[var(--ink-primary)]">
                  {formatMoney(quote?.mid ?? null, displayCurrency)}
                </strong>
              </span>
            </div>
          </div>

          <div
            className={`rounded-xl border p-4 lg:col-span-3 ${
              valuation.isExecutableShort
                ? "border-[var(--border-strong)] bg-[var(--signal-neg-soft)]"
                : "border-[var(--border-hairline)] bg-[var(--surface-panel)]"
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1 text-[0.625rem] font-bold uppercase tracking-wider text-[var(--signal-neg)]">
                <ArrowDownRight className="h-3.5 w-3.5" />
                Shortear (@ Bid)
              </span>
              {valuation.isExtrapolatedValue && (valuation.shortEdge ?? 0) > 0 && (
                <span
                  title="Vence después del último bono bien cotizado de su curva: el desvío es contra una extrapolación, no una oportunidad."
                  className="rounded border border-[var(--border-hairline)] px-1.5 py-0.5 font-mono text-[0.625rem] font-bold text-[var(--ink-muted)]"
                >
                  CURVA EXTRAPOLADA
                </span>
              )}
              {valuation.isExecutableShort && (
                <span className="rounded bg-[var(--signal-neg)] px-1.5 py-0.5 font-mono text-[0.625rem] font-bold text-[var(--signal-ink-on)]">
                  EJECUTABLE
                </span>
              )}
            </div>
            <div className="mt-1.5 flex items-baseline justify-between">
              <span className="font-mono text-lg font-bold tabular-nums text-[var(--ink-primary)]">
                {formatMoney(quote?.bid ?? null, displayCurrency)}
              </span>
              <span
                className={`font-mono text-sm font-bold tabular-nums ${
                  valuation.isExecutableShort
                    ? "text-[var(--signal-neg)]"
                    : "text-[var(--ink-muted)]"
                }`}
              >
                {formatPct(valuation.shortEdgePct, 2, true)}
              </span>
            </div>
            <div className="mt-1.5 font-mono text-[0.625rem] text-[var(--ink-muted)]">
              Prof. {formatCompactVolume(quote?.bidSize)} VN · {sideYield(rated.impliedTeaBid).label}{" "}
              {formatPct(sideYield(rated.impliedTeaBid).value, 2)}
            </div>
          </div>

          <div
            className={`rounded-xl border p-4 lg:col-span-3 ${
              valuation.isExecutableArbitrage
                ? "border-[var(--border-strong)] bg-[var(--signal-pos-soft)]"
                : "border-[var(--border-hairline)] bg-[var(--surface-panel)]"
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1 text-[0.625rem] font-bold uppercase tracking-wider text-[var(--signal-pos)]">
                <ArrowUpRight className="h-3.5 w-3.5" />
                Comprar (@ Ask)
              </span>
              {valuation.isExtrapolatedValue && (valuation.longEdge ?? 0) > 0 && (
                <span
                  title="Vence después del último bono bien cotizado de su curva: el desvío es contra una extrapolación, no una oportunidad."
                  className="rounded border border-[var(--border-hairline)] px-1.5 py-0.5 font-mono text-[0.625rem] font-bold text-[var(--ink-muted)]"
                >
                  CURVA EXTRAPOLADA
                </span>
              )}
              {valuation.isExecutableArbitrage && (
                <span className="rounded bg-[var(--signal-pos)] px-1.5 py-0.5 font-mono text-[0.625rem] font-bold text-[var(--signal-ink-on)]">
                  EJECUTABLE
                </span>
              )}
            </div>
            <div className="mt-1.5 flex items-baseline justify-between">
              <span className="font-mono text-lg font-bold tabular-nums text-[var(--ink-primary)]">
                {formatMoney(quote?.ask ?? null, displayCurrency)}
              </span>
              <span
                className={`font-mono text-sm font-bold tabular-nums ${
                  valuation.isExecutableArbitrage
                    ? "text-[var(--signal-pos)]"
                    : "text-[var(--ink-muted)]"
                }`}
              >
                {formatPct(valuation.longEdgePct, 2, true)}
              </span>
            </div>
            <div className="mt-1.5 font-mono text-[0.625rem] text-[var(--ink-muted)]">
              Prof. {formatCompactVolume(quote?.askSize)} VN · {sideYield(rated.impliedTeaAsk).label}{" "}
              {formatPct(sideYield(rated.impliedTeaAsk).value, 2)}
            </div>
          </div>
        </div>

        <CouponCutCard valuation={valuation} />

        {/* Calculadora, Sensibilidad, Reinversión y Horizon Return */}
        <BondCalculatorPanel
          valuation={valuation}
          catalog={catalog}
          rem={effectiveRem}
          globalScenario={globalScenario}
          tickerOverride={overridesByTicker[bond.ticker]}
          quotes={quotes}
          liveFx={liveFx}
          usdPriceBasis={usdPriceBasis}
          usdYieldConvention={usdYieldConvention}
          onChangeUsdYieldConvention={setUsdYieldConvention}
          arsYieldMetric={arsYieldMetric}
          onChangeArsYieldMetric={setArsYieldMetric}
          spreadVsCurveBps={spreadVsCurveBps}
          bondHistoryStats={historyData?.statsByTicker[bond.ticker] ?? null}
          bondHistorySeries={historyData?.seriesByTicker[bond.ticker]}
          initialSpecies={initialSpecies}
          layout="page"
          onSelectBond={handleSelectBond}
        />

        {/* Overrides Capa 3 + Payoff Dual + Flujos Proyectados auditables */}
        <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] sm:p-5">
          <BondOverridesAndFlows
            valuation={valuation}
            globalScenario={globalScenario}
            tickerOverride={overridesByTicker[bond.ticker]}
            onUpdateOverride={handleUpdateOverride}
            onClearOverride={handleClearOverride}
            showClearButton
          />
        </section>
      </main>
    </div>
  );
}
