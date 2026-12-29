"use client";

import dynamic from "next/dynamic";
import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { buildEquityRows } from "@/engine/equity/equityRows";
import { getEquitySessionAR, getEquitySessionElapsedAR, getLatestSessionISO } from "@/lib/calendarAR";
import { STOCKS_WITH_ADR } from "@/lib/equity/catalog";
import { useEquityMarket } from "@/lib/equity/useEquityMarket";
import { parseEquityCurrency, readRawEquityCurrency, saveEquityCurrency } from "@/lib/equity/viewPrefs";
import { subscribeStorage } from "@/lib/storage";
import type { EquityList } from "@/types/equity";
import type { CompanyBonds } from "./company/companyParts";
import { ComparablesDates, ComparablesSection } from "./ComparablesSection";
import { INITIAL_COMPARABLES, type ComparablesPrefs } from "./comparablesSpec";
import { EquityHeader, EquitySectionTabs } from "./EquityHeader";
import { EquityPanelSection, INITIAL_FILTERS, type PanelFilters } from "./EquityPanelSection";
import { EQUITY_SECTIONS, sectionOfSymbol, type EquitySection } from "./equityLocation";
import { TableSkeleton, type EquitySession } from "./equityParts";
import { ScreenerSection } from "./ScreenerSection";
import { INITIAL_SCREENER, type ScreenerPrefs } from "./screenerSpec";
import { ImpliedFxSection, type ImpliedFxRow } from "./ImpliedFxSection";

export type { EquitySection };

const EquityDrawer = dynamic(() => import("./EquityDrawer").then((m) => m.EquityDrawer), { ssr: false });
const EquityStrategiesSection = dynamic(
  () => import("./strategies/EquityStrategiesSection").then((m) => m.EquityStrategiesSection),
  { ssr: false, loading: () => <TableSkeleton label="Cargando estrategias cuantitativas de Acciones" /> }
);
const InsidersView = dynamic(() => import("../InsidersView").then((m) => m.InsidersView), {
  ssr: false,
  loading: () => <TableSkeleton label="Cargando las compras y ventas de insiders" />,
});

export interface EquityViewProps {
  section: EquitySection;
  onChangeSection: (section: EquitySection) => void;
  /** Papel con la ficha abierta. */
  symbol: string | null;
  onOpenSymbol: (symbol: string | null) => void;
  fx: { mep: number | null; ccl: number | null };
  /** El dólar todavía no llegó: no es que falte. */
  isFxPending: boolean;
  /** CCL de cada bono de referencia: AL30 y GD30. */
  bondCcl: ReadonlyArray<{ ticker: string; ccl: number | null }>;
  todayISO: string;
  /** Las ONs con los precios de la app, para mostrar en cada ficha las de esa empresa. */
  bonds: CompanyBonds;
  /** TNA de caución en vivo para comparar tasa de lanzamiento cubierto y paridad en Opciones. */
  caucionTnaPct?: number | null;
  /** La ficha de una ON o de un emisor se abre encima de la del papel. */
  /** Para esconder la tira de secciones cuando el menú lateral ya las muestra. */
  tabsClassName?: string;
}

const SESSION_CHECK_MS = 30_000;
const subscribeClock = (onChange: () => void) => {
  const id = window.setInterval(onChange, SESSION_CHECK_MS);
  return () => window.clearInterval(id);
};
const getServerNull = () => null;

/** La rueda de acciones, que se vuelve a mirar sola: abre y cierra con la vista abierta. */
function useEquitySession(todayISO: string): EquitySession {
  const iso = useSyncExternalStore(subscribeClock, () => getLatestSessionISO(new Date()), () => todayISO);
  const isOpen = useSyncExternalStore(subscribeClock, () => getEquitySessionAR(new Date()) === "OPEN", () => false);
  const elapsed = useSyncExternalStore(subscribeClock, () => getEquitySessionElapsedAR(new Date()), () => 1);
  return useMemo(() => ({ iso, isOpen, elapsed }), [iso, isOpen, elapsed]);
}

