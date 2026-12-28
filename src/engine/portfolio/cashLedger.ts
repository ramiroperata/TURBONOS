import { adjustFollowingBusinessDay, isoToDayNum } from "@/lib/calendarAR";
import type {
  CashBucketBalance,
  CashCurrency,
  CashLedgerEntry,
  CashLedgerState,
  CaucionOpenEvent,
  FeeOrTaxLine,
  NegativeCashAccount,
  OpenCaucionState,
  PortfolioEvent,
  ReceivableItem,
} from "@/types/portfolioV2";

/**
 * CashLedger derivado determinísticamente de los eventos activos (Fase 1, RFC §3).
 * Nunca se edita saldo en paralelo ni se crean depósitos automáticos para tapar descubiertos.
 */

const DUST = 1e-10;
const NEGATIVE_CASH_TOLERANCE = -0.01;

/** Suma líneas de comisiones o impuestos; si se indica `currency`, filtra por esa moneda. */
export function sumLines(lines: readonly FeeOrTaxLine[], currency?: CashCurrency): number {
  let total = 0;
  for (const line of lines) {
    if (currency !== undefined && line.currency !== currency) continue;
    total += line.amount;
  }
  return total;
}

/** Interés devengado de una caución a una fecha, lineal en días corridos y con tope en su plazo. */
export function accrueCaucion(
  ev: Pick<CaucionOpenEvent, "tradeDate" | "termDays" | "expectedGrossInterest" | "principal" | "tnaPct">,
  asOfISO: string
): { elapsedDays: number; accruedInterest: number } {
  const elapsedRaw = isoToDayNum(asOfISO) - isoToDayNum(ev.tradeDate);
  const elapsedDays = Number.isFinite(elapsedRaw) ? Math.max(0, Math.min(ev.termDays, elapsedRaw)) : 0;
  return {
    elapsedDays,
    accruedInterest:
      ev.termDays > 0
        ? ev.expectedGrossInterest * (elapsedDays / ev.termDays)
        : ev.principal * (ev.tnaPct / 100) * (elapsedDays / 365),
  };
}

/** Llegó el vencimiento y sigue abierta: su plata no está en la caja hasta que se registre el cobro. */
export const isCaucionDue = (c: Pick<OpenCaucionState, "maturityDate">, asOfISO: string): boolean => c.maturityDate <= asOfISO;

const zeroDust = (x: number): number => (Math.abs(x) < DUST ? 0 : x);

interface MutableBucket {
  accountId: string;
  currency: CashCurrency;
  available: number;
  pendingT1: number;
  lockedCaucion: number;
}

/**
 * Deriva los saldos de caja por cuenta y moneda en `available`, `pendingT1` y `lockedCaucion`,
 * los derechos ex-cupón/ex-dividendo pendientes (`receivables`) y las cauciones abiertas.
 *
 * `effectiveSellRatios` coordina las ventas en corto accidentales (G-18): si un `SELL` intentó
 * vender más que la posición disponible, se acredita solo la fracción efectivamente tenida.
 */
