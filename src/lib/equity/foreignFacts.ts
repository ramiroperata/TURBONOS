/**
 * Lectura de lo que publican Yahoo Finance y la SEC de una empresa de afuera de EE.UU. Módulo puro: la descarga está en
 * `scripts/update-foreign-financials.ts`.
 */
import type { ByClose, Rates, ReadOfficial, YahooAccounts } from "@/engine/equity/foreignFundamentals";
import { filingUrl } from "./secFacts";

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isISO = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const DAY_MS = 86_400_000;

// ---------------------------------------------------------------------------
// Yahoo
// ---------------------------------------------------------------------------

export const YAHOO_CONCEPTS = [
  "OperatingRevenue", "CostOfRevenue", "GrossProfit", "OperatingIncome", "TotalOperatingIncomeAsReported", "PretaxIncome", "TaxProvision",
  "NetIncome", "NetIncomeCommonStockholders", "NetIncomeIncludingNoncontrollingInterests", "ReconciledDepreciation",
  "OperatingCashFlow", "InvestingCashFlow", "FinancingCashFlow", "CapitalExpenditure", "PurchaseOfPPE", "InterestPaidCFF", "InterestPaidCFO", "StockBasedCompensation",
  "TotalAssets", "StockholdersEquity", "MinorityInterest", "TotalDebt", "CapitalLeaseObligations", "LongTermDebt",
  "CashAndCashEquivalents", "OtherShortTermInvestments", "CurrentAssets", "CurrentLiabilities", "OrdinarySharesNumber",
] as const;
export const YAHOO_PERIODS = ["annual", "quarterly", "trailing"] as const;
export type YahooPeriod = (typeof YAHOO_PERIODS)[number];

export const yahooAccountsUrl = (symbol: string, period: YahooPeriod, fromSec: number, untilSec: number) =>
  `https://query1.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/${symbol}?symbol=${symbol}&type=${YAHOO_CONCEPTS.map((c) => period + c).join(",")}&period1=${fromSec}&period2=${untilSec}`;
export const yahooRatesUrl = (currency: string, fromSec: number, untilSec: number) =>
  `https://query1.finance.yahoo.com/v8/finance/chart/${currency}=X?period1=${fromSec}&period2=${untilSec}&interval=1d`;
/** La página donde se ven esos números. */
export const yahooPageUrl = (symbol: string) => `https://finance.yahoo.com/quote/${symbol}/financials/`;

/** Un período de la respuesta de Yahoo, por concepto, y la moneda de los importes. */
export function parseYahooAccounts(json: unknown, period: YahooPeriod): { currency: string | null; values: Record<string, ByClose> } {
  const series = isRecord(json) && isRecord(json.timeseries) ? json.timeseries.result : null;
  if (!Array.isArray(series)) throw new Error("la respuesta de Yahoo no trae balances");
  const rowsOf = (concept: string) => series.flatMap((s) => (isRecord(s) ? listOf(s[period + concept]) : [])).filter(isRecord);
  // La que cambió de moneda trae las dos: vale la del último cierre, y lo anterior queda afuera.
  const newest = rowsOf("NetIncome").reduce<Record<string, unknown> | null>((best, r) => (best === null || String(r.asOfDate) > String(best.asOfDate) ? r : best), null);
  const currency = newest ? String(newest.currencyCode) : null;
  const values: Record<string, ByClose> = {};
  for (const concept of YAHOO_CONCEPTS) {
    const byClose = rowsOf(concept).flatMap((row): Array<[string, number]> => {
      if (!isISO(row.asOfDate) || !isRecord(row.reportedValue) || typeof row.reportedValue.raw !== "number") return [];
      return currency !== null && row.currencyCode !== currency ? [] : [[row.asOfDate, row.reportedValue.raw]];
    });
    if (byClose.length > 0) values[concept] = Object.fromEntries(byClose);
  }
  return { currency, values };
}

