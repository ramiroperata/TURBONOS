/**
 * DCF inverso: en vez de estimar cuánto vale una empresa, busca qué crecimiento del flujo libre hace que los flujos
 * futuros, descontados, sumen lo que hoy vale en el mercado. No dice si el precio está bien: dice qué hay que creer.
 *
 * El flujo libre ya descontó los intereses, así que es de quienes ponen el capital propio: se compara con el valor de
 * mercado más la parte de los socios y las preferidas, y se descuenta a una sola tasa, la que se le pide a una acción.
 *
 * Los flujos llegan una vez por año, al final de cada uno. En las que ajustan por inflación todo es real: el flujo está en
 * pesos de hoy, así que la tasa y los crecimientos van por encima de la inflación.
 */

export interface DcfTerms {
  /** Tasa anual a la que se descuentan los flujos, en %. */
  discountPct: number;
  /** Crecimiento anual para siempre, después de los primeros años, en %. */
  terminalPct: number;
  /** Años que dura el crecimiento que se busca. */
  years: number;
}

/** Entre estos crecimientos se busca. Afuera, el número no dice nada: es un flujo de partida que no representa a la empresa. */
export const MIN_GROWTH_PCT = -50;
export const MAX_GROWTH_PCT = 100;
/** Con la tasa pegada al crecimiento final, el valor de los años lejanos se va a infinito. */
const MIN_SPREAD_PCT = 1;

export const isValidTerms = ({ discountPct, terminalPct, years }: DcfTerms): boolean =>
  [discountPct, terminalPct, years].every(Number.isFinite) && Number.isInteger(years) && years >= 1 && years <= 30 && terminalPct > -20 && discountPct <= 60 && discountPct - terminalPct >= MIN_SPREAD_PCT;

interface PresentValue {
  total: number;
  /** Lo que aportan los años posteriores a `years`. */
  terminal: number;
}

/** Valor hoy de los flujos que siguen a `flow`, el de los últimos 12 meses. */
export function presentValue(flow: number, growthPct: number, { discountPct, terminalPct, years }: DcfTerms): PresentValue {
  const [growth, discount, final] = [1 + growthPct / 100, 1 + discountPct / 100, 1 + terminalPct / 100];
  let [first, current] = [0, flow];
  for (let year = 1; year <= years; year++) {
    current *= growth;
    first += current / discount ** year;
  }
  const terminal = (current * final) / (discount - final) / discount ** years;
  return { total: first + terminal, terminal };
}

export type ImpliedGrowth =
  | { kind: "valor"; growthPct: number; /** Qué parte del valor viene de los años posteriores, en %. */ terminalSharePct: number }
  /** El precio pide más, o menos, que los extremos entre los que se busca. */
  | { kind: "mas" | "menos" };

/** null si el flujo de partida o el valor no son positivos, o si los supuestos no cierran. */
export function impliedGrowth(marketValue: number | null, flow: number | null, terms: DcfTerms): ImpliedGrowth | null {
  if (marketValue === null || flow === null || !(marketValue > 0) || !(flow > 0) || !isValidTerms(terms)) return null;
  const valueAt = (growthPct: number) => presentValue(flow, growthPct, terms).total;
  if (valueAt(MAX_GROWTH_PCT) < marketValue) return { kind: "mas" };
  if (valueAt(MIN_GROWTH_PCT) > marketValue) return { kind: "menos" };
  let [low, high] = [MIN_GROWTH_PCT, MAX_GROWTH_PCT];
  // El valor siempre sube con el crecimiento: partir al medio llega a la única solución.
  for (let i = 0; i < 60; i++) {
    const middle = (low + high) / 2;
    if (valueAt(middle) < marketValue) low = middle;
    else high = middle;
  }
  const growthPct = (low + high) / 2;
  const { total, terminal } = presentValue(flow, growthPct, terms);
  return { kind: "valor", growthPct, terminalSharePct: (terminal / total) * 100 };
}

const DISCOUNT_STEPS = [-2, -1, 0, 1, 2] as const;
const TERMINAL_STEPS = [-1, -0.5, 0, 0.5, 1] as const;

export interface DcfGrid {
  /** Crecimiento final de cada columna, en %. */
  terminals: number[];
  rows: Array<{ discountPct: number; cells: Array<ImpliedGrowth | null> }>;
}

/** Cinco tasas por cinco crecimientos finales alrededor de los elegidos: cuánto cambia la respuesta si cambian los supuestos. */
export function impliedGrowthGrid(marketValue: number | null, flow: number | null, terms: DcfTerms): DcfGrid {
  const terminals = TERMINAL_STEPS.map((step) => terms.terminalPct + step);
  return {
    terminals,
    rows: DISCOUNT_STEPS.map((step) => {
      const discountPct = terms.discountPct + step;
      return { discountPct, cells: terminals.map((terminalPct) => impliedGrowth(marketValue, flow, { ...terms, discountPct, terminalPct })) };
    }),
  };
}

/** De quiénes es el flujo libre: los accionistas, los socios de las controladas y las preferidas. En millones. */
export const equityClaims = ({ marketCap, minorityInterest, preferredEquity }: { marketCap: number | null; minorityInterest: number | null; preferredEquity: number }): number | null =>
  marketCap === null || minorityInterest === null ? null : marketCap + minorityInterest + preferredEquity;

/**
 * Los supuestos con los que abre la calculadora. Son números redondos para empezar, no datos: dependen de cada uno. A una
 * empresa argentina se le pide más, por el riesgo del país. En dólares van con inflación y en pesos, por encima de la inflación.
 */
export function startingTerms(base: "ARS" | "USD", isLocal: boolean): DcfTerms {
  if (base === "ARS") return { discountPct: 12, terminalPct: 1, years: 10 };
  return { discountPct: isLocal ? 14 : 9, terminalPct: 2.5, years: 10 };
}
