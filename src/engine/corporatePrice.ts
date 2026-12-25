import { isMidFromLast } from "@/lib/quoteMid";
import type { BondCatalogItem, MarketQuote, UsdPriceBasis } from "@/types/turbonos";

/** Spread bid-ask máximo para tomar el punto medio de una ON; por encima manda el último operado. */
export const CORPORATE_MAX_BOOK_SPREAD = 0.035;

/** El precio es c/100 VN originales: una ON que ya amortizó cotiza sobre su residual. */
export function isPlausibleCorporatePrice(price: number, residual: number): boolean {
  return residual > 0 && price > residual * 0.2 && price < residual * 1.6;
}

export interface CorporatePrice {
  price: number | null;
  /** Qué precio es: "Punto medio", "Último", "Punta vendedora" o "Punta compradora". */
  label: string;
  /** Por qué no es un punto medio con puntas activas; null si lo es o si no hay precio. */
  warning: string | null;
}

const positive = (v: number | null | undefined): number | null =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;

/**
 * Precio de referencia de una ON en una especie, único para la tabla, el detalle, la calculadora, el
 * buscador y la cartera. Con puntas razonables es el punto medio: el último puede ser de hace días.
 * Con puntas abiertas, cruzadas o una sola, el último operado; si no operó, lo que haya, avisado.
 */
export function corporatePrice(quote: MarketQuote | null | undefined): CorporatePrice {
  const [bid, ask, last, mid] = [quote?.bid, quote?.ask, quote?.last, quote?.mid].map(positive);
  const spread = bid !== null && ask !== null ? (ask - bid) / ((ask + bid) / 2) : null;
  if (quote && spread !== null && spread >= 0 && spread <= CORPORATE_MAX_BOOK_SPREAD && mid !== null) {
    return { price: mid, label: isMidFromLast(quote) ? "Último" : "Punto medio", warning: null };
  }
  const book =
    spread === null
      ? "Sin las dos puntas"
      : spread < 0
        ? "Puntas cruzadas"
        : `Puntas abiertas (${(spread * 100).toFixed(1).replace(".", ",")}%)`;
  if (last !== null) return { price: last, label: "Último", warning: `${book}: precio del último operado` };
  if (spread !== null && spread > 0 && mid !== null) {
    return { price: mid, label: "Punto medio", warning: `${book} y sin operaciones: punto medio` };
  }
  if (spread === null && (ask !== null || bid !== null)) {
    const side = ask !== null ? "vendedora" : "compradora";
    return { price: ask ?? bid, label: `Punta ${side}`, warning: `Sin operaciones: precio de la única punta, la ${side}` };
  }
  return { price: null, label: "Precio", warning: null };
}

/**
 * Las cotizaciones de ONs con ese precio en `mid`, que es el campo que leen dcfEngine, la calculadora
 * y la cartera. Las que no tienen precio se sacan: nadie tiene que caer a una punta suelta.
 */
export function withCorporatePrices(quotes: Record<string, MarketQuote>): Record<string, MarketQuote> {
  return Object.fromEntries(
    Object.entries(quotes).flatMap(([ticker, quote]) => {
      const { price } = corporatePrice(quote);
      return price === null ? [] : [[ticker, { ...quote, mid: price }] as const];
    })
  );
}

/** Especie D o C de una ON. Nunca la otra: un dólar cable y un dólar MEP no valen lo mismo. */
export function corporateSpeciesTicker(
  item: { tickerMEP?: string; tickerCCL?: string },
  basis: UsdPriceBasis
): string | null {
  return (basis === "ccl" ? item.tickerCCL : item.tickerMEP) ?? null;
}

/** Especies de la ON con un precio que sirve para calcular, en el orden MEP, cable y pesos. */
export function pricedCorporateSpecies(params: {
  bond: Pick<BondCatalogItem, "ticker" | "tickerMEP" | "tickerCCL">;
  quotes: Record<string, MarketQuote>;
  residual: number;
  fxMep: number | null;
}): Array<UsdPriceBasis | "ars"> {
  const { bond, quotes, residual, fxMep } = params;
  const isUsable = (ticker: string | null, fx: number | null) => {
    const { price } = corporatePrice(ticker ? quotes[ticker] : null);
    return price !== null && fx !== null && fx > 0 && isPlausibleCorporatePrice(price / fx, residual);
  };
  const out: Array<UsdPriceBasis | "ars"> = [];
  if (isUsable(corporateSpeciesTicker(bond, "mep"), 1)) out.push("mep");
  if (isUsable(corporateSpeciesTicker(bond, "ccl"), 1)) out.push("ccl");
  if (isUsable(bond.ticker, fxMep)) out.push("ars");
  return out;
}
