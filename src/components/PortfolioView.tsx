"use client";

import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { FileUp, Plus } from "lucide-react";
import { bondKey, buildPortfolioBook, sessionVolumes } from "@/engine/portfolio/book";
import { feedKeyOf } from "@/engine/portfolio/performance";
import { BENCHMARK_PRESETS, benchmarkFeedKeys } from "@/engine/portfolio/returnPanel";
import { computePortfolioLedgerAnalytics } from "@/engine/portfolioEngine";
import { CORPORATE_SUBTYPE } from "@/lib/corporateBonds";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import { parsePortfolioAssets, readRawPortfolioAssets, updatePortfolioAssets } from "@/lib/portfolio/assetsStorage";
import { parseBenchmarks, readRawBenchmarks, saveBenchmarks } from "@/lib/portfolio/benchmarksStorage";
import { cclLookup, mepLookup, useMepHistory } from "@/lib/portfolio/useMepHistory";
import { usePortfolioMarket } from "@/lib/portfolio/usePortfolioMarket";
import { clearStorageWriteError, getLastStorageWriteError, subscribeStorage } from "@/lib/storage";
import type { AssetPosition, Benchmark, BookHolding, FeedKey } from "@/types/portfolio";
import type {
  BondCatalogItem,
  BondValuation,
  HistoricalPoint,
  LiveFxSnapshot,
  MarketQuote,
  PortfolioPosition,
  PortfolioTrade,
  RemDefaults,
  RofexApiResponse,
  ScenarioAssumptions,
} from "@/types/turbonos";
import { PortfolioCashflowPanel } from "./PortfolioCashflowPanel";
import { AllocationTab } from "./portfolio/AllocationTab";
import { AssetForm, CostEditor } from "./portfolio/AssetForm";
import type { PortfolioTab, PortfolioTabProps } from "./portfolio/context";
import { HoldingsTab } from "./portfolio/HoldingsTab";
import { ImportDialog } from "./portfolio/ImportDialog";
import { OperationsTab } from "./portfolio/OperationsTab";
import { OverviewTab } from "./portfolio/OverviewTab";
import { PerformanceTab } from "./portfolio/PerformanceTab";
import { RiskTab } from "./portfolio/RiskTab";

interface PortfolioViewProps {
  positions: PortfolioPosition[];
  trades: PortfolioTrade[];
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
  onUpsertPosition: (pos: PortfolioPosition) => void;
  onRemovePosition: (id: string) => void;
  onAddTrade: (trade: PortfolioTrade) => void;
  onRemoveTrade: (id: string) => void;
  onOpenSettings?: () => void;
  onSelectBond: (ticker: string) => void;
  /** En Macro: cuánto mueve cada dato a los bonos y a esta cartera. */
  onOpenImpact: () => void;
}

const getServerNull = () => null;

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
/** Lo más que se le pide de una vez a la historia de precios. Una cartera normal no llega. */
const MAX_HISTORY_KEYS = 60;

/**
 * Cartera: junta lo guardado en el navegador con los precios y la historia, arma un solo libro y se
 * lo pasa a cada solapa.
 */
