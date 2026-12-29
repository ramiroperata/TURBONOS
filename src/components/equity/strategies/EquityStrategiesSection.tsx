"use client";

import { useMemo, useState } from "react";
import { withLiveSession } from "@/engine/equity/periodReturns";
import { priceSeries } from "@/engine/equity/priceSeries";
import type { LevelPoint } from "@/engine/equity/riskProfile";
import { buildScreenerRows, type ScreenerDividends } from "@/engine/equity/screener";
import type { MacroFactorInputItem } from "@/engine/equity/strategiesMacro";
import type { UnderlyingSpot } from "@/engine/equity/strategiesOptions";
import type { RegimeInputItem } from "@/engine/equity/strategiesRegime";
import { yearDividends } from "@/engine/equity/totalReturn";
import { SPY_SYMBOL } from "@/lib/equity/references";
import { perShareFactor } from "@/lib/equity/splits";
import { useCountryRisk, useEquityOptions, useInsiders, useScreener, useUsHistory } from "@/lib/equity/useCompany";
import type { EquityMarket } from "@/lib/equity/useEquityMarket";
import { moveTab } from "@/lib/tabKeys";
import type { EquityList, EquityRow } from "@/types/equity";
import type { EquityModel } from "@/types/equityData";
import type { FeedKey } from "@/types/portfolio";
import type { CompanyBonds } from "../company/companyParts";
import { CARD, type EquitySession } from "../equityParts";
import { ArbitrageTab } from "./ArbitrageTab";
import { CapitalStructureTab } from "./CapitalStructureTab";
import { FactorsTab } from "./FactorsTab";
import { MacroFactorTab } from "./MacroFactorTab";
import { OptionsTab } from "./OptionsTab";
import { PairsTab } from "./PairsTab";
import { RegimeEventsTab } from "./RegimeEventsTab";

type EquityStrategyTab = "arbitraje" | "pares" | "macro" | "capital" | "factores" | "regimen" | "opciones";

const SUB_TABS: ReadonlyArray<{ key: EquityStrategyTab; label: string }> = [
  { key: "arbitraje", label: "Arbitraje y Canje" },
  { key: "pares", label: "Pares Estadísticos" },
  { key: "macro", label: "Macro EMBI" },
  { key: "capital", label: "Acción vs ON" },
  { key: "factores", label: "Factores" },
  { key: "regimen", label: "Régimen y Eventos" },
  { key: "opciones", label: "Opciones BYMA" },
];

function livePricesOf(list: EquityList, market: EquityMarket): Partial<Record<FeedKey, number | null>> {
  const out: Partial<Record<FeedKey, number | null>> = {};
  if (!market.panel) return out;
  for (const [symbol, q] of Object.entries(market.panel.quotes)) {
    out[`${list}:${symbol}`] = q.last;
  }
  return out;
}

