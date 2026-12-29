"use client";

import { useMemo, useState } from "react";
import { withLiveSession } from "@/engine/equity/periodReturns";
import { priceSeries } from "@/engine/equity/priceSeries";
import type { LevelPoint } from "@/engine/equity/riskProfile";
import type { MacroFactorInputItem } from "@/engine/equity/strategiesMacro";
import { SPY_SYMBOL } from "@/lib/equity/references";
import { useCountryRisk, useUsHistory } from "@/lib/equity/useCompany";
import type { EquityMarket } from "@/lib/equity/useEquityMarket";
import { moveTab } from "@/lib/tabKeys";
import type { EquityList, EquityRow } from "@/types/equity";
import type { FeedKey } from "@/types/portfolio";
import { CARD, type EquitySession } from "../equityParts";
import { ArbitrageTab } from "./ArbitrageTab";
import { MacroFactorTab } from "./MacroFactorTab";
import { PairsTab } from "./PairsTab";

type EquityStrategyTab = "arbitraje" | "pares" | "macro";

const SUB_TABS: ReadonlyArray<{ key: EquityStrategyTab; label: string }> = [
  { key: "arbitraje", label: "Arbitraje y Canje" },
  { key: "pares", label: "Pares Estadísticos" },
  { key: "macro", label: "Macro EMBI" },
];

function livePricesOf(list: EquityList, market: EquityMarket): Partial<Record<FeedKey, number | null>> {
  const out: Partial<Record<FeedKey, number | null>> = {};
  if (!market.panel) return out;
  for (const [symbol, q] of Object.entries(market.panel.quotes)) {
    out[`${list}:${symbol}`] = q.last;
  }
  return out;
}

/** Sección Estrategias dentro de Acciones (Ola 1: microestructura local, pares cointegrados y modelo macro EMBI). */
export function EquityStrategiesSection({
  stocks,
  cedears,
  stockRows,
  cedearRows,
  fx,
  session,
  onOpen,
}: {
  stocks: EquityMarket;
  cedears: EquityMarket;
  stockRows: readonly EquityRow[];
  cedearRows: readonly EquityRow[];
  fx: { mep: number | null; ccl: number | null };
  session: EquitySession;
  onOpen: (symbol: string) => void;
}) {
  const [subTab, setSubTab] = useState<EquityStrategyTab>("arbitraje");

  // Solo pedir EMBI y SPY cuando se abre la solapa Macro
  const embi = useCountryRisk();
  const spy = useUsHistory(subTab === "macro" ? SPY_SYMBOL : null);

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
            onOpen={onOpen}
          />
        ) : subTab === "pares" ? (
          <PairsTab
            seriesByKey={seriesByKey}
            availableSymbols={availableSymbols}
            isLoading={stocks.historyStatus === "loading" || cedears.historyStatus === "loading"}
            onOpen={onOpen}
          />
        ) : (
          <MacroFactorTab
            items={macroItems}
            embi={embiLevels}
            spy={spyLevels}
            isLoading={stocks.historyStatus === "loading" || embi.status === "loading" || spy.status === "loading"}
            onOpen={onOpen}
          />
        )}
      </div>
    </div>
  );
}
