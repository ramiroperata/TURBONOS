"use client";

import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { FileUp, Plus } from "lucide-react";
import { bondKey, buildPortfolioBook, sessionVolumes } from "@/engine/portfolio/book";
import { feedKeyOf } from "@/engine/portfolio/performance";
import { BENCHMARK_PRESETS, benchmarkFeedKeys } from "@/engine/portfolio/returnPanel";
import { evaluatePortfolioHealth } from "@/engine/portfolio/health";
import { cashLinesOf, deriveSystemEvents, healthInput, mergeUserSplits, valuePortfolio, withMarketFx, withoutCash } from "@/engine/portfolio/portfolioState";
import { buildUnifiedBook } from "@/engine/portfolio/unifiedLedger";
import { computePortfolioLedgerAnalytics } from "@/engine/portfolioEngine";
import { CORPORATE_SUBTYPE } from "@/lib/corporateBonds";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import { projectLegacy } from "@/lib/portfolio/eventAdapters";
import type { EventKind } from "@/lib/portfolio/eventForms";
import { parseBenchmarks, readRawBenchmarks, saveBenchmarks } from "@/lib/portfolio/benchmarksStorage";
import { cclLookup, mepLookup, useMepHistory } from "@/lib/portfolio/useMepHistory";
import type { PortfolioStorageErrorKind } from "@/lib/portfolio/repository";
import { usePortfolioMarket } from "@/lib/portfolio/usePortfolioMarket";
import { clearStorageWriteError, getLastStorageWriteError, subscribeStorage } from "@/lib/storage";
import type { AssetPosition, Benchmark, BookHolding, FeedKey } from "@/types/portfolio";
import type {
  BondCatalogItem,
  BondValuation,
  HistoricalPoint,
  LiveFxSnapshot,
  MarketQuote,
  RemDefaults,
  RofexApiResponse,
  ScenarioAssumptions,
  UstCurve,
} from "@/types/turbonos";
import { PortfolioCashflowPanel } from "./PortfolioCashflowPanel";
import { AllocationTab } from "./portfolio/AllocationTab";
import { AssetForm, CostEditor } from "./portfolio/AssetForm";
import type { PortfolioTab, PortfolioTabProps, PortfolioV2Reading } from "./portfolio/context";
import { HoldingsTab } from "./portfolio/HoldingsTab";
import { ImportDialog } from "./portfolio/ImportDialog";
import { MigrationBanner } from "./portfolio/MigrationBanner";
import { OperationsTab } from "./portfolio/OperationsTab";
import { OverviewTab } from "./portfolio/OverviewTab";
import { PerformanceTab } from "./portfolio/PerformanceTab";
import { PortfolioHeader } from "./portfolio/PortfolioHeader";
import { usePortfolio } from "./portfolio/PortfolioProvider";
import { ReportButton } from "./portfolio/ReportButton";
import { RiskTab } from "./portfolio/RiskTab";