export function PortfolioView({
  positions,
  trades,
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
  onUpsertPosition,
  onRemovePosition,
  onAddTrade,
  onRemoveTrade,
  onOpenSettings,
  onSelectBond,
  onOpenImpact,
}: PortfolioViewProps) {
  const [activeTab, setActiveTab] = useState<PortfolioTab>("resumen");
  const [importOpen, setImportOpen] = useState(false);
  const [assetForm, setAssetForm] = useState<{ initial?: AssetPosition } | null>(null);
  const [costOf, setCostOf] = useState<BookHolding | null>(null);

  const rawAssets = useSyncExternalStore(subscribeStorage, readRawPortfolioAssets, getServerNull);
  const assets = useMemo(() => parsePortfolioAssets(rawAssets), [rawAssets]);
  const rawBenchmarks = useSyncExternalStore(subscribeStorage, readRawBenchmarks, getServerNull);
  const savedBenchmarks = useMemo(() => parseBenchmarks(rawBenchmarks), [rawBenchmarks]);
  const storageError = useSyncExternalStore(subscribeStorage, getLastStorageWriteError, getServerNull);
  const benchmarks = useMemo<Benchmark[]>(() => [...BENCHMARK_PRESETS, ...savedBenchmarks.custom], [savedBenchmarks]);

  // Qué precios y qué historia hacen falta sale de lo cargado, no del libro: el libro los necesita.
  const wanted = useMemo(() => {
    const corporates = new Set(catalog.filter((b) => b.subType === CORPORATE_SUBTYPE).map((b) => b.ticker));
    const lots = [...assets.positions, ...[...assets.trades].reverse()];
    const keys = new Set<FeedKey>();
    const add = (key: string) => {
      const feed = feedKeyOf(key, catalog);
      if (feed) keys.add(feed);
    };
    // Primero los benchmarks: de ahí salen también las betas de los escenarios.
    for (const key of benchmarkFeedKeys(benchmarks)) keys.add(key);
    for (const p of positions) add(bondKey(p.ticker, p.species, corporates.has(p.ticker)));
    for (const l of lots) add(`${l.assetClass}:${l.symbol}`);
    for (const t of [...trades].reverse()) add(bondKey(t.ticker, t.species, corporates.has(t.ticker)));
    const symbolsOf = (match: (assetClass: string) => boolean) => [
      ...new Set(lots.filter((l) => match(l.assetClass)).map((l) => l.symbol)),
    ];
    return {
      symbols: symbolsOf((c) => c === "stock" || c === "cedear"),
      funds: symbolsOf((c) => c === "fci"),
      keys: [...keys].slice(0, MAX_HISTORY_KEYS),
    };
  }, [assets, positions, trades, catalog, benchmarks]);
  const market = usePortfolioMarket({ ...wanted, enabled: true });
  const { panel, splits } = market.history;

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
        adjustments: splits.adjustments,
        sessionVolumes: volumes,
        liveFx,
        officialFx,
        dateISO: valuationDateISO,
      }),
    [ledger, trades, valuations, quotes, assets, market.quotes, market.funds, splits, volumes, liveFx, officialFx, valuationDateISO]
  );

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

  const openImport = () => setImportOpen(true);
  const removeHolding = (h: BookHolding) => {
    // Una tenencia que sale de operaciones se corrige en el historial: no hay una sola línea para borrar.
    if (h.fromTrades || !h.positionId) {
      setActiveTab("operaciones");
      return;
    }
    if (h.holdingClass === "bond" || h.holdingClass === "on") onRemovePosition(h.positionId);
    else updatePortfolioAssets((c) => ({ ...c, positions: c.positions.filter((p) => p.id !== h.positionId) }));
  };

  const tabProps: PortfolioTabProps = {
    book,
    history: market.history,
    valuations,
    catalog,
    liveFx,
    rem,
    globalScenario,
    rofexData,
    onSelectBond,
    onOpenTab: setActiveTab,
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

  return (
    <section aria-label="Cartera" className="space-y-4">
      <div className="flex flex-col gap-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-2 shadow-[var(--shadow-card)] lg:flex-row lg:items-center lg:justify-between">
        <h2 className="sr-only">Cartera</h2>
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
                onClick={() => setActiveTab(key)}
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
            Importar de Cocos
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
        </div>
      </div>

      {storageError !== null && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--signal-neg)] bg-[var(--signal-neg-soft)] px-3 py-2 text-[0.8125rem] text-[var(--ink-primary)]"
        >
          <span>
            <strong className="font-semibold">
              {storageError.kind === "quota"
                ? "El almacenamiento del navegador está lleno:"
                : "No se pudo guardar en este navegador:"}
            </strong>{" "}
            el último cambio no quedó guardado. Bajá un respaldo JSON desde Operaciones antes de cerrar la pestaña.
          </span>
          <span className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setActiveTab("operaciones")}
              className="cursor-pointer font-medium underline underline-offset-4 hover:opacity-80"
            >
              Ir a Operaciones
            </button>
            <button
              type="button"
              onClick={clearStorageWriteError}
              className="cursor-pointer text-[var(--ink-secondary)] underline underline-offset-4 hover:text-[var(--ink-primary)]"
            >
              Descartar
            </button>
          </span>
        </div>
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
          <OverviewTab {...tabProps} moneyMarketFunds={moneyMarketFunds} onImport={openImport} onAddAsset={() => setAssetForm({})} />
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
            trades={trades}
            assets={assets}
            positions={positions}
            catalog={catalog}
            valuations={valuations}
            quotes={quotes}
            assetQuotes={market.quotes}
            universe={market.universe}
            liveFx={liveFx}
            sessionISO={valuationDateISO}
            todayISO={todayISO}
            onAddTrade={onAddTrade}
            onRemoveTrade={onRemoveTrade}
            onUpsertPosition={onUpsertPosition}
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
        positions={positions}
        trades={trades}
        assets={assets}
        fxMepAt={fxMepAt}
        fxCclAt={fxCclAt}
        todayISO={todayISO}
        splits={splits.adjustments}
      />
      <AssetForm
        open={assetForm !== null}
        onClose={() => setAssetForm(null)}
        universe={market.universe}
        initial={assetForm?.initial}
        liveMep={liveFx.mep}
      />
      {costOf && (
        <CostEditor holding={costOf} positions={positions} assets={assets} liveMep={liveFx.mep} onClose={() => setCostOf(null)} />
      )}
    </section>
  );
}
