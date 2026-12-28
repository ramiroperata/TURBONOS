/**
 * Los balances de todas las acciones y los CEDEARs, para filtrarlos en una sola pantalla. De cada empresa van el último
 * balance y el de un año antes; el flujo libre y el ROIC se calculan acá porque piden renglones que la pantalla no usa.
 * Módulo de servidor, sin red.
 */
import { daysBetween } from "@/engine/calendar/dates";
import type { MetricValue } from "@/engine/equity/comparables";
import { buildFreeCashFlow, buildRoic, FREE_CASH_FLOW_GAPS, ROIC_GAPS } from "@/engine/equity/freeCashFlow";
import type { AccountPoint, CompanyAccounts } from "@/engine/equity/fundamentals";
import type { ScreenerCompany, ScreenerDividends, ScreenerResponse } from "@/engine/equity/screener";
import type { EquityModel } from "@/types/equityData";
import { stockListing } from "./catalog";
import { isCovered, usCompanyOf } from "./companies";
import { COMPANY_PAPERS, companyDataOf, dividendsOf } from "./companyData";

const NOT_A_CASH_BUSINESS = "En un banco, una aseguradora o una empresa de mercado, la caja incluye plata de los clientes: no se calcula.";
const YEAR_AND_MARGIN_DAYS = 400;

/** De los renglones del detalle, la pantalla usa uno solo: lo que pagó de dividendos una empresa de EE.UU. */
const slim = ({ detail, ...point }: AccountPoint): AccountPoint => {
  const paid = detail?.dividendsPaid;
  return { ...point, filing: { url: point.filing.url }, ...(paid != null && { detail: { dividendsPaid: paid } as AccountPoint["detail"] }) };
};

/** El de un año antes va aunque esté en otra moneda: así se puede decir por qué no se compara. */
function lastYear({ issuer, ipcMonth, points, latest }: CompanyAccounts): CompanyAccounts {
  const close = latest!.closeISO;
  const kept = points.filter((p) => p === latest || Math.abs(daysBetween(p.closeISO, close) - 365) <= 10);
  return { issuer: { name: issuer.name, isBank: issuer.isBank }, ipcMonth, points: kept.map(slim), latest: slim(latest!) };
}

function freeCashFlow(accounts: CompanyAccounts, model: EquityModel): MetricValue {
  const report = buildFreeCashFlow(accounts, model);
  if (!report) return { value: null, why: accounts.issuer.noFreeCashFlow ?? NOT_A_CASH_BUSINESS };
  const { value, gap } = report.now;
  return { value, why: gap && FREE_CASH_FLOW_GAPS[gap] };
}

function roic(accounts: CompanyAccounts, model: EquityModel): MetricValue {
  const report = buildRoic(accounts, model);
  if (!report) return { value: null, why: NOT_A_CASH_BUSINESS };
  const { roicPct, gap } = report.now;
  return { value: roicPct, why: gap && ROIC_GAPS[gap] };
}

function companies(): ScreenerCompany[] {
  return COMPANY_PAPERS.flatMap(({ list, symbol }): ScreenerCompany[] => {
    if (!isCovered(list, symbol)) return [];
    const { fundamentals, us } = companyDataOf({ list, symbol });
    const accounts = us ?? fundamentals;
    const listing = list === "stocks" ? stockListing(symbol) : null;
    const model = listing?.model ?? usCompanyOf(list, symbol)?.model;
    if (!accounts?.latest || !model) return [];
    const nominalValue = listing?.nominalValue ?? null;
    const shares = us ? { sharesM: us.sharesM, asOfISO: us.sharesAsOfISO } : nominalValue === null ? null : { nominalValue };
    if (!shares) return [];
    const slimmed = lastYear(accounts);
    // El capital en circulación está solo en los balances de la CNV.
    if (fundamentals?.latest) Object.assign(slimmed.latest!, { capital: fundamentals.latest.capital });
    return [{ list, symbol, model, accounts: slimmed, shares, freeCashFlow: freeCashFlow(accounts, model), roic: roic(accounts, model) }];
  });
}

function dividends(): Record<string, ScreenerDividends> {
  return Object.fromEntries(
    COMPANY_PAPERS.filter((p) => p.list === "stocks").map(({ symbol }) => {
      const { notices, gaps, updatedISO } = dividendsOf(symbol);
      const isRecent = (dates: ReadonlyArray<string | null>) => dates.some((d) => d !== null && daysBetween(d, updatedISO) <= YEAR_AND_MARGIN_DAYS);
      return [
        symbol,
        {
          notices: notices.filter((n) => isRecent([n.exDate, n.recordDate, n.paymentDate, n.filedDate])),
          gaps: gaps.filter((g) => isRecent([g.exDate])),
          isKnown: notices.length + gaps.length > 0,
        },
      ];
    })
  );
}

export const screenerResponse = (): ScreenerResponse => ({ companies: companies(), dividends: dividends() });
