/**
 * Fundamentales de empresas de EE.UU. a partir de lo que presentan a la SEC.
 *
 * Los 10-Q traen los resultados acumulados desde el inicio del ejercicio, y el flujo de caja solo así. Los 12
 * meses son: acumulado de este ejercicio + ejercicio anterior completo − mismo acumulado del ejercicio
 * anterior. Nunca se anualiza un trimestre.
 *
 * Un ejercicio puede tener 52 o 53 semanas y no cierra siempre el mismo día, así que los períodos se
 * emparejan por fecha con unos días de tolerancia, no por el número de trimestre que declara la empresa.
 */

/** Un dato presentado a la SEC. `start` es null en los saldos de balance. */
export interface SecFact {
  start: string | null;
  end: string;
  value: number;
  /** Número de presentación. */
  accession: string;
  form: string;
  filedISO: string;
}

export const FUNDAMENTAL_ISSUES = {
  reexpresado:
    "La empresa cambió después los números del ejercicio anterior, por una venta de negocio o un cambio de criterio: los 12 meses mezclan las dos bases.",
} as const;
export type FundamentalIssue = keyof typeof FUNDAMENTAL_ISSUES;

export interface TrailingValue {
  value: number;
  issue?: FundamentalIssue;
}

const DAY_MS = 86_400_000;
const toDay = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / DAY_MS;
/** Días del período, con los dos extremos. */
const lengthOf = (fact: SecFact) => (fact.start === null ? 0 : toDay(fact.end) - toDay(fact.start) + 1);
const isNear = (a: number, b: number, days: number) => Math.abs(a - b) <= days;

/** 52 semanas son 364 días y 53 son 371. */
const isYear = (fact: SecFact) => lengthOf(fact) >= 350 && lengthOf(fact) <= 380;
/** Un trimestre dura 13 semanas. PepsiCo hace tres de 12 y uno de 16, o de 17 en un ejercicio de 53. */
const isQuarterLong = (days: number) => days >= 80 && days <= 120;
const EDGE_TOLERANCE = 3;
/** Entre un ejercicio de 52 semanas y uno de 53, un acumulado puede correrse una semana. */
const LENGTH_TOLERANCE = 10;
/** Diferencia desde la que un número presentado de nuevo cuenta como reexpresado, sobre el ejercicio completo. */
const RESTATED = 0.01;

/** La última presentación manda: es la que incorpora las correcciones. */
const newest = (facts: readonly SecFact[]): SecFact | null =>
  facts.reduce<SecFact | null>((best, f) => (best === null || f.filedISO > best.filedISO ? f : best), null);

/** Los trimestres que el mismo 10-K publica desde `fromISO` hasta el fin del ejercicio, sumados. null si falta alguno. */
function restOfYear(facts: readonly SecFact[], year: SecFact, fromISO: string): number | null {
  const quarters = facts.filter((f) => f.accession === year.accession && f.start !== null && isQuarterLong(lengthOf(f)));
  let [end, sum] = [fromISO, 0];
  while (toDay(end) < toDay(year.end) - EDGE_TOLERANCE) {
    const next = quarters.find((f) => isNear(toDay(f.start!), toDay(end) + 1, EDGE_TOLERANCE));
    if (!next) return null;
    end = next.end;
    sum += next.value;
  }
  return sum;
}

/**
 * Suma de los 12 meses que terminan en `closeISO`. null si falta alguno de los tres períodos.
 *
 * El ejercicio anterior y su acumulado se restan entre sí, así que tienen que estar en la misma base: del
 * acumulado se toma lo que se había presentado hasta ese 10-K, no la versión reexpresada del 10-Q de este año. Si el
 * 10-K abre los trimestres, van esos: cuando separa un negocio, también cambia el acumulado que ya había presentado.
 *
 * `since`: el renglón existe desde esa fecha, así que un período anterior que falta vale cero.
 */
