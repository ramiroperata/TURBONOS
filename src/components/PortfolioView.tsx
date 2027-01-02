"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { FileUp, FlaskConical, Plus } from "lucide-react";
import type { AllocationCut } from "@/engine/portfolio/allocation";
import { BENCHMARK_PRESETS } from "@/engine/portfolio/returnPanel";
import { evaluatePortfolioHealth } from "@/engine/portfolio/health";
import { healthInput, valuePortfolio } from "@/engine/portfolio/portfolioState";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import type { EventKind } from "@/lib/portfolio/eventForms";
import { parseBenchmarks, readRawBenchmarks, saveBenchmarks } from "@/lib/portfolio/benchmarksStorage";
import { unsummedPaymentsText } from "@/lib/portfolio/unsummedPayments";
import type { PriceStatus } from "@/lib/priceStatus";
import type { BondMarket } from "@/lib/macro/useMarketValuations";
import { useMepHistory } from "@/lib/portfolio/useMepHistory";
import type { PortfolioStorageErrorKind } from "@/lib/portfolio/repository";
import { clearStorageWriteError, getLastStorageWriteError, subscribeStorage } from "@/lib/storage";
import { moveTab } from "@/lib/tabKeys";
import { goToPlace } from "@/lib/viewLocation";
import { isPositionOf } from "@/engine/portfolio/book";
import type { EquityList } from "@/types/equity";
import type { MacroPoint } from "@/types/macro";
import type { AssetPosition, Benchmark, BookHolding, Ccy, FeedKey } from "@/types/portfolio";
import type { BaseCurrency } from "@/types/portfolioV2";
import type {
  BondCatalogItem,
  BondValuation,
  HistoricalPoint,
  LiveFxSnapshot,
  MarketQuote,
  RemDefaults,
  RofexApiResponse,
  ScenarioAssumptions,
} from "@/types/turbonos";
import { PortfolioCashflowPanel } from "./PortfolioCashflowPanel";
import { SideStrip } from "./SideStrip";
import { AllocationTab } from "./portfolio/AllocationTab";
import { AssetForm, CostEditor } from "./portfolio/AssetForm";
import type { PortfolioTab, PortfolioTabProps, PortfolioV2Reading } from "./portfolio/context";
import { HoldingsTab, type HoldingsUiState } from "./portfolio/HoldingsTab";
import { ImportDialog } from "./portfolio/ImportDialog";
import { MigrationBanner } from "./portfolio/MigrationBanner";
import { NoticeStack, type PortfolioNotice } from "./portfolio/NoticeStack";
import { listNames } from "./portfolio/ui";
import { OperationsTab, type OperationsFormKind } from "./portfolio/OperationsTab";
import { OverviewTab } from "./portfolio/OverviewTab";
import { PerformanceTab, type PerformanceUiState } from "./portfolio/PerformanceTab";
import { PortfolioHeader } from "./portfolio/PortfolioHeader";
import { usePortfolio } from "./portfolio/PortfolioProvider";
import { ReportButton } from "./portfolio/ReportButton";
import { RiskTab, type RiskUiState } from "./portfolio/RiskTab";
import { TrialTab } from "./portfolio/TrialTab";
import { usePortfolioBook } from "./portfolio/usePortfolioBook";

interface PortfolioViewProps {
  catalog: BondCatalogItem[];
  valuations: BondValuation[];
  quotes: Record<string, MarketQuote>;
  liveFx: LiveFxSnapshot;
  /** Dólar oficial mayorista (A3500). null si no hay dato. */
  officialFx: number | null;
  /** Cómo está el pedido de precios de bonos y ONs. */
  priceStatus: PriceStatus;
  /** Rueda de los precios. */
  valuationDateISO: string;
  todayISO: string;
  rem?: RemDefaults;
  globalScenario?: ScenarioAssumptions;
  rofexData?: RofexApiResponse | null;
  /** Ruedas guardadas de cada bono. */
  bondHistory: Readonly<Record<string, readonly HistoricalPoint[]>>;
  /** Con qué mide Macro cuánto mueve cada dato a los bonos. */
  bondMarket: BondMarket;
  /** El último riesgo país publicado. */
  publishedRisk: MacroPoint | null;
  /** Curva del Tesoro de EE.UU.: de ahí sale la tasa sin riesgo en dólares. */
  onOpenSettings?: () => void;
  onSelectBond: (ticker: string) => void;
  onSelectEquity?: (paper: { list: EquityList; symbol: string }) => void;
  onOpenResearch?: () => void;
  /** En Macro: cuánto mueve cada dato a los bonos y a esta cartera. */
  onOpenImpact: () => void;
}

