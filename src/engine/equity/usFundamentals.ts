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
const EDGE_TOLERANCE = 3;
/** Entre un ejercicio de 52 semanas y uno de 53, un acumulado puede correrse una semana. */
const LENGTH_TOLERANCE = 10;
/** Diferencia desde la que un número presentado de nuevo cuenta como reexpresado, sobre el ejercicio completo. */
const RESTATED = 0.01;

/** La última presentación manda: es la que incorpora las correcciones. */
const newest = (facts: readonly SecFact[]): SecFact | null =>
  facts.reduce<SecFact | null>((best, f) => (best === null || f.filedISO > best.filedISO ? f : best), null);

/**
 * Suma de los 12 meses que terminan en `closeISO`. null si falta alguno de los tres períodos.
 *
 * El ejercicio anterior y su acumulado se restan entre sí, así que tienen que estar en la misma base: del
 * acumulado se toma lo que se había presentado hasta ese 10-K, no la versión reexpresada del 10-Q de este año.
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
  const original = newest(same.filter((f) => f.filedISO <= year.filedISO)) ?? latest;
  const isRestated = Math.abs(latest.value - original.value) > Math.abs(year.value) * RESTATED;
  const value = current.value + year.value - original.value;
  return isRestated ? { value, issue: "reexpresado" } : { value };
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

/** Etiquetas del mismo renglón, en orden de preferencia: cada empresa elige la suya y algunas la cambian con los años. */
type Line = readonly string[];

/** Un renglón del balance. Con `since`, la empresa lo tiene desde esa fecha y antes valía cero. */
interface LineRule {
  anyOf: Line;
  since?: string;
}

/**
 * De dónde sale un dato. `sumOf` son renglones distintos que se suman, o se restan con `minus`; tienen que estar
 * todos, salvo los opcionales, que la empresa no informa cuando son cero.
 */
export type ConceptRule = LineRule | { sumOf: ReadonlyArray<LineRule & { minus?: true; optional?: true }> };

/** `no-tiene`: consta en el balance que la empresa no tiene ese renglón, y vale cero. */
export type UsConcepts = Partial<Record<UsFlow | UsBalance, ConceptRule | "no-tiene">>;

/** Importes en millones de dólares; los resultados y flujos, de los últimos 12 meses. */
export interface UsFundamentalPoint extends Record<UsFlow | UsBalance, number | null> {
  closeISO: string;
  form: string;
  filedISO: string;
  /** El 10-Q o 10-K de ese cierre. */
  url: string;
  /** Millones de acciones, todas las clases. */
  shares: number | null;
  sharesAsOfISO: string | null;
  /** El promedio del trimestre va cuando la tapa no trae el total: es de unas semanas antes. */
  sharesBasis: "tapa" | "promedio" | null;
  issues?: Partial<Record<UsFlow, FundamentalIssue>>;
}

/** `src/data/equity/us_financials.json`. Lo escribe `npm run us:update`. */
export interface UsFinancialsFile {
  _metadata: { source: string; url: string; updatedISO: string; units: string };
  /** Por símbolo en EE.UU., del cierre más viejo al más nuevo. */
  companies: Record<string, UsFundamentalPoint[]>;
}

type ReadConcept = (concept: string) => readonly SecFact[];
type Measure = (facts: readonly SecFact[], since?: string) => TrailingValue | null;

const toMillions = (value: number) => Math.round(value / 1e5) / 10;

/**
 * Cada etiqueta se mide sola y vale la primera que alcanza. Solo si ninguna cubre los 12 meses se leen juntas:
 * es una empresa que cambió de etiqueta en el medio.
 */
function measureLine({ anyOf, since }: LineRule, read: ReadConcept, measure: Measure, closeISO: string): TrailingValue | null {
  if (since !== undefined && closeISO < since) return { value: 0 };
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

/** Los renglones de un cierre, en millones. Lo que la empresa no informa queda en null. */
export function readUsPoint(concepts: UsConcepts, read: ReadConcept, closeISO: string): Pick<UsFundamentalPoint, UsFlow | UsBalance | "issues"> {
  const issues: Partial<Record<UsFlow, FundamentalIssue>> = {};
  const flows = Object.fromEntries(
    US_FLOWS.map((key) => {
      const result = applyRule(concepts[key], read, (facts, since) => trailingYear(facts, closeISO, since), closeISO);
      if (result?.issue) issues[key] = result.issue;
      return [key, result && toMillions(result.value)];
    })
  ) as Record<UsFlow, number | null>;
  const balances = Object.fromEntries(
    US_BALANCES.map((key) => {
      const measure: Measure = (facts) => {
        const value = balanceAt(facts, closeISO);
        return value === null ? null : { value };
      };
      const result = applyRule(concepts[key], read, measure, closeISO);
      return [key, result && toMillions(result.value)];
    })
  ) as Record<UsBalance, number | null>;
  return { ...flows, ...balances, ...(Object.keys(issues).length > 0 && { issues }) };
}