export function trailingYear(facts: readonly SecFact[], closeISO: string, since?: string): TrailingValue | null {
  const flows = facts.filter((f) => f.start !== null);
  const closing = flows.filter((f) => f.end === closeISO && lengthOf(f) <= 380);
  if (closing.length === 0) return null;
  const longest = Math.max(...closing.map(lengthOf));
  const current = newest(closing.filter((f) => lengthOf(f) === longest))!;
  if (isYear(current)) return { value: current.value };

  const start = toDay(current.start!);
  const year = newest(flows.filter((f) => isYear(f) && isNear(toDay(f.end) + 1, start, EDGE_TOLERANCE)));
  const isBefore = (day: number) => since !== undefined && day < toDay(since);
  if (!year) return isBefore(start - 1) ? { value: current.value } : null;
  const same = flows.filter(
    (f) => isNear(toDay(f.start!), toDay(year.start!), EDGE_TOLERANCE) && isNear(lengthOf(f), longest, LENGTH_TOLERANCE)
  );
  const latest = newest(same);
  if (!latest) return isBefore(toDay(closeISO) - 365) ? { value: current.value + year.value } : null;
  const rest = restOfYear(facts, year, latest.end);
  const original = rest === null ? (newest(same.filter((f) => f.filedISO <= year.filedISO)) ?? latest).value : year.value - rest;
  const isRestated = Math.abs(latest.value - original) > Math.abs(year.value) * RESTATED;
  const value = current.value + year.value - original;
  return isRestated ? { value, issue: "reexpresado" } : { value };
}

/**
 * El trimestre suelto que termina en `closeISO`. El flujo de caja y el cuarto trimestre no se publican sueltos: salen de
 * restar dos acumulados del mismo ejercicio. null si falta alguno.
 */
export function singleQuarter(facts: readonly SecFact[], closeISO: string): number | null {
  const closing = facts.filter((f) => f.start !== null && f.end === closeISO && lengthOf(f) <= 380);
  const own = newest(closing.filter((f) => isQuarterLong(lengthOf(f))));
  if (own) return own.value;
  if (closing.length === 0) return null;
  const longest = Math.max(...closing.map(lengthOf));
  const total = newest(closing.filter((f) => lengthOf(f) === longest))!;
  const before = newest(
    facts.filter((f) => f.start !== null && isNear(toDay(f.start), toDay(total.start!), EDGE_TOLERANCE) && isQuarterLong(toDay(closeISO) - toDay(f.end)) && f.filedISO <= total.filedISO)
  );
  return before && total.value - before.value;
}

/** Saldo al cierre. */
export function balanceAt(facts: readonly SecFact[], closeISO: string): number | null {
  return newest(facts.filter((f) => f.start === null && f.end === closeISO))?.value ?? null;
}

// ---------------------------------------------------------------------------
// Un cierre
// ---------------------------------------------------------------------------

/** Resultados y flujo de caja: se llevan a 12 meses. */
export const US_FLOWS = [
  "revenue",
  "operatingIncome",
  "depreciation",
  "pretaxIncome",
  "interestExpense",
  "netIncome",
  "preferredDividends",
  "operatingCashFlow",
] as const;
export type UsFlow = (typeof US_FLOWS)[number];

/** Saldos al cierre. */
export const US_BALANCES = ["assets", "equity", "preferredEquity", "minorityInterest", "debt", "cash", "shortInvestments", "longInvestments"] as const;
export type UsBalance = (typeof US_BALANCES)[number];

/**
 * Lo que solo usan los estados y los controles contables. Van aparte porque no entran en los múltiplos: si una empresa
 * no los publica, su valuación no cambia.
 */
export const US_DETAIL_FLOWS = ["costOfRevenue", "grossProfit", "incomeTax", "interestCost", "investingCashFlow", "financingCashFlow", "dividendsPaid", "shareRepurchases", "capex", "stockCompensation"] as const;
export type UsDetailFlow = (typeof US_DETAIL_FLOWS)[number];
export const US_DETAIL_BALANCES = ["currentAssets", "currentLiabilities", "debtLong"] as const;
export type UsDetailBalance = (typeof US_DETAIL_BALANCES)[number];
type AnyFlow = UsFlow | UsDetailFlow;
type AnyBalance = UsBalance | UsDetailBalance;

/** Etiquetas del mismo renglón, en orden de preferencia: cada empresa elige la suya y algunas la cambian con los años. */
type Line = readonly string[];

/**
 * Un renglón del balance. Con `since`, la empresa lo tiene desde esa fecha y antes valía cero. Con `until`, dejó de
 * tenerlo: desde esa fecha vale cero aunque ya no lo publique.
 */
interface LineRule {
  anyOf: Line;
  since?: string;
  until?: string;
}

/**
 * De dónde sale un dato. `sumOf` son renglones distintos que se suman, o se restan con `minus`; tienen que estar
 * todos, salvo los opcionales, que la empresa no informa cuando son cero.
 */
export type ConceptRule = LineRule | { sumOf: ReadonlyArray<LineRule & { minus?: true; optional?: true }> };

/** `no-tiene`: consta en el balance que la empresa no tiene ese renglón, y vale cero. */
export type UsConcepts = Partial<Record<AnyFlow | AnyBalance, ConceptRule | "no-tiene">>;

