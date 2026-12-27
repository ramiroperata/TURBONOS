"use client";

import { STOCK_LISTINGS } from "@/lib/equity/catalog";
import { isCovered as hasValuation } from "@/lib/equity/companies";
import type { EquityList } from "@/types/equity";
import { CARD, RetryNotice } from "../equityParts";
import { BankCard } from "./BankCard";
import { DebtCard } from "./DebtCard";
import { InsidersCard } from "./InsidersCard";
import { NewsCard } from "./NewsCard";
import { AccountingChecksCard, BankOperationsCard, DuPontCard, SolvencyCard } from "./QualityCards";
import { ResultsCard } from "./ResultsCard";
import { StatementsCard } from "./StatementsCard";
import { CompanyValueCard, MultiplesCard } from "./ValuationCards";
import type { CompanyView } from "./useCompanyView";

const COVERED = STOCK_LISTINGS.filter((s) => hasValuation("stocks", s.ticker)).length;
const NO_POINTS: never[] = [];

/** De la empresa: cuánto vale, cuánto gana, cuánto debe y qué informó. Va debajo de lo que es del papel. */
export function CompanySections({
  view,
  symbol,
  list,
  ccl,
  sessionISO,
  onOpenInsiders,
  onOpenComparables,
}: {
  view: CompanyView;
  symbol: string;
  list: EquityList;
  ccl: number | null;
  sessionISO: string;
  onOpenInsiders?: () => void;
  onOpenComparables?: () => void;
}) {
  const { company, structure, accounts, shares, isCovered, hasDebtCard, model, bonds, events, insiders, insiderCode, sections } = view;
  const { data } = company;
  const has = (id: string) => sections.some((s) => s.id === id);
  const isFinancial = model === "banco" || model === "mercado";
  const news = has("ficha-novedades");
  return (
    <>
      {(isCovered || hasDebtCard) && !data && (
        <div id={!isCovered ? "ficha-deuda" : isFinancial ? "ficha-multiplos" : "ficha-valor"} className="@4xl:col-span-3">
          {company.status === "error" ? (
            <RetryNotice text={`No llegaron los balances de ${symbol}.`} onRetry={company.refresh} />
          ) : (
            <div role="status" className={`${CARD} h-96 p-4 motion-safe:animate-pulse`}>
              <span className="sr-only">Cargando los balances</span>
              <div className="h-5 w-56 rounded bg-[var(--surface-subtle)]" />
            </div>
          )}
        </div>
      )}
      {structure && (
        <>
          {!isFinancial && <CompanyValueCard structure={structure} ccl={ccl} us={data?.us} />}
          <MultiplesCard
            structure={structure}
            isFinancial={isFinancial}
            ccl={ccl}
            us={data?.us}
            isEbitdaRead={accounts?.issuer.isEbitdaRead}
            isComparable={list === "stocks"}
            onCompare={onOpenComparables}
            className={isFinancial ? "@4xl:col-span-3" : "@4xl:col-span-2"}
          />
        </>
      )}
      {isCovered && accounts && <ResultsCard data={accounts} model={model} className="@4xl:col-span-3" />}
      {isCovered && <StatementsCard key={symbol} list={list} symbol={symbol} className="@4xl:col-span-3" />}
      {isCovered && accounts && model !== "banco" && (
        <>
          <DuPontCard data={accounts} className={model === "mercado" ? "@4xl:col-span-3" : ""} />
          <AccountingChecksCard data={accounts} model={model} shares={shares} className="@4xl:col-span-2" />
        </>
      )}
      {isCovered && accounts && <BankOperationsCard data={accounts} className="@4xl:col-span-3" />}
      {data?.bank && <BankCard bank={data.bank} className="@4xl:col-span-3" />}
      {data?.credit && has("ficha-deuda") && (
        <DebtCard credit={data.credit} bonds={bonds} earningsYieldPct={structure ? structure.multiples.earningsYieldPct : undefined} className="@4xl:col-span-3" />
      )}
      {isCovered && accounts && <SolvencyCard data={accounts} model={model} shares={shares} className="@4xl:col-span-3" />}
      {news && (
        <NewsCard
          symbol={symbol}
          events={events}
          points={data?.fundamentals?.points ?? NO_POINTS}
          credit={data?.credit ?? null}
          sessionISO={sessionISO}
          className={insiderCode ? "@4xl:col-span-2" : "@4xl:col-span-3"}
        />
      )}
      {insiderCode && <InsidersCard code={insiderCode} insiders={insiders} sessionISO={sessionISO} onOpenAll={onOpenInsiders} className={news ? "" : "@4xl:col-span-3"} />}
      {list === "stocks" && !isCovered && (
        <p className="px-1 text-[0.8125rem] leading-snug text-[var(--ink-secondary)] @4xl:col-span-3">
          Sin valuación ni resultados: los balances de {symbol} no están cargados. La app cubre {COVERED} acciones.
        </p>
      )}
    </>
  );
}
