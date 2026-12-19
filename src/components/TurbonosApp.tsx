"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { BarChart3, Calendar, RefreshCw } from "lucide-react";
import type {
  BondCatalogItem,
  MacroApiResponse,
  MarketQuote,
  PriceMode,
  PricesApiResponse,
  RemDefaults,
  ScenarioAssumptions,
  TickerOverride,
} from "@/types/turbonos";
import {
  applyLiveMacroAnchor,
  getSettlementDateTPlus1,
  getTodayBuenosAiresISO,
  valuateCatalog,
} from "@/engine/dcfEngine";
import {
  clearGlobalScenario,
  parseGlobalScenario,
  parseOverridesByTicker,
  readPriceMode,
  readRawGlobalScenario,
  readRawOverridesByTicker,
  saveGlobalScenario,
  saveOverridesByTicker,
  savePriceMode,
  subscribeStorage,
} from "@/lib/storage";
import { formatDateAR, formatNumberAR, formatPct, formatTimeAR } from "@/lib/format";
import { GlobalScenarioPanel } from "./GlobalScenarioPanel";
import { ValuationTable } from "./ValuationTable";
import { BondDetailDrawer } from "./BondDetailDrawer";
import { UpsideComparisonChart } from "./Charts";

interface TurbonosAppProps {
  remDefaults: RemDefaults;
  catalog: BondCatalogItem[];
  initialValuationDateISO: string;
}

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

  const effectiveRem = useMemo(
    () => applyLiveMacroAnchor(remDefaults, macroData, valuationDateISO),
    [remDefaults, macroData, valuationDateISO]
  );

  const globalScenario = useMemo(
    () => parseGlobalScenario(rawGlobal, effectiveRem),
    [rawGlobal, effectiveRem]
  );
  const overridesByTicker = useMemo(
    () => parseOverridesByTicker(rawOverrides),
    [rawOverrides]
  );

  const [quotes, setQuotes] = useState<Record<string, MarketQuote>>({});
  const [feedSource, setFeedSource] = useState<string>("data912");
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [isLoadingQuotes, setIsLoadingQuotes] = useState<boolean>(true);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [selectedTicker, setSelectedTicker] = useState<string | null>(null);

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

  const handleManualRefresh = useCallback(() => {
    setIsLoadingQuotes(true);
    void loadPricesFromApi();
  }, [loadPricesFromApi]);

  const handleUpdateGlobal = useCallback((next: ScenarioAssumptions) => {
    saveGlobalScenario(next);
  }, []);

  const handleRestoreRem = useCallback(() => {
    clearGlobalScenario();
  }, []);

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

  // Recálculo DCF Nominal 100% en cliente (0 ms)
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
      }),
    [
      catalog,
      effectiveRem,
      globalScenario,
      overridesByTicker,
      quotes,
      priceMode,
      valuationDateISO,
    ]
  );

  const selectedValuation = useMemo(
    () =>
      selectedTicker
        ? (valuations.find((v) => v.bond.ticker === selectedTicker) ?? null)
        : null,
    [valuations, selectedTicker]
  );

  const headerCerValue = macroData?.cer.value ?? effectiveRem.cerCurrent;
  const headerCerDate = macroData?.cer.date ?? effectiveRem.asOfDate;
  const headerTamarValue =
    macroData?.tamarTNA.value ?? effectiveRem.monthly[0]?.tamarTNA ?? 0;
  const headerTamarDate = macroData?.tamarTNA.date ?? effectiveRem.asOfDate;
  const headerFxValue =
    macroData?.fxA3500?.value ?? effectiveRem.fxA3500Current;
  const headerFxDate = macroData?.fxA3500?.date ?? effectiveRem.asOfDate;
  const macroSourceLabel =
    macroData?.source === "bcra" ? "BCRA" : macroData?.source === "fallback" ? "REM ref" : "REM";

  return (
    <div className="min-h-screen flex flex-col">
      {/* Header operacional limpio */}
      <header className="sticky top-0 z-30 border-b border-slate-200/90 bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex w-full max-w-7xl flex-wrap items-center justify-between gap-2.5 px-4 py-3 sm:px-6">
          <div className="flex items-baseline gap-3">
            <h1 className="text-lg font-bold tracking-[0.12em] text-slate-900">
              TURBONOS
            </h1>
            <span className="hidden text-xs font-medium text-slate-500 xl:inline">
              DCF Nominal · {catalog.length} Bonos (ARS / DL / USD)
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Indicadores macro en vivo (BCRA) */}
            <div
              id="header-macro-cer"
              title={`CER vigente (${macroSourceLabel}) · Fecha: ${formatDateAR(headerCerDate)}`}
              className="hidden items-center gap-1.5 rounded-lg border border-teal-200/80 bg-teal-50/50 px-2 py-1 text-xs text-teal-900 sm:flex"
            >
              <span className="text-[11px] font-medium text-teal-700">CER</span>
              <span className="font-mono font-semibold tabular-nums">
                {formatNumberAR(headerCerValue, 2)}
              </span>
            </div>

            <div
              id="header-macro-tamar"
              title={`TAMAR TNA bancos privados (${macroSourceLabel}) · Fecha: ${formatDateAR(headerTamarDate)}`}
              className="hidden items-center gap-1.5 rounded-lg border border-sky-200/80 bg-sky-50/50 px-2 py-1 text-xs text-[#0F4C81] sm:flex"
            >
              <span className="text-[11px] font-medium text-sky-700">TAMAR</span>
              <span className="font-mono font-semibold tabular-nums">
                {formatPct(headerTamarValue, 2)}
              </span>
            </div>

            <div
              id="header-macro-a3500"
              title={`TC Mayorista A3500 (${macroSourceLabel}) · Fecha: ${formatDateAR(headerFxDate)}`}
              className="hidden items-center gap-1.5 rounded-lg border border-amber-200/80 bg-amber-50/50 px-2 py-1 text-xs text-amber-900 md:flex"
            >
              <span className="text-[11px] font-medium text-amber-700">A3500</span>
              <span className="font-mono font-semibold tabular-nums">
                ${formatNumberAR(headerFxValue, 2)}
              </span>
            </div>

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
            <div className="hidden items-center gap-1.5 rounded-lg border border-slate-200/80 bg-slate-50/70 px-2 py-1 text-xs text-slate-600 lg:flex">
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

        {/* Panel superior colapsable — Capa 2 (Escenario Global) */}
        <GlobalScenarioPanel
          rem={effectiveRem}
          globalScenario={globalScenario}
          onUpdateGlobal={handleUpdateGlobal}
          onRestoreRem={handleRestoreRem}
        />

        {/* Tabla principal con 55 bonos, Bid/Ask + volúmenes + Long/Short Edge */}
        <ValuationTable
          valuations={valuations}
          selectedTicker={selectedTicker}
          priceMode={priceMode}
          isLoadingQuotes={isLoadingQuotes}
          onSelectBond={(ticker) => setSelectedTicker(ticker)}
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
      </main>

      {/* Panel lateral (Drawer) — Capa 3 (Override por Ticker) + Puntas Long/Short + Flujos Proyectados */}
      <BondDetailDrawer
        valuation={selectedValuation}
        globalScenario={globalScenario}
        tickerOverride={
          selectedValuation
            ? overridesByTicker[selectedValuation.bond.ticker]
            : undefined
        }
        onUpdateOverride={handleUpdateOverride}
        onClearOverride={handleClearOverride}
        onClose={() => setSelectedTicker(null)}
      />
    </div>
  );
}
