/**
 * Compras abiertas de un papel cuando cada venta sale de la más vieja (FIFO). Las arma el mismo libro que
 * calcula el precio promedio (`unifiedLedger.ts`), con los mismos costos: lo que cambia entre los dos métodos
 * es cuánto resultado ya se realizó y cuánto falta, no la suma.
 */
import { holdingKeyOf } from "@/lib/portfolio/eventAdapters";
import type { BookHolding } from "@/types/portfolio";
import type { CostTranche, UnifiedPositionLot } from "@/types/portfolioV2";

const EPS = 1e-9;
/** De la más vieja a la más nueva. Lo que no tiene fecha se toma como lo más viejo. */
export const byPurchaseDate = (a: Pick<CostTranche, "date">, b: Pick<CostTranche, "date">) => (a.date ?? "").localeCompare(b.date ?? "");

const times = (value: number | null, factor: number) => (value === null ? null : value * factor);

const portion = (t: CostTranche, share: number): CostTranche => ({
  date: t.date,
  quantity: t.quantity * share,
  costNative: times(t.costNative, share),
  costArs: times(t.costArs, share),
  costUsdMep: times(t.costUsdMep, share),
});

/** Saca `quantity` de las compras más viejas y devuelve lo que sacó. Cambia la lista que recibe. */
export function consumeFifo(tranches: CostTranche[], quantity: number): CostTranche[] {
  const taken: CostTranche[] = [];
  let left = quantity;
  while (left > EPS && tranches.length > 0) {
    const first = tranches[0];
    if (first.quantity <= left + EPS) {
      taken.push(first);
      tranches.shift();
      left -= first.quantity;
    } else {
      const share = left / first.quantity;
      taken.push(portion(first, share));
      tranches[0] = portion(first, 1 - share);
      left = 0;
    }
  }
  return taken;
}

export function scaleTranches(tranches: CostTranche[], by: { quantity?: number; cost?: number }): void {
  const { quantity = 1, cost = 1 } = by;
  tranches.forEach((t, i) => {
    tranches[i] = {
      date: t.date,
      quantity: t.quantity * quantity,
      costNative: times(t.costNative, cost),
      costArs: times(t.costArs, cost),
      costUsdMep: times(t.costUsdMep, cost),
    };
  });
}

/** null si a alguna compra le falta el costo en esa moneda. */
export function trancheCost(tranches: readonly CostTranche[], field: "costNative" | "costArs" | "costUsdMep"): number | null {
  let total = 0;
  for (const t of tranches) {
    const cost = t[field];
    if (cost === null) return null;
    total += cost;
  }
  return total;
}

/** Una compra abierta, con lo que vale hoy. */
export interface OpenPurchase {
  date: string | null;
  quantity: number;
  /** Precio de compra en la moneda del papel, con comisiones y sin lo ya amortizado. null: sin costo. */
  unitCost: number | null;
  valueArs: number | null;
  valueUsd: number | null;
  pnlArs: number | null;
  pnlUsd: number | null;
}

export interface PurchasesReading {
  open: OpenPurchase[];
  /** Resultado ya realizado con cada método. null: falta un costo o un tipo de cambio. */
  realized: Record<"fifo" | "average", { ars: number | null; usd: number | null }>;
  hasSales: boolean;
}

const sumOrNull = (values: ReadonlyArray<number | null>): number | null =>
  values.reduce<number | null>((s, v) => (s === null || v === null ? null : s + v), 0);
/** La diferencia de cantidad con la tenencia que se acepta, por redondeo. */
const QUANTITY_TOLERANCE = 1e-6;

/** Las compras de una tenencia, sumando sus cuentas. null si no cierran con la cantidad que se muestra. */
export function readPurchases(lots: readonly UnifiedPositionLot[], h: BookHolding): PurchasesReading | null {
  const own = lots.filter((l) => holdingKeyOf(l.instrument) === h.key);
  const tranches = own.flatMap((l) => l.tranches).sort(byPurchaseDate);
  const total = tranches.reduce((s, t) => s + t.quantity, 0);
  if (tranches.length === 0 || Math.abs(total - h.quantity) > h.quantity * QUANTITY_TOLERANCE) return null;
  const isPriced = h.price !== null && !h.missingLiveFx;
  return {
    open: tranches.map((t) => {
      const share = t.quantity / total;
      const valueArs = isPriced ? h.valueArs * share : null;
      const valueUsd = isPriced && h.valueUsd !== null ? h.valueUsd * share : null;
      return {
        date: t.date,
        quantity: t.quantity,
        unitCost: t.costNative === null ? null : (t.costNative / t.quantity) * h.priceUnit,
        valueArs,
        valueUsd,
        pnlArs: valueArs === null || t.costArs === null ? null : valueArs - t.costArs,
        pnlUsd: valueUsd === null || t.costUsdMep === null ? null : valueUsd - t.costUsdMep,
      };
    }),
    realized: {
      fifo: { ars: sumOrNull(own.map((l) => l.fifoRealizedArs)), usd: sumOrNull(own.map((l) => l.fifoRealizedUsdMep)) },
      average: { ars: sumOrNull(own.map((l) => l.realizedPnlArs)), usd: sumOrNull(own.map((l) => l.realizedPnlUsdMep)) },
    },
    hasSales: own.some((l) => l.realizedPnlNative !== 0 || l.fifoRealizedArs !== 0),
  };
}