interface PortfolioViewProps {
  catalog: BondCatalogItem[];
  valuations: BondValuation[];
  quotes: Record<string, MarketQuote>;
  liveFx: LiveFxSnapshot;
  /** Dólar oficial mayorista (A3500). null si no hay dato. */
  officialFx: number | null;
  /** Rueda de los precios. */
  valuationDateISO: string;
  todayISO: string;
  rem?: RemDefaults;
  globalScenario?: ScenarioAssumptions;
  rofexData?: RofexApiResponse | null;
  /** Ruedas guardadas de cada bono. */
  bondHistory: Readonly<Record<string, readonly HistoricalPoint[]>>;
  /** Curva del Tesoro de EE.UU.: de ahí sale la tasa sin riesgo en dólares. */
  ustCurve: UstCurve;
  onOpenSettings?: () => void;
  onSelectBond: (ticker: string) => void;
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

/** "AAPL, KO y 3 más". */
const listNames = (names: readonly string[]): string =>
  names.length <= 4 ? names.join(", ") : `${names.slice(0, 3).join(", ")} y ${names.length - 3} más`;

const TABS: ReadonlyArray<{ key: PortfolioTab; label: string }> = [
  { key: "resumen", label: "Resumen" },
  { key: "tenencias", label: "Tenencias" },
  { key: "rendimiento", label: "Rendimiento" },
  { key: "composicion", label: "Composición" },
  { key: "riesgo", label: "Riesgo" },
  { key: "cobros", label: "Cobros" },
  { key: "operaciones", label: "Operaciones" },
];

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
  valuationDateISO,
  todayISO,
  rem,
  globalScenario,
  rofexData,
  bondHistory,
  ustCurve,
  onOpenSettings,
  onSelectBond,
  onOpenImpact,
}: PortfolioViewProps) {
  const [activeTab, setActiveTab] = useState<PortfolioTab>("resumen");
  const [importOpen, setImportOpen] = useState(false);
  const [assetForm, setAssetForm] = useState<{ initial?: AssetPosition } | null>(null);
  const [costOf, setCostOf] = useState<BookHolding | null>(null);

  const [eventKind, setEventKind] = useState<EventKind>("DEPOSIT");
  const [isDepositing, setIsDepositing] = useState(false);
  const { store, state, events: storedEvents } = usePortfolio();
  const { positions, trades: storedTrades, assets: storedAssets } = useMemo(() => projectLegacy(storedEvents), [storedEvents]);
  const rawBenchmarks = useSyncExternalStore(subscribeStorage, readRawBenchmarks, getServerNull);
  const savedBenchmarks = useMemo(() => parseBenchmarks(rawBenchmarks), [rawBenchmarks]);
  const prefsError = useSyncExternalStore(subscribeStorage, getLastStorageWriteError, getServerNull);
  const benchmarks = useMemo<Benchmark[]>(() => [...BENCHMARK_PRESETS, ...savedBenchmarks.custom], [savedBenchmarks]);

  // Qué precios y qué historia hacen falta sale de lo cargado, no del libro: el libro los necesita.
  const wanted = useMemo(() => {
    const corporates = new Set(catalog.filter((b) => b.subType === CORPORATE_SUBTYPE).map((b) => b.ticker));
    const lots = [...storedAssets.positions, ...[...storedAssets.trades].reverse()];
    const keys = new Set<FeedKey>();
    const add = (key: string) => {
      const feed = feedKeyOf(key, catalog);
      if (feed) keys.add(feed);
    };
    // Primero los benchmarks: de ahí salen también las betas de los escenarios.
    for (const key of benchmarkFeedKeys(benchmarks)) keys.add(key);
    for (const p of positions) add(bondKey(p.ticker, p.species, corporates.has(p.ticker)));
    for (const l of lots) add(`${l.assetClass}:${l.symbol}`);
    for (const t of [...storedTrades].reverse()) add(bondKey(t.ticker, t.species, corporates.has(t.ticker)));
    const symbolsOf = (match: (assetClass: string) => boolean) => [
      ...new Set(lots.filter((l) => match(l.assetClass)).map((l) => l.symbol)),
    ];
    return {
      symbols: symbolsOf((c) => c === "stock" || c === "cedear"),
      funds: symbolsOf((c) => c === "fci"),
      keys: [...keys],
    };
  }, [storedAssets, positions, storedTrades, catalog, benchmarks]);
  const market = usePortfolioMarket({ ...wanted, enabled: true });
  const { panel, splits, progress, failedKeys } = market.history;

  // La historia completa lo que las series del día no traen: el CER y el dólar de los cobros viejos.
  const pastIndexes = useMemo(() => {
    if (!panel) return null;
    const { dates, cer } = panel.history;
    return {
      cerByDate: Object.fromEntries(dates.flatMap((d, i) => (cer[i] === null ? [] : [[d, cer[i]]]))) as Record<string, number>,
      mepAt: mepLookup(panel.history),
      cclAt: cclLookup(panel.history),
    };
  }, [panel]);
  // Lo que falte de MEP y CCL se completa con el cierre de esa fecha, sin tocar lo guardado.
  const events = useMemo(() => withMarketFx(storedEvents, pastIndexes?.mepAt, pastIndexes?.cclAt), [storedEvents, pastIndexes]);
  const { trades, assets } = useMemo(() => projectLegacy(events), [events]);
  const adjustments = useMemo(() => mergeUserSplits(splits.adjustments, events), [splits, events]);
  const ledger = useMemo(
    () =>
      computePortfolioLedgerAnalytics({
        trades,
        legacyPositions: positions,
        valuations,
        quotes,
        liveFx,
        valuationDateISO,
        indexHistory: {
          cerByDate: { ...pastIndexes?.cerByDate, ...rem?.cerByDate },
          tamarHistory: rem?.tamarHistory,
          fxA3500ByDate: rem?.fxA3500ByDate,
        },
        mepAt: pastIndexes?.mepAt,
        cclAt: pastIndexes?.cclAt,
      }),
    [trades, positions, valuations, quotes, liveFx, valuationDateISO, rem, pastIndexes]
  );
  const volumes = useMemo(
    () => sessionVolumes(valuationDateISO, bondHistory, panel?.history.lastTrades ?? {}),
    [valuationDateISO, bondHistory, panel]
  );
  const unified = useMemo(() => {
    const derived = withMarketFx(deriveSystemEvents({ events, collected: ledger.collectedCashflows, adjustments, todayISO }), pastIndexes?.mepAt, pastIndexes?.cclAt);
    const full = buildUnifiedBook([...events, ...derived], todayISO);
    return state.cashMode === "full" ? full : withoutCash(full);
  }, [events, ledger, adjustments, todayISO, state.cashMode, pastIndexes]);
  const book = useMemo(
    () =>
      buildPortfolioBook({
        ledger,
        trades,
        valuations,
        quotes,
        assets,
        assetQuotes: market.quotes,
        funds: market.funds,
        adjustments,
        cashLines: cashLinesOf(unified.cash),
        sessionVolumes: volumes,
        liveFx,
        officialFx,
        dateISO: valuationDateISO,
      }),
    [ledger, trades, valuations, quotes, assets, market.quotes, market.funds, adjustments, unified, volumes, liveFx, officialFx, valuationDateISO]
  );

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

  const openTab = (tab: PortfolioTab) => {
    setIsDepositing(false);
    setActiveTab(tab);
  };
  const openDeposit = () => {
    setEventKind("DEPOSIT");
    setIsDepositing(true);
    setActiveTab("operaciones");
  };
  const openImport = () => setImportOpen(true);
  const removeHolding = (h: BookHolding) => {
    // Una tenencia que sale de operaciones se corrige en el historial: no hay una sola línea para borrar.
    if (h.fromTrades || !h.positionId) {
      openTab("operaciones");
      return;
    }
    const without = <T extends { id: string }>(list: T[]) => list.filter((p) => p.id !== h.positionId);
    void store.updateLegacy((c) => ({ ...c, positions: without(c.positions), assets: { ...c.assets, positions: without(c.assets.positions) } }));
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
    onOpenTab: openTab,
  };
  const benchmarkProps = {
    benchmarks,
    selectedBenchmarkId: savedBenchmarks.selectedId,
    onSelectBenchmark: (selectedId: string) => saveBenchmarks({ ...parseBenchmarks(readRawBenchmarks()), selectedId }),
  };
  const { oversoldTrades, missingFxTrades } = book.ledger;
  const known = new Set(catalog.map((b) => b.ticker));
  const outOfCatalog = [...new Set([...trades, ...positions].map((t) => t.ticker))].filter((ticker) => !known.has(ticker));
  const missingFxTickers = [...new Set(missingFxTrades.map((t) => t.ticker))];
  const needsFx = (liveFx.mep === null || book.withoutFx.length > 0) && book.holdings.length > 0;

  const nameOf = (key: FeedKey) => key.slice(key.indexOf(":") + 1);
  // Que falle todo el pedido ya lo dice cada solapa que usa la historia.
  const failedNames = market.history.status === "error" ? [] : failedKeys.map(nameOf);
  const missingNames = missingKeys.filter((k) => !failedKeys.includes(k) && book.holdings.some((h) => h.feedKey === k)).map(nameOf);
  const seriesIssue = [
    failedNames.length > 0 ? `No se pudo bajar la historia de ${listNames(failedNames)}: se vuelve a pedir en media hora o al recargar.` : "",
    missingNames.length > 0 ? `Sin historia de precios: ${listNames(missingNames)}. ${missingNames.length === 1 ? "No entra" : "No entran"} en el rendimiento ni en el riesgo.` : "",
  ]
    .filter(Boolean)
    .join(" ");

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
          <div className="min-w-0 overflow-x-auto">
            <div role="tablist" aria-label="Secciones de cartera" className="flex w-max gap-1">
              {TABS.map(({ key, label }) => (
                <button
                  key={key}
                  id={`pf-tab-${key}`}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === key}
                  aria-controls="pf-panel"
                  onClick={() => openTab(key)}
                  className={`min-h-9 cursor-pointer rounded-lg px-3 lg:max-xl:px-2 text-[0.8125rem] font-medium transition-colors ${
                    activeTab === key
                      ? "accent-solid"
                      : "text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex shrink-0 gap-2 max-lg:order-first">
            <button
              id="pf-import"
              type="button"
              onClick={openImport}
              className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-strong)] px-3 text-[0.8125rem] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)]"
            >
              <FileUp aria-hidden className="h-4 w-4" />
              Importar
            </button>
            <button
              id="pf-add-asset"
              type="button"
              onClick={() => setAssetForm({})}
              className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-3 text-[0.8125rem] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)]"
            >
              <Plus aria-hidden className="h-4 w-4" />
              Agregar
            </button>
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

      <MigrationBanner holdings={book.holdings} />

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
      {seriesIssue && (
        <p role="status" className="rounded-lg border border-[var(--signal-warn)] bg-[var(--signal-warn-soft)] px-3 py-2 text-[0.8125rem] text-[var(--ink-primary)]">
          {seriesIssue}
        </p>
      )}
      {needsFx && (
        <p role="alert" className="rounded-lg border border-[var(--signal-warn)] bg-[var(--signal-warn-soft)] px-3 py-2 text-[0.8125rem] text-[var(--ink-primary)]">
          <strong className="font-semibold">
            {liveFx.mep === null ? "No llegó el dólar MEP" : "No llegó el dólar CCL"}
            {book.withoutFx.length > 0 ? `: ${listNames(book.withoutFx)}.` : "."}
          </strong>{" "}
          Las conversiones que dependen de ese tipo de cambio se muestran sin dato hasta que vuelva.
        </p>
      )}
      {missingFxTickers.length > 0 && (
        <p role="status" className="rounded-lg border border-[var(--signal-warn)] bg-[var(--signal-warn-soft)] px-3 py-2 text-[0.8125rem] text-[var(--ink-primary)]">
          <strong className="font-semibold">Sin tipo de cambio histórico en operaciones: {listNames(missingFxTickers)}.</strong>{" "}
          El resultado en la otra moneda queda sin dato hasta cargar el MEP (o CCL en cable) de esas fechas.
        </p>
      )}
      {book.withoutPrice.length > 0 && (
        <p
          role="status"
          className="rounded-lg border border-[var(--signal-warn)] bg-[var(--signal-warn-soft)] px-3 py-2 text-[0.8125rem] text-[var(--ink-primary)]"
        >
          <strong className="font-semibold">
            {market.quotesStatus === "loading" ? "Buscando el precio de " : "Sin precio: "}
            {listNames(book.withoutPrice)}.
          </strong>{" "}
          Mientras tanto {book.withoutPrice.length === 1 ? "no suma" : "no suman"} al total ni{" "}
          {book.withoutPrice.length === 1 ? "cuenta" : "cuentan"} en el resultado.
        </p>
      )}
      {outOfCatalog.length > 0 && (
        <p role="status" className="rounded-lg border border-[var(--signal-warn)] bg-[var(--signal-warn-soft)] px-3 py-2 text-[0.8125rem] text-[var(--ink-primary)]">
          <strong className="font-semibold">Fuera del catálogo: {listNames(outOfCatalog)}.</strong> La app no sabe cuánto {outOfCatalog.length === 1 ? "pagó" : "pagaron"}:
          no {outOfCatalog.length === 1 ? "cuenta" : "cuentan"} en la cartera ni en el resultado.
        </p>
      )}
      {oversoldTrades.length > 0 && (
        <p role="alert" className="rounded-lg border border-[var(--signal-warn)] bg-[var(--signal-warn-soft)] px-3 py-2 text-[0.8125rem] text-[var(--ink-primary)]">
          <strong className="font-semibold">Ventas por más de lo que tenías:</strong>{" "}
          {oversoldTrades
            .slice(0, 4)
            .map((o) => `${o.ticker} del ${formatDateAR(o.date)} (sobran ${formatNumberAR(o.excessVN, 0)})`)
            .join(", ")}
          {oversoldTrades.length > 4 ? ` y ${oversoldTrades.length - 4} más` : ""}. Lo que sobra no se cuenta: revisá si
          falta cargar una compra.
        </p>
      )}

      <div id="pf-panel" role="tabpanel" aria-labelledby={`pf-tab-${activeTab}`}>
        {activeTab === "resumen" && (
          <OverviewTab
            {...tabProps}
            todayISO={todayISO}
            moneyMarketFunds={moneyMarketFunds}
            onDeposit={openDeposit}
            onImport={openImport}
            onAddAsset={() => setAssetForm({})}
          />
        )}
        {activeTab === "tenencias" && (
          <HoldingsTab
            {...tabProps}
            onEditCost={setCostOf}
            onRemovePosition={removeHolding}
            onImport={openImport}
            onAddAsset={() => setAssetForm({})}
          />
        )}
        {activeTab === "rendimiento" && (
          <PerformanceTab
            {...tabProps}
            {...benchmarkProps}
            ustCurve={ustCurve}
            onDeposit={openDeposit}
            onSaveBenchmarks={(custom) => saveBenchmarks({ ...parseBenchmarks(readRawBenchmarks()), custom })}
          />
        )}
        {activeTab === "composicion" && <AllocationTab {...tabProps} moneyMarketFunds={moneyMarketFunds} />}
        {activeTab === "riesgo" && <RiskTab {...tabProps} {...benchmarkProps} onOpenImpact={onOpenImpact} />}
        {activeTab === "cobros" && (
          <PortfolioCashflowPanel
            trades={trades}
            positions={positions}
            valuations={valuations}
            valuationDateISO={valuationDateISO}
            mepRate={liveFx.mep}
            onSelectBond={onSelectBond}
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
            onEventKind={setEventKind}
            focusEvent={isDepositing}
            onImport={openImport}
            onOpenSettings={onOpenSettings}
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
      />
      {costOf && (
        <CostEditor holding={costOf} positions={positions} assets={storedAssets} liveMep={liveFx.mep} onClose={() => setCostOf(null)} />
      )}
    </section>
  );
}
