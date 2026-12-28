import { medianOf } from "@/engine/macro/trimmedInflation";
import type { EquityModel } from "@/types/equityData";
import { buildBankMetrics, returnOnEquityPct } from "./bankMetrics";
import { buildCapitalStructure, type CapitalStructure } from "./capitalStructure";
import { marginPct } from "./companyResults";
import { fundamentalYearBefore, netDebtToEbitda, yearGrowthPct, type CompanyAccounts, type Fundamentals } from "./fundamentals";
import { EV_NOT_APPLICABLE, MULTIPLE_GAPS, type Multiple } from "./multiples";

/**
 * Las empresas argentinas con balance, una al lado de la otra. No calcula nada propio: cada número sale del mismo
 * motor que lo muestra en la ficha del papel, así no puede haber dos P/E distintos de la misma empresa.
 */

export interface CompanyNote {
  text: string;
  /** Balance y hoja del PDF. */
  source: string;
}

/** Lo que manda el servidor de cada empresa. El precio lo pone la pantalla. */
export interface ComparableCompany {
  symbol: string;
  name: string;
  sector: string | null;
  model: EquityModel;
  nominalValue: number;
  /** Solo el último balance y el de un año antes: alcanza para todo lo que se compara. */
  accounts: Fundamentals;
  /** Del banco, según el BCRA. null: no es un banco o no hay dato. */
  bank: { month: string; irregularPct: number | null; coveragePct: number | null } | null;
  /** Lo que hay que saber para no comparar mal esta empresa con las demás. */
  note: CompanyNote | null;
}

/** `GET /api/equity/comparables`. */
export interface ComparablesResponse {
  companies: ComparableCompany[];
  /** Los bancos del sistema en el mismo mes que informan los de la tabla. null: no está cargado. */
  bankSystem: { month: string; irregularPct: number | null; coveragePct: number | null } | null;
  sources: { filings: string; ipc: string; bank: string };
}

/** Un banco no se compara con una industria: cada grupo tiene su tabla y su mediana. */
export type ComparableGroup = "no_financieras" | "bancos" | "otras";
const GROUP_OF: Record<EquityModel, ComparableGroup> = { no_financiera: "no_financieras", banco: "bancos", inmobiliaria: "otras", mercado: "otras", aseguradora: "otras" };

export const COMPARABLE_METRICS = [
  "marketCap",
  "enterpriseValue",
  "pe",
  "evEbitda",
  "pb",
  "netDebtToEbitda",
  "netDebtToEv",
  "ebitdaMargin",
  "revenueGrowth",
  "roe",
  "roa",
  "leverage",
  "arrears",
  "coverage",
] as const;
export type ComparableMetric = (typeof COMPARABLE_METRICS)[number];

/** Un número o, si no se puede calcular, por qué. */
export interface MetricValue {
  value: number | null;
  why: string | null;
}

export interface ComparableRow {
  symbol: string;
  name: string;
  sector: string | null;
  model: EquityModel;
  group: ComparableGroup;
  /** La misma de la ficha: precio, cantidad de acciones, balance con su fecha y su enlace, y la cuenta de cada múltiplo. */
  structure: CapitalStructure;
  /** Los balances de los que sale lo que no depende del precio. */
  accounts: Fundamentals;
  /** Tamaños en millones de dólares al CCL; múltiplos en veces; el resto en %. */
  metrics: Record<ComparableMetric, MetricValue>;
  note: CompanyNote | null;
}

export interface ComparableQuote {
  priceArs: number | null;
  priceISO: string | null;
}

export const NO_CCL = "Falta el dólar CCL.";
export const NO_YEAR_BEFORE = "Falta algún balance consolidado para comparar con un año antes.";
export const CHANGED_BASE = "La empresa pasó a llevar sus cuentas en dólares: no se compara con el año anterior, en pesos.";
const NO_REVENUE = "Faltan las ventas de algún balance de los últimos 12 meses.";
const NO_BCRA = "El BCRA no informa este dato.";

const known = (value: number | null, why: string): MetricValue => (value === null ? { value: null, why } : { value, why: null });

/** Están los dos balances y el patrimonio promedio no es positivo: un ROE sobre eso no dice nada. */
function returnsOnNothing(accounts: CompanyAccounts): boolean {
  const [end, start] = [accounts.latest?.equityOwners, fundamentalYearBefore(accounts)?.equityOwners];
  return end != null && start != null && end + start <= 0;
}