export function buildCashLedger(
  activeEvents: readonly PortfolioEvent[],
  asOfISO: string,
  effectiveSellRatios?: ReadonlyMap<string, number>
): CashLedgerState {
  const buckets = new Map<string, MutableBucket>();
  const entries: CashLedgerEntry[] = [];
  const receivables: ReceivableItem[] = [];
  const openCauciones: OpenCaucionState[] = [];

  const getBucket = (accountId: string, currency: CashCurrency): MutableBucket => {
    const key = `${accountId}::${currency}`;
    let b = buckets.get(key);
    if (!b) {
      b = { accountId, currency, available: 0, pendingT1: 0, lockedCaucion: 0 };
      buckets.set(key, b);
    }
    return b;
  };

  const post = (
    ev: PortfolioEvent,
    currency: CashCurrency,
    bucket: CashLedgerEntry["bucket"],
    amount: number,
    valueDate: string
  ): void => {
    if (Math.abs(amount) < DUST) return;
    const b = getBucket(ev.accountId, currency);
    b[bucket] += amount;
    entries.push({
      eventId: ev.id,
      accountId: ev.accountId,
      currency,
      bucket,
      amount,
      tradeDate: ev.tradeDate,
      valueDate,
      eventType: ev.type,
    });
  };

  const settlementBucket = (ev: PortfolioEvent): "available" | "pendingT1" =>
    ev.settlementDate <= asOfISO ? "available" : "pendingT1";

  const postLines = (
    ev: PortfolioEvent,
    bucket: CashLedgerEntry["bucket"],
    valueDate: string,
    scale = 1
  ): void => {
    for (const line of [...ev.fees, ...ev.taxes]) {
      post(ev, line.currency, bucket, -(line.amount * scale), valueDate);
    }
  };

  // Índice de cauciones ya maduradas en o antes de asOfISO.
  const maturedKeys = new Set<string>();
  const caucionOpenByKey = new Map<string, CaucionOpenEvent>();
  for (const ev of activeEvents) {
    if (ev.type === "CAUCION_OPEN" && ev.tradeDate <= asOfISO) {
      caucionOpenByKey.set(`${ev.accountId}::${ev.caucionId}`, ev);
    }
    if (ev.type === "CAUCION_MATURE" && ev.realizedDate <= asOfISO) {
      maturedKeys.add(`${ev.accountId}::${ev.caucionId}`);
    }
  }

  for (const ev of activeEvents) {
    switch (ev.type) {
      case "BUY": {
        if (ev.tradeDate > asOfISO) break;
        const bucket = settlementBucket(ev);
        post(ev, ev.settlementCurrency, bucket, -ev.grossAmount, ev.settlementDate);
        postLines(ev, bucket, ev.settlementDate);
        break;
      }

      case "SELL": {
        if (ev.tradeDate > asOfISO) break;
        const scale = effectiveSellRatios?.get(ev.id) ?? 1;
        if (scale <= 0) break;
        const bucket = settlementBucket(ev);
        post(ev, ev.settlementCurrency, bucket, ev.grossAmount * scale, ev.settlementDate);
        postLines(ev, bucket, ev.settlementDate, scale);
        break;
      }

      case "DEPOSIT": {
        if (ev.tradeDate > asOfISO) break;
        const bucket = settlementBucket(ev);
        post(ev, ev.cashCurrency, bucket, ev.amount, ev.settlementDate);
        postLines(ev, bucket, ev.settlementDate);
        break;
      }

      case "WITHDRAWAL": {
        if (ev.tradeDate > asOfISO) break;
        const bucket = settlementBucket(ev);
        post(ev, ev.cashCurrency, bucket, -ev.amount, ev.settlementDate);
        postLines(ev, bucket, ev.settlementDate);
        break;
      }

      case "FX_CONVERSION": {
        if (ev.tradeDate > asOfISO) break;
        const bucket = settlementBucket(ev);
        post(ev, ev.fromCurrency, bucket, -ev.fromAmount, ev.settlementDate);
        post(ev, ev.toCurrency, bucket, ev.toAmount, ev.settlementDate);
        postLines(ev, bucket, ev.settlementDate);
        break;
      }

      case "COUPON":
      case "AMORTIZATION": {
        const effectivePayDate = adjustFollowingBusinessDay(ev.paymentDate);
        const payCurrency = ev.instrument.paymentCurrency;
        if (effectivePayDate <= asOfISO) {
          post(ev, payCurrency, "available", ev.grossAmount, effectivePayDate);
          postLines(ev, "available", effectivePayDate);
        } else if (ev.recordDate <= asOfISO) {
          const netAmount =
            ev.grossAmount - sumLines(ev.fees, payCurrency) - sumLines(ev.taxes, payCurrency);
          receivables.push({
            eventId: ev.id,
            accountId: ev.accountId,
            instrumentId: ev.instrument.instrumentId,
            symbol: ev.instrument.symbol,
            kind: ev.type,
            currency: payCurrency,
            netAmount,
            recordDate: ev.recordDate,
            paymentDate: effectivePayDate,
          });
        }
        break;
      }

      case "DIVIDEND": {
        const effectivePayDate = adjustFollowingBusinessDay(ev.paymentDate);
        const triggerDate = ev.exDate ?? ev.tradeDate;
        const payCurrency = ev.settlementCurrency;
        if (effectivePayDate <= asOfISO) {
          post(ev, payCurrency, "available", ev.grossAmount, effectivePayDate);
          postLines(ev, "available", effectivePayDate);
        } else if (triggerDate <= asOfISO) {
          const netAmount =
            ev.grossAmount - sumLines(ev.fees, payCurrency) - sumLines(ev.taxes, payCurrency);
          receivables.push({
            eventId: ev.id,
            accountId: ev.accountId,
            instrumentId: ev.instrument.instrumentId,
            symbol: ev.instrument.symbol,
            kind: "DIVIDEND",
            currency: payCurrency,
            netAmount,
            recordDate: triggerDate,
            paymentDate: effectivePayDate,
          });
        }
        break;
      }

      case "CAUCION_OPEN": {
        if (ev.tradeDate > asOfISO) break;
        const bucket = settlementBucket(ev);
        post(ev, ev.settlementCurrency, bucket, -ev.principal, ev.settlementDate);
        post(ev, ev.settlementCurrency, "lockedCaucion", ev.principal, ev.tradeDate);
        postLines(ev, bucket, ev.settlementDate);

        const cKey = `${ev.accountId}::${ev.caucionId}`;
        if (!maturedKeys.has(cKey)) {
          const { elapsedDays, accruedInterest } = accrueCaucion(ev, asOfISO);
          openCauciones.push({
            caucionId: ev.caucionId,
            eventId: ev.id,
            accountId: ev.accountId,
            currency: ev.settlementCurrency,
            principal: ev.principal,
            tnaPct: ev.tnaPct,
            termDays: ev.termDays,
            openDate: ev.tradeDate,
            maturityDate: ev.maturityDate,
            elapsedDays,
            expectedGrossInterest: ev.expectedGrossInterest,
            accruedInterest,
            carryingValue: ev.principal + accruedInterest,
          });
        }
        break;
      }

      case "CAUCION_MATURE": {
        if (ev.realizedDate > asOfISO) break;
        const openEv = caucionOpenByKey.get(`${ev.accountId}::${ev.caucionId}`);
        const lockCurrency = openEv?.settlementCurrency ?? ev.settlementCurrency;
        post(ev, lockCurrency, "lockedCaucion", -ev.principal, ev.realizedDate);
        post(ev, ev.settlementCurrency, "available", ev.principal + ev.grossInterest, ev.realizedDate);
        postLines(ev, "available", ev.realizedDate);
        break;
      }

      case "FEE":
      case "TAX": {
        if (ev.tradeDate > asOfISO) break;
        const bucket = settlementBucket(ev);
        post(ev, ev.settlementCurrency, bucket, -ev.amount, ev.settlementDate);
        postLines(ev, bucket, ev.settlementDate);
        break;
      }

      case "ADJUST": {
        if (ev.tradeDate > asOfISO) break;
        const bucket = settlementBucket(ev);
        if (ev.cashCurrency !== null && ev.amountDelta !== null && Math.abs(ev.amountDelta) >= DUST) {
          post(ev, ev.cashCurrency, bucket, ev.amountDelta, ev.settlementDate);
        }
        postLines(ev, bucket, ev.settlementDate);
        break;
      }

      case "SPLIT":
      case "TRANSFER_IN":
      case "TRANSFER_OUT": {
        if (ev.tradeDate > asOfISO) break;
        postLines(ev, settlementBucket(ev), ev.settlementDate);
        break;
      }
    }
  }

  const balances: CashBucketBalance[] = Array.from(buckets.values())
    .map((b) => {
      const available = zeroDust(b.available);
      const pendingT1 = zeroDust(b.pendingT1);
      const lockedCaucion = zeroDust(b.lockedCaucion);
      return {
        accountId: b.accountId,
        currency: b.currency,
        available,
        pendingT1,
        lockedCaucion,
        netTotal: zeroDust(available + pendingT1),
      };
    })
    .sort((a, b) => a.accountId.localeCompare(b.accountId) || a.currency.localeCompare(b.currency));

  const negativeCashAccounts: NegativeCashAccount[] = balances
    .filter((b) => b.available < NEGATIVE_CASH_TOLERANCE)
    .map((b) => ({
      accountId: b.accountId,
      currency: b.currency,
      balance: b.available,
    }));

  return {
    asOfDate: asOfISO,
    balances,
    entries,
    receivables,
    openCauciones,
    negativeCashAccounts,
  };
}
