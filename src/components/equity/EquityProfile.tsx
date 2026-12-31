"use client";

import { useMemo, type ReactNode } from "react";
import { returnOnEquityPct } from "@/engine/equity/bankMetrics";
import { buildEquityRows } from "@/engine/equity/equityRows";
import { newYorkSymbol } from "@/lib/equity/cedears";
import { hasValuationHistory } from "@/lib/equity/companies";
import { useCompanyEvents, useCompanyInsiders } from "@/lib/equity/useCompany";
import { formatDateAR, formatPct } from "@/lib/format";
import type { PriceAdjustment } from "@/types/portfolio";
import { MacroCard } from "../macro/parts";
import { HowItWorks } from "../macro/TrendBlock";
import { NextEventLines } from "./company/BalanceChangesCard";
import { BankCard } from "./company/BankCard";
import { NO_DATA, timesText } from "./company/companyFormat";
import { PairedFigures } from "./company/companyParts";
import { FreeCashFlowCard, RoicCard } from "./company/CashFlowCards";
import { DebtCard } from "./company/DebtCard";
import { InsidersCard } from "./company/InsidersCard";
import { NewsCard } from "./company/NewsCard";
import { AccountingChecksCard, BankOperationsCard, DuPontCard, SolvencyCard } from "./company/QualityCards";
import { EntryValuationScatterCard } from "./company/EntryValuationScatterCard";
import { ReverseDcfCard } from "./company/ReverseDcfCard";
import { ReverseResidualIncomeCard } from "./company/ReverseResidualIncomeCard";
import { hasResidualIncome } from "@/engine/equity/reverseResidualIncome";
import type { ReturnPoint } from "@/engine/equity/entryValuationReturn";
import { ResultsCard } from "./company/ResultsCard";
import { StatementsCard } from "./company/StatementsCard";
import { ValuationBandsCard } from "./company/ValuationBandsCard";
import { CompanyValueCard, MultiplesCard } from "./company/ValuationCards";
import { CedearDividendsCard, StockDividendsCard } from "./DividendsCard";
import { CARD, NoData, RetryNotice } from "./equityParts";
import { AdrCard, CedearCard } from "./ImpliedFxCards";
import { LiquidityCard, YearRangeCard } from "./MarketCards";
import { PeersCard } from "./PeersCard";
import { panelProps, ProfileTabs } from "./ProfileTabs";
import { tabsFor, useProfileTab, type ProfileTab } from "./profileTabs";
import { RiskCard } from "./RiskCard";
import { PaperChart, PaperPrice, SummaryTab } from "./SummaryTab";
import { usePaper, type Paper, type PaperProps } from "./usePaper";

const WIDE = "@4xl:col-span-3";
const NO_ADJUSTMENTS: readonly PriceAdjustment[] = [];
const NO_POINTS: never[] = [];

/** Mientras no llegan los balances, o si no llegaron. */
function BalancesPending({ paper: { view, symbol } }: { paper: Paper }) {
  const { company } = view;
  return company.status === "error" ? (
    <div className={WIDE}>
      <RetryNotice text={`No llegaron los balances de ${symbol}.`} onRetry={company.refresh} />
    </div>
  ) : (
    <div role="status" className={`${CARD} ${WIDE} h-96 p-4 motion-safe:animate-pulse`}>
      <span className="sr-only">Cargando los balances</span>
      <div className="h-5 w-56 rounded bg-[var(--surface-subtle)]" />
    </div>
  );
}

/** En un banco el patrimonio es el negocio: el P/B se lee junto con lo que gana sobre ese patrimonio. */
function BookAndReturnCard({ paper: { view, multiples } }: { paper: Paper }) {
  const { structure, accounts } = view;
  if (!structure || !accounts) return null;
  const roe = returnOnEquityPct(accounts);
  const pb = structure.multiples.pb.value;
  const isReal = structure.base === "ARS";
  return (
    <MacroCard id="ficha-pb-roe" title="P/B y ROE" note={`Con el balance al ${formatDateAR(structure.closeISO)}.`}>
      <PairedFigures
        items={[
          { label: "P/B", value: timesText(pb, 2), hint: `lo que se paga por cada ${isReal ? "peso" : "dólar"} de patrimonio` },
          { label: isReal ? "ROE real" : "ROE", value: roe === null ? NO_DATA : formatPct(roe, 1), hint: "12 meses, sobre el patrimonio promedio" },
        ]}
      />
      <HowItWorks>
        {isReal && "El ROE ya descuenta la inflación: no se compara con uno nominal ni con el de un banco de afuera. "}
        {multiples.points.length > 0 && "La historia del P/B está arriba."}
      </HowItWorks>
    </MacroCard>
  );
}

