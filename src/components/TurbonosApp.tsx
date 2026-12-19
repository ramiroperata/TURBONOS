"use client";

import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { BarChart3, Calendar, RefreshCw } from "lucide-react";
import type {
  BondCatalogItem,
  CorporateBondItem,
  DiscountCurveMode,
  ExecutionCostConfig,
  FamilyKey,
  HistoryApiResponse,
  MacroApiResponse,
  MarketDevalSource,
  MarketExtraApiResponse,
  MarketQuote,
  OverridesByTicker,
  PortfolioPosition,
  PriceMode,
  PricesApiResponse,
  PrimaryConnectorConfig,
  ProvincialBondItem,
  RemDefaults,
  RofexApiResponse,
  ScenarioAssumptions,
  StrategyFxBasis,
  SyntheticsRofexOverrides,
  TickerOverride,
  TreasuryAuction,
  UsdPriceBasis,
  UsdYieldConvention,
} from "@/types/turbonos";
import provincialesCatalogData from "@/data/provinciales_catalog.json";
import corporateBondsCatalogData from "@/data/corporate_bonds_catalog.json";
import treasuryAuctionsData from "@/data/treasury_auctions.json";
import outstandingUsdData from "@/data/outstanding_usd.json";
import rofexDefaultsData from "@/data/rofex_defaults.json";
import {
  applyLiveMacroAnchor,
  createGlobalFromRem,
  getSettlementDateTPlus1,
  getTodayBuenosAiresISO,
  valuateCatalog,
} from "@/engine/dcfEngine";
import {
  computeCrossCurveAnalytics,
  computeLiveFxSnapshot,
} from "@/engine/analyticsEngine";
import {
  buildDiscountTermStructure,
  deriveMarketImpliedMacroCurves,
} from "@/engine/curveEngine";
import { applyRofexOverrides } from "@/engine/syntheticsEngine";
import { computeStrategiesAnalytics } from "@/engine/strategyEngine";
import { computeMaturitiesAnalytics } from "@/engine/maturityEngine";
import { computeVolumeAnalytics } from "@/engine/volumeEngine";
import {
  computeCorporateBondsRows,
  computeSovereignUstSpreads,
} from "@/engine/ecosystemEngine";
import { decodeScenarioFromUrlParam } from "@/lib/scenarioShare";
import {
  DEFAULT_APP_DISCOUNT_MODE,
  clearGlobalScenario,
  clearSyntheticsOverrides,
  parseExecutionCosts,
  parseFavorites,
  parseGlobalScenario,
  parseOverridesByTicker,
  parsePortfolio,
  parsePrimaryConfig,
  parseSyntheticsOverrides,
  readPriceMode,
  readRawExecutionCosts,
  readRawFavorites,
  readRawGlobalScenario,
  readRawOverridesByTicker,
  readRawPortfolio,
  readRawPrimaryConfig,
  readRawSyntheticsOverrides,
  readStoredScenarioPrefs,
  removePortfolioPosition,
  saveExecutionCosts,
  saveGlobalScenario,
  saveOverridesByTicker,
  savePriceMode,
  savePrimaryConfig,
  saveSyntheticsOverrides,
  subscribeStorage,
  toggleFavorite,
  upsertPortfolioPosition,
} from "@/lib/storage";
import { formatDateAR, formatTimeAR } from "@/lib/format";
import { GlobalScenarioPanel } from "./GlobalScenarioPanel";
import { ValuationTable } from "./ValuationTable";
import { BondDetailDrawer } from "./BondDetailDrawer";
import { UpsideComparisonChart } from "./Charts";
import { MarketPulseBar } from "./MarketPulseBar";
import { FamilyMonitorView } from "./FamilyMonitorView";
import { StrategiesView } from "./StrategiesView";
import { MaturitiesView } from "./MaturitiesView";
import { VolumeView } from "./VolumeView";
import { PortfolioView } from "./PortfolioView";
import { withCableFallbackQuotes } from "@/engine/marketSignalsEngine";
import { computeZSpreads } from "@/engine/curveAnalyticsEngine";

interface TurbonosAppProps {
  remDefaults: RemDefaults;
  catalog: BondCatalogItem[];
  initialValuationDateISO: string;
}

type WorkspaceView =
  | "MONITOR"
  | "STRATEGIES"
  | "MATURITIES"
  | "VOLUME"
  | "PORTFOLIO";
type AppTab = "ALL" | FamilyKey;

const ROFEX_FALLBACK: RofexApiResponse = {
  source: "rofex_defaults",
  updatedAt: new Date(0).toISOString(),
  spotA3500: rofexDefaultsData.spotA3500,
  futures: rofexDefaultsData.futures,
};

const PROVINCIALES_CATALOG = provincialesCatalogData as ProvincialBondItem[];
const CORPORATE_BONDS_CATALOG = (
  corporateBondsCatalogData as { bonds: CorporateBondItem[] }
).bonds;
const TREASURY_AUCTIONS = (
  treasuryAuctionsData as { auctions: TreasuryAuction[] }
).auctions;

const NAV_TABS: Array<{ key: AppTab; label: string }> = [
  { key: "ALL", label: "Todos (DCF)" },
  { key: "SOBERANOS", label: "Soberanos" },
  { key: "BOPREAL", label: "BOPREAL" },
  { key: "PROVINCIALES", label: "Provinciales" },
  { key: "CORPORATES", label: "ONs" },
  { key: "FIXED", label: "LECAP y BONCAP" },
  { key: "TAMAR", label: "TAMAR" },
  { key: "DUAL", label: "Duales" },
  { key: "CER", label: "CER" },
  { key: "DL", label: "Dólar Linked" },
];

