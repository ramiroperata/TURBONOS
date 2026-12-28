"use client";

import type { EquityCurrency } from "@/engine/equity/periodReturns";
import { EQUITY_CURRENCIES } from "@/engine/equity/periodReturns";
import { isCovered as hasValuation } from "@/lib/equity/companies";
import { STOCK_LISTINGS } from "@/lib/equity/catalog";
import { cedearOf } from "@/lib/equity/cedears";
import { Segmented } from "../macro/parts";
import { BalanceChangesCard } from "./company/BalanceChangesCard";
import { CompanyLine, CompanySummary, ForeignSourceNote } from "./company/CompanySummary";
import { EquityChart } from "./EquityChart";
import { NoData } from "./equityParts";
import { missingCedearFx } from "./ImpliedFxCards";
import { MarketGlanceCard, PriceNotes, ReturnsCard, YearRangeCard } from "./MarketCards";
import { PriceBlock } from "./PriceBlock";
import { ratioText } from "./RatioNotices";
import type { Paper } from "./usePaper";
import { PRICE_BASES } from "./useTotalReturn";

/** El precio, con la moneda y la base que mandan en toda la ficha. */
export function PaperPrice(props: { paper: Paper; onChangeCurrency: (currency: EquityCurrency) => void }) {
  const { list, symbol, view } = props.paper;
  return (
    <div className="min-w-0">
      <PriceWithControls {...props} />
      <ForeignSourceNote list={list} symbol={symbol} view={view} />
    </div>
  );
}

function PriceWithControls({ paper, onChangeCurrency }: { paper: Paper; onChangeCurrency: (currency: EquityCurrency) => void }) {
  const { row, symbol, market, fx, session, currency, dayPct, view, chosenBasis, setBasis, hasNoMarket } = paper;
  if (hasNoMarket) return <NoData text={`No responde ninguna fuente: no hay precio ni historia de ${symbol} para mostrar.`} onRetry={market.refresh} />;
  return (
    <PriceBlock
      row={row}
      dayPct={dayPct}
      market={market}
      fx={fx}
      session={session}
      company={<CompanyLine view={view} ccl={fx.ccl} />}
      controls={
        <div className="flex flex-wrap gap-2">
          <Segmented label="Retornos y gráfico con dividendos o solo con el precio" options={PRICE_BASES} value={chosenBasis} onChange={setBasis} />
          <Segmented label="Moneda de los retornos, el gráfico y el rango" options={EQUITY_CURRENCIES} value={currency} onChange={onChangeCurrency} />
        </div>
      }
    />
  );
}

/** El gráfico de precios del papel. En el resumen va sin las herramientas de análisis. */
export function PaperChart({ paper, isSimple, className }: { paper: Paper; isSimple?: boolean; className?: string }) {
  const { key, symbol, list, table, references, adjusted, points, currency, events, drawn, emptyText, chartIssue, adjustments, session } = paper;
  return (
    <EquityChart
      key={key}
      symbol={symbol}
      panel={table}
      references={references}
      points={adjusted ?? points}
      isTotalReturn={adjusted !== null}
      currency={currency}
      events={events}
      cerDate={drawn?.today.cer != null ? drawn.today.date : null}
      emptyText={emptyText}
      issue={chartIssue}
      isSimple={isSimple}
      notes={<PriceNotes symbol={symbol} list={list} feedKey={key} adjustments={adjustments} points={points} sessionISO={session.iso} />}
      className={className}
    />
  );
}

const COVERED = STOCK_LISTINGS.filter((s) => hasValuation("stocks", s.ticker)).length;

/** Lo que hay que saber de un papel de un vistazo. Es lo único del panel lateral y la primera solapa de la página. */
export function SummaryTab({ paper }: { paper: Paper }) {
  const { row, symbol, list, fx, session, currency, view, total, status, returns, returnsBasis, leftOut, chosenBasis, points, multiples, adr, hasNoMarket } = paper;
  const isCedear = list === "cedears";
  const terms = isCedear ? cedearOf(symbol)?.ratios.findLast(({ from }) => from === null || from <= session.iso) : undefined;
  return (
    <>
      {view.isCovered && (
        <div className="min-w-0 empty:hidden @4xl:col-span-3">
          <CompanySummary view={view} points={multiples.points} />
        </div>
      )}
      {!hasNoMarket && (
        <>
          <ReturnsCard returns={returns} currency={currency} status={status} basis={returnsBasis} isCedear={isCedear} leftOut={leftOut} issue={chosenBasis === "total" ? total.issue : null} />
          <PaperChart paper={paper} isSimple className="@4xl:col-span-2" />
        </>
      )}
      {view.isCovered ? <BalanceChangesCard view={view} sessionISO={session.iso} className={hasNoMarket ? "@4xl:col-span-3" : "@4xl:col-span-2"} /> : !hasNoMarket && <YearRangeCard points={points} currency={currency} status={status} />}
      {!hasNoMarket && (
        <MarketGlanceCard
          row={row}
          ccl={fx.ccl}
          ratio={terms ? ratioText(terms) : null}
          hasImplied={adr !== null || isCedear}
          why={isCedear ? missingCedearFx(symbol).why : "Falta el precio del ADR en Nueva York."}
          session={session}
          className={view.isCovered ? "" : "@4xl:col-span-2"}
        />
      )}
      {list === "stocks" && !view.isCovered && (
        <p className="px-1 text-[0.8125rem] leading-snug text-[var(--ink-secondary)] @4xl:col-span-3">
          Sin valuación ni resultados: los balances de {symbol} no están cargados. La app cubre {COVERED} acciones.
        </p>
      )}
    </>
  );
}