/** Acciones: el panel, los CEDEARs, el buscador, las estrategias, los fundamentales, el dólar implícito y los insiders, con una sola ficha por papel. */
export function EquityView({ section, onChangeSection, symbol, onOpenSymbol, fx, isFxPending, bondCcl, todayISO, bonds, caucionTnaPct = null, tabsClassName }: EquityViewProps) {
  const session = useEquitySession(todayISO);
  const rawCurrency = useSyncExternalStore(subscribeStorage, readRawEquityCurrency, getServerNull);
  const currency = parseEquityCurrency(rawCurrency);
  const [filters, setFilters] = useState<Record<EquityList, PanelFilters>>(INITIAL_FILTERS);
  const [comparables, setComparables] = useState<ComparablesPrefs>(INITIAL_COMPARABLES);
  const [screener, setScreener] = useState<ScreenerPrefs>(INITIAL_SCREENER);
  /** Se vino a comparar desde su ficha: falta mostrar su fila. */
  const [comparedSymbol, setComparedSymbol] = useState<string | null>(null);
  const clearCompared = useCallback(() => setComparedSymbol(null), []);
  const compare = () => {
    setComparedSymbol(symbol);
    // Con otro sector elegido, su fila no estaría.
    setComparables((prefs) => ({ ...prefs, sector: null }));
    onChangeSection("fundamentales");
  };
  const hasReturns = section === "panel" || section === "cedears";

  const openList: EquityList = symbol !== null && (sectionOfSymbol(symbol) ?? section) === "cedears" ? "cedears" : "stocks";
  const isListNeeded = (list: EquityList) =>
    section === "buscador" ||
    section === "estrategias" ||
    (list === "cedears" ? section === "cedears" : section === "panel" || section === "fundamentales" || section === "dolar") || (symbol !== null && openList === list);
  const stocks = useEquityMarket("stocks", isListNeeded("stocks"));
  const cedears = useEquityMarket("cedears", isListNeeded("cedears"));

  const { mep, ccl } = fx;
  const common = useMemo(
    () => ({ currency, fx: { mep, ccl }, sessionISO: session.iso, isOpen: session.isOpen, elapsed: session.elapsed }),
    [currency, mep, ccl, session]
  );
  const stockRows = useMemo(
    () => buildEquityRows({ ...common, list: "stocks", panel: stocks.panel, history: stocks.history }),
    [common, stocks.panel, stocks.history]
  );
  const cedearRows = useMemo(
    () => buildEquityRows({ ...common, list: "cedears", panel: cedears.panel, history: cedears.history }),
    [common, cedears.panel, cedears.history]
  );
  const adrRows = useMemo(() => {
    const bySymbol = new Map(stockRows.map((r) => [r.symbol, r]));
    return STOCKS_WITH_ADR.flatMap(({ ticker, company, adr }): ImpliedFxRow[] => {
      if (!adr) return [];
      const row = bySymbol.get(ticker);
      return [
        {
          symbol: ticker,
          name: row?.name ?? company,
          localArs: row?.last ?? null,
          localDate: row?.priceDate ?? null,
          usSymbol: adr.symbol,
          usd: stocks.panel?.newYork[adr.symbol]?.last ?? null,
          ratio: adr.ratio,
          isRatioSourced: adr.source !== null,
          isThin: row?.isThin ?? false,
        },
      ];
    });
  }, [stockRows, stocks.panel]);

  const list: EquityList = section === "cedears" ? "cedears" : "stocks";
  const [market, rows] = list === "cedears" ? [cedears, cedearRows] : [stocks, stockRows];
  const openRows = openList === "cedears" ? cedearRows : stockRows;
  const { label } = EQUITY_SECTIONS.find((s) => s.id === section)!;

  return (
    <div className="flex min-w-0 flex-col gap-3.5">
      <EquitySectionTabs section={section} onChange={onChangeSection} className={tabsClassName} />
      {section === "insiders" ? (
        <InsidersView todayISO={todayISO} />
      ) : (
        <>
          <EquityHeader
            title={label}
            session={session}
            market={market}
            todayISO={todayISO}
            currency={hasReturns ? currency : null}
            onChangeCurrency={saveEquityCurrency}
            aside={section === "fundamentales" && <ComparablesDates ccl={ccl} isFxPending={isFxPending} sessionISO={session.iso} />}
          />
          {section === "dolar" ? (
            <ImpliedFxSection rows={adrRows} bondCcl={bondCcl} market={stocks} session={session} openSymbol={symbol} onOpen={onOpenSymbol} />
          ) : section === "estrategias" ? (
            <EquityStrategiesSection
              stocks={stocks}
              cedears={cedears}
              stockRows={stockRows}
              cedearRows={cedearRows}
              fx={fx}
              session={session}
              bonds={bonds}
              caucionTnaPct={caucionTnaPct}
              onOpen={onOpenSymbol}
            />
          ) : section === "buscador" ? (
            <ScreenerSection
              stocks={stocks}
              cedears={cedears}
              stockRows={stockRows}
              cedearRows={cedearRows}
              fx={fx}
              isFxPending={isFxPending}
              session={session}
              prefs={screener}
              onChangePrefs={setScreener}
              openKey={symbol === null ? null : `${openList}:${symbol}`}
              onOpen={onOpenSymbol}
            />
          ) : section === "fundamentales" ? (
            <ComparablesSection
              papers={stockRows}
              market={stocks}
              ccl={ccl}
              isFxPending={isFxPending}
              session={session}
              prefs={comparables}
              onChangePrefs={setComparables}
              openSymbol={symbol}
              comparedSymbol={comparedSymbol}
              onFound={clearCompared}
              onOpen={onOpenSymbol}
            />
          ) : (
            <EquityPanelSection
              key={list}
              list={list}
              rows={rows}
              market={market}
              session={session}
              currency={currency}
              fx={fx}
              bondCcl={bondCcl}
              filters={filters[list]}
              onChangeFilters={(next) => setFilters((all) => ({ ...all, [list]: next }))}
              openSymbol={symbol}
              onOpen={onOpenSymbol}
            />
          )}
        </>
      )}
      {symbol !== null && (
        <EquityDrawer
          row={openRows.find((r) => r.symbol === symbol) ?? null}
          symbol={symbol}
          list={openList}
          market={openList === "cedears" ? cedears : stocks}
          fx={fx}
          currency={currency}
          onChangeCurrency={saveEquityCurrency}
          session={session}
          bonds={bonds}
          onOpenComparables={compare}
          onClose={() => onOpenSymbol(null)}
        />
      )}
    </div>
  );
}