/** Sección Estrategias dentro de Acciones (Olas 1, 2 y 3). */
export function EquityStrategiesSection({
  stocks,
  cedears,
  stockRows,
  cedearRows,
  fx,
  session,
  bonds,
  caucionTnaPct = null,
  onOpen,
}: {
  stocks: EquityMarket;
  cedears: EquityMarket;
  stockRows: readonly EquityRow[];
  cedearRows: readonly EquityRow[];
  fx: { mep: number | null; ccl: number | null };
  session: EquitySession;
  bonds: CompanyBonds;
  caucionTnaPct?: number | null;
  onOpen: (symbol: string) => void;
}) {
  const [subTab, setSubTab] = useState<EquityStrategyTab>("arbitraje");

  // Cargar recursos bajo demanda según solapa (comparten caché global)
  const embi = useCountryRisk();
  const spy = useUsHistory(subTab === "macro" ? SPY_SYMBOL : null);
  const screener = useScreener();
  const insiders = useInsiders(subTab === "regimen");
  const optionsFeed = useEquityOptions(subTab === "opciones");

  const stocksPanel = useMemo(() => {
    if (!stocks.history) return null;
    return withLiveSession(stocks.history, {
      sessionISO: session.iso,
      prices: livePricesOf("stocks", stocks),
      mep: fx.mep,
      ccl: fx.ccl,
      cer: stocks.history.today.cer,
    });
  }, [stocks, session.iso, fx.mep, fx.ccl]);

  const cedearsPanel = useMemo(() => {
    if (!cedears.history) return null;
    return withLiveSession(cedears.history, {
      sessionISO: session.iso,
      prices: livePricesOf("cedears", cedears),
      mep: fx.mep,
      ccl: fx.ccl,
      cer: cedears.history.today.cer,
    });
  }, [cedears, session.iso, fx.mep, fx.ccl]);

  const { seriesByKey, availableSymbols } = useMemo(() => {
    const map = new Map<string, LevelPoint[]>();
    const symbols: Array<{ key: string; list: EquityList; symbol: string; label: string }> = [];

    if (stocksPanel) {
      for (const r of stockRows) {
        const pts = priceSeries(stocksPanel, r.key, "CCL").map((p) => ({ date: p.date, value: p.price }));
        if (pts.some((p) => p.value !== null)) {
          map.set(r.key, pts);
          symbols.push({ key: r.key, list: "stocks", symbol: r.symbol, label: `${r.symbol} (AR)` });
        }
      }
    }
    if (cedearsPanel) {
      for (const r of cedearRows) {
        const pts = priceSeries(cedearsPanel, r.key, "CCL").map((p) => ({ date: p.date, value: p.price }));
        if (pts.some((p) => p.value !== null)) {
          map.set(r.key, pts);
          if (!r.isThin) {
            symbols.push({ key: r.key, list: "cedears", symbol: r.symbol, label: `${r.symbol} (CEDEAR)` });
          }
        }
      }
    }
    symbols.sort((a, b) => a.label.localeCompare(b.label));
    return { seriesByKey: map, availableSymbols: symbols };
  }, [stocksPanel, cedearsPanel, stockRows, cedearRows]);

  const screenerRows = useMemo(() => {
    if (!screener.data) return [];
    const adjustments = stocks.history?.adjustments ?? [];
    const dividendsOf = (symbol: string, dividends: ScreenerDividends) => {
      const key: FeedKey = `stocks:${symbol}`;
      return (
        stocksPanel &&
        yearDividends(stocksPanel, dividends, (date) => perShareFactor(key, date, session.iso, adjustments), session.iso)
      );
    };
    return buildScreenerRows({
      papers: [...stockRows, ...cedearRows],
      data: screener.data,
      quotes: stocks.panel?.quotes ?? {},
      newYork: cedears.panel?.newYork ?? {},
      ccl: fx.ccl,
      sessionISO: session.iso,
      dividendsOf,
    });
  }, [screener.data, stocks.history, stocks.panel, stocksPanel, stockRows, cedearRows, cedears.panel, fx.ccl, session.iso]);

  const modelByKey = useMemo(() => {
    const map = new Map<string, EquityModel>();
    for (const c of screener.data?.companies ?? []) {
      map.set(`${c.list}:${c.symbol}`, c.model);
    }
    return map;
  }, [screener.data]);

  const macroItems = useMemo<MacroFactorInputItem[]>(() => {
    return stockRows.flatMap((r) => {
      const series = seriesByKey.get(r.key);
      if (!series) return [];
      return [
        {
          symbol: r.symbol,
          name: r.name,
          sector: r.sector,
          isMerval: r.isLeader,
          isThin: r.isThin,
          seriesUsdCcl: series,
        },
      ];
    });
  }, [stockRows, seriesByKey]);

  const mervalRegimeItems = useMemo<RegimeInputItem[]>(() => {
    return stockRows.flatMap((r) => {
      if (!r.isLeader) return [];
      const series = seriesByKey.get(r.key);
      if (!series) return [];
      return [
        {
          key: r.key,
          list: r.list,
          symbol: r.symbol,
          name: r.name,
          sector: r.sector,
          isThin: r.isThin,
          normalUsd: r.normalUsd,
          seriesUsd: series,
        },
      ];
    });
  }, [stockRows, seriesByKey]);

  const cedearRegimeItems = useMemo<RegimeInputItem[]>(() => {
    return cedearRows.flatMap((r) => {
      if (r.isThin) return [];
      const series = seriesByKey.get(r.key);
      if (!series) return [];
      return [
        {
          key: r.key,
          list: r.list,
          symbol: r.symbol,
          name: r.name,
          sector: r.sector,
          isThin: r.isThin,
          normalUsd: r.normalUsd,
          seriesUsd: series,
        },
      ];
    });
  }, [cedearRows, seriesByKey]);

  const spotsBySymbol = useMemo(() => {
    const map = new Map<string, UnderlyingSpot>();
    for (const r of stockRows) {
      map.set(r.symbol, { symbol: r.symbol, last: r.last, bid: r.bid, ask: r.ask });
    }
    return map;
  }, [stockRows]);

  const arsSeriesBySymbol = useMemo(() => {
    const map = new Map<string, LevelPoint[]>();
    if (!stocksPanel) return map;
    for (const r of stockRows) {
      const pts = priceSeries(stocksPanel, r.key, "ARS").map((p) => ({ date: p.date, value: p.price }));
      if (pts.some((p) => p.value !== null)) map.set(r.symbol, pts);
    }
    return map;
  }, [stocksPanel, stockRows]);

  const embiLevels = useMemo<LevelPoint[]>(
    () => (embi.data?.points ?? []).map(([date, value]) => ({ date, value })),
    [embi.data]
  );

  const spyLevels = useMemo<LevelPoint[]>(() => {
    const s = spy.data?.series[0];
    if (!s) return [];
    return s.dates.map((date, i) => ({ date, value: s.values[i] ?? null }));
  }, [spy.data]);

  return (
    <div className="space-y-3.5">
      <div className={`${CARD} overflow-x-auto p-2`}>
        <div
          role="tablist"
          aria-label="Estrategias cuantitativas de Acciones"
          onKeyDown={(e) => moveTab(e, SUB_TABS.map((t) => t.key), subTab, setSubTab)}
          className="flex w-max gap-1"
        >
          {SUB_TABS.map(({ key, label }) => (
            <button
              key={key}
              id={`eq-strat-tab-${key}`}
              type="button"
              role="tab"
              aria-selected={subTab === key}
              aria-controls="eq-strat-panel"
              tabIndex={subTab === key ? 0 : -1}
              onClick={() => setSubTab(key)}
              className={`min-h-9 cursor-pointer rounded-lg px-3 text-[0.8125rem] font-medium transition-colors ${
                subTab === key
                  ? "accent-solid"
                  : "text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div id="eq-strat-panel" role="tabpanel" aria-labelledby={`eq-strat-tab-${subTab}`}>
        {subTab === "arbitraje" ? (
          <ArbitrageTab
            stocks={stocks}
            cedears={cedears}
            stockRows={stockRows}
            cedearRows={cedearRows}
            fx={fx}
            session={session}
            caucionTnaPct={caucionTnaPct}
            onOpen={onOpen}
          />
        ) : subTab === "pares" ? (
          <PairsTab
            seriesByKey={seriesByKey}
            availableSymbols={availableSymbols}
            isLoading={stocks.historyStatus === "loading" || cedears.historyStatus === "loading"}
            onOpen={onOpen}
          />
        ) : subTab === "macro" ? (
          <MacroFactorTab
            items={macroItems}
            embi={embiLevels}
            spy={spyLevels}
            isLoading={stocks.historyStatus === "loading" || embi.status === "loading" || spy.status === "loading"}
            onOpen={onOpen}
          />
        ) : subTab === "capital" ? (
          <CapitalStructureTab
            bonds={bonds}
            screenerRows={screenerRows}
            isLoading={screener.status === "loading" || bonds.status === "loading"}
            onOpen={onOpen}
          />
        ) : subTab === "factores" ? (
          <FactorsTab
            screenerRows={screenerRows}
            modelByKey={modelByKey}
            seriesByKey={seriesByKey}
            isLoading={screener.status === "loading" || stocks.historyStatus === "loading"}
            onOpen={onOpen}
          />
        ) : subTab === "regimen" ? (
          <RegimeEventsTab
            mervalItems={mervalRegimeItems}
            cedearItems={cedearRegimeItems}
            insiderTrades={insiders.data?.trades ?? []}
            dividendsBySymbol={screener.data?.dividends ?? {}}
            sessionISO={session.iso}
            isLoading={stocks.historyStatus === "loading" || cedears.historyStatus === "loading"}
            onOpen={onOpen}
          />
        ) : (
          <OptionsTab
            options={optionsFeed.data?.options ?? []}
            spotsBySymbol={spotsBySymbol}
            arsSeriesBySymbol={arsSeriesBySymbol}
            todayISO={session.iso}
            caucionTnaPct={caucionTnaPct}
            issue={optionsFeed.data?.issue ?? null}
            isLoading={optionsFeed.status === "loading"}
            onOpen={onOpen}
          />
        )}
      </div>
    </div>
  );
}
