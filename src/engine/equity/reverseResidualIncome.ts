/**
 * Ingreso residual inverso (clean-surplus RIM) para bancos y aseguradoras.
 *
 * En una entidad financiera los depósitos y la caja son parte del negocio, así que el flujo libre no sirve para valuar.
 * En vez de estimar un precio justo, busca qué ROE sostenido explica el valor de mercado de hoy a partir del patrimonio
 * atribuible a los accionistas (`equityOwners`, el mismo denominador del P/B en `multiples.ts`).
 *
 * El crecimiento orgánico perpetuo después del horizonte explícito queda acotado a `min(terminalPct, max(0, (1 - payout) * ROE))`,
 * de modo que:
 * - Si P/B = 1,00x, el ROE implícito es exactamente igual a la tasa de descuento (`ke`).
 * - Si se reparte el 100% de las ganancias, el modelo coincide con `ROE = P/B × ke`.
 * - En estado estacionario `(1 - payout) × ROE = terminalPct`, coincide con Gordon `P/B = (ROE - g) / (ke - g)`.
 * - El valor presente es idéntico al de un DDM clean-surplus y estrictamente creciente en el ROE.
 */
import type { EquityModel } from "@/types/equityData";

export const hasResidualIncome = (model: EquityModel): boolean => model === "banco" || model === "aseguradora";

export interface RimTerms {
  /** Costo del capital propio (tasa de descuento anual), en %. */
  discountPct: number;
  /** Tope de crecimiento anual perpetuo del patrimonio después de los primeros años, en %. */
  terminalPct: number;
  /** Porcentaje de las ganancias que se reparte (dividendos y recompras), entre 0 y 100. */
  payoutPct: number;
  /** Años que dura la etapa explícita de reinversión. */
  years: number;
}

export const MIN_ROE_PCT = 0;
export const MAX_ROE_PCT = 80;
/** Con la tasa pegada al crecimiento final, el valor de los años lejanos se va a infinito. */
const MIN_SPREAD_PCT = 1;

export const isValidRimTerms = ({ discountPct, terminalPct, payoutPct, years }: RimTerms): boolean =>
  [discountPct, terminalPct, payoutPct, years].every(Number.isFinite) &&
  Number.isInteger(years) &&
  years >= 1 &&
  years <= 30 &&
  payoutPct >= 0 &&
  payoutPct <= 100 &&
  terminalPct >= 0 &&
  terminalPct <= 20 &&
  discountPct >= 1 &&
  discountPct <= 60 &&
  discountPct - terminalPct >= MIN_SPREAD_PCT;

export interface RimPresentValue {
  total: number;
  explicitRi: number;
  terminalRi: number;
  /** Porcentaje del valor total que proviene de los años posteriores a `years` (equivalente DDM, acotado a [0, 100]). */
  terminalSharePct: number;
}

/** Valor hoy del patrimonio de partida más el ingreso residual futuro a un ROE sostenido `roePct`. */
export function presentValueRim(bookEquity: number, roePct: number, { discountPct, terminalPct, payoutPct, years }: RimTerms): RimPresentValue {
  const r = roePct / 100;
  const ke = discountPct / 100;
  const gTerm = terminalPct / 100;
  const p = payoutPct / 100;

  let book = bookEquity;
  let explicitRi = 0;
  for (let year = 1; year <= years; year++) {
    explicitRi += ((r - ke) * book) / (1 + ke) ** year;
    const retainedGrowth = r > 0 ? r * (1 - p) : r;
    book = Math.max(0, book * (1 + retainedGrowth));
  }

  const gEff = Math.min(gTerm, Math.max(0, (1 - p) * r));
  const terminalRi = ((r - ke) * book) / (ke - gEff) / (1 + ke) ** years;
  const total = bookEquity + explicitRi + terminalRi;
  const terminalDdm = ((r - gEff) * book) / (ke - gEff) / (1 + ke) ** years;
  const terminalSharePct = total > 0 ? Math.max(0, Math.min(100, (terminalDdm / total) * 100)) : 0;

  return { total, explicitRi, terminalRi, terminalSharePct };
}

export type ImpliedRoe =
  | {
      kind: "valor";
      roePct: number;
      /** `roePct - discountPct`, en puntos porcentuales. */
      excessSpreadPct: number;
      /** Qué porcentaje del valor de mercado explica el patrimonio actual (`bookEquity / marketCap`). */
      bookSharePct: number;
      terminalSharePct: number;
    }
  /** El precio pide más de 80% o menos de 0% de ROE sostenido. */
  | { kind: "mas" | "menos" };

/** null si el valor de mercado o el patrimonio no son positivos, o si los supuestos no cierran. */
export function impliedRoe(marketCap: number | null, bookEquity: number | null, terms: RimTerms): ImpliedRoe | null {
  if (marketCap === null || bookEquity === null || !(marketCap > 0) || !(bookEquity > 0) || !isValidRimTerms(terms)) return null;
  const valueAt = (roePct: number) => presentValueRim(bookEquity, roePct, terms).total;
  if (valueAt(MAX_ROE_PCT) < marketCap) return { kind: "mas" };
  if (valueAt(MIN_ROE_PCT) > marketCap) return { kind: "menos" };

  let [low, high] = [MIN_ROE_PCT, MAX_ROE_PCT];
  for (let i = 0; i < 60; i++) {
    const middle = (low + high) / 2;
    if (valueAt(middle) < marketCap) low = middle;
    else high = middle;
  }
  const roePct = (low + high) / 2;
  const { terminalSharePct } = presentValueRim(bookEquity, roePct, terms);
  return {
    kind: "valor",
    roePct,
    excessSpreadPct: roePct - terms.discountPct,
    bookSharePct: (bookEquity / marketCap) * 100,
    terminalSharePct,
  };
}

const DISCOUNT_STEPS = [-2, -1, 0, 1, 2] as const;
const TERMINAL_STEPS = [-1, -0.5, 0, 0.5, 1] as const;

export interface RimGrid {
  /** Crecimiento final de cada columna, en %. */
  terminals: number[];
  rows: Array<{ discountPct: number; cells: Array<ImpliedRoe | null> }>;
}

/** Cinco tasas de descuento por cinco crecimientos finales alrededor de los elegidos. */
export function impliedRoeGrid(marketCap: number | null, bookEquity: number | null, terms: RimTerms): RimGrid {
  const terminals = TERMINAL_STEPS.map((step) => terms.terminalPct + step);
  return {
    terminals,
    rows: DISCOUNT_STEPS.map((step) => {
      const discountPct = terms.discountPct + step;
      return {
        discountPct,
        cells: terminals.map((terminalPct) => impliedRoe(marketCap, bookEquity, { ...terms, discountPct, terminalPct })),
      };
    }),
  };
}

/** Supuestos iniciales redondeados para empezar (no son datos ni recomendaciones). */
export function startingRimTerms(base: "ARS" | "USD", isLocal: boolean): RimTerms {
  if (base === "ARS") return { discountPct: 12, terminalPct: 1, payoutPct: 40, years: 10 };
  return { discountPct: isLocal ? 14 : 9, terminalPct: 2.5, payoutPct: 40, years: 10 };
}