function ValuationTab({ paper, onOpenPaper }: { paper: Paper; onOpenPaper: (symbol: string) => void }) {
  const { symbol, list, view, fx, session, context, currency, market, multiples, isLoadingPrices, total, pointsCcl, pointsReal, returnsBasis } = paper;
  const { structure, model, company, accounts, isUs } = view;
  const isLocal = list === "stocks";
  const hasBookCard = model === "banco" || model === "aseguradora";
  const isFinancial = hasBookCard || model === "mercado";
  const nySymbol = list === "cedears" ? newYorkSymbol(symbol) : null;
  const abroad = nySymbol ? (market.panel?.newYork[nySymbol]?.last ?? null) : null;
  const liveUsd = structure?.priceCurrency === "USD" ? structure.price : abroad;
  // Los pares salen del mismo panel que la tabla de Fundamentales: el mismo precio da el mismo múltiplo.
  const papers = useMemo(() => (isLocal ? buildEquityRows({ ...context, history: market.history, currency }) : []), [isLocal, context, market.history, currency]);
  const scatterUsdPrices = useMemo<ReturnPoint[]>(() => {
    if (list === "cedears") {
      if (!total.us) return [];
      const rows: ReturnPoint[] = total.us.dates.map((date, i) => ({ date, value: total.us!.values[i] ?? null }));
      if (liveUsd !== null && rows.length > 0) {
        const lastDate = rows.at(-1)!.date;
        if (session.iso > lastDate) rows.push({ date: session.iso, value: liveUsd });
      }
      return rows;
    }
    return pointsCcl.map((p) => ({ date: p.date, value: p.price }));
  }, [list, total.us, liveUsd, session.iso, pointsCcl]);
  const scatterRealPrices = useMemo<ReturnPoint[] | undefined>(
    () => (list === "stocks" ? pointsReal.map((p) => ({ date: p.date, value: p.price })) : undefined),
    [list, pointsReal]
  );
  const scatterBasis = list === "cedears" ? (total.us?.returnType === "total_return" ? "total" : "price") : returnsBasis;
  return (
    <>
      {hasValuationHistory(list, symbol) && (
        <>
          <ValuationBandsCard key={symbol} symbol={symbol} history={multiples} model={model} isUs={isUs} isLoadingPrices={isLoadingPrices} className={WIDE} />
          <EntryValuationScatterCard
            key={`scatter-${symbol}`}
            symbol={symbol}
            history={multiples}
            model={model}
            isUs={isUs}
            isLoadingPrices={isLoadingPrices}
            usdPrices={scatterUsdPrices}
            realPrices={scatterRealPrices}
            returnsBasis={scatterBasis}
            className={WIDE}
          />
        </>
      )}
      {!company.data && <BalancesPending paper={paper} />}
      {structure && (
        <>
          {!isFinancial && <CompanyValueCard structure={structure} ccl={fx.ccl} us={company.data?.us} />}
          {hasBookCard && <BookAndReturnCard paper={paper} />}
          <MultiplesCard
            structure={structure}
            isFinancial={isFinancial}
            ccl={fx.ccl}
            us={company.data?.us}
            isEbitdaRead={accounts?.issuer.isEbitdaRead}
            className={model === "mercado" ? WIDE : "@4xl:col-span-2"}
          />
          {accounts && <ReverseDcfCard key={`dcf-${symbol}`} structure={structure} accounts={accounts} model={model} isLocal={isLocal} className={WIDE} />}
          {accounts && hasResidualIncome(model) && (
            <ReverseResidualIncomeCard key={`rim-${symbol}`} structure={structure} accounts={accounts} model={model} isLocal={isLocal} className={WIDE} />
          )}
        </>
      )}
      {isLocal && <PeersCard symbol={symbol} papers={papers} isWaitingPrices={!market.panel && market.panelStatus === "loading"} ccl={fx.ccl} sessionISO={session.iso} onOpen={onOpenPaper} className={WIDE} />}
    </>
  );
}

function ResultsTab({ paper }: { paper: Paper }) {
  const { symbol, list, view } = paper;
  const { accounts, company, model, shares, structure } = view;
  const foreign = company.data?.us?.foreign;
  return (
    <>
      {!company.data && <BalancesPending paper={paper} />}
      {accounts && <ResultsCard data={accounts} model={model} isConverted={foreign != null && foreign.currency !== "USD"} className={WIDE} />}
      <StatementsCard key={symbol} list={list} symbol={symbol} className={WIDE} />
      {accounts && <FreeCashFlowCard data={accounts} model={model} structure={structure} className={WIDE} />}
      {accounts && model !== "banco" && (
        <>
          <DuPontCard data={accounts} className={model === "mercado" || model === "aseguradora" ? WIDE : ""} />
          <AccountingChecksCard data={accounts} model={model} shares={shares} className="@4xl:col-span-2" />
        </>
      )}
      {accounts && <RoicCard data={accounts} model={model} className={WIDE} />}
      {accounts && <BankOperationsCard data={accounts} className={WIDE} />}
      {company.data?.bank && <BankCard bank={company.data.bank} className={WIDE} />}
    </>
  );
}

