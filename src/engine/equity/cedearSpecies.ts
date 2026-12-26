/**
 * Un CEDEAR cotiza en pesos, en dólar MEP (especie D) y en dólar cable (especie C). Pesos sobre D es el MEP
 * del papel; pesos sobre C, su CCL. El ratio no entra en la cuenta: las tres especies son el mismo certificado.
 *
 * Las especies llegan ya identificadas: la letra final no alcanza para reconocerlas.
 */
import type { MarketSessionAR } from "@/lib/calendarAR";
import { computeQuoteMid, hasTwoSidedBook, isMidFromLast } from "@/lib/quoteMid";
import type { UsdPriceBasis } from "@/types/turbonos";

/**
 * Operaciones que hacen falta en cada una de las dos especies para comparar sus precios: con menos, uno puede
 * ser de horas antes. El 24/12/2026 llegaron 55 CEDEARs en pesos y D, y 6 en pesos y C.
 */
export const MIN_SPECIES_OPERATIONS = 20;

export const hasEnoughOperations = (operations: number | null): boolean => operations !== null && operations >= MIN_SPECIES_OPERATIONS;

export interface SpeciesQuote {
  last: number | null;
  bid: number | null;
  ask: number | null;
  /** Operaciones de la rueda del precio. null: la fuente no las informa, y no alcanza para comparar. */
  operations: number | null;
}

export interface CedearSpecies {
  ars: SpeciesQuote;
  /** null: el papel no tiene esa especie. */
  mep: SpeciesQuote | null;
  ccl: SpeciesQuote | null;
}

export type SpeciesStatus = "ok" | "pocas-operaciones" | "sin-especie" | "sin-precio";

/** Dólares del papel, en pesos por dólar. Si `status` no es "ok", todo el resto va en null. */
export interface SpeciesFx {
  status: SpeciesStatus;
  implied: number | null;
  /** Precio que se usó en las dos especies: el promedio de las puntas o el último operado. */
  basis: "mid" | "ultimo" | null;
  /** Diferencia contra el dólar de referencia de la misma ruta, en %. Positivo: el del papel es más caro. */
  vsReferencePct: number | null;
  /** De pesos a dólares: compra en pesos al ask y vende la especie en dólares al bid. null sin las dos puntas. */
  buyUsd: number | null;
  /** De dólares a pesos: compra la especie en dólares al ask y vende en pesos al bid. null sin las dos puntas. */
  sellUsd: number | null;
}

/** El mismo criterio en las dos especies: las puntas de una contra el último de la otra mezclan momentos distintos. */
function comparablePrices(ars: SpeciesQuote, usd: SpeciesQuote, session: MarketSessionAR) {
  if (hasTwoSidedBook(ars) && hasTwoSidedBook(usd)) {
    const [a, u] = [ars, usd].map((q) => ({ ...q, mid: computeQuoteMid(q.bid, q.ask, q.last, session) }));
    if (!isMidFromLast(a) && !isMidFromLast(u)) return { basis: "mid" as const, ars: a.mid!, usd: u.mid! };
  }
  return ars.last !== null && usd.last !== null ? { basis: "ultimo" as const, ars: ars.last, usd: usd.last } : null;
}

const without = (status: SpeciesStatus): SpeciesFx => ({
  status,
  implied: null,
  basis: null,
  vsReferencePct: null,
  buyUsd: null,
  sellUsd: null,
});

function routeFx(ars: SpeciesQuote, usd: SpeciesQuote | null, reference: number | null, session: MarketSessionAR): SpeciesFx {
  if (usd === null) return without("sin-especie");
  const prices = comparablePrices(ars, usd, session);
  if (prices === null) return without("sin-precio");
  if (!hasEnoughOperations(ars.operations) || !hasEnoughOperations(usd.operations)) return without("pocas-operaciones");
  const implied = prices.ars / prices.usd;
  const isOperable = hasTwoSidedBook(ars) && hasTwoSidedBook(usd);
  return {
    status: "ok",
    implied,
    basis: prices.basis,
    vsReferencePct: reference === null ? null : (implied / reference - 1) * 100,
    buyUsd: isOperable ? ars.ask! / usd.bid! : null,
    sellUsd: isOperable ? ars.bid! / usd.ask! : null,
  };
}

/** Dólar implícito del papel por cada ruta. `reference` es el MEP y el CCL de los bonos. */
export function cedearSpeciesFx(
  { ars, mep, ccl }: CedearSpecies,
  reference: Readonly<Record<UsdPriceBasis, number | null>>,
  session: MarketSessionAR
): Record<UsdPriceBasis, SpeciesFx> {
  return { mep: routeFx(ars, mep, reference.mep, session), ccl: routeFx(ars, ccl, reference.ccl, session) };
}