/**
 * Las medidas de una empresa que se comparan con las de otra, o por qué falta cada una. Las usan la tabla de
 * Fundamentales y el buscador, con el precio de Buenos Aires o el de Nueva York.
 */
export function companyMetrics(
  accounts: CompanyAccounts,
  structure: CapitalStructure,
  { model, bank, ccl }: { model: EquityModel; bank: ComparableCompany["bank"]; ccl: number | null }
): Record<ComparableMetric, MetricValue> {
  const latest = accounts.latest!;
  const { multiples } = structure;
  const { evEbitda } = multiples;
  const banking = buildBankMetrics(accounts);
  // Con precio, a la que lleva sus cuentas en dólares le falta solo el CCL: se dice eso.
  const noCap = structure.base === "USD" && structure.priceCurrency === "ARS" && structure.price !== null && !(ccl !== null && ccl > 0) ? NO_CCL : MULTIPLE_GAPS["sin-capitalizacion"];
  const fromMultiple = ({ value, gap }: Multiple): MetricValue => ({ value, why: gap && (gap === "sin-capitalizacion" ? noCap : MULTIPLE_GAPS[gap]) });
  // Los múltiplos ya están en una sola base. Los tamaños se pasan a dólares para poder ordenarlos juntos.
  const size = (millions: number | null, why: string): MetricValue =>
    millions === null ? { value: null, why } : structure.base === "USD" ? { value: millions, why: null } : known(ccl !== null && ccl > 0 ? millions / ccl : null, NO_CCL);
  // Si el balance del año anterior está pero en otra moneda, el motivo es ese y no que falte.
  const changedBase = fundamentalYearBefore(accounts) === null && accounts.points.some((p) => p.base !== latest.base);
  const noPast = changedBase ? CHANGED_BASE : NO_YEAR_BEFORE;
  const noEbitda = latest.ebitda === null ? MULTIPLE_GAPS["sin-ebitda"] : MULTIPLE_GAPS["ebitda-negativo"];
  const isOperating = model === "no_financiera";
  const notApplicable: MetricValue = { value: null, why: MULTIPLE_GAPS[EV_NOT_APPLICABLE[model] ?? "sin-ebitda"] };
  // Una inmobiliaria tiene valor empresa, aunque no se divida por su EBITDA.
  const noEv = () => {
    if (!isOperating && model !== "inmobiliaria") return notApplicable.why!;
    if (structure.marketCap === null) return noCap;
    return MULTIPLE_GAPS[latest.netDebt === null ? "sin-deuda" : latest.minorityInterest === null ? "sin-terceros" : "empresa-negativo"];
  };
  const noRoe = returnsOnNothing(accounts) ? MULTIPLE_GAPS["patrimonio-negativo"] : noPast;

  return {
    marketCap: size(structure.marketCap, noCap),
    enterpriseValue: size(structure.enterpriseValue, noEv()),
    pe: fromMultiple(multiples.pe),
    evEbitda: fromMultiple(evEbitda),
    pb: fromMultiple(multiples.pb),
    netDebtToEbitda: isOperating ? known(netDebtToEbitda(latest), latest.netDebt === null ? MULTIPLE_GAPS["sin-deuda"] : noEbitda) : notApplicable,
    netDebtToEv: known(structure.netDebtToEvPct, noEv()),
    ebitdaMargin: isOperating ? known(marginPct(latest, "ebitda"), latest.ebitda === null ? noEbitda : NO_REVENUE) : notApplicable,
    revenueGrowth: known(yearGrowthPct(accounts, "revenue"), noPast),
    roe: known(returnOnEquityPct(accounts), noRoe),
    roa: known(banking?.roaPct ?? null, noPast),
    leverage: known(banking?.leverage ?? null, "Solo se calcula en bancos."),
    arrears: known(bank?.irregularPct ?? null, NO_BCRA),
    coverage: known(bank?.coveragePct ?? null, bank?.irregularPct === 0 ? "No tiene mora." : NO_BCRA),
  };
}

