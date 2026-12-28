/**
 * El buscador: todas las acciones y los CEDEARs de empresas en una sola lista, filtrados por sus números. No calcula
 * nada propio: los múltiplos salen de `companyMetrics`, y el flujo libre, el ROIC y los dividendos, de los motores de la
 * ficha. Un papel sin un dato pedido no se descarta en silencio: queda aparte, con lo que le falta.
 */
import type { EquityList, EquityPanelResponse, EquityRow } from "@/types/equity";
import type { DividendGap, DividendNotice, EquityModel } from "@/types/equityData";
import { newYorkSymbol, sharesFactor } from "@/lib/equity/cedears";
import { buildCapitalStructure, buildUsCapitalStructure, type CapitalStructure } from "./capitalStructure";
import { companyMetrics, type MetricValue } from "./comparables";
import type { CompanyAccounts, FundamentalBase, Fundamentals } from "./fundamentals";
import { equityClaims } from "./reverseDcf";
import type { UsAccounts } from "./usAccounts";
import type { YearDividends } from "./totalReturn";

export const SCREENER_METRICS = [
  "marketCap",
  "normalUsd",
  "pe",
  "evEbitda",
  "pb",
  "fcfYield",
  "dividendYield",
  "roe",
  "roic",
  "revenueGrowth",
  "netDebtToEbitda",
] as const;
export type ScreenerMetric = (typeof SCREENER_METRICS)[number];

/** Lo que manda el servidor de cada empresa: el último balance y el de un año antes, sin el detalle. */
export interface ScreenerCompany {
  list: EquityList;
  symbol: string;
  model: EquityModel;
  accounts: CompanyAccounts;
  /** Una acción local lo saca del capital y el valor nominal; un CEDEAR, de la tapa del balance. */
  shares: { nominalValue: number } | { sharesM: number | null; asOfISO: string | null };
  /** De 12 meses, en millones de la moneda del balance. El valor contra el que se mide necesita el precio. */
  freeCashFlow: MetricValue;
  /** En %. */
  roic: MetricValue;
}

/** Los avisos de dividendos de una acción local que pueden caer en los últimos 12 meses. */
export interface ScreenerDividends {
  notices: DividendNotice[];
  gaps: DividendGap[];
  /** Tiene algún aviso leído, aunque sea viejo: si en el año no hay, es que no pagó. */
  isKnown: boolean;
}

/** `GET /api/equity/screener`. */
export interface ScreenerResponse {
  companies: ScreenerCompany[];
  /** Por acción local. */
  dividends: Record<string, ScreenerDividends>;
}

export interface ScreenerRow {
  /** `stocks:GGAL`. */
  key: string;
  paper: EquityRow;
  /** Moneda en la que la empresa lleva sus cuentas. null: sin balances cargados. */
  base: FundamentalBase | null;
  structure: CapitalStructure | null;
  /** Tamaño en millones de dólares y operado en miles; múltiplos en veces; el resto en %. */
  metrics: Record<ScreenerMetric, MetricValue>;
}

export const NO_BALANCE = "Sus balances no están cargados.";
const NO_LIQUIDITY = "Falta la historia de lo que opera, o el dólar CCL.";
const NO_CLAIMS = "Falta el valor de mercado, la parte de otros socios o las preferidas.";
const NO_US_DIVIDENDS = "No paga dividendos o la fuente no trae cuánto pagó.";

const missing = (why: string): MetricValue => ({ value: null, why });
const known = (value: number | null, why: string): MetricValue => (value === null ? missing(why) : { value, why: null });