function DebtTab({ paper }: { paper: Paper }) {
  const { symbol, list, view, total, table, drawn, last, session } = paper;
  const { company, structure, accounts, model, shares, bonds, isCovered, hasDebtCard } = view;
  const { data } = company;
  return (
    <>
      {(isCovered || hasDebtCard) && !data && <BalancesPending paper={paper} />}
      {data?.credit && hasDebtCard && <DebtCard credit={data.credit} bonds={bonds} earningsYieldPct={structure ? structure.multiples.earningsYieldPct : undefined} className={WIDE} />}
      {isCovered && accounts && <SolvencyCard data={accounts} model={model} shares={shares} className={WIDE} />}
      {list === "stocks" ? (
        <StockDividendsCard symbol={symbol} company={company} panel={table} adjustments={drawn?.adjustments ?? NO_ADJUSTMENTS} price={last} sessionISO={session.iso} className={WIDE} />
      ) : (
        <CedearDividendsCard symbol={symbol} us={total.us} status={total.status} issue={total.issue} sessionISO={session.iso} className={WIDE} />
      )}
    </>
  );
}

function PriceTab({ paper }: { paper: Paper }) {
  const { symbol, list, table, adjusted, points, pointsCcl, currency, row, total, status } = paper;
  return (
    <>
      <PaperChart paper={paper} className={WIDE} />
      <RiskCard
        list={list}
        symbol={symbol}
        panel={table}
        points={adjusted ?? points}
        pointsCcl={pointsCcl}
        currency={currency}
        basis={adjusted ? "total" : "price"}
        isThin={row?.isThin ?? false}
        us={total.us}
        usStatus={total.status}
        status={status}
        className="@4xl:col-span-2"
      />
      <YearRangeCard points={points} currency={currency} status={status} />
    </>
  );
}

function EventsTab({ paper }: { paper: Paper }) {
  const { symbol, list, view, row, quote, base, session, adr, market, fx, hasNoMarket } = paper;
  const { hasNews, insiderCode, company, isUs } = view;
  const events = useCompanyEvents(list, symbol);
  const insiders = useCompanyInsiders(list, symbol);
  const { data } = company;
  return (
    <>
      {hasNews && (
        <NewsCard symbol={symbol} events={events} points={data?.fundamentals?.points ?? NO_POINTS} credit={data?.credit ?? null} sessionISO={session.iso} className={insiderCode ? "@4xl:col-span-2" : WIDE} />
      )}
      {insiderCode && <InsidersCard code={insiderCode} insiders={insiders} sessionISO={session.iso} className={hasNews ? "" : WIDE} />}
      {isUs && !data && <BalancesPending paper={paper} />}
      {data?.us?.nextBalance && (
        <MacroCard id="ficha-proximo" title="Próximo balance" note="Plazo de la SEC para una empresa grande: 40 días desde el cierre del trimestre y 60 desde el del ejercicio." className={WIDE}>
          <NextEventLines data={data} sessionISO={session.iso} />
          <HowItWorks>Es la fecha límite, no la de publicación: casi todas adelantan los resultados antes. El cierre sale del mismo trimestre del año anterior.</HowItWorks>
        </MacroCard>
      )}
      {hasNoMarket ? (
        <div className={WIDE}>
          <NoData text={`Sin precio de ${symbol} no hay puntas, liquidez ni dólar implícito.`} onRetry={market.refresh} />
        </div>
      ) : (
        <>
          {adr && <AdrCard symbol={symbol} adr={adr} row={row} usd={market.panel?.newYork[adr.symbol]?.last ?? null} ccl={fx.ccl} />}
          {list === "cedears" && <CedearCard symbol={symbol} row={row} quote={quote} panel={market.panel} fx={fx} session={session} />}
          <LiquidityCard row={row} quote={quote} history={base} session={session} className={adr || list === "cedears" ? "@4xl:col-span-2" : WIDE} />
        </>
      )}
    </>
  );
}

/** La ficha de un papel en su página: el precio arriba y el resto en solapas. Cada bloque es una tarjeta de la grilla. */
export function EquityProfile({ onChangeCurrency, onOpenPaper, ...props }: PaperProps & { onOpenPaper: (symbol: string) => void }) {
  const paper = usePaper(props);
  const { list, symbol, market, hasNoMarket } = paper;
  const tabs = useMemo(() => tabsFor(list, symbol), [list, symbol]);
  const [tab, setTab] = useProfileTab(tabs);
  const content: Record<ProfileTab, () => ReactNode> = {
    resumen: () => <SummaryTab paper={paper} />,
    valuacion: () => <ValuationTab paper={paper} onOpenPaper={onOpenPaper} />,
    resultados: () => <ResultsTab paper={paper} />,
    deuda: () => <DebtTab paper={paper} />,
    precio: () =>
      hasNoMarket ? (
        <div className={WIDE}>
          <NoData text={`Sin precio ni historia de ${symbol} no hay gráfico ni medidas de riesgo.`} onRetry={market.refresh} />
        </div>
      ) : (
        <PriceTab paper={paper} />
      ),
    eventos: () => <EventsTab paper={paper} />,
  };
  return (
    <div className="@container flex flex-col gap-4">
      <PaperPrice paper={paper} onChangeCurrency={onChangeCurrency} />
      <ProfileTabs tabs={tabs} tab={tab} onChange={setTab} />
      <div {...panelProps(tab)} className="grid grid-cols-1 gap-4 @4xl:grid-cols-3">
        {content[tab]()}
      </div>
    </div>
  );
}
