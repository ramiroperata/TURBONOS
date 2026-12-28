"use client";

import {
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  Activity,
  BarChart3,
  CalendarDays,
  CandlestickChart,
  ChartSpline,
  ChevronLeft,
  ChevronRight,
  Compass,
  FlaskConical,
  Landmark,
  LayoutPanelLeft,
  PanelTop,
  RefreshCw,
  Search,
  Settings2,
  Wallet,
} from "lucide-react";
import type {
  CurveCalibrationReport,
  BondCatalogItem,
  CorporateBondsFile,
  DiscountCurveMode,
  ExecutionCostConfig,
  FamilyKey,
  HistoricalPoint,
  HistoryApiResponse,
  MarketHistoryPoint,
  MacroApiResponse,
  MarketDevalSource,
  MarketExtraApiResponse,
  MarketQuote,
  OverridesByTicker,
  PriceFeedMeta,
  PricesApiResponse,
  PrimaryConnectorConfig,
  ProvincialBondItem,
  RemDefaults,
  RofexApiResponse,
  ScenarioAssumptions,
  StrategyFxBasis,
  SyntheticsRofexOverrides,
  TickerOverride,
  UncatalogedTickerInfo,
  UsdPriceBasis,
  ArsYieldMetric,
  UsdYieldConvention,
} from "@/types/turbonos";
import type { EquityList } from "@/types/equity";
import { getMacroSeriesDef, type MacroSeriesId } from "@/data/macro/catalog";
import { readCaucion } from "@/engine/macro/caucionQuote";
import { assessFreshness } from "@/engine/macro/freshness";
import type { MacroPoint } from "@/types/macro";
import { futuresSpotOf, mergeRofexResponse, ROFEX_POLL_INTERVAL_MS } from "@/lib/matbaRofex";
import { createDetailSelection } from "@/lib/detailSelection";
import { onDemand } from "@/lib/onDemand";
import { usePolledJson } from "@/lib/usePolledJson";
import { useScenarioPipeline } from "@/lib/useScenarioPipeline";
import { getLatestSessionISO, getMarketSessionAR, type MarketSessionAR } from "@/lib/calendarAR";
import provincialesCatalogData from "@/data/provinciales_catalog.json";
import corporateBondsCatalogData from "@/data/corporate_bonds_catalog.json";
import { provincialBondsWithSchedule } from "@/lib/provincialBonds";
import { MATURED_PORTFOLIO_CATALOG } from "@/lib/maturedBonds";
import { CORPORATE_SUBTYPE, corporateBondsWithSchedule, isCorporateMatured, listRetiredCorporates } from "@/lib/corporateBonds";
import outstandingUsdData from "@/data/outstanding_usd.json";
import rofexDefaultsData from "@/data/rofex_defaults.json";
import {
  applyLiveMacroAnchor,
  assessRemStaleness,
  createGlobalFromRem,
  getSettlementDateTPlus1,
  getTodayBuenosAiresISO,
  valuateCatalog,
} from "@/engine/dcfEngine";
import { withAppValuationToday } from "@/engine/historyEngine";
import {
  bondCclReferences,
  computeCrossCurveAnalytics,
  computeLiveFxSnapshot,
} from "@/engine/analyticsEngine";
import {
  buildDiscountTermStructure,
  deriveMarketImpliedMacroCurves,
} from "@/engine/curveEngine";
import { computeStrategiesAnalytics } from "@/engine/strategyEngine";
import { withCorporatePrices } from "@/engine/corporatePrice";
import { computeCorporatePurchase } from "@/engine/corporatePurchase";
import { computeVolumeAnalytics } from "@/engine/volumeEngine";
import {
  computeCorporateBondsRows,
  computeSovereignUstSpreads,
} from "@/engine/ecosystemEngine";
import { STATIC_UST_CURVE } from "@/lib/ustCurve";
import { decodeScenarioFromUrlParam } from "@/lib/scenarioShare";
import {
  DEFAULT_APP_DISCOUNT_MODE,
  type ExecutionPricingMode,
  type ScreenerSide,
  type UiLayout,
  type UiPrefs,
  clearGlobalScenario,
  clearSyntheticsOverrides,
  parseExecutionCosts,
  parseFavorites,
  parseOverridesByTicker,
  parsePrimaryConfig,
  parseSyntheticsOverrides,
  parseUiPrefs,
  readExecutionPricingMode,
  readRawExecutionCosts,
  readRawFavorites,
  readRawGlobalScenario,
  readRawOverridesByTicker,
  readRawPrimaryConfig,
  readRawSyntheticsOverrides,
  readRawUiPrefs,
  readScreenerSide,
  saveExecutionCosts,
  saveExecutionPricingMode,
  saveGlobalScenario,
  saveOverridesByTicker,
  savePrimaryConfig,
  saveScreenerSide,
  saveSyntheticsOverrides,
  saveUiPrefs,
  subscribeStorage,
  toggleFavorite,
} from "@/lib/storage";
import { formatTimeAR } from "@/lib/format";
import { CopyCatalogTemplateButton } from "./CopyCatalogTemplateButton";
import { GlobalScenarioPanel } from "./GlobalScenarioPanel";
import { ValuationTable } from "./ValuationTable";
import { DetailDrawers } from "./DetailDrawers";
import { UpsideComparisonChart } from "./Charts";
import { DailyHeatmapPanel, MarketPulseBar } from "./MarketPulseBar";
import { FamilyMonitorView, type SovereignSubTab } from "./FamilyMonitorView";
import type { StrategyTab } from "./StrategiesView";
import type { BondMarket, MacroPlace } from "./macro/MacroView";
import { countOpenHoldings } from "@/lib/portfolio/assembleBook";
import { parseSplits, readRawSplits } from "@/lib/portfolio/splitsStorage";
import { usePortfolio } from "./portfolio/PortfolioProvider";
import type { MacroPortfolio } from "./macro/BondImpactTopic";
import { DESK_SECTION, topicOf, type MacroTopicId } from "./macro/sections";
import { SHOCK_PARAM } from "./macro/shockLocation";
import { clearCalendarParams } from "./calendar/calendarUrl";
import {
  EQUITY_SECTIONS,
  clearEquityParams,
  leaveSymbol,
  pushSymbol,
  readEquityPlace,
  redirectInsiders,
  writeEquityPlace,
  type EquityPlace,
  type EquitySection,
} from "./equity/equityLocation";
import type { CompanyBonds } from "./equity/company/companyParts";
import { clearDeskParams, isDeskUrl, leaveDesk, pushDesk } from "./macro/deskLocation";
import { leaveTopic, pushTopic, topicFromUrl } from "./macro/topicLocation";
import { MacroSkeleton } from "./macro/MacroSkeleton";
import type { PrimaryAuctionContext } from "@/engine/primaryAuctionEngine";
import { AlertsDrawer } from "./AlertsDrawer";
import { SettlementChip } from "./SettlementChip";
import type { AlertMarketMetrics } from "@/engine/alertsEngine";
import { ChartHeroPanels } from "./ChartHeroPanels";
import { lazyView } from "./lazyView";
import { withCableFallbackQuotes } from "@/engine/marketSignalsEngine";
import { computeZSpreads, estimateCountryRisk, projectCountryRisk } from "@/engine/curveAnalyticsEngine";
import {
  getCurveFamilyMeta,
  matchesCurveFamily,
  type CurveFamilyKey,
} from "@/engine/curveSimulator";

/** Se bajan aparte: la portada no carga código que no usa. */
const MacroView = lazyView(() => import("./macro/MacroView").then((m) => m.MacroView), { loading: <MacroSkeleton /> });
const CalendarView = lazyView(() => import("./calendar/CalendarView").then((m) => m.CalendarView));
const EquityView = lazyView(() => import("./equity/EquityView").then((m) => m.EquityView));
const StrategiesView = lazyView(() => import("./StrategiesView").then((m) => m.StrategiesView));
const FuturesView = lazyView(() => import("./futures/FuturesView").then((m) => m.FuturesView));
const VolumeView = lazyView(() => import("./VolumeView").then((m) => m.VolumeView));
const PortfolioView = lazyView(() => import("./PortfolioView").then((m) => m.PortfolioView));
const ResearchView = lazyView(() => import("./research/ResearchView").then((m) => m.ResearchView));
const CommandPalette = lazyView(() => import("./CommandPalette").then((m) => m.CommandPalette), {
  isNeeded: (props) => props.isOpen,
});
const SettingsModal = lazyView(() => import("./SettingsModal").then((m) => m.SettingsModal), {
  isNeeded: (props) => props.isOpen,
});

const VIEW_CODE: Partial<Record<WorkspaceView, { preload: () => void }>> = {
  MACRO: MacroView,
  CALENDAR: CalendarView,
  EQUITY: EquityView,
  FUTURES: FuturesView,
  STRATEGIES: StrategiesView,
  VOLUME: VolumeView,
  PORTFOLIO: PortfolioView,
  RESEARCH: ResearchView,
};

interface TurbonosAppProps {
  remDefaults: RemDefaults;
  catalog: BondCatalogItem[];
  initialValuationDateISO: string;
}

/** Deja el alto del encabezado en una variable de CSS, para lo que se fija justo debajo. */
function trackHeaderHeight(header: HTMLElement | null) {
  if (!header) return;
  const observer = new ResizeObserver(() =>
    document.documentElement.style.setProperty("--app-header-height", `${header.offsetHeight}px`)
  );
  observer.observe(header);
  return () => observer.disconnect();
}

type WorkspaceView =
  | "MONITOR"
  | "EQUITY"
  | "MACRO"
  | "CALENDAR"
  | "FUTURES"
  | "STRATEGIES"
  | "VOLUME"
  | "PORTFOLIO"
  | "RESEARCH";
/** El nombre en la dirección cuando no es el de la vista. */
const VIEW_IN_URL: Partial<Record<WorkspaceView, string>> = { RESEARCH: "investigacion", FUTURES: "futuros" };
type AppTab = "ALL" | FamilyKey;

const ROFEX_FALLBACK: RofexApiResponse = {
  source: "rofex_defaults",
  updatedAt: new Date(0).toISOString(),
  spotA3500: rofexDefaultsData.spotA3500,
  futuresDate: rofexDefaultsData._metadata.asOfDate,
  futures: rofexDefaultsData.futures,
};