/** Importes en millones de dólares; los resultados y flujos, de los últimos 12 meses. */
export interface UsFundamentalPoint extends Record<UsFlow | UsBalance, number | null>, Partial<Record<UsDetailFlow | UsDetailBalance, number | null>> {
  closeISO: string;
  form: string;
  filedISO: string;
  /** El 10-Q o 10-K de ese cierre. */
  url: string;
  /** Millones de acciones, todas las clases. */
  shares: number | null;
  sharesAsOfISO: string | null;
  /** El promedio del trimestre va cuando la tapa no trae el total: es de unas semanas antes. `balance`: las del cierre. */
  sharesBasis: "tapa" | "promedio" | "balance" | null;
  issues?: Partial<Record<UsFlow, FundamentalIssue>>;
  /** Intereses pagados que van en financiación. Solo en empresas de otros países: con normas de EE.UU. van siempre en el flujo operativo. */
  interestInFinancing?: number | null;
  /** El trimestre solo, sin acumular. */
  quarter?: Partial<Record<AnyFlow | "interestInFinancing", number | null>>;
}

/** `src/data/equity/us_financials.json`. Lo escribe `npm run us:update`. */
export interface UsFinancialsFile {
  _metadata: { source: string; url: string; updatedISO: string; units: string };
  /** Por símbolo en EE.UU., del cierre más viejo al más nuevo. */
  companies: Record<string, UsFundamentalPoint[]>;
}

/**
 * Lo que la SEC no trae en los datos estructurados porque la empresa lo abre por clase, leído de la presentación. Vale
 * para los cierres de `fromISO` a `toISO`: un cierre nuevo queda sin el dato hasta que alguien lo lea.
 */
export interface UsReading {
  symbol: string;
  fromISO: string;
  toISO: string;
  /** Millones de acciones, sumadas todas las clases. Sin `sharesAsOfISO`, son las del cierre. */
  shares?: number;
  sharesAsOfISO?: string;
  /** Acciones preferidas, en millones de dólares. */
  preferredEquity?: number;
  /** Inversión de 12 meses en bienes de uso e intangibles, en millones de dólares, si la empresa la publica con una etiqueta propia. */
  capex?: number;
  /** De dónde sale la cuenta, si no es una suma. */
  note?: string;
  url: string;
}

/** `src/data/equity/us_readings.json`. */
export interface UsReadingsFile {
  _metadata: { description: string; rules: string[]; asOf: string };
  readings: UsReading[];
}

/** Lo leído de un cierre. */
export function readingAt(readings: readonly UsReading[], symbol: string, closeISO: string): Pick<UsReading, "shares" | "sharesAsOfISO" | "preferredEquity" | "capex"> {
  const inside = readings.filter((r) => r.symbol === symbol && r.fromISO <= closeISO && closeISO <= r.toISO);
  const count = inside.find((r) => r.shares !== undefined);
  return {
    shares: count?.shares,
    sharesAsOfISO: count?.sharesAsOfISO,
    preferredEquity: inside.find((r) => r.preferredEquity !== undefined)?.preferredEquity,
    capex: inside.find((r) => r.capex !== undefined)?.capex,
  };
}

/** Alguna tapa trae las acciones multiplicadas por mil. Ninguna empresa de EE.UU. pasa de 100.000 millones. */
export const isShareCount = (shares: number) => shares > 0 && shares < 1e11;

/** Lo que piden los múltiplos. */
export const US_HISTORY_KEYS = [
  "operatingIncome",
  "depreciation",
  "pretaxIncome",
  "interestExpense",
  "netIncome",
  "preferredDividends",
  "equity",
  "preferredEquity",
  "minorityInterest",
  "debt",
  "cash",
  "shortInvestments",
] as const;
export type UsHistoryKey = (typeof US_HISTORY_KEYS)[number];

/** Un cierre con lo que se sabía el día en que se presentó, sin las correcciones que vinieron después. */
export type UsHistoryPoint = Pick<UsFundamentalPoint, "closeISO" | "filedISO" | "shares" | "sharesAsOfISO" | UsHistoryKey>;

/** `src/data/equity/us_history.json`: los últimos diez años, para las bandas de valuación. */
export interface UsHistoryFile {
  _metadata: UsFinancialsFile["_metadata"];
  companies: Record<string, UsHistoryPoint[]>;
}

type ReadConcept = (concept: string) => readonly SecFact[];
type Measure = (facts: readonly SecFact[], since?: string) => TrailingValue | null;

const toMillions = (value: number) => Math.round(value / 1e5) / 10;

/**
 * Cada etiqueta se mide sola y vale la primera que alcanza. Solo si ninguna cubre los 12 meses se leen juntas:
 * es una empresa que cambió de etiqueta en el medio.
 */