const getServerNull = () => null;
const NO_KEYS: readonly FeedKey[] = [];

const STORAGE_TEXT: Record<PortfolioStorageErrorKind, string> = {
  quota: "El almacenamiento del navegador está lleno.",
  unavailable: "El navegador no deja guardar la cartera.",
  tx_failed: "No se pudo guardar en este navegador.",
};

const TABS: ReadonlyArray<{ key: PortfolioTab; label: string }> = [
  { key: "resumen", label: "Resumen" },
  { key: "tenencias", label: "Tenencias" },
  { key: "rendimiento", label: "Rendimiento" },
  { key: "composicion", label: "Composición" },
  { key: "riesgo", label: "Riesgo" },
  { key: "cobros", label: "Cobros" },
  { key: "operaciones", label: "Operaciones" },
  { key: "probar", label: "Probar" },
];
const TAB_KEYS = new Set<string>(TABS.map((t) => t.key));

function readPortfolioTabFromUrl(): PortfolioTab | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = new URLSearchParams(window.location.search).get("tab")?.toLowerCase();
    return raw && TAB_KEYS.has(raw) ? (raw as PortfolioTab) : null;
  } catch {
    return null;
  }
}

/**
 * Cartera: junta lo guardado en el navegador con los precios y la historia, arma un solo libro y se
 * lo pasa a cada solapa.
 */
