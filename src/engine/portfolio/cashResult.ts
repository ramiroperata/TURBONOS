import { resolveActiveEvents } from "@/engine/portfolio/events";
import { convertCurrency } from "@/engine/portfolio/unifiedLedger";
import { holdingKeyOf } from "@/lib/portfolio/eventAdapters";
import type { PortfolioBook } from "@/types/portfolio";
import type { CashCurrency, FeeOrTaxLine, FxSnapshotRef, PortfolioEvent, UnifiedBookState } from "@/types/portfolioV2";

/**
 * Lo que la caja ganó o perdió por su cuenta, y el control de que el resultado de cada activo explica la
 * plata que entró y salió por él.
 */

export interface CashResult {
  /** Gastos e impuestos sueltos (en negativo), interés de cauciones y otras rentas del efectivo. */
  ars: number;
  usd: number;
  /** Cuántos movimientos no se pudieron pasar a pesos o a dólares, porque falta el dólar de su fecha. */
  missingFx: number;
}

type Fx = Pick<FxSnapshotRef, "mep" | "ccl">;

/** Los eventos que ya movieron la caja. */
function postedEvents(unified: UnifiedBookState): PortfolioEvent[] {
  const posted = new Set(unified.cash.entries.map((e) => e.eventId));
  return resolveActiveEvents(unified.auditLog).active.filter((ev) => posted.has(ev.id));
}

/**
 * El resultado de la caja que no es de ningún activo. No incluye lo que cambia en pesos un saldo en dólares
 * ni la diferencia de un cambio de moneda: eso no es un gasto ni una renta.
 */
export function cashResultOf(unified: UnifiedBookState, liveFx: Fx): CashResult {
  const out: CashResult = { ars: 0, usd: 0, missingFx: 0 };
  const add = (amount: number, currency: CashCurrency, fx: Fx) => {
    if (amount === 0) return;
    const ars = convertCurrency(amount, currency, "ARS", fx);
    const usd = convertCurrency(amount, currency, "MEP", fx);
    out.ars += ars ?? 0;
    out.usd += usd ?? 0;
    if (ars === null || usd === null) out.missingFx++;
  };
  const addLines = (lines: readonly FeeOrTaxLine[], fx: Fx) => {
    for (const line of lines) add(-line.amount, line.currency, fx);
  };

  for (const ev of postedEvents(unified)) {
    const lines = [...ev.fees, ...ev.taxes];
    // Lo que se pagó en la moneda de la operación ya está en el resultado de ese activo.
    const others = (own: CashCurrency) => lines.filter((l) => l.currency !== own);
    switch (ev.type) {
      case "BUY":
      case "SELL":
      case "DIVIDEND":
        addLines(others(ev.settlementCurrency), ev.fxRefs);
        break;
      case "ADJUST":
        if (ev.income && ev.cashCurrency !== null && ev.amountDelta !== null) {
          const isCash = ev.income.assetClass === "cash";
          if (isCash) add(ev.amountDelta, ev.cashCurrency, ev.fxRefs);
          addLines(isCash ? lines : others(ev.cashCurrency), ev.fxRefs);
        } else addLines(lines, ev.fxRefs);
        break;
      case "FEE":
      case "TAX":
        add(-ev.amount, ev.settlementCurrency, ev.fxRefs);
        addLines(lines, ev.fxRefs);
        break;
      case "CAUCION_MATURE":
        add(ev.grossInterest, ev.settlementCurrency, ev.fxRefs);
        addLines(lines, ev.fxRefs);
        break;
      default:
        addLines(lines, ev.fxRefs);
    }
  }
  for (const c of unified.cash.openCauciones) add(c.accruedInterest, c.currency, liveFx);
  return out;
}

export interface ResultGap {
  symbol: string;
  /** Lo que la plata dice que se ganó menos lo que muestra el resultado, en pesos. */
  diffArs: number;
}

/**
 * Controla cada activo por separado: lo que vale hoy, menos lo que se pagó, más lo que se cobró, tiene que
 * ser su resultado. Una compra que salió de la caja y no aparece en ningún lado da una diferencia.
 *
 * Quedan afuera los activos con transferencias, ajustes o tenencias sin fecha, porque entraron o salieron
 * sin plata; los que no tienen precio, y los que no tienen el dólar de alguna operación. Tampoco entran las
 * acciones en cable: su libro las pasa a pesos con el MEP.
 */
export function resultGaps(unified: UnifiedBookState, book: PortfolioBook): ResultGap[] {
  const active = resolveActiveEvents(unified.auditLog).active;
  const eventOf = new Map(active.map((ev) => [ev.id, ev]));
  const skipped = new Set(book.holdings.filter((h) => h.price === null || h.missingLiveFx).map((h) => h.key));
  const inCash = new Set([...unified.cash.entries, ...unified.cash.receivables].map((e) => e.eventId));
  for (const ev of active) {
    if (!("instrument" in ev) || ev.instrument === null) continue;
    const isOutside =
      // Un cobro pendiente que no está en la caja, porque la cartera se mide sin ella.
      ((ev.type === "COUPON" || ev.type === "AMORTIZATION" || ev.type === "DIVIDEND") && !inCash.has(ev.id)) ||
      ev.type === "TRANSFER_IN" ||
      ev.type === "TRANSFER_OUT" ||
      // El cierre por la última amortización es un ajuste de la app: la plata entra con la amortización.
      (ev.type === "ADJUST" && ev.source !== "system_flow");
    if (isOutside) skipped.add(holdingKeyOf(ev.instrument));
  }

  const rows = new Map<string, { symbol: string; net: number; volume: number }>();
  const post = (eventId: string, currency: CashCurrency, amount: number) => {
    const ev = eventOf.get(eventId);
    if (!ev || !("instrument" in ev) || ev.instrument === null) return;
    const isIncome = ev.type === "COUPON" || ev.type === "AMORTIZATION";
    const key = holdingKeyOf(ev.instrument);
    if (skipped.has(key) || currency !== (isIncome ? ev.instrument.paymentCurrency : ev.settlementCurrency)) return;
    const isBond = ev.instrument.species !== undefined && ev.instrument.species !== null;
    const ars = !isBond && (currency === "USD_CCL" || currency === "USD_EXT") ? null : convertCurrency(amount, currency, "ARS", ev.fxRefs);
    if (ars === null) {
      skipped.add(key);
      return;
    }
    const row = rows.get(key) ?? { symbol: ev.instrument.symbol, net: 0, volume: 0 };
    row.net += ars;
    row.volume += Math.abs(ars);
    rows.set(key, row);
  };
  for (const e of unified.cash.entries) post(e.eventId, e.currency, e.amount);
  for (const r of unified.cash.receivables) post(r.eventId, r.currency, r.netAmount);

  const valueOf = new Map(book.holdings.map((h) => [h.key, h.valueArs]));
  const resultOf = new Map(book.results.map((r) => [r.key, r.totalArs]));
  return [...rows].flatMap(([key, { symbol, net, volume }]) => {
    if (skipped.has(key)) return [];
    const diffArs = (valueOf.get(key) ?? 0) + net - (resultOf.get(key) ?? 0);
    return Math.abs(diffArs) > Math.max(1, volume * 1e-6) ? [{ symbol, diffArs }] : [];
  });
}
