/**
 * Todo lo que la ficha de un papel necesita de los balances y del BCRA, listo para mandar al navegador.
 * Los archivos completos pesan casi 300 KB: se leen acá, en el servidor, y a la pantalla llega solo la empresa pedida.
 */
import { buildIssuerCredit, pointYearBefore, type CreditIssuer, type IssuerCreditPoint } from "@/engine/issuerCredit";
import { FOREIGN_COMPANIES } from "@/data/equity/foreign_companies";
import { US_COMPANIES } from "@/data/equity/us_companies";
import { dividendsOf, type CompanyDividends } from "./dividends";
import { readEquityJson } from "./readEquityJson";
import { hasFreeCashFlow } from "@/engine/equity/freeCashFlow";
import type { Fundamentals } from "@/engine/equity/fundamentals";
import { buildUsStatements, type Statements } from "@/engine/equity/statements";
import { buildUsAccounts, type UsAccounts } from "@/engine/equity/usAccounts";
import type { ForeignFinancialsFile } from "@/engine/equity/foreignFundamentals";
import type { UsFinancialsFile } from "@/engine/equity/usFundamentals";
import type { EquityList } from "@/types/equity";
import { bankIndicatorsOf, type BankIndicators } from "./bankIndicators";
import { STOCK_LISTINGS } from "./catalog";
import { foreignCompanyOf, issuerOf, PAPERS_OF_CEDEAR_ISSUERS, usCompanyOf } from "./companies";
import { COMPANY_IPC, companyFilings, EQUITY_FINANCIALS_METADATA, fundamentalsOf, statementsOf } from "./fundamentals";

export { dividendsOf, type CompanyDividends };

/** Los indicadores de deuda del emisor, los mismos de su ficha de ONs. */
export interface CompanyCredit {
  issuer: CreditIssuer;
  latest: IssuerCreditPoint | null;
  yearBefore: IssuerCreditPoint | null;
}

/** `GET /api/equity/company/GGAL`. */
export interface CompanyData {
  symbol: string;
  /** null: sus balances no están cargados. */
  fundamentals: Fundamentals | null;
  /** De un CEDEAR: según la SEC o, si la empresa no es de EE.UU., según Yahoo. */
  us: UsAccounts | null;
  credit: CompanyCredit | null;
  /** null: no es un banco con datos del BCRA. */
  bank: BankIndicators | null;
  /** null: no es una acción local. */
  dividends: CompanyDividends | null;
  /** De dónde salen los balances y con qué se pasan a pesos de hoy o a dólares. */
  sources: { filings: string; fx: string; ipc: string };
}

export interface CompanyPaper {
  list: EquityList;
  symbol: string;
}

/** Los papeles que tienen algo de esto para mostrar: las acciones locales y los CEDEARs con balances cargados. */
export const COMPANY_PAPERS: readonly CompanyPaper[] = [
  ...STOCK_LISTINGS.map((s): CompanyPaper => ({ list: "stocks", symbol: s.ticker })),
  ...PAPERS_OF_CEDEAR_ISSUERS,
  ...[...US_COMPANIES, ...FOREIGN_COMPANIES].map((c): CompanyPaper => ({ list: "cedears", symbol: c.cedear })),
];

const usFinancials = () => readEquityJson<UsFinancialsFile>("us_financials.json");
const foreignFinancials = () => readEquityJson<ForeignFinancialsFile>("foreign_financials.json");
/** De dónde salen los balances de un CEDEAR. */
const filedOf = ({ list, symbol }: CompanyPaper): UsFinancialsFile => (foreignCompanyOf(list, symbol) ? foreignFinancials() : usFinancials());

/** `GET /api/equity/statements/GGAL`. Va aparte de la ficha porque pesa más que todo el resto. null: sin balances cargados. */
export interface CompanyStatements {
  symbol: string;
  statements: Statements;
  source: string;
}

export function companyStatementsOf({ list, symbol }: CompanyPaper): CompanyStatements | null {
  const us = usCompanyOf(list, symbol);
  const filed = us ? filedOf({ list, symbol }) : null;
  const statements = us && filed ? buildUsStatements(filed.companies[us.symbol] ?? [], hasFreeCashFlow(us.model) && !us.noFreeCashFlow) : list === "stocks" ? statementsOf(symbol) : null;
  return statements && { symbol, statements, source: us && filed ? filed._metadata.source : EQUITY_FINANCIALS_METADATA.source };
}

export function companyDataOf({ list, symbol }: CompanyPaper): CompanyData {
  const issuer = issuerOf(list, symbol);
  const credit = issuer && buildIssuerCredit(issuer, companyFilings(issuer.name), COMPANY_IPC);
  const us = usCompanyOf(list, symbol);
  const { source, fxSource, ipcSource } = EQUITY_FINANCIALS_METADATA;
  return {
    symbol,
    fundamentals: list === "stocks" ? fundamentalsOf(symbol) : null,
    us: us && buildUsAccounts(us, filedOf({ list, symbol }), foreignCompanyOf(list, symbol) && foreignFinancials().checks[us.symbol]),
    credit: credit && { issuer: credit.issuer, latest: credit.latest, yearBefore: pointYearBefore(credit) },
    bank: list === "stocks" ? bankIndicatorsOf(symbol) : null,
    dividends: list === "stocks" ? dividendsOf(symbol) : null,
    sources: { filings: source, fx: fxSource, ipc: ipcSource },
  };
}