export function joinYahooAccounts(parts: Record<YahooPeriod, ReturnType<typeof parseYahooAccounts>>): YahooAccounts {
  const currencies = new Set(Object.values(parts).flatMap((p) => p.currency ?? []));
  if (currencies.size !== 1) throw new Error(`Yahoo no trae una sola moneda: ${[...currencies].join(", ") || "ninguna"}`);
  return { currency: [...currencies][0], annual: parts.annual.values, quarterly: parts.quarterly.values, trailing: parts.trailing.values };
}

/** Cierres diarios de una moneda contra el dólar. */
export function parseYahooRates(json: unknown): Rates {
  const chart = isRecord(json) && isRecord(json.chart) ? listOf(json.chart.result)[0] : null;
  const quote = isRecord(chart) && isRecord(chart.indicators) ? listOf(chart.indicators.quote)[0] : null;
  if (!isRecord(chart) || !isRecord(quote)) throw new Error("la respuesta de Yahoo no trae el tipo de cambio");
  const closes = listOf(quote.close);
  return listOf(chart.timestamp).flatMap((at, i): Array<readonly [string, number]> => {
    const close = closes[i];
    return typeof at === "number" && typeof close === "number" && close > 0 ? [[new Date(at * 1000).toISOString().slice(0, 10), close]] : [];
  });
}

// ---------------------------------------------------------------------------
// SEC
// ---------------------------------------------------------------------------

/** Lo leído a mano de un balance que no viene en los datos estructurados. En millones, en la moneda de la empresa. */
export interface ForeignReading {
  symbol: string;
  closeISO: string;
  form: string;
  url: string;
  values: Record<string, number>;
  /** Millones de acciones de la tapa, si Yahoo trae otra cantidad. Valen desde ese cierre hasta la próxima lectura. */
  shares?: number;
}
/** `src/data/equity/foreign_readings.json`. */
export interface ForeignReadingsFile {
  _metadata: { description: string; units: string; asOf: string };
  readings: ForeignReading[];
}

const TAXONOMIES = ["ifrs-full", "us-gaap", "dei"] as const;
const isYearLong = (start: string, end: string) => {
  const days = (Date.parse(end) - Date.parse(start)) / DAY_MS;
  return days >= 350 && days <= 380;
};

/** Datos anuales de una empresa, en normas internacionales o de EE.UU., más lo leído a mano. `json` null: la SEC no los tiene. */
export function officialReader(json: unknown, currency: string, readings: readonly ForeignReading[]): ReadOfficial {
  const facts = isRecord(json) && isRecord(json.facts) ? json.facts : {};
  return (concept, closeISO) => {
    const read = readings.find((r) => r.closeISO === closeISO)?.values[concept];
    if (read !== undefined) return [read * 1e6];
    const found = TAXONOMIES.flatMap((name) => {
      const taxonomy = facts[name];
      const entry = isRecord(taxonomy) ? taxonomy[concept] : undefined;
      const units = isRecord(entry) && isRecord(entry.units) ? entry.units : {};
      return [...listOf(units[currency]), ...listOf(units.shares)];
    });
    const values = found.flatMap((row) =>
      isRecord(row) && typeof row.val === "number" && row.end === closeISO && (!isISO(row.start) || isYearLong(row.start, closeISO)) ? [row.val] : []
    );
    return [...new Set(values)];
  };
}

export interface AnnualFiling {
  form: string;
  filedISO: string;
  url: string;
}

/** Los balances anuales de la lista de presentaciones, por cierre. Vale la primera versión de cada uno. */
export function annualFilings(json: unknown, cik: number): Map<string, AnnualFiling> {
  const recent = isRecord(json) && isRecord(json.filings) && isRecord(json.filings.recent) ? json.filings.recent : {};
  const [forms, closes, filed, accessions, documents] = ["form", "reportDate", "filingDate", "accessionNumber", "primaryDocument"].map((key) => listOf(recent[key]).map(String));
  const byClose = new Map<string, AnnualFiling>();
  forms.forEach((form, i) => {
    if (form === "20-F" || form === "40-F") byClose.set(closes[i], { form, filedISO: filed[i], url: filingUrl(cik, accessions[i], documents[i]) });
  });
  return byClose;
}