function measureLine({ anyOf, since, until }: LineRule, read: ReadConcept, measure: Measure, closeISO: string): TrailingValue | null {
  if ((since !== undefined && closeISO < since) || (until !== undefined && closeISO >= until)) return { value: 0 };
  return anyOf.reduce<TrailingValue | null>((found, concept) => found ?? measure(read(concept), since), null) ?? measure(anyOf.flatMap((c) => read(c)), since);
}

function applyRule(rule: ConceptRule | "no-tiene" | undefined, read: ReadConcept, measure: Measure, closeISO: string): TrailingValue | null {
  if (rule === undefined) return null;
  if (rule === "no-tiene") return { value: 0 };
  if ("anyOf" in rule) return measureLine(rule, read, measure, closeISO);
  const parts = rule.sumOf.map((part) => ({ ...part, result: measureLine(part, read, measure, closeISO) }));
  if (parts.some((p) => p.result === null && !p.optional) || parts.every((p) => p.result === null)) return null;
  const issue = parts.find((p) => p.result?.issue)?.result?.issue;
  return { value: parts.reduce((sum, p) => sum + (p.minus ? -1 : 1) * (p.result?.value ?? 0), 0), ...(issue && { issue }) };
}

/** Hasta acá, ventas menos costo y resultado bruto son el mismo número. */
const SAME_GROSS = 0.01;

/**
 * El costo y el resultado bruto tienen que cerrar con las ventas. Si se publica uno solo, el otro es la resta; si no
 * cierran, no se usa ninguno.
 */
function closeGross(flows: Partial<Record<AnyFlow, number | null>>) {
  const { revenue = null, costOfRevenue: cost = null, grossProfit: gross = null } = flows;
  if (revenue === null || (cost === null && gross === null)) return { costOfRevenue: null, grossProfit: null };
  const round = (v: number) => Math.round(v * 10) / 10;
  if (cost === null) return { costOfRevenue: round(revenue - gross!), grossProfit: gross };
  if (gross === null) return { costOfRevenue: cost, grossProfit: round(revenue - cost) };
  return Math.abs(revenue - cost - gross) <= Math.abs(revenue) * SAME_GROSS ? { costOfRevenue: cost, grossProfit: gross } : { costOfRevenue: null, grossProfit: null };
}

/** Los renglones de un cierre, en millones. Lo que la empresa no informa queda en null. */
export function readUsPoint(
  concepts: UsConcepts,
  read: ReadConcept,
  closeISO: string
): Pick<UsFundamentalPoint, UsFlow | UsBalance | UsDetailFlow | UsDetailBalance | "issues" | "quarter"> {
  const issues: Partial<Record<UsFlow, FundamentalIssue>> = {};
  const all = [...US_FLOWS, ...US_DETAIL_FLOWS] as const;
  const twelveMonths = Object.fromEntries(
    all.map((key) => {
      const result = applyRule(concepts[key], read, (facts, since) => trailingYear(facts, closeISO, since), closeISO);
      if (result?.issue && (US_FLOWS as readonly string[]).includes(key)) issues[key as UsFlow] = result.issue;
      return [key, result && toMillions(result.value)];
    })
  ) as Record<AnyFlow, number | null>;
  const ownQuarter = Object.fromEntries(
    all.map((key) => {
      const measure: Measure = (facts) => {
        const value = singleQuarter(facts, closeISO);
        return value === null ? null : { value };
      };
      const result = applyRule(concepts[key], read, measure, closeISO);
      return [key, result && toMillions(result.value)];
    })
  ) as Record<AnyFlow, number | null>;
  // El estado de cambios en el patrimonio repite saldos viejos, a veces con un ajuste posterior que el balance no tiene:
  // un saldo sale solo de las presentaciones que traen el balance de esa fecha.
  const withSheet = new Set(read("Assets").filter((f) => f.start === null && f.end === closeISO).map((f) => f.accession));
  const balances = Object.fromEntries(
    [...US_BALANCES, ...US_DETAIL_BALANCES].map((key) => {
      const measure: Measure = (facts) => {
        const value = balanceAt(withSheet.size > 0 ? facts.filter((f) => withSheet.has(f.accession)) : facts, closeISO);
        return value === null ? null : { value };
      };
      const result = applyRule(concepts[key], read, measure, closeISO);
      return [key, result && toMillions(result.value)];
    })
  ) as Record<AnyBalance, number | null>;
  return {
    ...twelveMonths,
    ...closeGross(twelveMonths),
    ...balances,
    quarter: { ...ownQuarter, ...closeGross(ownQuarter) },
    ...(Object.keys(issues).length > 0 && { issues }),
  };
}