function compare(company: ComparableCompany, quote: ComparableQuote | undefined, ccl: number | null): ComparableRow | null {
  const { accounts, model, bank } = company;
  const structure = buildCapitalStructure(
    accounts,
    { model, nominalValue: company.nominalValue },
    { priceArs: quote?.priceArs ?? null, priceISO: quote?.priceISO ?? null, ccl }
  );
  if (!structure) return null;
  return {
    symbol: company.symbol,
    name: company.name,
    sector: company.sector,
    model,
    group: GROUP_OF[model],
    structure,
    accounts,
    note: company.note,
    metrics: companyMetrics(accounts, structure, { model, bank, ccl }),
  };
}

/** Una fila por empresa. Sin precio la fila queda, con lo que sale solo del balance. */
export const buildComparables = (
  companies: readonly ComparableCompany[],
  quotes: ReadonlyMap<string, ComparableQuote>,
  ccl: number | null
): ComparableRow[] => companies.flatMap((company) => compare(company, quotes.get(company.symbol), ccl) ?? []);

// ---------------------------------------------------------------------------
// Mediana del grupo
// ---------------------------------------------------------------------------

/** Con menos empresas, la mediana es casi el dato de una de ellas. */
export const MIN_FOR_MEDIAN = 3;
const SIZES: readonly ComparableMetric[] = ["marketCap", "enterpriseValue"];
/** En unas empresas es real y en otras, en dólares: juntas no tienen una mediana que diga algo. */
const BASE_BOUND: readonly ComparableMetric[] = ["roe", "roa", "revenueGrowth"];

export interface GroupMedian extends MetricValue {
  /** Cuántas empresas entran en la cuenta. */
  count: number;
}

export function medianMetric(rows: readonly ComparableRow[], key: ComparableMetric): GroupMedian {
  const values = rows.flatMap(({ metrics }) => metrics[key].value ?? []);
  const none = (why: string): GroupMedian => ({ value: null, why, count: values.length });
  if (SIZES.includes(key)) return none("De los tamaños no se saca mediana.");
  if (BASE_BOUND.includes(key) && new Set(rows.map((r) => r.structure.base)).size > 1) {
    return none("Unas empresas lo miden en pesos sin la inflación y otras en dólares: no se mezclan.");
  }
  return values.length < MIN_FOR_MEDIAN ? none(`Hay menos de ${MIN_FOR_MEDIAN} empresas con este dato.`) : { value: medianOf(values), why: null, count: values.length };
}

// ---------------------------------------------------------------------------
// Orden
// ---------------------------------------------------------------------------

export interface ComparableSort {
  /** `closeISO`: la fecha del balance. */
  key: ComparableMetric | "symbol" | "closeISO";
  desc: boolean;
}

/** Las que no tienen el dato van siempre al final, para arriba o para abajo. */
export function sortComparables(rows: readonly ComparableRow[], { key, desc }: ComparableSort): ComparableRow[] {
  const bySymbol = (a: ComparableRow, b: ComparableRow) => a.symbol.localeCompare(b.symbol, "es");
  if (key === "symbol") return [...rows].sort((a, b) => (desc ? bySymbol(b, a) : bySymbol(a, b)));
  if (key === "closeISO") {
    const byClose = (a: ComparableRow, b: ComparableRow) => a.structure.closeISO.localeCompare(b.structure.closeISO);
    return [...rows].sort((a, b) => (desc ? byClose(b, a) : byClose(a, b)) || bySymbol(a, b));
  }
  return [...rows].sort((a, b) => {
    const [x, y] = [a.metrics[key].value, b.metrics[key].value];
    if (x === null || y === null) return x === y ? bySymbol(a, b) : x === null ? 1 : -1;
    return x === y ? bySymbol(a, b) : desc ? y - x : x - y;
  });
}

/** Los sectores con varias empresas para comparar: los de una sola empresa no se ofrecen como filtro. */
export function comparableSectors(rows: readonly ComparableRow[]): Array<{ sector: string; count: number }> {
  const counts = new Map<string, number>();
  for (const { sector } of rows) if (sector) counts.set(sector, (counts.get(sector) ?? 0) + 1);
  return [...counts]
    .filter(([, count]) => count >= MIN_FOR_MEDIAN)
    .map(([sector, count]) => ({ sector, count }))
    .sort((a, b) => b.count - a.count || a.sector.localeCompare(b.sector, "es"));
}
