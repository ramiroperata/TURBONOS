import { isScenarioProjectedFlow } from "@/engine/portfolioCashflowEngine";
import type { BondType, BondValuation } from "@/types/turbonos";

/** Un pago de un título público, por todo lo que hay en circulación. */
export interface DuePayment {
  /** Día en que se paga: si la fecha contractual no es hábil, el hábil siguiente. */
  date: string;
  contractualDate: string;
  ticker: string;
  family: BondType;
  law: "ARG" | "NY";
  /** Moneda en que se paga. Los dólar linked pagan en pesos. */
  currency: "ARS" | "USD";
  /** Capital e intereses, en millones. null si no se sabe cuánto hay en circulación. */
  amountM: number | null;
  /** Es el último pago del título. */
  matures: boolean;
  /** El monto depende de un CER, una TAMAR o un dólar que todavía no se publicó. */
  estimated: boolean;
}

/**
 * Pagos entre `fromISO` y `untilISO`, inclusive. Salen de las valuaciones, que ya proyectan cada flujo y
 * lo corren al día hábil. Incluye lo que paga hoy, aunque quien compra hoy ya no lo cobre.
 */
export function listPayments(input: {
  valuations: readonly BondValuation[];
  /** Valor nominal original en circulación, en millones de la moneda del título. */
  vnoM: Readonly<Record<string, number | undefined>>;
  fromISO: string;
  untilISO: string;
}): DuePayment[] {
  const { valuations, vnoM, fromISO, untilISO } = input;
  return valuations
    .flatMap(({ bond, projectedFlows, exCouponFlows = [], pendingPaymentFlows = [], paidTodayFlows = [] }) => {
      const stock = vnoM[bond.ticker];
      return [...paidTodayFlows, ...pendingPaymentFlows, ...exCouponFlows, ...projectedFlows].map((flow): DuePayment => ({
        date: flow.paymentDate ?? flow.date,
        contractualDate: flow.date,
        ticker: bond.ticker,
        family: bond.type,
        law: bond.law === "NY" ? "NY" : "ARG",
        currency: bond.type === "HARD_DOLLAR" || bond.type === "BOPREAL" ? "USD" : "ARS",
        amountM: stock ? (stock * flow.nominalAmount) / 100 : null,
        matures: flow.date === bond.maturityDate,
        estimated: isScenarioProjectedFlow(bond, flow),
      }));
    })
    .filter((p) => p.date >= fromISO && p.date <= untilISO)
    .sort((a, b) => a.date.localeCompare(b.date) || a.ticker.localeCompare(b.ticker));
}

/** Quién paga y en qué moneda. El BOPREAL va aparte porque lo paga el BCRA. */
export type Payer = "TESORO_USD" | "TESORO_ARS" | "BCRA";

/** Lo que paga un mismo deudor en una moneda y un día. */
export interface PaymentGroup {
  date: string;
  payer: Payer;
  /** De mayor a menor. */
  payments: DuePayment[];
  /** Suma de los que tienen monto, en millones. null si no hay ninguno. */
  amountM: number | null;
  /** Títulos sin dato de circulación: la suma no los incluye. */
  missing: string[];
  estimated: boolean;
}

const payerOf = ({ family, currency }: DuePayment): Payer => (family === "BOPREAL" ? "BCRA" : currency === "USD" ? "TESORO_USD" : "TESORO_ARS");

export function groupPayments(payments: readonly DuePayment[]): PaymentGroup[] {
  const groups = new Map<string, DuePayment[]>();
  for (const payment of payments) {
    const key = `${payment.date}|${payerOf(payment)}`;
    groups.set(key, [...(groups.get(key) ?? []), payment]);
  }
  return [...groups.values()].map((list) => {
    const known = list.filter((p) => p.amountM !== null);
    return {
      date: list[0].date,
      payer: payerOf(list[0]),
      payments: list.toSorted((a, b) => (b.amountM ?? -1) - (a.amountM ?? -1)),
      amountM: known.length > 0 ? known.reduce((sum, p) => sum + p.amountM!, 0) : null,
      missing: list.filter((p) => p.amountM === null).map((p) => p.ticker),
      estimated: list.some((p) => p.estimated),
    };
  });
}