/** Lo que pagó una acción en 12 meses sobre su precio. Con un pago sin confirmar, el total sería de menos. */
function localYield(year: YearDividends | null, isKnown: boolean, { last, priceDate }: EquityRow, change: number | null): MetricValue {
  if (!year) return missing("Falta la historia de precios, que ubica cada pago.");
  if (year.leftOut > 0) return missing(`Falta confirmar ${year.leftOut === 1 ? "un pago" : `${year.leftOut} pagos`} de los últimos 12 meses.`);
  if (!isKnown) return missing("No encontramos avisos de dividendos en la CNV.");
  if (last === null || last <= 0) return missing("Falta el precio.");
  // Un papel que no opera arrastra un precio de hace meses: contra él, un pago de hoy da cualquier cosa. Sin fecha,
  // lo único que muestra que operó es que el precio haya cambiado.
  return priceDate === null && !change ? missing("La fuente no dice de cuándo es el precio: puede ser viejo.") : { value: (year.paid / last) * 100, why: null };
}

export interface ScreenerInput {
  papers: readonly EquityRow[];
  data: ScreenerResponse;
  /** De las acciones argentinas. */
  quotes: EquityPanelResponse["quotes"];
  /** De los CEDEARs: de ahí sale el precio en Nueva York. */
  newYork: EquityPanelResponse["newYork"];
  ccl: number | null;
  sessionISO: string;
  /** Lo que pagó una acción local en los últimos 12 meses. null: todavía no llegó la historia. */
  dividendsOf: (symbol: string, dividends: ScreenerDividends) => YearDividends | null;
}

/** El mismo valor de mercado que en la ficha. */
function structureOf({ symbol, model, accounts, shares }: ScreenerCompany, paper: EquityRow, { newYork, ccl, sessionISO }: ScreenerInput): CapitalStructure | null {
  if ("nominalValue" in shares) {
    return buildCapitalStructure(accounts as Fundamentals, { model, nominalValue: shares.nominalValue }, { priceArs: paper.last, priceISO: paper.priceDate, ccl });
  }
  const abroad = newYorkSymbol(symbol);
  return buildUsCapitalStructure({ ...accounts, sharesM: shares.sharesM } as UsAccounts, {
    model,
    priceUsd: (abroad && newYork[abroad]?.last) || null,
    splitFactor: shares.asOfISO ? sharesFactor(symbol, shares.asOfISO, sessionISO) : 1,
  });
}

/** Una fila por papel de una empresa. Los ETF no tienen balances ni múltiplos: quedan afuera. */
export function buildScreenerRows(input: ScreenerInput): ScreenerRow[] {
  const { papers, data, ccl, quotes, dividendsOf } = input;
  const companies = new Map(data.companies.map((c) => [`${c.list}:${c.symbol}`, c]));
  return papers.flatMap((paper): ScreenerRow[] => {
    if (paper.isEtf) return [];
    const company = companies.get(paper.key);
    const structure = company ? structureOf(company, paper, input) : null;
    const measured = company && structure && companyMetrics(company.accounts, structure, { model: company.model, bank: null, ccl });
    const own = data.dividends[paper.symbol];
    const local = () => (own ? localYield(dividendsOf(paper.symbol, own), own.isKnown, paper, quotes[paper.symbol]?.pctChange ?? null) : missing("No encontramos avisos de dividendos en la CNV."));
    const normalUsd = known(paper.normalUsd === null ? null : paper.normalUsd / 1000, NO_LIQUIDITY);
    if (!company || !structure || !measured) {
      const none = missing(NO_BALANCE);
      const metrics = Object.fromEntries(SCREENER_METRICS.map((key) => [key, none])) as ScreenerRow["metrics"];
      return [{ key: paper.key, paper, base: null, structure: null, metrics: { ...metrics, normalUsd, dividendYield: paper.list === "stocks" ? local() : none } }];
    }
    const claims = equityClaims(structure);
    const perClaims = ({ value, why }: MetricValue): MetricValue => (value === null ? { value, why } : claims === null || claims <= 0 ? missing(NO_CLAIMS) : { value: (value / claims) * 100, why: null });
    const paid = company.accounts.latest?.detail?.dividendsPaid ?? null;
    const abroadYield = (): MetricValue =>
      paid === null ? missing(NO_US_DIVIDENDS) : structure.marketCap === null || structure.marketCap <= 0 ? missing(NO_CLAIMS) : { value: (paid / structure.marketCap) * 100, why: null };
    return [
      {
        key: paper.key,
        paper,
        base: structure.base,
        structure,
        metrics: {
          marketCap: measured.marketCap,
          normalUsd,
          pe: measured.pe,
          evEbitda: measured.evEbitda,
          pb: measured.pb,
          fcfYield: perClaims(company.freeCashFlow),
          dividendYield: paper.list === "stocks" ? local() : abroadYield(),
          roe: measured.roe,
          roic: company.roic,
          revenueGrowth: measured.revenueGrowth,
          netDebtToEbitda: measured.netDebtToEbitda,
        },
      },
    ];
  });
}