export function PortfolioView({
  catalog,
  valuations,
  quotes,
  liveFx,
  officialFx,
  priceStatus,
  valuationDateISO,
  todayISO,
  rem,
  globalScenario,
  rofexData,
  bondHistory,
  bondMarket,
  publishedRisk,
  onOpenSettings,
  onSelectBond,
  onSelectEquity,
  onOpenResearch,
  onOpenImpact,
}: PortfolioViewProps) {
  const [activeTab, setActiveTab] = useState<PortfolioTab>(() => readPortfolioTabFromUrl() ?? "resumen");
  const [importOpen, setImportOpen] = useState(false);
  const [assetForm, setAssetForm] = useState<{ initial?: AssetPosition } | null>(null);
  const [costOf, setCostOf] = useState<BookHolding | null>(null);

  const [eventKind, setEventKind] = useState<EventKind>("DEPOSIT");
  const [isDepositing, setIsDepositing] = useState(false);
  const [focusTrade, setFocusTrade] = useState(false);
  const [operationsForm, setOperationsForm] = useState<OperationsFormKind>("none");
  const [operationsFormNonce, setOperationsFormNonce] = useState(0);
  const [maturing, setMaturing] = useState<string | undefined>();
  const [displayCurrencyOverride, setDisplayCurrencyOverride] = useState<{ id: string | null; value: Ccy } | null>(null);
  const [holdingsUi, setHoldingsUi] = useState<HoldingsUiState>({
    filter: "todas",
    query: "",
    sort: { key: "valor", descending: true },
  });
  const [allocationCut, setAllocationCut] = useState<AllocationCut>("clase");
  const [perfUi, setPerfUi] = useState<Omit<PerformanceUiState, "chosenBase">>({ view: "actual", period: "MAX" });
  const [perfBaseOverride, setPerfBaseOverride] = useState<{ id: string | null; value: BaseCurrency | null } | null>(null);
  const [riskUi, setRiskUi] = useState<Omit<RiskUiState, "currency">>({ window: "1a", section: "riesgo" });
  const [riskCurrencyOverride, setRiskCurrencyOverride] = useState<{ id: string | null; value: RiskUiState["currency"] } | null>(null);
  const { store, state, events: storedEvents } = usePortfolio();
  const rawBenchmarks = useSyncExternalStore(subscribeStorage, readRawBenchmarks, getServerNull);
  const savedBenchmarks = useMemo(() => parseBenchmarks(rawBenchmarks), [rawBenchmarks]);
  const prefsError = useSyncExternalStore(subscribeStorage, getLastStorageWriteError, getServerNull);
  const benchmarks = useMemo<Benchmark[]>(() => [...BENCHMARK_PRESETS, ...savedBenchmarks.custom], [savedBenchmarks]);

  const { market, positions, trades, storedAssets, unified, book } = usePortfolioBook({
    events: storedEvents,
    cashMode: state.cashMode,
    benchmarks,
    catalog,
    valuations,
    quotes,
    liveFx,
    officialFx,
    valuationDateISO,
    todayISO,
    rem,
    bondHistory,
  });
  const { panel, splits, progress, failedKeys } = market.history;
  const trialBefore = useMemo(() => ({ book, trades, positions }), [book, trades, positions]);

  const storageKind: PortfolioStorageErrorKind | null = state.error?.kind ?? (prefsError ? (prefsError.kind === "quota" ? "quota" : "unavailable") : null);
  const missingKeys = (panel?.history.missing ?? NO_KEYS) as readonly FeedKey[];
  const v2 = useMemo<PortfolioV2Reading>(() => {
    const snapshot = valuePortfolio(unified, book, panel);
    return {
      unified,
      snapshot,
      cashMode: state.cashMode,
      baseCurrency: state.portfolios.find((p) => p.id === state.activeId)?.baseCurrency ?? "MEP",
      health: evaluatePortfolioHealth(
        healthInput({
          snapshot,
          book,
          missingKeys: [...missingKeys, ...failedKeys],
          storageStatus: state.persistence ?? "unsupported",
          lastBackupAt: state.lastBackupAt,
          lastWriteError: storageKind ? STORAGE_TEXT[storageKind] : null,
          investedOnly: state.cashMode === "invested_only",
          now: new Date(),
        })
      ),
    };
  }, [unified, book, panel, missingKeys, failedKeys, state, storageKind]);

  const moneyMarketFunds = useMemo(
    () => new Set(Object.entries(market.funds).flatMap(([name, fund]) => (fund.isMoneyMarket ? [name] : []))),
    [market.funds]
  );

  const { mepAt, cclAt } = useMepHistory(importOpen);
  const fxMepAt = useCallback(
    (dateISO: string) => (dateISO >= valuationDateISO ? liveFx.mep : mepAt(dateISO)),
    [mepAt, valuationDateISO, liveFx.mep]
  );
  const fxCclAt = useCallback(
    (dateISO: string) => (dateISO >= valuationDateISO ? liveFx.ccl : cclAt(dateISO)),
    [cclAt, valuationDateISO, liveFx.ccl]
  );

  const pushTab = useCallback((tab: PortfolioTab) => {
    setActiveTab(tab);
    try {
      const url = new URL(window.location.href);
      if (tab === "resumen") url.searchParams.delete("tab");
      else url.searchParams.set("tab", tab);
      goToPlace(url);
    } catch {
      // Ignorar errores de history API.
    }
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setActiveTab(readPortfolioTabFromUrl() ?? "resumen");
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const openTab = (tab: PortfolioTab) => {
    setIsDepositing(false);
    setFocusTrade(false);
    setMaturing(undefined);
    if (tab === "operaciones") setOperationsForm(v2.unified.auditLog.length === 0 ? "trade" : "none");
    pushTab(tab);
  };
  const openTrade = () => {
    setIsDepositing(false);
    setMaturing(undefined);
    setFocusTrade(true);
    setOperationsForm("trade");
    setOperationsFormNonce((n) => n + 1);
    pushTab("operaciones");
  };
  const openDeposit = () => {
    setEventKind("DEPOSIT");
    setFocusTrade(false);
    setIsDepositing(true);
    setOperationsForm("event");
    setOperationsFormNonce((n) => n + 1);
    pushTab("operaciones");
  };
  const openMaturity = (eventId: string) => {
    setEventKind("CAUCION_MATURE");
    setMaturing(eventId);
    setFocusTrade(false);
    setIsDepositing(true);
    setOperationsForm("event");
    setOperationsFormNonce((n) => n + 1);
    pushTab("operaciones");
  };
  const openImport = () => setImportOpen(true);
  const editablePositionIds = useMemo(() => new Set(storedAssets.positions.map((p) => p.id)), [storedAssets.positions]);
  const editHolding = (h: BookHolding) => {
    const found = storedAssets.positions.find((p) => p.id === h.positionId);
    if (found) setAssetForm({ initial: found });
  };
  const removeHolding = (h: BookHolding) => {
    // Una tenencia que sale de operaciones se corrige en el historial: no hay una sola línea para borrar.
    if (h.fromTrades || !h.positionId) {
      openTab("operaciones");
      return;
    }
    // La fila junta el mismo bono de varias cuentas: se quita entero.
    void store.updateLegacy((c) => ({
      ...c,
      positions: c.positions.filter((p) => !isPositionOf(h, p)),
      assets: { ...c.assets, positions: c.assets.positions.filter((p) => p.id !== h.positionId) },
    }));
  };

  const defaultDisplayCurrency: Ccy =
    v2.baseCurrency === "ARS" || v2.baseCurrency === "REAL_CER" || v2.baseCurrency === "REAL_IPC" ? "ARS" : "USD";
  const displayCurrency: Ccy =
    displayCurrencyOverride?.id === state.activeId ? displayCurrencyOverride.value : defaultDisplayCurrency;
  const setDisplayCurrency = (value: Ccy) => setDisplayCurrencyOverride({ id: state.activeId, value });

  const perfState: PerformanceUiState = {
    ...perfUi,
    chosenBase: perfBaseOverride?.id === state.activeId ? perfBaseOverride.value : null,
  };
  const updatePerfState = (patch: Partial<PerformanceUiState>) => {
    if ("chosenBase" in patch) setPerfBaseOverride({ id: state.activeId, value: patch.chosenBase ?? null });
    if ("view" in patch || "period" in patch) {
      setPerfUi((prev) => ({
        view: patch.view ?? prev.view,
        period: patch.period ?? prev.period,
      }));
    }
  };

  const riskState: RiskUiState = {
    ...riskUi,
    currency: riskCurrencyOverride?.id === state.activeId ? riskCurrencyOverride.value : null,
  };
  const updateRiskState = (patch: Partial<RiskUiState>) => {
    if ("currency" in patch) setRiskCurrencyOverride({ id: state.activeId, value: patch.currency ?? null });
    if ("window" in patch || "section" in patch) {
      setRiskUi((prev) => ({
        window: patch.window ?? prev.window,
        section: patch.section ?? prev.section,
      }));
    }
  };

  const tabProps: PortfolioTabProps = {
    book,
    v2,
    history: market.history,
    valuations,
    catalog,
    liveFx,
    rem,
    globalScenario,
    rofexData,
    onSelectBond,
    onSelectEquity,
    displayCurrency,
    onDisplayCurrency: setDisplayCurrency,
    onOpenTab: openTab,
  };
  const benchmarkProps = {
    benchmarks,
    selectedBenchmarkId: savedBenchmarks.selectedId,
    onSelectBenchmark: (selectedId: string) => saveBenchmarks({ ...parseBenchmarks(readRawBenchmarks()), selectedId }),
  };
  const { oversoldTrades, missingFxTrades } = book.ledger;
  const accountName = (id: string) => state.accounts.find((a) => a.id === id)?.label ?? "otra cuenta";
  const known = new Set(catalog.map((b) => b.ticker));
  const outOfCatalog = [...new Set([...trades, ...positions].map((t) => t.ticker))].filter((ticker) => !known.has(ticker));
  const missingFxTickers = [...new Set(missingFxTrades.map((t) => t.ticker))];
  const unsummed = unsummedPaymentsText(book.ledger.pendingIndexCashflows);
  const needsFx = (liveFx.mep === null || book.withoutFx.length > 0) && book.holdings.length > 0;

  const overdue = unified.cash.openCauciones.filter((c) => c.maturityDate < unified.asOfDate).sort((a, b) => a.maturityDate.localeCompare(b.maturityDate));

  const nameOf = (key: FeedKey) => key.slice(key.indexOf(":") + 1);
  // Que falle todo el pedido ya lo dice cada solapa que usa la historia.
  const failedNames = market.history.status === "error" ? [] : failedKeys.map(nameOf);
  const missingNames = missingKeys.filter((k) => !failedKeys.includes(k) && book.holdings.some((h) => h.feedKey === k)).map(nameOf);
  const seriesIssue = [
    failedNames.length > 0 ? `No se pudo bajar la historia de ${listNames(failedNames)}: se vuelve a pedir en unos minutos.` : "",
    market.history.isPartial && failedNames.length === 0 ? "La historia llegó incompleta: pueden faltar precios, el dólar o el CER de algunos días. Se vuelve a pedir en unos minutos." : "",
    missingNames.length > 0 ? `Sin historia de precios: ${listNames(missingNames)}. ${missingNames.length === 1 ? "No entra" : "No entran"} en el rendimiento ni en el riesgo.` : "",
  ]
    .filter(Boolean)
    .join(" ");

  const notices: PortfolioNotice[] = [
    {
      isOn: Boolean(seriesIssue),
      title: "historia de precios incompleta",
      body: seriesIssue,
      coveredByHealth: failedNames.length === 0 && !market.history.isPartial,
    },
    {
      isOn: needsFx,
      title: liveFx.mep === null ? "falta el dólar MEP" : "falta el dólar CCL",
      body: (
        <>
          <strong className="font-semibold">
            {liveFx.mep === null ? "No llegó el dólar MEP" : "No llegó el dólar CCL"}
            {book.withoutFx.length > 0 ? `: ${listNames(book.withoutFx)}.` : "."}
          </strong>{" "}
          Las conversiones que dependen de ese tipo de cambio se muestran sin dato hasta que vuelva.
        </>
      ),
    },
    {
      isOn: missingFxTickers.length > 0,
      title: "operaciones sin tipo de cambio",
      body: (
        <>
          <strong className="font-semibold">Sin tipo de cambio histórico en operaciones: {listNames(missingFxTickers)}.</strong>{" "}
          El resultado en la otra moneda queda sin dato hasta cargar el MEP (o CCL en cable) de esas fechas.
        </>
      ),
      coveredByHealth: true,
    },
    {
      isOn: Boolean(unsummed),
      title: "cobros sin sumar",
      body: (
        <>
          {market.history.status === "loading" ? (
            "Buscando los datos de tus cobros anteriores: la caja y el resultado pueden cambiar."
          ) : (
            <>
              <strong className="font-semibold">{unsummed}</strong> {v2.cashMode === "full" ? "La caja y el resultado dan" : "El resultado da"} de menos hasta que aparezca.
            </>
          )}
        </>
      ),
    },
    {
      isOn: book.withoutPrice.length > 0,
      title: "papeles sin precio",
      body: (
        <>
          <strong className="font-semibold">
            {market.quotesStatus === "loading" ? "Buscando el precio de " : "Sin precio: "}
            {listNames(book.withoutPrice)}.
          </strong>{" "}
          Mientras tanto {book.withoutPrice.length === 1 ? "no suma" : "no suman"} al total ni{" "}
          {book.withoutPrice.length === 1 ? "cuenta" : "cuentan"} en el resultado.
        </>
      ),
      coveredByHealth: market.quotesStatus !== "loading",
    },
    {
      isOn: overdue.length > 0,
      title: "caución vencida sin registrar",
      body: (
        <>
          <strong className="font-semibold">
            {overdue.length === 1 ? `Venció una caución el ${formatDateAR(overdue[0].maturityDate)}` : `Vencieron ${overdue.length} cauciones`} y falta registrar el cobro.
          </strong>{" "}
          Hasta entonces, esa plata no figura como disponible.{" "}
          <button type="button" onClick={() => openMaturity(overdue[0].eventId)} className="inline-flex min-h-8 cursor-pointer items-center underline underline-offset-4">
            Registrar
          </button>
        </>
      ),
      urgent: true,
    },
    {
      isOn: outOfCatalog.length > 0,
      title: "bonos fuera del catálogo",
      body: (
        <>
          <strong className="font-semibold">Fuera del catálogo: {listNames(outOfCatalog)}.</strong> La app no sabe cuánto {outOfCatalog.length === 1 ? "pagó" : "pagaron"}:
          no {outOfCatalog.length === 1 ? "cuenta" : "cuentan"} en la cartera ni en el resultado, y lo que cobraste falta en la caja.
        </>
      ),
    },
    {
      isOn: oversoldTrades.length > 0,
      title: "ventas por más de lo que tenías",
      body: (
        <>
          <strong className="font-semibold">Ventas por más de lo que tenías:</strong>{" "}
          {oversoldTrades
            .slice(0, 4)
            .map((o) => `${o.ticker} del ${formatDateAR(o.date)} (sobran ${formatNumberAR(o.excessVN, 0)})`)
            .join(", ")}
          {oversoldTrades.length > 4 ? ` y ${oversoldTrades.length - 4} más` : ""}. Lo que sobra no se cuenta: revisá si
          falta cargar una compra.
        </>
      ),
    },
    {
      isOn: unified.wrongAccount.length > 0,
      title: "salidas en otra cuenta",
      body: (
        <>
          <strong className="font-semibold">Salidas cargadas en una cuenta que no tenía el papel:</strong>{" "}
          {unified.wrongAccount
            .slice(0, 4)
            .map((w) => `${formatNumberAR(w.quantity, 0)} ${w.symbol} del ${formatDateAR(w.date)}, en ${accountName(w.accountId)} y no en ${w.heldInAccountIds.map(accountName).join(" ni en ")}`)
            .join("; ")}
          {unified.wrongAccount.length > 4 ? ` y ${unified.wrongAccount.length - 4} más` : ""}. El total ya las descuenta: corregí la cuenta para que cada una muestre lo suyo.
        </>
      ),
    },
  ].filter((n) => n.isOn);

  if (state.status === "loading") {
    return (
      <p role="status" className="py-12 text-center text-[0.8125rem] text-[var(--ink-secondary)]">
        Abriendo tu cartera…
      </p>
    );
  }

  return (
    <section aria-label="Cartera" className="space-y-4">
      <div className="space-y-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-2 shadow-[var(--shadow-card)]">
        <h2 className="sr-only">Cartera</h2>
        <PortfolioHeader />
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
          <SideStrip as="div" label="Secciones de cartera" active={activeTab} className="min-w-0 flex-1">
            <div role="tablist" aria-label="Secciones de cartera" onKeyDown={(e) => moveTab(e, TABS.map((t) => t.key), activeTab, openTab)} className="flex w-max gap-1">
              {TABS.map(({ key, label }) => (
                <button
                  key={key}
                  id={`pf-tab-${key}`}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === key}
                  aria-controls="pf-panel"
                  tabIndex={activeTab === key ? 0 : -1}
                  onClick={() => openTab(key)}
                  className={`min-h-9 shrink-0 cursor-pointer whitespace-nowrap rounded-lg px-3 lg:max-2xl:px-2 text-[0.8125rem] font-medium transition-colors ${
                    activeTab === key
                      ? "accent-solid"
                      : "text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </SideStrip>
          <div className="flex shrink-0 flex-wrap gap-2 max-lg:order-first">
            <button
              id="pf-import"
              type="button"
              onClick={openImport}
              className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-strong)] px-3 text-[0.8125rem] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)]"
            >
              <FileUp aria-hidden className="h-4 w-4 lg:max-2xl:hidden" />
              Importar
            </button>
            <button
              id="pf-add-asset"
              type="button"
              onClick={() => setAssetForm({})}
              className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-3 text-[0.8125rem] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)]"
            >
              <Plus aria-hidden className="h-4 w-4 lg:max-2xl:hidden" />
              Agregar
            </button>
            {book.holdings.length > 0 && onOpenResearch && (
              <button
                id="pf-investigar"
                type="button"
                onClick={onOpenResearch}
                title="Llevar esta cartera a Investigación para backtest, optimización y riesgo"
                className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-3 text-[0.8125rem] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)]"
              >
                <FlaskConical aria-hidden className="h-4 w-4 lg:max-2xl:hidden" />
                Investigar
              </button>
            )}
            {book.holdings.length > 0 && (
              <ReportButton
                book={book}
                v2={v2}
                catalog={catalog}
                moneyMarketFunds={moneyMarketFunds}
                className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-3 text-[0.8125rem] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)]"
              />
            )}
          </div>
        </div>
      </div>

      <MigrationBanner holdings={book.holdings} splits={splits.adjustments} />

      {storageKind !== null && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--signal-neg)] bg-[var(--signal-neg-soft)] px-3 py-2 text-[0.8125rem] text-[var(--ink-primary)]"
        >
          <span>
            <strong className="font-semibold">{STORAGE_TEXT[storageKind]}</strong>{" "}
            {state.isSessionOnly
              ? "Lo que cargues ahora se pierde al cerrar la pestaña: bajá un respaldo JSON desde Operaciones."
              : "El último cambio no quedó guardado. Bajá un respaldo JSON desde Operaciones antes de cerrar la pestaña."}
            {state.error?.message && <span className="block text-xs text-[var(--ink-secondary)]">{state.error.message}</span>}
          </span>
          <span className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => openTab("operaciones")}
              className="cursor-pointer font-medium underline underline-offset-4 hover:opacity-80"
            >
              Ir a Operaciones
            </button>
            <button
              type="button"
              onClick={() => {
                store.clearError();
                clearStorageWriteError();
              }}
              className="cursor-pointer text-[var(--ink-secondary)] underline underline-offset-4 hover:text-[var(--ink-primary)]"
            >
              Descartar
            </button>
          </span>
        </div>
      )}
      {progress && progress.totalBatches > 0 && progress.loadedKeys < progress.totalKeys && (
        <p role="status" className="text-[0.8125rem] text-[var(--ink-secondary)]">
          Cargando series {formatNumberAR(progress.loadedKeys, 0)}/{formatNumberAR(progress.totalKeys, 0)}...
        </p>
      )}
      {!(activeTab === "resumen" && (book.holdings.length > 0 || book.results.length > 0)) && <NoticeStack notices={notices} />}

      <div id="pf-panel" role="tabpanel" aria-labelledby={`pf-tab-${activeTab}`}>
        {activeTab === "resumen" && (
          <OverviewTab
            {...tabProps}
            todayISO={todayISO}
            moneyMarketFunds={moneyMarketFunds}
            onDeposit={openDeposit}
            onImport={openImport}
            onAddTrade={openTrade}
            onAddAsset={() => setAssetForm({})}
            extraNotices={notices.filter((n) => !n.coveredByHealth)}
            impact={{ bondMarket, publishedRisk, priceStatus, onOpenImpact }}
          />
        )}
        {activeTab === "tenencias" && (
          <HoldingsTab
            {...tabProps}
            onEditCost={setCostOf}
            onEditPosition={editHolding}
            editablePositionIds={editablePositionIds}
            onRemovePosition={removeHolding}
            onMature={openMaturity}
            onImport={openImport}
            onAddAsset={() => setAssetForm({})}
            uiState={holdingsUi}
            onUiState={(patch) => setHoldingsUi((prev) => ({ ...prev, ...patch }))}
          />
        )}
        {activeTab === "rendimiento" && (
          <PerformanceTab
            {...tabProps}
            {...benchmarkProps}
            onDeposit={openDeposit}
            onSaveBenchmarks={(custom) => saveBenchmarks({ ...parseBenchmarks(readRawBenchmarks()), custom })}
            uiState={perfState}
            onUiState={updatePerfState}
          />
        )}
        {activeTab === "composicion" && (
          <AllocationTab
            {...tabProps}
            moneyMarketFunds={moneyMarketFunds}
            selectedCut={allocationCut}
            onSelectCut={setAllocationCut}
          />
        )}
        {activeTab === "riesgo" && (
          <RiskTab
            {...tabProps}
            {...benchmarkProps}
            onOpenImpact={onOpenImpact}
            uiState={riskState}
            onUiState={updateRiskState}
          />
        )}
        {activeTab === "cobros" && (
          <PortfolioCashflowPanel
            trades={trades}
            positions={positions}
            valuations={valuations}
            valuationDateISO={valuationDateISO}
            todayISO={todayISO}
            mepRate={liveFx.mep}
            holdings={book.holdings}
            openCauciones={v2.unified.cash.openCauciones}
            onSelectBond={onSelectBond}
            onSelectEquity={onSelectEquity}
            onMature={openMaturity}
            onOpenOperations={() => openTab("operaciones")}
          />
        )}
        {activeTab === "operaciones" && (
          <OperationsTab
            book={book}
            v2={v2}
            catalog={catalog}
            valuations={valuations}
            quotes={quotes}
            assetQuotes={market.quotes}
            universe={market.universe}
            liveFx={liveFx}
            sessionISO={valuationDateISO}
            todayISO={todayISO}
            eventKind={eventKind}
            caucionId={maturing}
            onEventKind={setEventKind}
            focusEvent={isDepositing}
            focusTrade={focusTrade}
            openForm={operationsForm}
            onOpenForm={setOperationsForm}
            formNonce={operationsFormNonce}
            onImport={openImport}
            onOpenSettings={onOpenSettings}
          />
        )}
        {activeTab === "probar" && (
          <TrialTab
            before={trialBefore}
            events={storedEvents}
            cashMode={state.cashMode}
            portfolioId={state.activeId ?? ""}
            accountId={state.accountId ?? state.accounts[0]?.id ?? ""}
            market={market}
            catalog={catalog}
            valuations={valuations}
            quotes={quotes}
            liveFx={liveFx}
            officialFx={officialFx}
            rem={rem}
            bondHistory={bondHistory}
            valuationDateISO={valuationDateISO}
            todayISO={todayISO}
            moneyMarketFunds={moneyMarketFunds}
            bondPrices={priceStatus}
          />
        )}
      </div>

      <ImportDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        catalog={catalog}
        universe={market.universe}
        auditLog={v2.unified.auditLog}
        fxMepAt={fxMepAt}
        fxCclAt={fxCclAt}
        todayISO={todayISO}
        splits={splits.adjustments}
      />
      <AssetForm
        open={assetForm !== null}
        onClose={() => setAssetForm(null)}
        assets={storedAssets}
        universe={market.universe}
        initial={assetForm?.initial}
        liveMep={liveFx.mep}
        onGoToTrade={openTrade}
      />
      {costOf && (
        <CostEditor holding={costOf} positions={positions} assets={storedAssets} liveMep={liveFx.mep} onClose={() => setCostOf(null)} />
      )}
    </section>
  );
}