const PROVINCIALES_CATALOG = provincialesCatalogData as ProvincialBondItem[];
const CORPORATE_BONDS_FILE = corporateBondsCatalogData as CorporateBondsFile;
const CORPORATE_BONDS_CATALOG = CORPORATE_BONDS_FILE.bonds;
/** Provinciales con los flujos del documento de emisión: los únicos con TIR y los que se cargan en Cartera como bonos. */
const PROVINCIAL_PORTFOLIO_CATALOG = provincialBondsWithSchedule(PROVINCIALES_CATALOG);
/** ONs con cronograma verificado: las únicas que se pueden cargar en Cartera. */
const CORPORATE_PORTFOLIO_CATALOG = corporateBondsWithSchedule(CORPORATE_BONDS_CATALOG);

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
const MACRO_POLL_INTERVAL_MS = 5 * 60_000;
const EXTRA_POLL_INTERVAL_MS = 60_000;
const HISTORY_POLL_INTERVAL_MS = 30 * 60_000;
const getServerNull = () => null;
const getServerScreenerSide = (): ScreenerSide => "buy";
const getServerExecutionPricingMode = (): ExecutionPricingMode => "executable";
const subscribeNoop = () => () => {};
const NO_MARKET_HISTORY: readonly MarketHistoryPoint[] = [];
const NO_BOND_HISTORY: Readonly<Record<string, readonly HistoricalPoint[]>> = {};
const getServerMarketSession = (): MarketSessionAR => "CLOSED";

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
  const rawUiPrefs = useSyncExternalStore(
    subscribeStorage,
    readRawUiPrefs,
    getServerNull
  );
  const screenerSide = useSyncExternalStore(
    subscribeStorage,
    readScreenerSide,
    getServerScreenerSide
  );
  const executionPricingMode = useSyncExternalStore(
    subscribeStorage,
    readExecutionPricingMode,
    getServerExecutionPricingMode
  );
  const todayISO = useSyncExternalStore(
    subscribeNoop,
    () => getTodayBuenosAiresISO(),
    () => initialValuationDateISO
  );
  // Las tasas van con la rueda de los precios: el cierre de ayer liquida en su T+1, no en el de hoy.
  const valuationDateISO = useSyncExternalStore(
    subscribeNoop,
    () => getLatestSessionISO(new Date()),
    () => initialValuationDateISO
  );
  // Rueda abierta / cerrada: se reevalúa en cada render (los precios se refrescan por polling).
  const marketSession = useSyncExternalStore(
    subscribeNoop,
    () => getMarketSessionAR(new Date()),
    getServerMarketSession
  );

  const uiPrefs = useMemo(() => parseUiPrefs(rawUiPrefs), [rawUiPrefs]);

  const [macroData, setMacroData] = useState<MacroApiResponse | null>(null);
  const [historyData, setHistoryData] = useState<HistoryApiResponse | null>(null);
  const [marketExtra, setMarketExtra] = useState<MarketExtraApiResponse | null>(null);
  const [rofexData, setRofexData] = useState<RofexApiResponse>(ROFEX_FALLBACK);
  const [hasRofexFailed, setHasRofexFailed] = useState(false);
  const [workspaceView, setWorkspaceView] = useState<WorkspaceView>("MONITOR");
  const [activeTab, setActiveTab] = useState<AppTab>("ALL");
  const [layoutBCurve, setLayoutBCurve] = useState<CurveFamilyKey>("SOBERANOS");
  const [sovSubTab, setSovSubTab] = useState<SovereignSubTab>("curve");
  const [strategySubTab, setStrategySubTab] = useState<StrategyTab>("signals");
  const [isCmdkOpen, setIsCmdkOpen] = useState(false);
  const [equityPlace, setEquityPlace] = useState<EquityPlace>({ section: "panel", symbol: null });
  const [macroPlace, setMacroPlace] = useState<MacroPlace | null>(null);
  /** Pantalla de mesa: al cerrar un tema se vuelve a ella y no al monitoreo general. */
  const [isMacroDesk, setIsMacroDesk] = useState(false);
  const [isAlertsOpen, setIsAlertsOpen] = useState(false);
  const [alertPrefill, setAlertPrefill] = useState<{ ticker: string | null; nonce: number }>({
    ticker: null,
    nonce: 0,
  });
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isRailCollapsed, setIsRailCollapsed] = useState(false);
  const [usdPriceBasis, setUsdPriceBasis] = useState<UsdPriceBasis>("ccl");
  // Las ONs abren en MEP: es donde más operan, y el canje infla la TIR en cable de las cortas.
  const [corporatePriceBasis, setCorporatePriceBasis] = useState<UsdPriceBasis>("mep");
  const [usdYieldConvention, setUsdYieldConvention] =
    useState<UsdYieldConvention>("tea");
  const [arsYieldMetric, setArsYieldMetric] = useState<ArsYieldMetric>("tna");
  const [carryFxBasis, setCarryFxBasis] = useState<StrategyFxBasis>("mep");
  const [carryIncludeAllArs, setCarryIncludeAllArs] = useState(false);
  const [carryCustomTargetFx12m, setCarryCustomTargetFx12m] = useState<
    number | null
  >(null);

  const handleChangeUiPrefs = useCallback((next: UiPrefs) => {
    saveUiPrefs(next);
  }, []);

  const handleChangeLayout = useCallback(
    (layout: UiLayout) => {
      saveUiPrefs({ ...uiPrefs, layout });
    },
    [uiPrefs]
  );

  const navigateTo = useCallback(
    (view: WorkspaceView, family?: AppTab, strat?: StrategyTab, equitySection?: EquitySection) => {
      const nextEquity: EquityPlace = { section: equitySection ?? equityPlace.section, symbol: null };
      setWorkspaceView(view);
      setEquityPlace(nextEquity);
      setMacroPlace(null);
      setIsMacroDesk(false);
      if (family) setActiveTab(family);
      if (strat) setStrategySubTab(strat);
      try {
        const url = new URL(window.location.href);
        url.searchParams.set("view", VIEW_IN_URL[view] ?? view.toLowerCase());
        url.searchParams.delete("tema");
        url.searchParams.delete(SHOCK_PARAM);
        clearDeskParams(url.searchParams);
        clearCalendarParams(url.searchParams);
        clearEquityParams(url.searchParams);
        if (view === "EQUITY") writeEquityPlace(url.searchParams, nextEquity);
        if (view === "MONITOR") {
          const nextFamily = family ?? activeTab;
          if (nextFamily === "ALL") url.searchParams.delete("family");
          else url.searchParams.set("family", nextFamily.toLowerCase());
          url.searchParams.delete("strat");
        } else if (view === "STRATEGIES") {
          url.searchParams.delete("family");
          const nextStrat = strat ?? strategySubTab;
          url.searchParams.set("strat", nextStrat);
        } else {
          url.searchParams.delete("family");
          url.searchParams.delete("strat");
        }
        window.history.replaceState({}, "", url.toString());
      } catch {
        // Ignorar errores de history API
      }
    },
    [activeTab, strategySubTab, equityPlace.section]
  );

  const openEquity = useCallback((place: EquityPlace) => {
    pushSymbol(place);
    setEquityPlace(place);
  }, []);
  const closeEquitySymbol = useCallback(() => {
    if (leaveSymbol(equityPlace.section) === "url") setEquityPlace({ section: equityPlace.section, symbol: null });
  }, [equityPlace.section]);

  /** Abre la ficha de un papel desde cualquier vista. Si es la que ya está abierta, la deja como está. */
  const openPaper = useCallback(
    (place: EquityPlace) => {
      if (workspaceView === "EQUITY" && place.symbol !== null && place.symbol === equityPlace.symbol) return;
      navigateTo("EQUITY", undefined, undefined, place.section);
      if (place.symbol) openEquity(place);
    },
    [workspaceView, equityPlace.symbol, navigateTo, openEquity]
  );
  const openPaperOfIssuer = useCallback(
    ({ list, symbol }: { list: EquityList; symbol: string }) => openPaper({ section: list === "cedears" ? "cedears" : "panel", symbol }),
    [openPaper]
  );

  const openMacroTopic = useCallback((topic: MacroTopicId, cardId: string | null = null) => {
    pushTopic(topic);
    setMacroPlace({ topic, cardId, nonce: Date.now() });
  }, []);
  const closeMacroTopic = useCallback(() => {
    if (leaveTopic() === "url") setMacroPlace(null);
  }, []);
  const openMacroDesk = useCallback(() => {
    pushDesk();
    setIsMacroDesk(true);
    window.scrollTo(0, 0);
  }, []);
  const closeMacroDesk = useCallback(() => {
    if (leaveDesk() === "url") setIsMacroDesk(false);
  }, []);

  // Sincronizar layout activo en <html> (el tema es fijo: Obsidiana)
  useEffect(() => {
    document.documentElement.dataset.layout = uiPrefs.layout;
  }, [uiPrefs.layout]);

  // Atajo global Cmd+K / Ctrl+K para Command Palette
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setIsCmdkOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Ya está la vista del enlace: se destapa lo que BootScreen tapó.
  const [isUrlRead, setIsUrlRead] = useState(false);
  useLayoutEffect(() => {
    if (isUrlRead) delete document.documentElement.dataset.booting;
  }, [isUrlRead]);

  // Con la portada ya dibujada se baja lo que se abre de un toque: el buscador, los ajustes y las vistas livianas.
  useEffect(() => {
    const preload = () => [CommandPalette, SettingsModal, StrategiesView, VolumeView, PortfolioView].forEach((v) => v.preload());
    if (typeof window.requestIdleCallback !== "function") {
      const timer = window.setTimeout(preload, 2000);
      return () => window.clearTimeout(timer);
    }
    const id = window.requestIdleCallback(preload);
    return () => window.cancelIdleCallback(id);
  }, []);

  // Restaurar vista desde URL (?view=&family=&strat=) en cliente sin mismatch de hidratación
  useEffect(() => {
    const applyFromUrl = () => {
      try {
        const params = new URLSearchParams(window.location.search);
        // La vista Vencimientos pasó a Macro: sus enlaces abren la deuda del Tesoro.
        if (params.get("view")?.toLowerCase() === "maturities") {
          params.set("view", "macro");
          params.set("tema", "tesoro");
          window.history.replaceState({}, "", `?${params}`);
        }
        if (redirectInsiders(params)) window.history.replaceState({}, "", `?${params}`);
        const named = params.get("view")?.toUpperCase();
        const v = Object.entries(VIEW_IN_URL).find(([, name]) => name.toUpperCase() === named)?.[0] ?? named;
        const fam = params.get("family")?.toUpperCase();
        const strat = params.get("strat")?.toLowerCase();
        const validViews: WorkspaceView[] = [
          "MONITOR",
          "EQUITY",
          "MACRO",
          "CALENDAR",
          "FUTURES",
          "STRATEGIES",
          "VOLUME",
          "PORTFOLIO",
          "RESEARCH",
        ];
        if (v && validViews.includes(v as WorkspaceView)) {
          setWorkspaceView(v as WorkspaceView);
        }
        if (v === "EQUITY") setEquityPlace(readEquityPlace(params));
        const place = v === "MACRO" ? topicFromUrl(params) : null;
        setMacroPlace(place && { topic: place.topic, cardId: place.card, nonce: Date.now() });
        setIsMacroDesk(v === "MACRO" && isDeskUrl(params));
        if (fam && NAV_TABS.some((t) => t.key === fam)) {
          setActiveTab(fam as AppTab);
        }
        const validStrats: StrategyTab[] = [
          "signals",
          "relative_value",
          "synthetics",
          "bei",
          "deval",
          "carry",
          "canje",
          "switch",
          "plazos",
          "caucion",
          "neta",
          "curva",
        ];
        if (strat && validStrats.includes(strat as StrategyTab)) {
          setStrategySubTab(strat as StrategyTab);
        }
      } catch {
        // Ignorar query inválida
      }
    };
    const timer = window.setTimeout(() => {
      applyFromUrl();
      setIsUrlRead(true);
    }, 0);
    window.addEventListener("popstate", applyFromUrl);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("popstate", applyFromUrl);
    };
  }, []);

  const effectiveRem = useMemo(
    () => applyLiveMacroAnchor(remDefaults, macroData, valuationDateISO),
    [remDefaults, macroData, valuationDateISO]
  );
  const remStaleness = useMemo(
    () => assessRemStaleness(remDefaults, todayISO),
    [remDefaults, todayISO]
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
  const { events: portfolioEvents, whole: wholePortfolio } = usePortfolio();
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
  const [feedMeta, setFeedMeta] = useState<PriceFeedMeta | null>(null);
  const [staleCount, setStaleCount] = useState<number>(0);
  const [uncatalogedTickers, setUncatalogedTickers] = useState<UncatalogedTickerInfo[]>([]);
  const [showUncataloged, setShowUncataloged] = useState<boolean>(false);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [isLoadingQuotes, setIsLoadingQuotes] = useState<boolean>(true);
  const [feedError, setFeedError] = useState<string | null>(null);
  // Qué ficha está abierta vive fuera de este estado: abrirla o cerrarla no vuelve a dibujar la app.
  const [detail] = useState(createDetailSelection);

  const {
    quoteQualityByTicker,
    futuresCurve,
    marketImpliedCurves,
    marketBaseRem,
    activeBaseRem,
    globalScenario,
    isMarketScenario,
  } = useScenarioPipeline({
    catalog,
    quotes,
    effectiveRem,
    rawGlobal,
    rofexData,
    syntheticsOverrides,
    valuationDateISO,
    marketSession,
  });

  // Los motores de valuación corren sobre versiones diferidas de los inputs que
  // el usuario edita (escenario, overrides, lado del screener): el input y los
  // botones se actualizan al instante y React recalcula el pipeline en baja prioridad.
  const deferredGlobalScenario = useDeferredValue(globalScenario);
  const deferredOverridesByTicker = useDeferredValue(overridesByTicker);
  const deferredScreenerSide = useDeferredValue(screenerSide);

  const settlementDateISO = useMemo(
    () => getSettlementDateTPlus1(valuationDateISO),
    [valuationDateISO]
  );

  const applyPrices = useCallback((data: PricesApiResponse) => {
    setQuotes(data.quotes ?? {});
    setFeedSource(data.source ?? "data912");
    setFeedMeta(data.meta ?? null);
    setStaleCount(data.staleCount ?? 0);
    setUncatalogedTickers(data.uncatalogedTickers ?? []);
    setUpdatedAt(data.updatedAt ?? new Date().toISOString());
    setFeedError(null);
  }, []);

  // Precios: polling ordenado (sin superposición; una respuesta vieja no pisa una nueva).
  const { refresh: refreshPrices } = usePolledJson<PricesApiResponse>("/api/prices", {
    intervalMs: POLL_INTERVAL_MS,
    init: { cache: "no-store" },
    onData: applyPrices,
    onError: (err) =>
      setFeedError(
        err instanceof Error ? err.message : "No se pudieron actualizar precios"
      ),
    onSettled: () => setIsLoadingQuotes(false),
  });

  // Ancla macro en vivo (CER, TAMAR TNA y TC A3500 desde BCRA). Se refresca cada 5 min
  // para que una pestaña abierta tome el A3500 del día poco después de que se publica.
  usePolledJson<MacroApiResponse>("/api/macro", {
    intervalMs: MACRO_POLL_INTERVAL_MS,
    onData: (data) => {
      if (data?.cer?.value && data?.tamarTNA?.value) setMacroData(data);
    },
  });

  // Series históricas (KV/local + anclas calibradas 1A). Se vuelven a pedir porque una pantalla de mesa queda
  // abierta: sin eso no toma la caución que se guarda antes del cierre ni la foto de las 18:15.
  usePolledJson<HistoryApiResponse>("/api/history?range=1A", {
    intervalMs: HISTORY_POLL_INTERVAL_MS,
    onData: (data) => {
      // Si esta vez la base no respondió, queda la historia que ya estaba.
      if (data?.seriesByTicker) setHistoryData((prev) => (prev && data.snapshotDays === 0 ? prev : data));
    },
  });

  // Ecosistema (ONs, caución, EMBI): cotiza intradía.
  usePolledJson<MarketExtraApiResponse>("/api/market-extra", {
    intervalMs: EXTRA_POLL_INTERVAL_MS,
    onData: (data) => {
      if (data?.caucion) setMarketExtra(data);
    },
  });
  // Futuros ROFEX: cierre diario, no intradía.
  usePolledJson<RofexApiResponse>("/api/rofex", {
    intervalMs: ROFEX_POLL_INTERVAL_MS,
    onData: (data) => setRofexData((prev) => mergeRofexResponse(prev, data)),
    onError: () => setHasRofexFailed(true),
  });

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
    void refreshPrices();
  }, [refreshPrices]);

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
          longEndSpreadBps: globalScenario.longEndSpreadBps,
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
                longEndSpreadBps: globalScenario.longEndSpreadBps,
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
        futures: futuresCurve,
        valuationDateISO,
        priceMode: "mid",
        devalSource: source,
        quoteQuality: quoteQualityByTicker,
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
      futuresCurve,
      valuationDateISO,
      quoteQualityByTicker,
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

  const handleChangeScreenerSide = useCallback((side: ScreenerSide) => {
    saveScreenerSide(side);
  }, []);

  const handleChangeExecutionPricingMode = useCallback(
    (mode: ExecutionPricingMode) => {
      saveExecutionPricingMode(mode);
    },
    []
  );

  const handleToggleFavorite = useCallback((ticker: string) => {
    toggleFavorite(ticker);
  }, []);

  const handleChangeExecutionCosts = useCallback((next: ExecutionCostConfig) => {
    saveExecutionCosts(next);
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

  // Estructura temporal de tasas de descuento (calibrada siempre sobre Mid)
  const discountTermStructure = useMemo(
    () =>
      buildDiscountTermStructure({
        catalog,
        quotes,
        rem: effectiveRem,
        scenario: deferredGlobalScenario,
        valuationDateISO,
        usdPriceBasis,
        priceMode: "mid",
        quoteQuality: quoteQualityByTicker,
      }),
    [
      catalog,
      quotes,
      effectiveRem,
      deferredGlobalScenario,
      valuationDateISO,
      usdPriceBasis,
      quoteQualityByTicker,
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
            scenario: deferredGlobalScenario,
            valuationDateISO,
            usdPriceBasis,
            priceMode: "mid",
            overrideMode: "market_curve",
            quoteQuality: quoteQualityByTicker,
          }),
    [discountTermStructure, catalog, quotes, effectiveRem, deferredGlobalScenario, valuationDateISO, usdPriceBasis, quoteQualityByTicker]
  );

  const caucionQuote = useMemo(
    () => readCaucion(marketExtra?.caucion ?? null, historyData?.marketSeries ?? NO_MARKET_HISTORY),
    [marketExtra, historyData]
  );

  const publishedRisk = useMemo<MacroPoint | null>(
    () => (marketExtra?.embiDate && marketExtra.embiBps !== null ? [marketExtra.embiDate, marketExtra.embiBps] : null),
    [marketExtra]
  );

  // La curva de Lecaps de la vista Macro: sólo hasta el último bono, sin el empalme con TAMAR.
  const fixedCurve = useMemo(() => {
    const untilDays = marketTermStructure.summary.maxLecapDays;
    if (untilDays <= 0) return null;
    return {
      discountAt: (days: number, dateISO: string) => marketTermStructure.getArsDiscountFactor(days, dateISO).discountFactor,
      untilDays,
    };
  }, [marketTermStructure]);

  const curveCalibration = useMemo(
    () => ({
      ars: discountTermStructure.summary.arsCalibration,
      usd: discountTermStructure.summary.usdCalibration,
    }),
    [discountTermStructure]
  );

  const degradedCurves = useMemo(() => {
    const out: Array<{ label: string; detail: string }> = [];
    const describe = (r: CurveCalibrationReport) =>
      `${r.usedTickers.length} nodos (${r.usedTickers.join(", ") || "ninguno"})${
        r.excludedTickers.length > 0
          ? ` · excluidos: ${r.excludedTickers.map((x) => `${x.ticker} (${x.reason})`).join("; ")}`
          : ""
      }`;
    if (curveCalibration.ars?.calibrationQuality === "DEGRADED")
      out.push({ label: "Curva en pesos", detail: describe(curveCalibration.ars) });
    if (curveCalibration.usd?.calibrationQuality === "DEGRADED")
      out.push({ label: "Curva USD", detail: describe(curveCalibration.usd) });
    return out;
  }, [curveCalibration]);

  // Recálculo DCF Nominal 100% en cliente (base Mid; puntas Ask/Bid calculadas en paralelo)
  const valuations = useMemo(
    () =>
      valuateCatalog({
        catalog,
        rem: effectiveRem,
        globalScenario: deferredGlobalScenario,
        overridesByTicker: deferredOverridesByTicker,
        quotes,
        priceMode: "mid",
        valuationDateISO,
        usdPriceBasis,
        discountCurve: discountTermStructure,
        quoteQualityByTicker,
        marketSession,
      }),
    [
      catalog,
      effectiveRem,
      deferredGlobalScenario,
      deferredOverridesByTicker,
      quotes,
      valuationDateISO,
      usdPriceBasis,
      discountTermStructure,
      quoteQualityByTicker,
      marketSession,
    ]
  );

  // Contexto del comparador de licitación primaria (mismos insumos que las valuaciones).
  const primaryAuctionContext = useMemo<PrimaryAuctionContext>(
    () => ({
      catalog,
      rem: effectiveRem,
      globalScenario: deferredGlobalScenario,
      overridesByTicker: deferredOverridesByTicker,
      quotes,
      quoteQualityByTicker,
      discountCurve: discountTermStructure,
      valuationDateISO,
      executionCosts,
      caucion: marketExtra?.caucion ?? null,
    }),
    [
      catalog,
      effectiveRem,
      deferredGlobalScenario,
      deferredOverridesByTicker,
      quotes,
      quoteQualityByTicker,
      discountTermStructure,
      valuationDateISO,
      executionCosts,
      marketExtra,
    ]
  );

  const layoutBFilteredValuations = useMemo(
    () =>
      activeTab === "ALL"
        ? valuations.filter((v) => matchesCurveFamily(v, layoutBCurve))
        : valuations,
    [activeTab, valuations, layoutBCurve]
  );

  const liveFx = useMemo(
    () => computeLiveFxSnapshot(quotes, effectiveRem.fxA3500Current),
    [quotes, effectiveRem.fxA3500Current]
  );
  const bondCcl = useMemo(() => bondCclReferences(quotes, effectiveRem.fxA3500Current), [quotes, effectiveRem.fxA3500Current]);

  const analytics = useMemo(
    () =>
      computeCrossCurveAnalytics(
        valuations,
        effectiveRem,
        deferredGlobalScenario,
        valuationDateISO,
        quotes,
        { usd: usdYieldConvention, ars: arsYieldMetric },
        marketTermStructure
      ),
    [
      marketTermStructure,
      valuations,
      effectiveRem,
      deferredGlobalScenario,
      valuationDateISO,
      quotes,
      usdYieldConvention,
      arsYieldMetric,
    ]
  );

  const getStrategiesAnalytics = useMemo(
    () =>
      onDemand(() => computeStrategiesAnalytics({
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
        priceMode: "mid",
        quoteQuality: quoteQualityByTicker,
        compareWithRem: isMarketScenario,
      })),
    [
      isMarketScenario,
      valuations,
      catalog,
      quotes,
      quoteQualityByTicker,
      effectiveRem,
      deferredGlobalScenario,
      liveFx,
      valuationDateISO,
      carryFxBasis,
      carryIncludeAllArs,
      carryCustomTargetFx12m,
      usdPriceBasis,
    ]
  );

  /** Al acercarse a una vista se adelanta lo que necesita, para que el clic no espere. */
  const prepareView = (view: WorkspaceView) => {
    VIEW_CODE[view]?.preload();
    if (view === "STRATEGIES") getStrategiesAnalytics();
  };

  // El último punto del histórico es la misma valuación que muestra la tabla.
  const liveHistoryData = useMemo(
    () =>
      historyData &&
      withAppValuationToday(
        historyData,
        valuations,
        Object.fromEntries(
          Object.values(analytics.metricsByTicker).map((m) => [m.ticker, m.spreadVsCurveBps])
        ),
        valuationDateISO,
        usdPriceBasis
      ),
    [historyData, valuations, analytics, valuationDateISO, usdPriceBasis]
  );

  const macroBonds = useMemo(() => ({ catalog, valuations, quotes }), [catalog, valuations, quotes]);

  const getVolumeAnalytics = useMemo(
    () => onDemand(() => computeVolumeAnalytics({ catalog, quotes, liveFx })),
    [catalog, quotes, liveFx]
  );

  const ust = marketExtra?.ust ?? STATIC_UST_CURVE;
  const getUstSpreads = useMemo(
    () => onDemand(() => computeSovereignUstSpreads(valuations, ust.points, usdYieldConvention)),
    [valuations, ust, usdYieldConvention]
  );
  const getZSpreads = useMemo(
    () => onDemand(() => computeZSpreads(valuations, ust.points, usdYieldConvention)),
    [valuations, ust, usdYieldConvention]
  );

  // El mismo precio de cada ON para la tabla, el detalle, la calculadora, el buscador y la cartera.
  const corpQuotes = useMemo(() => withCorporatePrices(marketExtra?.corpQuotes ?? {}), [marketExtra]);

  const corporateRowsByBasis = useMemo(() => {
    const rowsIn = (basis: UsdPriceBasis) =>
      computeCorporateBondsRows({
        catalog: CORPORATE_BONDS_CATALOG,
        corpQuotes,
        ustCurve: ust.points,
        sovereignNyCurve: analytics.sovereignNyCurve,
        usdPriceBasis: basis,
        usdYieldConvention,
        valuationDateISO,
        fxMep: liveFx.mep,
      });
    return { mep: rowsIn("mep"), ccl: rowsIn("ccl") };
  }, [liveFx.mep, corpQuotes, ust, analytics.sovereignNyCurve, usdYieldConvention, valuationDateISO]);
  const corporateRows = corporateRowsByBasis[corporatePriceBasis];
  /** Las ONs como las muestra la app, para la ficha de cada acción. */
  const companyBonds = useMemo<CompanyBonds>(
    () => ({
      rows: corporateRows,
      status: marketExtra ? "ready" : "loading",
      basis: corporatePriceBasis,
      convention: usdYieldConvention,
      onOpenIssuer: detail.openIssuer,
    }),
    [corporateRows, marketExtra, corporatePriceBasis, usdYieldConvention, detail]
  );

  const corporatePurchases = useMemo(
    () =>
      Object.fromEntries(
        corporateRows.map(({ item }) => [
          item.ticker,
          computeCorporatePurchase({ item, corpQuotes: marketExtra?.corpQuotes ?? {}, costs: executionCosts, valuationDateISO }),
        ])
      ),
    [corporateRows, marketExtra, executionCosts, valuationDateISO]
  );

  const retiredCorporates = useMemo(
    () => listRetiredCorporates(CORPORATE_BONDS_CATALOG, CORPORATE_BONDS_FILE.retired ?? [], valuationDateISO),
    [valuationDateISO]
  );

  const provincialValuations = useMemo(
    () =>
      valuateCatalog({
        catalog: PROVINCIAL_PORTFOLIO_CATALOG,
        rem: effectiveRem,
        globalScenario: deferredGlobalScenario,
        overridesByTicker: {},
        quotes,
        priceMode: "mid",
        valuationDateISO,
        usdPriceBasis,
        discountCurve: discountTermStructure,
        marketSession,
      }),
    [effectiveRem, deferredGlobalScenario, quotes, valuationDateISO, usdPriceBasis, discountTermStructure, marketSession]
  );
  const detailCatalog = useMemo(() => [...catalog, ...PROVINCIAL_PORTFOLIO_CATALOG], [catalog]);
  const detailValuations = useMemo(() => [...valuations, ...provincialValuations], [valuations, provincialValuations]);

  // Cartera suma las ONs y los provinciales con flujos a los soberanos; el resto de las vistas sigue con su propio catálogo.
  // También los vencidos que salieron del catálogo: sin sus flujos no se sabe cuánto cobró quien los tuvo.
  const portfolioUniverse = useMemo(() => {
    return {
      catalog: [...detailCatalog, ...CORPORATE_PORTFOLIO_CATALOG, ...MATURED_PORTFOLIO_CATALOG],
      quotes: { ...quotes, ...corpQuotes },
      valuations: [
        ...detailValuations,
        ...valuateCatalog({
          catalog: [...CORPORATE_PORTFOLIO_CATALOG, ...MATURED_PORTFOLIO_CATALOG],
          rem: effectiveRem,
          globalScenario: deferredGlobalScenario,
          overridesByTicker: {},
          quotes: corpQuotes,
          priceMode: "mid",
          valuationDateISO,
          usdPriceBasis: corporatePriceBasis,
          discountCurve: discountTermStructure,
          marketSession,
        }),
      ],
    };
  }, [
    detailCatalog,
    corpQuotes,
    quotes,
    detailValuations,
    effectiveRem,
    deferredGlobalScenario,
    valuationDateISO,
    corporatePriceBasis,
    discountTermStructure,
    marketSession,
  ]);

  const bondMarket = useMemo<BondMarket>(
    () => ({ catalog, quotes, quality: quoteQualityByTicker, rem: marketBaseRem, curve: marketTermStructure, usdPriceBasis, updatedAt }),
    [catalog, quotes, quoteQualityByTicker, marketBaseRem, marketTermStructure, usdPriceBasis, updatedAt]
  );
  // El número del menú: los activos abiertos de la cuenta elegida, contados con el libro de Cartera.
  const openPositionsCount = useMemo(
    () => countOpenHoldings(portfolioEvents, parseSplits(readRawSplits()).adjustments, { valuations: portfolioUniverse.valuations, liveFx, valuationDateISO, todayISO }),
    [portfolioEvents, portfolioUniverse.valuations, liveFx, valuationDateISO, todayISO]
  );

  const countryRisk = useMemo(
    () =>
      estimateCountryRisk({
        valuations,
        quotes,
        ustCurve: ust.points,
        outstandingUsdM: outstandingUsdData.vnoUsdM,
        quoteQualityByTicker,
      }),
    [valuations, quotes, ust, quoteQualityByTicker]
  );
  const liveRisk = useMemo(
    () =>
      projectCountryRisk({
        estimate: countryRisk,
        published: publishedRisk,
        sessionISO: valuationDateISO,
        valuations,
        quotes,
        ustCurve: ust.points,
        outstandingUsdM: outstandingUsdData.vnoUsdM,
      }),
    [countryRisk, publishedRisk, valuationDateISO, valuations, quotes, ust]
  );
  /** El publicado manda; sin él, la estimación en vivo. */
  const effectiveEmbiBps = publishedRisk?.[1] ?? countryRisk?.bps ?? null;

  const alertMarketMetrics = useMemo<AlertMarketMetrics>(
    () => ({
      MEP: liveFx.mep,
      CCL: liveFx.ccl,
      CANJE_PCT: liveFx.canjePct,
      BRECHA_PCT: liveFx.brechaMepPct,
      EMBI_BPS: effectiveEmbiBps,
    }),
    [liveFx.mep, liveFx.ccl, liveFx.canjePct, liveFx.brechaMepPct, effectiveEmbiBps]
  );

  const handleCreateAlertForTicker = useCallback((ticker: string) => {
    setAlertPrefill((p) => ({ ticker, nonce: p.nonce + 1 }));
    setIsAlertsOpen(true);
  }, []);

  const alertsBell = (
    <AlertsDrawer
      valuations={valuations}
      marketMetrics={alertMarketMetrics}
      feedMeta={feedMeta}
      isOpen={isAlertsOpen}
      onOpenChange={setIsAlertsOpen}
      prefillTicker={alertPrefill.ticker}
      prefillNonce={alertPrefill.nonce}
    />
  );

  const corporateValuations = useMemo(
    () =>
      portfolioUniverse.valuations.filter(
        (v) => v.bond.subType === CORPORATE_SUBTYPE && !isCorporateMatured(v.bond, valuationDateISO)
      ),
    [portfolioUniverse, valuationDateISO]
  );
  const corporateValuationByTicker = useMemo(
    () => Object.fromEntries(corporateValuations.map((v) => [v.bond.ticker, v])),
    [corporateValuations]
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
  const macroPortfolio = useMemo<MacroPortfolio>(
    () => ({
      ...portfolioUniverse,
      liveFx,
      officialFx: headerFxValue,
      valuationDateISO,
      todayISO,
      rem: effectiveRem,
      bondHistory: historyData?.seriesByTicker ?? NO_BOND_HISTORY,
    }),
    [portfolioUniverse, liveFx, headerFxValue, valuationDateISO, todayISO, effectiveRem, historyData]
  );

  const researchMarket = {
    valuations: portfolioUniverse.valuations,
    quotes: portfolioUniverse.quotes,
    liveFx,
    officialFx: headerFxValue,
    valuationDateISO,
    rem: effectiveRem,
  };
  const isCerStale = headerCerDate < valuationDateISO;
  // El mismo criterio que la vista Macro: la TAMAR de ayer está al día, porque sale con una rueda de atraso.
  const isLate = (id: MacroSeriesId, date: string, value: number) =>
    assessFreshness(getMacroSeriesDef(id)!, [[date, value]], todayISO).state === "demorado";
  const isTamarStale = isLate("tamar", headerTamarDate, headerTamarValue);
  const isFxStale = isLate("dolar-oficial", headerFxDate, headerFxValue);

  const WORKSPACE_ITEMS: Array<{
    key: WorkspaceView;
    label: string;
    short: string;
    icon: typeof Activity;
    badge?: number;
  }> = [
    { key: "MONITOR", label: "Renta fija", short: "RF", icon: Activity },
    { key: "EQUITY", label: "Acciones", short: "Acc", icon: CandlestickChart },
    { key: "MACRO", label: "Macro", short: "Mac", icon: Landmark },
    { key: "CALENDAR", label: "Calendario", short: "Cal", icon: CalendarDays },
    { key: "FUTURES", label: "Futuros", short: "Fut", icon: ChartSpline },
    { key: "STRATEGIES", label: "Estrategias", short: "Est", icon: Compass },
    { key: "VOLUME", label: "Operado", short: "Vol", icon: BarChart3 },
    {
      key: "PORTFOLIO",
      label: "Cartera",
      short: "Car",
      icon: Wallet,
      badge: openPositionsCount > 0 ? openPositionsCount : undefined,
    },
    { key: "RESEARCH", label: "Investigación", short: "Inv", icon: FlaskConical },
  ];

  const STRATEGY_RAIL_ITEMS: Array<{ key: StrategyTab; label: string }> = [
    { key: "signals", label: "Semáforo" },
    { key: "relative_value", label: "Valor relativo (Z)" },
    { key: "synthetics", label: "Sintéticos (DL)" },
    { key: "bei", label: "Inflación (BEI)" },
    { key: "deval", label: "Deval. Implícita" },
    { key: "carry", label: "Carry USD" },
    { key: "canje", label: "Canje C↔D" },
    { key: "switch", label: "Switch" },
    { key: "plazos", label: "CI vs 24h" },
    { key: "caucion", label: "Caución" },
    { key: "neta", label: "TIR Neta" },
    { key: "curva", label: "Roll-Down" },
  ];

  const activeSectionTitle =
    workspaceView === "MONITOR"
      ? (NAV_TABS.find((t) => t.key === activeTab)?.label ?? "Renta fija")
      : workspaceView === "STRATEGIES"
        ? `Estrategias · ${STRATEGY_RAIL_ITEMS.find((s) => s.key === strategySubTab)?.label ?? "Semáforo"}`
        : workspaceView === "MACRO"
          ? "Macro"
          : workspaceView === "CALENDAR"
            ? "Calendario financiero"
            : workspaceView === "FUTURES"
              ? "Futuros de dólar"
            : workspaceView === "VOLUME"
              ? "Volumen Operado"
              : workspaceView === "EQUITY"
                ? `Acciones · ${EQUITY_SECTIONS.find((s) => s.id === equityPlace.section)?.label ?? "Panel"}`
                : workspaceView === "RESEARCH"
                  ? "Investigación"
                  : "Cartera";

  const feedStatusBadge = (
    <div className="relative flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2 py-1 text-xs">
      <span
        className={`h-2 w-2 rounded-full ${
          feedError
            ? "bg-[var(--signal-neg)]"
            : isLoadingQuotes
              ? "bg-[var(--signal-warn)]"
              : "bg-[var(--signal-pos)]"
        }`}
      />
      <span
        className="hidden font-mono text-[0.6875rem] uppercase text-[var(--ink-secondary)] sm:inline"
        title={
          staleCount > 0
            ? `${staleCount} especie(s) del catálogo sin rueda o sin puntas hoy`
            : "Fuentes de precios, en orden de prioridad"
        }
      >
        {feedSource === "data912+bymadata"
          ? "D912+BYMA"
          : feedSource === "bymadata"
            ? "BYMA"
            : feedSource}
      </span>
      {staleCount > 0 && (
        <span
          title={`${staleCount} especie(s) sin operaciones hoy o sin puntas`}
          className="hidden rounded bg-amber-500/15 px-1 py-0.5 font-mono text-[0.625rem] font-semibold text-amber-400 md:inline"
        >
          {staleCount} s/r
        </span>
      )}
      {uncatalogedTickers.length > 0 && (
        <button
          id="btn-uncataloged-tickers"
          type="button"
          onClick={() => setShowUncataloged((prev) => !prev)}
          title="Ver tickers activos en el feed que todavía no están en el catálogo"
          className="cursor-pointer rounded bg-[var(--brand-soft)] px-1.5 py-0.5 font-mono text-[0.625rem] font-semibold text-[var(--brand-accent)] hover:opacity-90"
        >
          +{uncatalogedTickers.length} nuevos
        </button>
      )}
      <span className="hidden font-mono text-[0.6875rem] tabular-nums text-[var(--ink-muted)] sm:inline">
        {updatedAt ? formatTimeAR(updatedAt) : "cargando…"}
      </span>
      <button
        id="btn-refresh-prices"
        type="button"
        onClick={handleManualRefresh}
        disabled={isLoadingQuotes}
        title="Actualizar cotizaciones ahora"
        aria-label="Actualizar cotizaciones ahora"
        className="ml-0.5 rounded p-0.5 text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-50"
      >
        <RefreshCw
          className={`h-3.5 w-3.5 ${isLoadingQuotes ? "motion-safe:animate-spin" : ""}`}
        />
      </button>

      {showUncataloged && uncatalogedTickers.length > 0 && (
        <div
          role="dialog"
          aria-label="Tickers activos sin catalogar"
          className="absolute right-0 top-full z-50 mt-2 w-80 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-3 shadow-[var(--shadow-popover)]"
        >
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--brand-accent)]">
              Activos sin catalogar ({uncatalogedTickers.length})
            </span>
            <button
              type="button"
              onClick={() => setShowUncataloged(false)}
              className="cursor-pointer text-[0.6875rem] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            >
              Cerrar
            </button>
          </div>
          <p className="mb-2 text-[0.66rem] text-[var(--ink-secondary)]">
            Tickers con operaciones reales hoy en el feed que todavía no figuran en `bonds_catalog.json`.
          </p>
          <div className="max-h-56 space-y-1 overflow-y-auto font-mono text-[0.6875rem]">
            {uncatalogedTickers.map((u) => (
              <div
                key={u.ticker}
                className="flex items-center justify-between rounded border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2 py-1"
              >
                <span className="font-bold text-[var(--ink-primary)]">{u.ticker}</span>
                <span className="text-[0.625rem] text-[var(--ink-secondary)]">
                  {u.operationsCount ? `${u.operationsCount} ops` : u.feed}
                </span>
              </div>
            ))}
          </div>
          <CopyCatalogTemplateButton tickers={uncatalogedTickers.map((u) => u.ticker)} />
        </div>
      )}
    </div>
  );

  // La mesa ocupa toda la pantalla: sin menú, encabezado ni cinta. Las alertas y el estado de los precios van en el suyo.
  const isDeskShown = workspaceView === "MACRO" && isMacroDesk && !macroPlace;
  const isRailLayout = uiPrefs.layout === "rail";

  const labProps = {
    valuations,
    analytics,
    onSelectBond: detail.openBond,
  };

  const marketRibbon = (
    <MarketPulseBar
      degradedCurves={degradedCurves}
      feedMeta={feedMeta}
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
      caucionQuote={caucionQuote}
      embiBps={effectiveEmbiBps}
      embiDate={publishedRisk?.[0] ?? null}
      countryRisk={countryRisk}
      liveRisk={liveRisk}
      usdYieldConvention={usdYieldConvention}
    />
  );

  return (
    <div
      className={`turbonos-shell min-h-screen bg-[var(--surface-canvas)] text-[var(--ink-primary)] ${
        isRailLayout ? "flex" : "flex flex-col"
      }`}
    >
      {/* Rail lateral sticky (solo en layout "rail", desktop >= lg) */}
      {isRailLayout && !isDeskShown && (
        <aside
          aria-label="Navegación lateral"
          className={`surface-rail sticky top-0 hidden h-screen shrink-0 flex-col border-r border-[var(--border-hairline)] transition-[width] duration-200 lg:flex ${
            isRailCollapsed ? "w-[4.25rem]" : "w-[14.5rem]"
          }`}
          style={{
            backgroundColor: "var(--surface-rail)",
            color: "var(--ink-rail)",
          }}
        >
          {/* Brand + collapse */}
          <div className="flex h-12 items-center justify-between border-b border-black/10 px-3.5">
            {!isRailCollapsed ? (
              <div className="flex items-baseline gap-2 overflow-hidden">
                <span className="font-display text-lg font-medium tracking-[0.04em] whitespace-nowrap">
                  TURBONOS
                </span>
                <span
                  className="font-mono text-[0.625rem] uppercase tracking-wider opacity-60"
                  style={{ color: "var(--ink-rail-muted)" }}
                >
                  AR
                </span>
              </div>
            ) : (
              <span className="font-display mx-auto text-lg font-semibold">
                T
              </span>
            )}
            <button
              type="button"
              onClick={() => setIsRailCollapsed((c) => !c)}
              aria-label={
                isRailCollapsed ? "Expandir barra lateral" : "Colapsar barra lateral"
              }
              title={isRailCollapsed ? "Expandir rail" : "Colapsar rail"}
              className={`rounded-md p-1 transition-colors hover:bg-black/10 cursor-pointer ${
                isRailCollapsed ? "hidden" : ""
              }`}
              style={{ color: "var(--ink-rail-muted)" }}
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
          </div>

          {/* Search trigger */}
          <div className="px-2.5 pt-3 pb-2">
            <button
              id="btn-open-cmdk"
              type="button"
              onClick={() => setIsCmdkOpen(true)}
              className={`flex w-full items-center gap-2 rounded-lg border border-current/15 px-2.5 py-1.5 text-xs transition-colors hover:bg-black/5 cursor-pointer ${
                isRailCollapsed ? "justify-center px-0" : "justify-between"
              }`}
              style={{ color: "var(--ink-rail-muted)" }}
              title="Buscar bonos, acciones y vistas (⌘K)"
            >
              <span className="flex items-center gap-2">
                <Search className="h-3.5 w-3.5 shrink-0" />
                {!isRailCollapsed && <span>Buscar…</span>}
              </span>
              {!isRailCollapsed && (
                <kbd className="rounded border border-current/20 px-1 py-0.5 font-mono text-[0.625rem]">
                  ⌘K
                </kbd>
              )}
            </button>
          </div>

          {/* Primary Navigation */}
          <nav
            aria-label="Sección principal"
            role="tablist"
            className="flex-1 overflow-y-auto px-2 py-1"
          >
            <div className="flex flex-col gap-0.5">
              {WORKSPACE_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = workspaceView === item.key;
                return (
                  <div key={item.key}>
                    <button
                      id={`workspace-tab-${item.key.toLowerCase()}`}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => navigateTo(item.key)}
                      onPointerEnter={() => prepareView(item.key)}
                      onFocus={() => prepareView(item.key)}
                      title={isRailCollapsed ? item.label : undefined}
                      className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors cursor-pointer ${
                        isRailCollapsed ? "justify-center px-0" : "justify-between"
                      } ${active ? "shadow-xs" : "hover:bg-black/5"}`}
                      style={
                        active
                          ? {
                              backgroundColor: "var(--brand-accent)",
                              color: "var(--brand-ink-on)",
                            }
                          : { color: "var(--ink-rail)" }
                      }
                    >
                      <span className="flex items-center gap-2.5">
                        <Icon className="h-4 w-4 shrink-0" />
                        {!isRailCollapsed && <span>{item.label}</span>}
                      </span>
                      {!isRailCollapsed && item.badge !== undefined && (
                        <span className="rounded-full bg-current/15 px-1.5 py-0.5 font-mono text-[0.625rem] leading-none">
                          {item.badge}
                        </span>
                      )}
                    </button>

                    {/* Contextual sub-list inside rail */}
                    {!isRailCollapsed && active && item.key === "MONITOR" && (
                      <div className="mt-1 mb-2 ml-4 flex flex-col gap-0.5 border-l border-current/15 pl-2.5">
                        {NAV_TABS.map((tab) => {
                          const subActive = activeTab === tab.key;
                          return (
                            <button
                              key={tab.key}
                              type="button"
                              onClick={() => navigateTo("MONITOR", tab.key)}
                              className={`flex items-center rounded-md px-2 py-1 text-left text-[0.6875rem] transition-colors cursor-pointer ${
                                subActive
                                  ? "font-semibold bg-black/10"
                                  : "opacity-75 hover:opacity-100 hover:bg-black/5"
                              }`}
                              style={{ color: "var(--ink-rail)" }}
                            >
                              {tab.label}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {!isRailCollapsed && active && item.key === "EQUITY" && (
                      <div className="mt-1 mb-2 ml-4 flex flex-col gap-0.5 border-l border-current/15 pl-2.5">
                        {EQUITY_SECTIONS.map((sub) => {
                          const subActive = equityPlace.section === sub.id;
                          return (
                            <button
                              key={sub.id}
                              type="button"
                              aria-current={subActive ? "page" : undefined}
                              onClick={() => navigateTo("EQUITY", undefined, undefined, sub.id)}
                              className={`flex items-center rounded-md px-2 py-1 text-left text-[0.6875rem] transition-colors cursor-pointer ${
                                subActive
                                  ? "font-semibold bg-black/10"
                                  : "opacity-75 hover:opacity-100 hover:bg-black/5"
                              }`}
                              style={{ color: "var(--ink-rail)" }}
                            >
                              {sub.label}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {!isRailCollapsed && active && item.key === "STRATEGIES" && (
                      <div className="mt-1 mb-2 ml-4 flex flex-col gap-0.5 border-l border-current/15 pl-2.5">
                        {STRATEGY_RAIL_ITEMS.map((sub) => {
                          const subActive = strategySubTab === sub.key;
                          return (
                            <button
                              key={sub.key}
                              type="button"
                              onClick={() =>
                                navigateTo("STRATEGIES", undefined, sub.key)
                              }
                              className={`flex items-center rounded-md px-2 py-1 text-left text-[0.6875rem] transition-colors cursor-pointer ${
                                subActive
                                  ? "font-semibold bg-black/10"
                                  : "opacity-75 hover:opacity-100 hover:bg-black/5"
                              }`}
                              style={{ color: "var(--ink-rail)" }}
                            >
                              {sub.label}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </nav>

          {/* Footer: expand (if collapsed), layout switch, settings */}
          <div className="flex flex-col gap-2 border-t border-black/10 p-2.5">
            {isRailCollapsed ? (
              <button
                type="button"
                onClick={() => setIsRailCollapsed(false)}
                aria-label="Expandir barra lateral"
                className="mx-auto rounded-md p-1.5 hover:bg-black/10 cursor-pointer"
                style={{ color: "var(--ink-rail-muted)" }}
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            ) : (
              <div className="flex items-center justify-between gap-1 px-1">
                <button
                  type="button"
                  onClick={() => handleChangeLayout("topbar")}
                  title="Cambiar a layout Barra Superior"
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[0.625rem] hover:bg-black/10 cursor-pointer"
                  style={{ color: "var(--ink-rail-muted)" }}
                >
                  <PanelTop className="h-3 w-3" />
                  Top
                </button>
              </div>
            )}

            <button
              id="btn-open-settings"
              type="button"
              onClick={() => setIsSettingsOpen(true)}
              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors hover:bg-black/10 cursor-pointer ${
                isRailCollapsed ? "justify-center px-0" : ""
              }`}
              style={{ color: "var(--ink-rail)" }}
              title="Ajustes: navegación, costos y conector Primary"
            >
              <Settings2 className="h-4 w-4 shrink-0" />
              {!isRailCollapsed && <span>Ajustes</span>}
            </button>
          </div>
        </aside>
      )}

      {/* Content Column (Full width in topbar, right of rail in rail) */}
      <div className="flex min-w-0 flex-1 flex-col">
        {isDeskShown ? null : isRailLayout ? (
          /* Compact Utility Bar (48px, single row on desktop) */
          <header ref={trackHeaderHeight} className="sticky top-0 z-30 border-b border-[var(--border-hairline)] bg-[var(--surface-panel)]/95 backdrop-blur-sm">
            <div className="mx-auto flex h-12 w-full max-w-[90rem] items-center justify-between gap-2 px-3 sm:gap-3 sm:px-6">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="shrink-0 font-display text-sm font-medium tracking-[0.04em] text-[var(--ink-primary)] sm:text-base lg:hidden">
                  TURBONOS
                </span>
                <h1 className="hidden font-display truncate text-base font-medium text-[var(--ink-primary)] sm:block sm:text-[1.0625rem]">
                  {activeSectionTitle}
                </h1>
                <span className="hidden whitespace-nowrap font-mono text-[0.6875rem] text-[var(--ink-muted)] 2xl:inline">
                  · {catalog.length} bonos + {PROVINCIALES_CATALOG.length} prov.
                </span>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => setIsCmdkOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2 py-1 text-xs text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer lg:hidden"
                  aria-label="Abrir buscador"
                >
                  <Search className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">⌘K</span>
                </button>
                <SettlementChip valuationDateISO={valuationDateISO} todayISO={todayISO} className="md:flex" />
                {alertsBell}
                {feedStatusBadge}
              </div>
            </div>

            {/* Mobile/tablet workspace switcher when rail is hidden */}
            <nav
              aria-label="Secciones móviles"
              className="flex gap-1 overflow-x-auto border-t border-[var(--border-hairline)] px-4 py-1.5 lg:hidden no-scrollbar"
            >
              {WORKSPACE_ITEMS.map((item) => {
                const active = workspaceView === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => navigateTo(item.key)}
                    onPointerEnter={() => prepareView(item.key)}
                    onFocus={() => prepareView(item.key)}
                    className={`shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer ${
                      active
                        ? "accent-solid"
                        : "text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)]"
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => setIsSettingsOpen(true)}
                className="shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] cursor-pointer"
              >
                Ajustes
              </button>
            </nav>
          </header>
        ) : (
          /* Single-row Institutional Topbar Header (layout "topbar") */
          <header ref={trackHeaderHeight} className="sticky top-0 z-30 border-b border-[var(--border-hairline)] bg-[var(--surface-panel)]/95 backdrop-blur-sm">
            <div className="mx-auto flex min-h-13 w-full max-w-[90rem] flex-wrap items-center justify-between gap-2 px-4 py-2 lg:flex-nowrap sm:px-6">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex shrink-0 items-baseline gap-2">
                  <h1 className="font-display text-lg font-semibold tracking-[0.06em] text-[var(--ink-primary)]">
                    TURBONOS
                  </h1>
                  <span className="hidden whitespace-nowrap font-mono text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)] 2xl:inline">
                    {catalog.length} bonos
                  </span>
                </div>

                <nav
                  role="tablist"
                  aria-label="Sección principal"
                  className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5"
                >
                  {WORKSPACE_ITEMS.map((item) => {
                    const active = workspaceView === item.key;
                    return (
                      <button
                        key={item.key}
                        id={`workspace-tab-${item.key.toLowerCase()}`}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => navigateTo(item.key)}
                        onPointerEnter={() => prepareView(item.key)}
                        onFocus={() => prepareView(item.key)}
                        className={`whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                          active
                            ? "accent-solid shadow-xs"
                            : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                        }`}
                      >
                        {item.label}
                        {item.badge !== undefined && (
                          <span className="ml-1 rounded bg-current/15 px-1 font-mono text-[0.625rem]">
                            {item.badge}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </nav>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  id="btn-open-cmdk"
                  type="button"
                  onClick={() => setIsCmdkOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2 py-1 text-xs text-[var(--ink-muted)] transition-colors hover:text-[var(--ink-primary)] cursor-pointer"
                  title="Buscar bonos, acciones y vistas (⌘K)"
                >
                  <Search className="h-3.5 w-3.5" />
                  <span className="hidden 2xl:inline">Buscar</span>
                  <kbd className="rounded border border-[var(--border-hairline)] px-1 font-mono text-[0.625rem]">
                    ⌘K
                  </kbd>
                </button>
                <SettlementChip valuationDateISO={valuationDateISO} todayISO={todayISO} className="2xl:flex" />
                {alertsBell}
                {feedStatusBadge}
                <button
                  type="button"
                  onClick={() => handleChangeLayout("rail")}
                  title="Cambiar a layout Rail Lateral"
                  aria-label="Cambiar a layout Rail Lateral"
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2 py-1 text-xs text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  <LayoutPanelLeft className="h-3.5 w-3.5" />
                  <span className="hidden xl:inline">Rail</span>
                </button>
                <button
                  id="btn-open-settings"
                  type="button"
                  onClick={() => setIsSettingsOpen(true)}
                  title="Ajustes: navegación, costos y conector Primary"
                  aria-label="Ajustes"
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-1.5 text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  <Settings2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </header>
        )}

        {/* Single-line Macro Ticker Ribbon (44px) */}
        {!isDeskShown && marketRibbon}

        {/* Main Workspace */}
        <main
          className={`mx-auto flex w-full flex-1 flex-col ${isDeskShown ? "gap-2.5 px-3 py-2.5" : "max-w-[90rem] gap-3.5 px-4 py-4 sm:px-6"}`}
        >
          {feedError && (
            <div
              role="alert"
              className="flex items-center justify-between rounded-lg border border-[var(--signal-neg)]/30 bg-[var(--signal-neg-soft)] px-4 py-2 text-xs text-[var(--signal-neg)]"
            >
              <span>
                No se pudo actualizar el feed de precios ({feedError}). Mostrando última valuación disponible.
              </span>
              <button
                type="button"
                onClick={handleManualRefresh}
                className="font-semibold underline cursor-pointer"
              >
                Reintentar
              </button>
            </div>
          )}

          {/* Strip horizontal de familias en Renta fija (oculto en Todos, donde el selector único de curva reemplaza este strip) */}
          {workspaceView === "MONITOR" && activeTab !== "ALL" && (
            <nav
              aria-label="Vistas de renta fija por familia"
              className={`flex gap-1 overflow-x-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-1 shadow-[var(--shadow-card)] no-scrollbar ${
                isRailLayout ? "lg:hidden" : ""
              }`}
            >
              {NAV_TABS.map((tab) => {
                const isActive = activeTab === tab.key;
                return (
                  <button
                    key={tab.key}
                    id={`nav-tab-${tab.key.toLowerCase()}`}
                    type="button"
                    aria-current={isActive ? "page" : undefined}
                    onClick={() => navigateTo("MONITOR", tab.key)}
                    className={`shrink-0 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                      isActive
                        ? "accent-solid shadow-xs"
                        : "text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </nav>
          )}

          {workspaceView === "MONITOR" && activeTab === "ALL" && (
            <ChartHeroPanels
              {...labProps}
              activeCurve={layoutBCurve}
              onChangeCurve={setLayoutBCurve}
              arsYieldMetric={arsYieldMetric}
              onChangeArsYieldMetric={setArsYieldMetric}
              usdPriceBasis={usdPriceBasis}
              onChangeUsdPriceBasis={setUsdPriceBasis}
              canjePct={liveFx.canjePct}
              showCurveSelector
              extraLinks={
                // Con menú lateral hacen falta igual en el celular, donde el menú está oculto.
                <div
                  className={`flex items-center gap-1 border-l border-[var(--border-hairline)] pl-2 ${isRailLayout ? "lg:hidden" : ""}`}
                >
                  <button
                    type="button"
                    onClick={() => navigateTo("MONITOR", "PROVINCIALES")}
                    className="shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)] cursor-pointer"
                  >
                    Provinciales
                  </button>
                  <button
                    type="button"
                    onClick={() => navigateTo("MONITOR", "CORPORATES")}
                    className="shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)] cursor-pointer"
                  >
                    ONs
                  </button>
                </div>
              }
            />
          )}

          {/* Panel superior colapsable — Escenario Global */}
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
              remStaleness={remStaleness}
              onUpdateGlobal={handleUpdateGlobal}
              onSwitchDiscountMode={handleSwitchDiscountMode}
              onSwitchMarketDevalSource={handleSwitchMarketDevalSource}
              onRestoreRem={handleRestoreBase}
              onImportScenario={handleImportScenario}
            />
          )}

          {workspaceView === "PORTFOLIO" ? (
            <PortfolioView
              catalog={portfolioUniverse.catalog}
              valuations={portfolioUniverse.valuations}
              quotes={portfolioUniverse.quotes}
              liveFx={liveFx}
              officialFx={headerFxValue}
              valuationDateISO={valuationDateISO}
              todayISO={todayISO}
              rem={effectiveRem}
              globalScenario={globalScenario}
              rofexData={rofexData}
              bondHistory={historyData?.seriesByTicker ?? NO_BOND_HISTORY}
              ustCurve={ust}
              onOpenSettings={() => setIsSettingsOpen(true)}
              onSelectBond={detail.openBond}
              onOpenImpact={() => {
                navigateTo("MACRO");
                openMacroTopic("bonos", "macro-mi-cartera");
              }}
            />
          ) : workspaceView === "RESEARCH" ? (
            <ResearchView market={researchMarket} onOpenPortfolio={() => navigateTo("PORTFOLIO")} />
          ) : workspaceView === "MACRO" ? (
            <MacroView
              todayISO={todayISO}
              futures={rofexData.futures}
              futuresDate={rofexData.futuresDate}
              futuresSpot={futuresSpotOf(rofexData)}
              futuresOrigin={
                rofexData.source === "matbarofex" ? "vivo" : rofexData === ROFEX_FALLBACK ? "cargando" : "respaldo"
              }
              marketInflation={marketImpliedCurves.meta.inflationSourceUsed !== "rem" ? marketImpliedCurves.monthly : null}
              remPath={effectiveRem.monthly}
              caucion={caucionQuote}
              liveRisk={liveRisk}
              publishedRisk={publishedRisk}
              fx={liveFx}
              marketHistory={historyData?.marketSeries ?? NO_MARKET_HISTORY}
              bondHistory={historyData?.seriesByTicker ?? NO_BOND_HISTORY}
              session={{ date: valuationDateISO, open: marketSession === "OPEN" }}
              fixedCurve={fixedCurve}
              settlementISO={settlementDateISO}
              bondMarket={bondMarket}
              portfolio={macroPortfolio}
              onOpenPortfolio={() => navigateTo("PORTFOLIO")}
              bonds={macroBonds}
              primaryAuction={primaryAuctionContext}
              onSelectBond={detail.openBond}
              ust={ust}
              place={macroPlace}
              onOpen={openMacroTopic}
              onBack={closeMacroTopic}
              desk={
                isDeskShown
                  ? {
                      status: (
                        <>
                          {alertsBell}
                          {feedStatusBadge}
                        </>
                      ),
                      onLeave: closeMacroDesk,
                    }
                  : null
              }
              onOpenDesk={openMacroDesk}
            />
          ) : workspaceView === "CALENDAR" ? (
            <CalendarView
              todayISO={todayISO}
              valuations={valuations}
              catalog={catalog}
              corporates={CORPORATE_BONDS_CATALOG}
              onSelectBond={detail.openBond}
            />
          ) : workspaceView === "FUTURES" ? (
            <FuturesView
              data={rofexData}
              isLoading={rofexData === ROFEX_FALLBACK && !hasRofexFailed}
              fixedCurve={fixedCurve}
              settlementISO={settlementDateISO}
              bondsDateISO={valuationDateISO}
              rem={effectiveRem}
              marketInflation={marketImpliedCurves.meta.inflationSourceUsed !== "rem" ? marketImpliedCurves.monthly : null}
            />
          ) : workspaceView === "VOLUME" ? (
            <VolumeView
              analytics={getVolumeAnalytics()}
              familyAvgVolume20d={historyData?.familyAvgVolume20dArsM}
              familyAvgVolumeSource={historyData?.familyAvgVolumeSource}
              statsByTicker={historyData?.statsByTicker}
              onSelectBond={detail.openBond}
            />
          ) : workspaceView === "EQUITY" ? (
            <EquityView
              section={equityPlace.section}
              onChangeSection={(section) => navigateTo("EQUITY", undefined, undefined, section)}
              symbol={equityPlace.symbol}
              onOpenSymbol={(symbol) =>
                symbol ? openEquity({ section: equityPlace.section, symbol }) : closeEquitySymbol()
              }
              fx={liveFx}
              isFxPending={isLoadingQuotes && liveFx.ccl === null}
              bondCcl={bondCcl}
              todayISO={todayISO}
              bonds={companyBonds}
              tabsClassName={isRailLayout ? "lg:hidden" : ""}
            />
          ) : workspaceView === "STRATEGIES" ? (
            <StrategiesView
              analytics={getStrategiesAnalytics()}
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
              embiBps={effectiveEmbiBps}
              valuationDateISO={valuationDateISO}
              corporateRows={corporateRowsByBasis[usdPriceBasis]}
              usdPriceBasis={usdPriceBasis}
              defaultExecutionPricingMode={executionPricingMode}
              activeSubTab={strategySubTab}
              onChangeSubTab={(tab) => navigateTo("STRATEGIES", undefined, tab)}
              onSelectBond={detail.openBond}
              curveCalibration={curveCalibration}
              marketCurve={marketTermStructure}
              marketMonthly={marketImpliedCurves.monthly}
              surveyRem={effectiveRem}
              tabsClassName={isRailLayout ? "lg:hidden" : ""}
            />
          ) : activeTab === "ALL" ? (
            <>
              <ValuationTable
                valuations={valuations}
                detail={detail}
                screenerSide={deferredScreenerSide}
                onChangeScreenerSide={handleChangeScreenerSide}
                isLoadingQuotes={isLoadingQuotes}
                onSelectBond={detail.openBond}
                favorites={favorites}
                onToggleFavorite={handleToggleFavorite}
                usdYieldConvention={usdYieldConvention}
                arsYieldMetric={arsYieldMetric}
                usdPriceBasis={usdPriceBasis}
                onChangeUsdPriceBasis={setUsdPriceBasis}
                executionCosts={executionCosts}
                onChangeExecutionCosts={handleChangeExecutionCosts}
                familyFilter={layoutBCurve}
              />

              {/* Heatmap táctico diario (exclusivo de Renta fija, colapsado por defecto) */}
              <DailyHeatmapPanel
                valuations={layoutBFilteredValuations}
                usdYieldConvention={usdYieldConvention}
                arsYieldMetric={arsYieldMetric}
                onOpenDetail={detail.openBond}
                defaultOpen={false}
              />

              <section
                aria-label="Top oportunidades Long y Short por edge porcentual"
                className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-4 py-4 shadow-[var(--shadow-card)] sm:px-5"
              >
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <BarChart3 className="h-4 w-4 text-[var(--brand-accent)]" />
                    <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
                      Top Oportunidades Long (vs Ask) &amp; Short (vs Bid) ·{" "}
                      {getCurveFamilyMeta(layoutBCurve).shortLabel}
                      {(layoutBCurve === "SOBERANOS" || layoutBCurve === "BOPREAL") &&
                        ` (${usdPriceBasis === "mep" ? "MEP" : "CCL"})`}
                    </h2>
                  </div>
                  <div className="flex items-center gap-3 text-[0.6875rem] text-[var(--ink-muted)]">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-xs bg-[var(--signal-pos)]" />
                      Long (VP &gt; Ask)
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-xs bg-[var(--signal-neg)]" />
                      Short (Bid &gt; VP)
                    </span>
                    <span className="hidden opacity-75 sm:inline">
                      · Clic en una barra para abrir el Drawer
                    </span>
                  </div>
                </div>
                <UpsideComparisonChart
                  valuations={layoutBFilteredValuations}
                  onSelectBond={detail.openBond}
                />
              </section>
            </>
          ) : (
            <FamilyMonitorView
              family={activeTab}
              sovSubTab={sovSubTab}
              onChangeSovSubTab={setSovSubTab}
              valuations={valuations}
              analytics={analytics}
              quotes={quotes}
              provinciales={PROVINCIALES_CATALOG}
              provincialValuations={provincialValuations}
              usdPriceBasis={usdPriceBasis}
              usdYieldConvention={usdYieldConvention}
              arsYieldMetric={arsYieldMetric}
              onChangeArsYieldMetric={setArsYieldMetric}
              onChangeUsdPriceBasis={setUsdPriceBasis}
              onChangeUsdYieldConvention={setUsdYieldConvention}
              favorites={favorites}
              onToggleFavorite={handleToggleFavorite}
              tamarSpotTNA={headerTamarValue}
              caucion1dTna={caucionQuote?.days === 1 && caucionQuote.date === valuationDateISO ? caucionQuote.tna : null}
              ust={ust}
              ustSpreads={getUstSpreads()}
              zSpreads={getZSpreads()}
              onOpenIssuer={detail.openIssuer}
              corporateRows={corporateRows}
              corporatePriceBasis={corporatePriceBasis}
              onChangeCorporatePriceBasis={setCorporatePriceBasis}
              corporatePurchases={corporatePurchases}
              corporateValuations={corporateValuationByTicker}
              onChangeExecutionCosts={handleChangeExecutionCosts}
              retiredCorporates={retiredCorporates}
              historyData={liveHistoryData}
              executionCosts={executionCosts}
              canjePct={liveFx.canjePct}
              arsDiscountCurve={discountTermStructure.summary}
              getGlobalForwards={marketTermStructure.getGlobalForwards}
              onOpenAuctions={() => {
                navigateTo("MACRO");
                openMacroTopic("tesoro", "macro-tesoro-licitaciones");
              }}
              onSelectBond={detail.openBond}
            />
          )}
        </main>
      </div>

      {/* Paneles laterales: detalle de un bono, de una ON y ficha del emisor */}
      <DetailDrawers
        detail={detail}
        catalog={detailCatalog}
        valuations={detailValuations}
        rem={effectiveRem}
        globalScenario={globalScenario}
        overridesByTicker={overridesByTicker}
        quotes={quotes}
        liveFx={liveFx}
        executionCosts={executionCosts}
        onChangeExecutionCosts={handleChangeExecutionCosts}
        metricsByTicker={analytics.metricsByTicker}
        statsByTicker={historyData?.statsByTicker}
        seriesByTicker={liveHistoryData?.seriesByTicker}
        usdPriceBasis={usdPriceBasis}
        usdYieldConvention={usdYieldConvention}
        onChangeUsdYieldConvention={setUsdYieldConvention}
        arsYieldMetric={arsYieldMetric}
        onChangeArsYieldMetric={setArsYieldMetric}
        onUpdateOverride={handleUpdateOverride}
        onClearOverride={handleClearOverride}
        onCreateAlert={handleCreateAlertForTicker}
        corporateRows={corporateRows}
        corporateValuations={corporateValuations}
        corporatePurchases={corporatePurchases}
        corporateQuotes={portfolioUniverse.quotes}
        corporatePriceBasis={corporatePriceBasis}
        onChangeCorporatePriceBasis={setCorporatePriceBasis}
        marketOpen={marketSession === "OPEN"}
        ust={ust}
        valuationDateISO={valuationDateISO}
        onOpenPaper={openPaperOfIssuer}
      />

      {/* Command Palette (Cmd+K / Ctrl+K) */}
      <CommandPalette
        isOpen={isCmdkOpen}
        valuations={[...valuations, ...corporateValuations]}
        usdYieldConvention={usdYieldConvention}
        arsYieldMetric={arsYieldMetric}
        onClose={() => setIsCmdkOpen(false)}
        onSelectBond={(ticker) => {
          detail.openBond(ticker);
          setIsCmdkOpen(false);
        }}
        onNavigateMonitor={(family, sovSection = "curve") => {
          navigateTo("MONITOR", family);
          setSovSubTab(sovSection);
          setIsCmdkOpen(false);
        }}
        onNavigateStrategy={(sub) => {
          navigateTo("STRATEGIES", undefined, sub as StrategyTab);
          setIsCmdkOpen(false);
        }}
        onNavigateWorkspace={(view) => {
          navigateTo(view);
          setIsCmdkOpen(false);
        }}
        onNavigateEquity={(place) => {
          openPaper(place);
          setIsCmdkOpen(false);
        }}
        onNavigateMacro={(target) => {
          const topic = topicOf(target);
          const isDesk = target === DESK_SECTION;
          if (isDesk ? !isDeskShown : workspaceView !== "MACRO" || !topic) navigateTo("MACRO");
          if (topic) openMacroTopic(topic, target);
          else if (isDesk && !isDeskShown) openMacroDesk();
          setIsCmdkOpen(false);
        }}
        onChangeLayout={(layout) => {
          handleChangeLayout(layout);
          setIsCmdkOpen(false);
        }}
      />

      {/* Ajustes y conector Primary */}
      <SettingsModal
        isOpen={isSettingsOpen}
        uiPrefs={uiPrefs}
        executionCosts={executionCosts}
        executionPricingMode={executionPricingMode}
        usdPriceBasis={usdPriceBasis}
        usdYieldConvention={usdYieldConvention}
        arsYieldMetric={arsYieldMetric}
        onChangeArsYieldMetric={setArsYieldMetric}
        primaryConfig={primaryConfig}
        positions={wholePortfolio.positions}
        catalog={catalog}
        onChangeUiPrefs={handleChangeUiPrefs}
        onChangeExecutionCosts={handleChangeExecutionCosts}
        onChangeExecutionPricingMode={handleChangeExecutionPricingMode}
        onChangeUsdPriceBasis={setUsdPriceBasis}
        onChangeUsdYieldConvention={setUsdYieldConvention}
        onChangePrimaryConfig={handleChangePrimaryConfig}
        onClose={() => setIsSettingsOpen(false)}
      />
    </div>
  );
}