// ---------------------------------------------------------------------------
// Filtros
// ---------------------------------------------------------------------------

export interface MetricRange {
  min?: number;
  max?: number;
}

export interface ScreenerFilters {
  list: EquityList | "all";
  sector: string | null;
  base: FundamentalBase | "all";
  ranges: Partial<Record<ScreenerMetric, MetricRange>>;
}

export const NO_FILTERS: ScreenerFilters = { list: "all", sector: null, base: "all", ranges: {} };

export const isActiveRange = (range: MetricRange | undefined): range is MetricRange => range !== undefined && (range.min !== undefined || range.max !== undefined);

/** Las medidas con un mínimo o un máximo puesto, en el orden de la tabla. */
export const activeMetrics = ({ ranges }: ScreenerFilters): ScreenerMetric[] => SCREENER_METRICS.filter((key) => isActiveRange(ranges[key]));

/** Un mínimo por encima del máximo no lo cumple nadie: es un error al escribir, no un resultado. */
export const crossedMetrics = ({ ranges }: ScreenerFilters): ScreenerMetric[] =>
  SCREENER_METRICS.filter((key) => {
    const { min, max } = ranges[key] ?? {};
    return min !== undefined && max !== undefined && min > max;
  });

const isInside = (value: number, { min, max }: MetricRange) => (min === undefined || value >= min) && (max === undefined || value <= max);

export interface ScreenerResult {
  /** Tienen todos los datos pedidos y cumplen. */
  matches: ScreenerRow[];
  /** Cumplen con lo que se sabe, y les falta algún dato pedido. */
  unknown: ScreenerRow[];
  /** Cuántos no cumplen algún filtro. */
  excluded: number;
}

export function screen(rows: readonly ScreenerRow[], filters: ScreenerFilters): ScreenerResult {
  const { list, sector, base } = filters;
  const keys = activeMetrics(filters);
  const result: ScreenerResult = { matches: [], unknown: [], excluded: 0 };
  for (const row of rows) {
    const { paper, metrics } = row;
    const isOut =
      (list !== "all" && paper.list !== list) ||
      (sector !== null && paper.sector !== null && paper.sector !== sector) ||
      (base !== "all" && row.base !== null && row.base !== base) ||
      keys.some((key) => metrics[key].value !== null && !isInside(metrics[key].value!, filters.ranges[key]!));
    if (isOut) result.excluded++;
    else if ((sector !== null && paper.sector === null) || (base !== "all" && row.base === null) || keys.some((key) => metrics[key].value === null)) result.unknown.push(row);
    else result.matches.push(row);
  }
  return result;
}

export interface ScreenerSort {
  key: ScreenerMetric | "symbol";
  desc: boolean;
}

/** Lo que no tiene el dato va siempre al final. */
export function sortScreener(rows: readonly ScreenerRow[], { key, desc }: ScreenerSort): ScreenerRow[] {
  const bySymbol = (a: ScreenerRow, b: ScreenerRow) => a.paper.symbol.localeCompare(b.paper.symbol, "es") || a.key.localeCompare(b.key);
  if (key === "symbol") return rows.toSorted((a, b) => (desc ? bySymbol(b, a) : bySymbol(a, b)));
  return rows.toSorted((a, b) => {
    const [x, y] = [a.metrics[key].value, b.metrics[key].value];
    if (x === null || y === null) return x === y ? bySymbol(a, b) : x === null ? 1 : -1;
    return (desc ? y - x : x - y) || bySymbol(a, b);
  });
}