const POLL_INTERVAL_MS = 15_000;
const getServerNull = () => null;
const getServerPriceMode = (): PriceMode => "ask";
const subscribeNoop = () => () => {};

export function TurbonosApp({
  remDefaults,
  catalog,
  initialValuationDateISO,
}: TurbonosAppProps) {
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
  const rawExecutionCosts = useSyncExternalStore(
    subscribeStorage,
    readRawExecutionCosts,
    getServerNull
  );
  const rawPortfolio = useSyncExternalStore(
    subscribeStorage,
    readRawPortfolio,
    getServerNull
  );
  const rawPrimaryConfig = useSyncExternalStore(
    subscribeStorage,
    readRawPrimaryConfig,
    getServerNull
  );
  const rawSyntheticsOverrides = useSyncExternalStore(
    subscribeStorage,
    readRawSyntheticsOverrides,
    getServerNull
  );
  const priceMode = useSyncExternalStore(
    subscribeStorage,
    readPriceMode,
    getServerPriceMode
  );
  const valuationDateISO = useSyncExternalStore(
    subscribeNoop,
    () => getTodayBuenosAiresISO(),
    () => initialValuationDateISO
  );

  const [macroData, setMacroData] = useState<MacroApiResponse | null>(null);
  const [historyData, setHistoryData] = useState<HistoryApiResponse | null>(null);
  const [marketExtra, setMarketExtra] = useState<MarketExtraApiResponse | null>(null);
  const [rofexData, setRofexData] = useState<RofexApiResponse>(ROFEX_FALLBACK);
  const [workspaceView, setWorkspaceView] = useState<WorkspaceView>("MONITOR");
  const [activeTab, setActiveTab] = useState<AppTab>("ALL");
  const [lawFilter, setLawFilter] = useState<"ALL" | "ARG" | "NY" | "BOPREAL">(
    "ALL"
  );
  const [usdPriceBasis, setUsdPriceBasis] = useState<UsdPriceBasis>("ccl");
  const [usdYieldConvention, setUsdYieldConvention] =
    useState<UsdYieldConvention>("tea");
  const [carryFxBasis, setCarryFxBasis] = useState<StrategyFxBasis>("mep");
  const [carryIncludeAllArs, setCarryIncludeAllArs] = useState(false);
  const [carryCustomTargetFx12m, setCarryCustomTargetFx12m] = useState<
    number | null
  >(null);

  const effectiveRem = useMemo(
    () => applyLiveMacroAnchor(remDefaults, macroData, valuationDateISO),
    [remDefaults, macroData, valuationDateISO]
  );

  const overridesByTicker = useMemo(
    () => parseOverridesByTicker(rawOverrides),
    [rawOverrides]
  );
  const favorites = useMemo(
    () => new Set(parseFavorites(rawFavorites)),
    [rawFavorites]
  );
  const executionCosts = useMemo(
    () => parseExecutionCosts(rawExecutionCosts),
    [rawExecutionCosts]
  );
  const portfolioPositions = useMemo(
    () => parsePortfolio(rawPortfolio),
    [rawPortfolio]
  );
  const primaryConfig = useMemo(
    () => parsePrimaryConfig(rawPrimaryConfig),
    [rawPrimaryConfig]
  );
  const syntheticsOverrides = useMemo(
    () => parseSyntheticsOverrides(rawSyntheticsOverrides),
    [rawSyntheticsOverrides]
  );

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
  const [selectedTicker, setSelectedTicker] = useState<string | null>(null);

  const storedScenarioPrefs = useMemo(
    () => readStoredScenarioPrefs(rawGlobal, DEFAULT_APP_DISCOUNT_MODE),
    [rawGlobal]
  );

  const appliedRofex = useMemo(
    () =>
      applyRofexOverrides(
        rofexData.futures,
        rofexData.spotA3500.value,
        syntheticsOverrides
      ),
    [rofexData, syntheticsOverrides]
  );

  const marketImpliedCurves = useMemo(
    () =>
      deriveMarketImpliedMacroCurves({
        catalog,
        quotes,
        rem: effectiveRem,
        rofexFutures: appliedRofex.futures,
        spotA3500: appliedRofex.spotA3500 || effectiveRem.fxA3500Current,
        valuationDateISO,
        priceMode,
        devalSource: storedScenarioPrefs.marketDevalSource,
      }),
    [
      catalog,
      quotes,
      effectiveRem,
      appliedRofex,
      valuationDateISO,
      priceMode,
      storedScenarioPrefs.marketDevalSource,
    ]
  );

  const marketBaseRem = useMemo<RemDefaults>(
    () =>
      marketImpliedCurves.meta.hasLiveMarketData
        ? {
            ...effectiveRem,
            referenceLabel: "Curva de Mercado (en vivo)",
            monthly: marketImpliedCurves.monthly,
            longTerm: marketImpliedCurves.longTerm,
          }
        : effectiveRem,
    [effectiveRem, marketImpliedCurves]
  );

  const activeBaseRem = useMemo<RemDefaults>(
    () =>
      storedScenarioPrefs.discountCurveMode === "market_curve"
        ? marketBaseRem
        : effectiveRem,
    [storedScenarioPrefs.discountCurveMode, marketBaseRem, effectiveRem]
  );

  const globalScenario = useMemo(
    () =>
      parseGlobalScenario(rawGlobal, activeBaseRem, DEFAULT_APP_DISCOUNT_MODE),
    [rawGlobal, activeBaseRem]
  );

  // Los motores de valuación corren sobre versiones diferidas de los inputs que
  // el usuario edita (escenario, overrides, ASK/MID): el input y los botones se
  // actualizan al instante y React recalcula el pipeline en un render de baja
  // prioridad, descartando valores intermedios mientras se sigue tipeando.
  const deferredGlobalScenario = useDeferredValue(globalScenario);
  const deferredOverridesByTicker = useDeferredValue(overridesByTicker);
  const deferredPriceMode = useDeferredValue(priceMode);

  const settlementDateISO = useMemo(
    () => getSettlementDateTPlus1(valuationDateISO),
    [valuationDateISO]
  );

  const loadPricesFromApi = useCallback(async () => {
    try {
      const res = await fetch("/api/prices", { cache: "no-store" });
      if (!res.ok) {
        throw new Error(`Error HTTP ${res.status} al consultar /api/prices`);
      }
      const data = (await res.json()) as PricesApiResponse;
      setQuotes(data.quotes ?? {});
      setFeedSource(data.source ?? "data912");
      setUpdatedAt(data.updatedAt ?? new Date().toISOString());
      setFeedError(null);
    } catch (err) {
      setFeedError(
        err instanceof Error ? err.message : "No se pudieron actualizar precios"
      );
    } finally {
      setIsLoadingQuotes(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const runFetch = async () => {
      try {
        const res = await fetch("/api/prices", { cache: "no-store" });
        if (!res.ok) {
          throw new Error(`Error HTTP ${res.status} al consultar /api/prices`);
        }
        const data = (await res.json()) as PricesApiResponse;
        if (cancelled) return;
        setQuotes(data.quotes ?? {});
        setFeedSource(data.source ?? "data912");
        setUpdatedAt(data.updatedAt ?? new Date().toISOString());
        setFeedError(null);
      } catch (err) {
        if (cancelled) return;
        setFeedError(
          err instanceof Error
            ? err.message
            : "No se pudieron actualizar precios"
        );
      } finally {
        if (!cancelled) {
          setIsLoadingQuotes(false);
        }
      }
    };

    void runFetch();
    const id = window.setInterval(() => {
      void runFetch();
    }, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, []);

  // Ancla macro en vivo (CER, TAMAR TNA y TC A3500 desde BCRA v4.0, caché 12h)
  useEffect(() => {
    let cancelled = false;
    const runFetchMacro = async () => {
      try {
        const res = await fetch("/api/macro");
        if (!res.ok) return;
        const data = (await res.json()) as MacroApiResponse;
        if (!cancelled && data?.cer?.value && data?.tamarTNA?.value) {
          setMacroData(data);
        }
      } catch {
        // Mantiene fallback de rem_defaults.json
      }
    };
    void runFetchMacro();
    return () => {
      cancelled = true;
    };
  }, []);

  // Series históricas (KV/local + anclas calibradas 1A) y ecosistema extra (ONs, caución, EMBI, ROFEX)
  useEffect(() => {
    let cancelled = false;
    const runFetchExtra = async () => {
      const [histRes, extraRes, rofexRes] = await Promise.allSettled([
        fetch("/api/history?range=1A").then((r) =>
          r.ok ? (r.json() as Promise<HistoryApiResponse>) : null
        ),
        fetch("/api/market-extra").then((r) =>
          r.ok ? (r.json() as Promise<MarketExtraApiResponse>) : null
        ),
        fetch("/api/rofex").then((r) =>
          r.ok ? (r.json() as Promise<RofexApiResponse>) : null
        ),
      ]);
      if (cancelled) return;
      if (histRes.status === "fulfilled" && histRes.value?.seriesByTicker) {
        setHistoryData(histRes.value);
      }
      if (extraRes.status === "fulfilled" && extraRes.value?.caucion) {
        setMarketExtra(extraRes.value);
      }
      if (
        rofexRes.status === "fulfilled" &&
        rofexRes.value?.futures?.length
      ) {
        setRofexData(rofexRes.value);
      }
    };
    void runFetchExtra();
    return () => {
      cancelled = true;
    };
  }, []);

  // Carga única de escenario compartido por URL (?sc=...) sin setState dentro de useEffect
  useEffect(() => {
    try {
      const url = new URL(window.location.href);
      const encoded = url.searchParams.get("sc");
      if (!encoded) return;
      const decoded = decodeScenarioFromUrlParam(
        encoded,
        remDefaults,
        DEFAULT_APP_DISCOUNT_MODE
      );
      if (decoded.ok) {
        saveGlobalScenario(
          decoded.globalScenario,
          remDefaults,
          DEFAULT_APP_DISCOUNT_MODE
        );
        saveOverridesByTicker(decoded.overridesByTicker);
      }
      url.searchParams.delete("sc");
      window.history.replaceState({}, "", url.toString());
    } catch {
      // Ignorar URL inválida
    }
  }, [remDefaults]);

  const handleManualRefresh = useCallback(() => {
    setIsLoadingQuotes(true);
    void loadPricesFromApi();
  }, [loadPricesFromApi]);

  const handleUpdateGlobal = useCallback(
    (next: ScenarioAssumptions) => {
      const mode = next.discountCurveMode ?? DEFAULT_APP_DISCOUNT_MODE;
      const targetBase = mode === "market_curve" ? marketBaseRem : effectiveRem;
      saveGlobalScenario(next, targetBase, DEFAULT_APP_DISCOUNT_MODE);
    },
    [marketBaseRem, effectiveRem]
  );

  const handleImportScenario = useCallback(
    (nextGlobal: ScenarioAssumptions, nextOverrides: OverridesByTicker) => {
      const mode = nextGlobal.discountCurveMode ?? DEFAULT_APP_DISCOUNT_MODE;
      const targetBase = mode === "market_curve" ? marketBaseRem : effectiveRem;
      saveGlobalScenario(nextGlobal, targetBase, DEFAULT_APP_DISCOUNT_MODE);
      saveOverridesByTicker(nextOverrides);
    },
    [marketBaseRem, effectiveRem]
  );

  const handleRestoreBase = useCallback(() => {
    const mode = globalScenario.discountCurveMode ?? DEFAULT_APP_DISCOUNT_MODE;
    if (mode === "market_curve") {
      clearGlobalScenario();
    } else {
      saveGlobalScenario(
        {
          ...createGlobalFromRem(effectiveRem),
          discountCurveMode: mode,
        },
        effectiveRem,
        DEFAULT_APP_DISCOUNT_MODE
      );
    }
  }, [globalScenario.discountCurveMode, effectiveRem]);

  const handleSwitchDiscountMode = useCallback(
    (mode: DiscountCurveMode) => {
      const currentMode =
        globalScenario.discountCurveMode ?? DEFAULT_APP_DISCOUNT_MODE;
      if (mode === "market_curve") {
        const next: ScenarioAssumptions = {
          ...createGlobalFromRem(marketBaseRem),
          discountRateUSD: globalScenario.discountRateUSD,
          discountCurveMode: "market_curve",
          marketDevalSource: globalScenario.marketDevalSource,
          targetRealRatePct: globalScenario.targetRealRatePct,
          longTermTamarSpreadBps: globalScenario.longTermTamarSpreadBps,
          mepBrechaTarget12mPct: globalScenario.mepBrechaTarget12mPct,
        };
        saveGlobalScenario(next, marketBaseRem, DEFAULT_APP_DISCOUNT_MODE);
      } else {
        const next: ScenarioAssumptions =
          currentMode === "market_curve"
            ? {
                ...createGlobalFromRem(effectiveRem),
                discountRateUSD: globalScenario.discountRateUSD,
                discountCurveMode: mode,
                targetRealRatePct: globalScenario.targetRealRatePct,
                longTermTamarSpreadBps: globalScenario.longTermTamarSpreadBps,
                mepBrechaTarget12mPct: globalScenario.mepBrechaTarget12mPct,
              }
            : {
                ...globalScenario,
                discountCurveMode: mode,
              };
        saveGlobalScenario(next, effectiveRem, DEFAULT_APP_DISCOUNT_MODE);
      }
    },
    [globalScenario, marketBaseRem, effectiveRem]
  );

  const handleSwitchMarketDevalSource = useCallback(
    (source: MarketDevalSource) => {
      const nextCurves = deriveMarketImpliedMacroCurves({
        catalog,
        quotes,
        rem: effectiveRem,
        rofexFutures: appliedRofex.futures,
        spotA3500: appliedRofex.spotA3500 || effectiveRem.fxA3500Current,
        valuationDateISO,
        priceMode,
        devalSource: source,
      });
      const nextMarketBase: RemDefaults = nextCurves.meta.hasLiveMarketData
        ? {
            ...effectiveRem,
            referenceLabel: "Curva de Mercado (en vivo)",
            monthly: nextCurves.monthly,
            longTerm: nextCurves.longTerm,
          }
        : effectiveRem;
      const nextMap = new Map(nextMarketBase.monthly.map((m) => [m.month, m]));
      const next: ScenarioAssumptions = {
        ...globalScenario,
        discountCurveMode: "market_curve",
        marketDevalSource: source,
        monthly: globalScenario.monthly.map((pt) => {
          const updated = nextMap.get(pt.month);
          return updated
            ? { ...pt, devalMonthlyPct: updated.devalMonthlyPct }
            : pt;
        }),
        longTerm: {
          ...globalScenario.longTerm,
          devalMonthlyPct: nextMarketBase.longTerm.devalMonthlyPct,
        },
      };
      saveGlobalScenario(next, nextMarketBase, DEFAULT_APP_DISCOUNT_MODE);
    },
    [
      catalog,
      quotes,
      effectiveRem,
      appliedRofex,
      valuationDateISO,
      priceMode,
      globalScenario,
    ]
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

  const handleChangePriceMode = useCallback((mode: PriceMode) => {
    savePriceMode(mode);
  }, []);

  const handleToggleFavorite = useCallback((ticker: string) => {
    toggleFavorite(ticker);
  }, []);

  const handleChangeExecutionCosts = useCallback((next: ExecutionCostConfig) => {
    saveExecutionCosts(next);
  }, []);

  const handleUpsertPosition = useCallback((pos: PortfolioPosition) => {
    upsertPortfolioPosition(pos);
  }, []);

  const handleRemovePosition = useCallback((id: string) => {
    removePortfolioPosition(id);
  }, []);

  const handleChangePrimaryConfig = useCallback((next: PrimaryConnectorConfig) => {
    savePrimaryConfig(next);
  }, []);

  const handleUpdateSyntheticsOverrides = useCallback(
    (next: SyntheticsRofexOverrides) => {
      saveSyntheticsOverrides(next);
    },
    []
  );

  const handleResetSyntheticsOverrides = useCallback(() => {
    clearSyntheticsOverrides();
  }, []);

  // Estructura temporal de tasas de descuento (flat / market_curve / fisher_real)
  const discountTermStructure = useMemo(
    () =>
      buildDiscountTermStructure({
        catalog,
        quotes,
        rem: effectiveRem,
        scenario: deferredGlobalScenario,
        valuationDateISO,
        usdPriceBasis,
        priceMode: deferredPriceMode,
      }),
    [
      catalog,
      quotes,
      effectiveRem,
      deferredGlobalScenario,
      valuationDateISO,
      usdPriceBasis,
      deferredPriceMode,
    ]
  );

  // Recálculo DCF Nominal 100% en cliente (0 ms)
  const valuations = useMemo(
    () =>
      valuateCatalog({
        catalog,
        rem: effectiveRem,
        globalScenario: deferredGlobalScenario,
        overridesByTicker: deferredOverridesByTicker,
        quotes,
        priceMode: deferredPriceMode,
        valuationDateISO,
        usdPriceBasis,
        discountCurve: discountTermStructure,
      }),
    [
      catalog,
      effectiveRem,
      deferredGlobalScenario,
      deferredOverridesByTicker,
      quotes,
      deferredPriceMode,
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
        deferredGlobalScenario,
        valuationDateISO,
        quotes
      ),
    [valuations, effectiveRem, deferredGlobalScenario, valuationDateISO, quotes]
  );

  const strategiesAnalytics = useMemo(
    () =>
      computeStrategiesAnalytics({
        valuations,
        catalog,
        quotes,
        rem: effectiveRem,
        globalScenario: deferredGlobalScenario,
        liveFx,
        valuationDateISO,
        fxBasis: carryFxBasis,
        includeAllArs: carryIncludeAllArs,
        customTargetFx12m: carryCustomTargetFx12m,
        usdPriceBasis,
        priceMode: deferredPriceMode,
      }),
    [
      valuations,
      catalog,
      quotes,
      effectiveRem,
      deferredGlobalScenario,
      liveFx,
      valuationDateISO,
      carryFxBasis,
      carryIncludeAllArs,
      carryCustomTargetFx12m,
      usdPriceBasis,
      deferredPriceMode,
    ]
  );

  const maturitiesAnalytics = useMemo(
    () =>
      computeMaturitiesAnalytics({
        catalog,
        valuations,
        outstandingVnoUsdM: outstandingUsdData.vnoUsdM,
        valuationDateISO,
        lawFilter,
      }),
    [catalog, valuations, valuationDateISO, lawFilter]
  );

  const volumeAnalytics = useMemo(
    () =>
      computeVolumeAnalytics({
        catalog,
        quotes,
        liveFx,
      }),
    [catalog, quotes, liveFx]
  );

  const ustSpreads = useMemo(
    () =>
      computeSovereignUstSpreads(
        valuations,
        marketExtra?.ustCurve ?? [],
        usdYieldConvention
      ),
    [valuations, marketExtra, usdYieldConvention]
  );
  const zSpreads = useMemo(
    () => computeZSpreads(valuations, marketExtra?.ustCurve ?? []),
    [valuations, marketExtra]
  );

  const corporateRows = useMemo(
    () =>
      computeCorporateBondsRows({
        catalog: CORPORATE_BONDS_CATALOG,
        corpQuotes: marketExtra?.corpQuotes ?? {},
        ustCurve: marketExtra?.ustCurve ?? [],
        sovereignNyCurve: analytics.sovereignNyCurve,
        usdPriceBasis,
        usdYieldConvention,
        valuationDateISO,
      }),
    [
      marketExtra,
      analytics.sovereignNyCurve,
      usdPriceBasis,
      usdYieldConvention,
      valuationDateISO,
    ]
  );

  const effectiveEmbiBps = useMemo(() => {
    if (marketExtra?.embiBps != null) return marketExtra.embiBps;
    const nySpreads = Object.entries(ustSpreads)
      .filter(([tk]) => tk.startsWith("GD"))
      .map(([, s]) => s.spreadOverUstBps)
      .filter((x) => Number.isFinite(x) && x > 0);
    if (nySpreads.length === 0) return null;
    nySpreads.sort((a, b) => a - b);
    return nySpreads[Math.floor(nySpreads.length / 2)];
  }, [marketExtra, ustSpreads]);

  const selectedValuation = useMemo(
    () =>
      selectedTicker
        ? (valuations.find((v) => v.bond.ticker === selectedTicker) ?? null)
        : null,
    [valuations, selectedTicker]
  );

  const headerCerValue = macroData?.cer.value ?? effectiveRem.cerCurrent;
  const headerCerDate =
    macroData?.cer.date ?? effectiveRem.cerAsOfDate ?? effectiveRem.asOfDate;
  const headerTamarValue =
    macroData?.tamarTNA.value ?? effectiveRem.monthly[0]?.tamarTNA ?? 0;
  const headerTamarDate =
    macroData?.tamarTNA.date ?? effectiveRem.tamarAsOfDate ?? effectiveRem.asOfDate;
  const headerFxValue =
    macroData?.fxA3500?.value ?? effectiveRem.fxA3500Current;
  const headerFxDate =
    macroData?.fxA3500?.date ?? effectiveRem.fxA3500AsOfDate ?? effectiveRem.asOfDate;
  const isCerStale = headerCerDate < valuationDateISO;
  const isTamarStale = headerTamarDate < valuationDateISO;
  const isFxStale = headerFxDate < valuationDateISO;

  return (
    <div className="min-h-screen flex flex-col">
      {/* Header operacional limpio */}
      <header className="sticky top-0 z-30 border-b border-slate-200/90 bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex w-full max-w-7xl flex-wrap items-center justify-between gap-2.5 px-4 py-3 sm:px-6">
          <div className="flex items-baseline gap-3">
            <h1 className="text-lg font-bold tracking-[0.12em] text-slate-900">
              TURBONOS
            </h1>
            <span className="hidden text-xs font-medium text-slate-500 sm:inline">
              Mesa de Renta Fija · {catalog.length} bonos + {PROVINCIALES_CATALOG.length} prov.
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Selector Precio de Referencia: Ask (Long) / Mid / Bid (Short) */}
            <div
              className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs"
              role="group"
              aria-label="Precio de mercado de referencia"
            >
              <button
                id="btn-price-ask"
                type="button"
                title="Ordenar por mejor Long contra punta vendedora (Ask)"
                onClick={() => handleChangePriceMode("ask")}
                className={`rounded-md px-2 py-1 font-mono text-[11px] font-semibold transition-colors cursor-pointer ${
                  priceMode === "ask"
                    ? "bg-emerald-600 text-white shadow-xs"
                    : "text-slate-500 hover:text-slate-800"
                }`}
              >
                ASK
              </button>
              <button
                id="btn-price-mid"
                type="button"
                title="Valuar contra precio medio (Mid)"
                onClick={() => handleChangePriceMode("mid")}
                className={`rounded-md px-2 py-1 font-mono text-[11px] font-semibold transition-colors cursor-pointer ${
                  priceMode === "mid"
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-500 hover:text-slate-800"
                }`}
              >
                MID
              </button>
              <button
                id="btn-price-bid"
                type="button"
                title="Ordenar por mejor Short contra punta compradora (Bid)"
                onClick={() => handleChangePriceMode("bid")}
                className={`rounded-md px-2 py-1 font-mono text-[11px] font-semibold transition-colors cursor-pointer ${
                  priceMode === "bid"
                    ? "bg-rose-600 text-white shadow-xs"
                    : "text-slate-500 hover:text-slate-800"
                }`}
              >
                BID
              </button>
            </div>

            {/* Liquidación T+1 */}
            <div className="hidden items-center gap-1.5 rounded-lg border border-slate-200/80 bg-slate-50/70 px-2 py-1 text-xs text-slate-600 md:flex">
              <Calendar className="h-3.5 w-3.5 text-slate-400" />
              <span className="text-slate-400">T+1</span>
              <span className="font-mono font-semibold tabular-nums text-slate-800">
                {formatDateAR(settlementDateISO)}
              </span>
            </div>

            {/* Estado del feed de mercado + botón actualizar */}
            <div className="flex items-center gap-1.5 rounded-lg border border-slate-200/80 bg-white px-2 py-1 text-xs">
              <span
                className={`h-2 w-2 rounded-full ${
                  feedError
                    ? "bg-rose-500"
                    : isLoadingQuotes
                      ? "bg-amber-400"
                      : "bg-emerald-500"
                }`}
              />
              <span className="font-mono text-[11px] uppercase text-slate-600">
                {feedSource}
              </span>
              <span className="font-mono text-[11px] tabular-nums text-slate-400">
                {updatedAt ? formatTimeAR(updatedAt) : "cargando…"}
              </span>
              <button
                id="btn-refresh-prices"
                type="button"
                onClick={handleManualRefresh}
                disabled={isLoadingQuotes}
                title="Actualizar cotizaciones ahora"
                aria-label="Actualizar cotizaciones ahora"
                className="ml-0.5 rounded p-0.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-800 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${isLoadingQuotes ? "animate-spin" : ""}`}
                />
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Main Workspace */}
      <main className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-4 px-4 py-5 sm:px-6">
        {feedError && (
          <div
            role="alert"
            className="flex items-center justify-between rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-800"
          >
            <span>
              No se pudo actualizar el feed de precios ({feedError}). Mostrando última valuación disponible.
            </span>
            <button
              type="button"
              onClick={handleManualRefresh}
              className="font-semibold underline hover:text-rose-950 cursor-pointer"
            >
              Reintentar
            </button>
          </div>
        )}

        {/* Barra de pulso de mercado (6 KPIs + Mapa táctico diario colapsable) */}
        <MarketPulseBar
          fx={liveFx}
          cerValue={headerCerValue}
          cerDate={headerCerDate}
          isCerStale={isCerStale}
          tamarValue={headerTamarValue}
          tamarDate={headerTamarDate}
          isTamarStale={isTamarStale}
          fxA3500Value={headerFxValue}
          fxA3500Date={headerFxDate}
          isFxStale={isFxStale}
          medianLegislationSpreadBps={
            analytics.sovereignStats.medianLegislationSpreadBps
          }
          caucion={marketExtra?.caucion}
          embiBps={effectiveEmbiBps}
          embiSource={marketExtra?.embiSource}
          valuations={valuations}
          usdYieldConvention={usdYieldConvention}
          onOpenDetail={(ticker) => setSelectedTicker(ticker)}
        />

        {/* Navegación principal: Monitoreo | Estrategias | Vencimientos | Operado | Cartera */}
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div
              className="inline-flex flex-wrap items-center rounded-xl border border-slate-200/90 bg-white p-1 shadow-[0_1px_2px_rgba(15,23,42,0.03)]"
              role="tablist"
              aria-label="Sección principal"
            >
              <button
                id="workspace-tab-monitor"
                type="button"
                role="tab"
                aria-selected={workspaceView === "MONITOR"}
                onClick={() => setWorkspaceView("MONITOR")}
                className={`rounded-lg px-3.5 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
                  workspaceView === "MONITOR"
                    ? "bg-slate-900 text-white shadow-xs"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                Monitoreo
              </button>
              <button
                id="workspace-tab-strategies"
                type="button"
                role="tab"
                aria-selected={workspaceView === "STRATEGIES"}
                onClick={() => setWorkspaceView("STRATEGIES")}
                className={`rounded-lg px-3.5 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
                  workspaceView === "STRATEGIES"
                    ? "bg-slate-900 text-white shadow-xs"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                Estrategias
              </button>
              <button
                id="workspace-tab-maturities"
                type="button"
                role="tab"
                aria-selected={workspaceView === "MATURITIES"}
                onClick={() => setWorkspaceView("MATURITIES")}
                className={`rounded-lg px-3.5 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
                  workspaceView === "MATURITIES"
                    ? "bg-slate-900 text-white shadow-xs"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                Vencimientos
              </button>
              <button
                id="workspace-tab-volume"
                type="button"
                role="tab"
                aria-selected={workspaceView === "VOLUME"}
                onClick={() => setWorkspaceView("VOLUME")}
                className={`rounded-lg px-3.5 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
                  workspaceView === "VOLUME"
                    ? "bg-slate-900 text-white shadow-xs"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                Operado
              </button>
              <button
                id="workspace-tab-portfolio"
                type="button"
                role="tab"
                aria-selected={workspaceView === "PORTFOLIO"}
                onClick={() => setWorkspaceView("PORTFOLIO")}
                className={`rounded-lg px-3.5 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
                  workspaceView === "PORTFOLIO"
                    ? "bg-slate-900 text-white shadow-xs"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                Cartera
                {portfolioPositions.length > 0 && (
                  <span className="ml-1.5 rounded bg-white/20 px-1 font-mono text-[10px]">
                    {portfolioPositions.length}
                  </span>
                )}
              </button>
            </div>

            {(workspaceView === "MONITOR" || workspaceView === "STRATEGIES") &&
              globalScenario.discountCurveMode &&
              globalScenario.discountCurveMode !== "flat" && (
                <span className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-[11px] text-slate-600 shadow-[0_1px_2px_rgba(15,23,42,0.02)]">
                  {discountTermStructure.summary.summaryLabel}
                </span>
              )}
          </div>

          {workspaceView === "MONITOR" && (
            <nav
              aria-label="Vistas de monitoreo por familia"
              className="flex gap-1 overflow-x-auto rounded-xl border border-slate-200/90 bg-white p-1.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]"
            >
              {NAV_TABS.map((tab) => {
                const isActive = activeTab === tab.key;
                return (
                  <button
                    key={tab.key}
                    id={`nav-tab-${tab.key.toLowerCase()}`}
                    type="button"
                    aria-current={isActive ? "page" : undefined}
                    onClick={() => setActiveTab(tab.key)}
                    className={`shrink-0 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                      isActive
                        ? "bg-[#0F4C81] text-white shadow-xs"
                        : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </nav>
          )}
        </div>

        {/* Panel superior colapsable — Capa 2 (Escenario Global, Curvas, Presets y Share) */}
        {(workspaceView === "MONITOR" || workspaceView === "STRATEGIES") && (
          <GlobalScenarioPanel
            rem={activeBaseRem}
            rawRem={effectiveRem}
            globalScenario={globalScenario}
            defaultDiscountMode={DEFAULT_APP_DISCOUNT_MODE}
            marketImpliedMeta={marketImpliedCurves.meta}
            liveFx={liveFx}
            overridesByTicker={overridesByTicker}
            discountCurveSummary={discountTermStructure.summary}
            catalogCount={catalog.length}
            onUpdateGlobal={handleUpdateGlobal}
            onSwitchDiscountMode={handleSwitchDiscountMode}
            onSwitchMarketDevalSource={handleSwitchMarketDevalSource}
            onRestoreRem={handleRestoreBase}
            onImportScenario={handleImportScenario}
          />
        )}

        {workspaceView === "PORTFOLIO" ? (
          <PortfolioView
            positions={portfolioPositions}
            catalog={catalog}
            valuations={valuations}
            quotes={quotes}
            liveFx={liveFx}
            valuationDateISO={valuationDateISO}
            primaryConfig={primaryConfig}
            onUpsertPosition={handleUpsertPosition}
            onRemovePosition={handleRemovePosition}
            onChangePrimaryConfig={handleChangePrimaryConfig}
            onSelectBond={(ticker) => setSelectedTicker(ticker)}
          />
        ) : workspaceView === "MATURITIES" ? (
          <MaturitiesView
            analytics={maturitiesAnalytics}
            lawFilter={lawFilter}
            onChangeLawFilter={setLawFilter}
            auctions={TREASURY_AUCTIONS}
            valuations={valuations}
            onSelectBond={(ticker) => setSelectedTicker(ticker)}
          />
        ) : workspaceView === "VOLUME" ? (
          <VolumeView
            analytics={volumeAnalytics}
            familyAvgVolume20d={historyData?.familyAvgVolume20dArsM}
            familyAvgVolumeSource={historyData?.familyAvgVolumeSource}
            statsByTicker={historyData?.statsByTicker}
            onSelectBond={(ticker) => setSelectedTicker(ticker)}
          />
        ) : workspaceView === "STRATEGIES" ? (
          <StrategiesView
            analytics={strategiesAnalytics}
            valuations={valuations}
            catalog={catalog}
            quotes={quotes}
            rofexData={rofexData}
            syntheticsOverrides={syntheticsOverrides}
            onUpdateSyntheticsOverrides={handleUpdateSyntheticsOverrides}
            onResetSyntheticsOverrides={handleResetSyntheticsOverrides}
            executionCosts={executionCosts}
            onChangeExecutionCosts={handleChangeExecutionCosts}
            liveFx={liveFx}
            fxBasis={carryFxBasis}
            includeAllArs={carryIncludeAllArs}
            customTargetFx12m={carryCustomTargetFx12m}
            onChangeFxBasis={setCarryFxBasis}
            onChangeIncludeAllArs={setCarryIncludeAllArs}
            onChangeCustomTargetFx12m={setCarryCustomTargetFx12m}
            marketExtra={marketExtra}
            valuationDateISO={valuationDateISO}
            corporateRows={corporateRows}
            onSelectBond={(ticker) => setSelectedTicker(ticker)}
          />
        ) : activeTab === "ALL" ? (
          <>
            {/* Tabla principal DCF con favoritos, MD, TIR nativa, Edge en pb y costos BYMA */}
            <ValuationTable
              valuations={valuations}
              selectedTicker={selectedTicker}
              priceMode={deferredPriceMode}
              isLoadingQuotes={isLoadingQuotes}
              onSelectBond={(ticker) => setSelectedTicker(ticker)}
              favorites={favorites}
              onToggleFavorite={handleToggleFavorite}
              usdYieldConvention={usdYieldConvention}
              executionCosts={executionCosts}
              onChangeExecutionCosts={handleChangeExecutionCosts}
            />

            {/* Gráfico comparativo Top Longs vs Top Shorts (Recharts) */}
            <section
              aria-label="Top oportunidades Long y Short por edge porcentual"
              className="rounded-xl border border-slate-200/90 bg-white px-4 py-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)] sm:px-5"
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <BarChart3 className="h-4 w-4 text-[#0F4C81]" />
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-700">
                    Top Oportunidades Long (vs Ask) &amp; Short (vs Bid)
                  </h2>
                </div>
                <div className="flex items-center gap-3 text-[11px] text-slate-500">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-xs bg-emerald-600" />
                    Long (VP &gt; Ask)
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-xs bg-rose-600" />
                    Short (Bid &gt; VP)
                  </span>
                  <span className="hidden text-slate-400 sm:inline">
                    · Clic en una barra para abrir el Drawer
                  </span>
                </div>
              </div>
              <UpsideComparisonChart
                valuations={valuations}
                onSelectBond={(ticker) => setSelectedTicker(ticker)}
              />
            </section>
          </>
        ) : (
          <FamilyMonitorView
            family={activeTab}
            valuations={valuations}
            analytics={analytics}
            quotes={quotes}
            provinciales={PROVINCIALES_CATALOG}
            usdPriceBasis={usdPriceBasis}
            usdYieldConvention={usdYieldConvention}
            onChangeUsdPriceBasis={setUsdPriceBasis}
            onChangeUsdYieldConvention={setUsdYieldConvention}
            favorites={favorites}
            onToggleFavorite={handleToggleFavorite}
            tamarSpotTNA={headerTamarValue}
            caucion1dTna={marketExtra?.caucion.d1Tna}
            ustSpreads={ustSpreads}
            zSpreads={zSpreads}
            corporateRows={corporateRows}
            historyData={historyData}
            auctions={TREASURY_AUCTIONS}
            canjePct={liveFx.canjePct}
            onSelectBond={(ticker) => setSelectedTicker(ticker)}
          />
        )}
      </main>

      {/* Panel lateral (Drawer) — Calculadora + Sensibilidad + Reinversión + Capa 3 */}
      <BondDetailDrawer
        valuation={selectedValuation}
        catalog={catalog}
        rem={effectiveRem}
        globalScenario={globalScenario}
        tickerOverride={
          selectedValuation
            ? overridesByTicker[selectedValuation.bond.ticker]
            : undefined
        }
        quotes={quotes}
        liveFx={liveFx}
        executionCosts={executionCosts}
        spreadVsCurveBps={
          selectedValuation
            ? (analytics.metricsByTicker[selectedValuation.bond.ticker]
                ?.spreadVsCurveBps ?? null)
            : null
        }
        bondHistoryStats={
          selectedValuation
            ? (historyData?.statsByTicker[selectedValuation.bond.ticker] ?? null)
            : null
        }
        bondHistorySeries={
          selectedValuation
            ? historyData?.seriesByTicker[selectedValuation.bond.ticker]
            : undefined
        }
        historyBackend={historyData?.backend ?? "reference_seed"}
        historySnapshotDays={historyData?.snapshotDays ?? 0}
        usdPriceBasis={usdPriceBasis}
        usdYieldConvention={usdYieldConvention}
        onChangeUsdYieldConvention={setUsdYieldConvention}
        onSelectBond={(ticker) => setSelectedTicker(ticker)}
        onUpdateOverride={handleUpdateOverride}
        onClearOverride={handleClearOverride}
        onClose={() => setSelectedTicker(null)}
      />
    </div>
  );
}
