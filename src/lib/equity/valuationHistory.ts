/**
 * Los balances de una empresa como se fueron presentando, para medir sus múltiplos rueda por rueda. Módulo de servidor,
 * sin red: el precio y el dólar se ponen en la pantalla.
 */
import { COMPANIES } from "@/data/credit/issuers";
import historyData from "@/data/equity/equity_history.json";
import { readEquityJson } from "./readEquityJson";
import { buildFundamentals, sharesOutstandingM, type FundamentalBase } from "@/engine/equity/fundamentals";
import { less, total, usEbitda } from "@/engine/equity/usAccounts";
import type { UsHistoryFile, UsHistoryPoint } from "@/engine/equity/usFundamentals";
import type { ValuationReport } from "@/engine/equity/valuationBands";
import { yearBefore } from "@/engine/issuerCredit";
import { stockListing } from "./catalog";
import { sharesFactor } from "./cedears";
import { hasValuationHistory, usCompanyOf } from "./companies";
import type { CompanyPaper } from "./companyData";
import { companyExtras, companyFilings, shareRatiosOf, type EquityHistoryFile } from "./fundamentals";

const HISTORY = historyData as unknown as EquityHistoryFile;
const usHistoryData = () => readEquityJson<UsHistoryFile>("us_history.json");

/** `GET /api/equity/valuation/GGAL`. */
export interface ValuationHistory {
  symbol: string;
  base: FundamentalBase;
  reports: ValuationReport[];
  /** IPC por mes. Vacío si el balance está en dólares. */
  ipc: Record<string, number>;
  /** La empresa cambió de moneda: lo anterior a este cierre no se compara y no va. */
  baseSinceISO: string | null;
  source: string;
}

const round = (value: number | null) => (value === null ? null : Number(value.toFixed(3)));

function localHistory(ticker: string): ValuationHistory | null {
  const listing = stockListing(ticker);
  const issuer = listing?.cuit ? COMPANIES.find((c) => c.cuit === listing.cuit) : undefined;
  const recent = issuer && companyExtras(issuer.name);
  if (!listing || !issuer || !recent || listing.nominalValue === null) return null;
  const nominalValue = listing.nominalValue;
  const { ipc } = HISTORY;
  const filings = [...(HISTORY.filings[issuer.name] ?? []), ...companyFilings(issuer.name)];
  const extras = [...(HISTORY.equity[issuer.name] ?? []), ...recent];
  const { points, latest, ipcMonth } = buildFundamentals(issuer, filings, extras, ipc, shareRatiosOf(ticker));
  if (!latest) return null;
  const same = points.filter((p) => p.base === latest.base);
  const baseOf = new Map(points.map((p) => [p.closeISO, p.base]));
  const reports = same.map((p): ValuationReport => {
    // Los puntos vienen en pesos del último IPC. Se devuelven a los del cierre, que son los del balance.
    const toClose = p.base === "ARS" ? ipc[p.closeISO.slice(0, 7)] / ipc[ipcMonth] : 1;
    // Doce meses con una parte en la otra moneda no son un resultado: salvo al cerrar el ejercicio, que va entero.
    const crosses = Number(p.closeISO.slice(5, 7)) !== issuer.fiscalYearEndMonth && (baseOf.get(yearBefore(p.closeISO)) ?? p.base) !== p.base;
    const amount = (value: number | null | undefined) => round(value == null ? null : value * toClose);
    const shares = sharesOutstandingM(p.capital, nominalValue);
    return {
      closeISO: p.closeISO,
      filedISO: p.filing.filedISO,
      sharesM: round(shares === null ? null : shares * (p.capitalizedSince ?? 1)),
      netIncomeOwners: crosses ? null : amount(p.netIncomeOwners),
      equityOwners: amount(p.equityOwners),
      minorityInterest: amount(p.minorityInterest),
      netDebt: amount(p.netDebt),
      ebitda: crosses ? null : amount(p.ebitda),
      ...(p.associates != null && { associates: amount(p.associates) }),
    };
  });
  return {
    symbol: ticker,
    base: latest.base,
    reports,
    ipc: latest.base === "ARS" ? ipc : {},
    baseSinceISO: same.length < points.length ? same[0].closeISO : null,
    source: HISTORY._metadata.source,
  };
}

type Count = Pick<UsHistoryPoint, "shares" | "sharesAsOfISO">;
/** Entre dos tapas seguidas, la cantidad de acciones solo se multiplica por un entero en un split. */
const SPLIT_TOLERANCE = 0.04;
/** Lo que pueden cambiar las acciones en un trimestre además del split: una empresa que emite mucho. */
const ISSUED = 0.3;
function splitBetween(cedear: string, { shares: before, sharesAsOfISO: from }: Count, { shares: after, sharesAsOfISO: until }: Count): number {
  if (!before || !after) return 1;
  // Si el split está cargado, vale ese: con una emisión en el medio, 10 a 1 parece 11 a 1.
  const known = from && until ? sharesFactor(cedear, from, until) : 1;
  if (known !== 1 && Math.abs(after / before / known - 1) <= ISSUED) return known;
  const times = Math.round(after / before);
  return times >= 2 && Math.abs(after / before / times - 1) <= SPLIT_TOLERANCE ? times : 1;
}

function usHistory(symbol: string, cedear: string): ValuationHistory | null {
  const history = usHistoryData();
  const filed = history.companies[symbol];
  if (!filed?.length) return null;
  let splits = 1;
  const reports = filed
    .map((p, i): ValuationReport => {
      const at = filed.length - 1 - i;
      const point = filed[at];
      if (i > 0) splits *= splitBetween(cedear, point, filed[at + 1]);
      return {
        closeISO: point.closeISO,
        filedISO: point.filedISO,
        sharesM: round(point.shares === null ? null : point.shares * splits),
        netIncomeOwners: less(point.netIncome, point.preferredDividends),
        equityOwners: less(point.equity, point.preferredEquity),
        minorityInterest: total(point.minorityInterest, point.preferredEquity),
        netDebt: less(point.debt, total(point.cash, point.shortInvestments)),
        ebitda: usEbitda(point),
      };
    })
    .reverse();
  return { symbol: cedear, base: "USD", reports, ipc: {}, baseSinceISO: null, source: history._metadata.source };
}

/** null: el papel no tiene balances o no se sabe cuántas acciones tiene. */
export function valuationHistoryOf({ list, symbol }: CompanyPaper): ValuationHistory | null {
  if (!hasValuationHistory(list, symbol)) return null;
  const us = usCompanyOf(list, symbol);
  return us ? usHistory(us.symbol, symbol) : list === "stocks" ? localHistory(symbol) : null;
}
