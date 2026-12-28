/**
 * Cómo están los precios de toda la app. Una pantalla vacía dice algo distinto en cada caso:
 * todavía no llegaron, llegaron, quedaron los de antes porque falló la consulta, o nunca llegaron.
 */
export type PriceStatus = "loading" | "live" | "stale" | "down";

export function priceStatus({ hasPrices, hasError, fromCache }: { hasPrices: boolean; hasError: boolean; fromCache: boolean }): PriceStatus {
  if (!hasPrices) return hasError ? "down" : "loading";
  return hasError || fromCache ? "stale" : "live";
}

/** Qué decir donde no hay con qué dibujar. `whenEmpty` es para cuando los precios llegaron y aun así falta el dato. */
export function emptyPricesText(status: PriceStatus, whenEmpty: string): string {
  if (status === "loading") return "Cargando precios…";
  if (status === "down") return "Sin precios: no respondió ninguna fuente.";
  return whenEmpty;
}
