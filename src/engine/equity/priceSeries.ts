/** La serie de precios de un papel en la moneda elegida, para el gráfico de la ficha. */
import { rawScale, type EquityCurrency } from "@/engine/equity/periodReturns";
import { periodStartISO, targetScale } from "@/engine/portfolio/performance";
import { pesosPer, type ReturnPanel } from "@/engine/portfolio/returnPanel";
import type { FeedKey } from "@/types/portfolio";

export interface PricePoint {
  date: string;
  price: number | null;
  /** Operado en la rueda, al CCL de ese día. */
  turnoverUsd: number | null;
}

/**
 * Precio de cada rueda en la moneda elegida. En REAL son pesos de la última rueda. Solo para papeles que
 * cotizan en pesos. `turnover`: operado en pesos, alineado con las fechas; puede no traer la rueda en curso.
 */
export function priceSeries(
  panel: ReturnPanel,
  key: FeedKey,
  currency: EquityCurrency,
  turnover?: ReadonlyArray<number | null>
): PricePoint[] {
  const closes = panel.history.prices[key] ?? [];
  const scale = targetScale(panel, currency);
  const ccl = turnover ? pesosPer(panel, "CCL") : [];
  // Sin el dólar de hoy, el último punto queda vacío: con el de ayer mostraría un salto que no hubo.
  const raw = rawScale(panel, currency);
  if (raw && raw.at(-1) === null) scale[scale.length - 1] = null;
  const per = (ars: number | null | undefined, unit: number | null | undefined) =>
    ars === null || ars === undefined || !unit ? null : ars / unit;
  return panel.dates.map((date, i) => ({ date, price: per(closes[i], scale[i]), turnoverUsd: per(turnover?.[i], ccl[i]) }));
}

/** Cierre más bajo y más alto de los últimos 12 meses, y cuánto está el último debajo del más alto. */
export function yearRange(points: readonly PricePoint[]): { low: PricePoint; high: PricePoint; fromHighPct: number } | null {
  const priced = points.filter((p): p is PricePoint & { price: number } => p.price !== null);
  const last = priced.at(-1);
  if (!last) return null;
  const from = periodStartISO("1Y", last.date);
  let [low, high] = [last, last];
  for (const p of priced) {
    if (p.date < from) continue;
    if (p.price < low.price) low = p;
    if (p.price > high.price) high = p;
  }
  return { low, high, fromHighPct: (last.price / high.price - 1) * 100 };
}
