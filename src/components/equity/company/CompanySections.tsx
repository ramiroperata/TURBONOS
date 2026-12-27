"use client";

import { STOCK_LISTINGS } from "@/lib/equity/catalog";
import { isCoveredStock } from "@/lib/equity/companies";
import type { EquityList } from "@/types/equity";
import { CARD, RetryNotice } from "../equityParts";
import { BankCard } from "./BankCard";
import { DebtCard } from "./DebtCard";
import { InsidersCard } from "./InsidersCard";
import { NewsCard } from "./NewsCard";
import { ResultsCard } from "./ResultsCard";
import { CompanyValueCard, MultiplesCard } from "./ValuationCards";
import type { CompanyView } from "./useCompanyView";

const COVERED = STOCK_LISTINGS.filter((s) => isCoveredStock("stocks", s.ticker)).length;
const NO_POINTS: never[] = [];

/** De la empresa: cuánto vale, cuánto gana, cuánto debe y qué informó. Va debajo de lo que es del papel. */
export function CompanySections({
  view,
  symbol,
  list,
  priceArs,
  ccl,
  sessionISO,
  onOpenInsiders,
}: {
  view: CompanyView;
  symbol: string;
  list: EquityList;
  priceArs: number | null;
  ccl: number | null;
  sessionISO: string;
  onOpenInsiders?: () => void;
}) {
  const { company, structure, isCovered, hasDebtCard, model, bonds, events, insiders, insiderCode, sections } = view;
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
          {!isFinancial && <CompanyValueCard structure={structure} priceArs={priceArs} ccl={ccl} />}
          <MultiplesCard structure={structure} isFinancial={isFinancial} ccl={ccl} className={isFinancial ? "@4xl:col-span-3" : "@4xl:col-span-2"} />
        </>
      )}
      {isCovered && data?.fundamentals && <ResultsCard data={data.fundamentals} model={model} className="@4xl:col-span-3" />}
      {data?.bank && <BankCard bank={data.bank} className="@4xl:col-span-3" />}
      {data?.credit && has("ficha-deuda") && (
        <DebtCard credit={data.credit} bonds={bonds} earningsYieldPct={structure ? structure.multiples.earningsYieldPct : undefined} className="@4xl:col-span-3" />
      )}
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
