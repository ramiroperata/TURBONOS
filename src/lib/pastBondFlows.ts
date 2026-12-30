/**
 * Lo que un bono o una ON ya pagó. El catálogo solo lista los flujos por cobrar: para saber cuánto
 * cobró una cartera, o cuánto rindió un papel en el pasado, hacen falta también los anteriores.
 */
import { addMonths, format, parseISO } from "date-fns";
import { historicalSettlementDate } from "@/engine/bondTrack";
import { computeFlowRecordDates } from "@/engine/couponCutEngine";
import { diffDays30_360 } from "@/engine/dcfEngine";
import { isArgTradingDay } from "@/lib/calendarAR";
import { contractualUsdFlows, fullUsdFlows } from "@/lib/sovereignUsdTerms";
import type { BaseCashFlow, BondCatalogItem, CorporateBondItem } from "@/types/turbonos";

/** Lo que hace falta de un bono o una ON para saber qué pagó. */
export type PayingBond = BondCatalogItem | (CorporateBondItem & { cashflows: BaseCashFlow[] });

export const isCorporate = (bond: PayingBond): bond is CorporateBondItem & { cashflows: BaseCashFlow[] } => "couponTnaPct" in bond;

export const paysInDollars = (bond: PayingBond): boolean =>
  isCorporate(bond) || bond.type === "HARD_DOLLAR" || bond.type === "BOPREAL";

export interface DatedFlow extends BaseCashFlow {
  /** Hubo un pago en esa fecha y no se sabe de cuánto. */
  isUnknown?: true;
}

/** Fechas de emisión que el catálogo no trae y hacen falta para el primer cupón (historyFlowFixes.ts). */
const ISSUE_DATES: Record<string, string> = { TY30P: "2025-06-04" };
/**
 * Pares en pesos: la tasa del catálogo (1,77%, hasta el 31/3/2029) rige desde el 31/3/2019. El escalón de
 * diez años es el del canje de 2005; no se pudo cotejar con el prospecto. Antes, la tasa era otra: sin dato.
 */
const STEP_UP_SINCE: Record<string, string> = { PARP: "2019-03-31", PAP0: "2019-03-31" };

/** Monto cada 100 VN original, en la moneda del bono o en términos reales en los CER. null: no se sabe. */
export function flowAmount(f: DatedFlow): number | null {
  if (f.isUnknown || f.isVariableCoupon || f.isDualOption) return null;
  const real = f.realAmount ?? (f.realInterest !== undefined ? f.realInterest + (f.realAmortization ?? 0) : undefined);
  if (real !== undefined) return real;
  if (f.usdAmount !== undefined) return null;
  return f.amount ?? (f.interest !== undefined ? f.interest + (f.amortization ?? 0) : null);
}

const monthsBetween = (a: string, b: string) => {
  const [ya, ma] = a.split("-").map(Number);
  const [yb, mb] = b.split("-").map(Number);
  return (yb - ya) * 12 + mb - ma;
};

const amortizationOf = (f: BaseCashFlow) => f.realAmortization ?? f.amortization ?? 0;

/**
 * Pagos anteriores al primero del catálogo. Se reconstruyen con la tasa y las cuotas del propio
 * catálogo; donde eso no alcanza, queda la fecha sin monto.
 */
function pastFlows(bond: PayingBond, fromISO: string): DatedFlow[] {
  const flows = bond.cashflows;
  const first = flows[0];
  const ratePct = isCorporate(bond) ? bond.couponTnaPct : bond.couponTNA !== undefined ? bond.couponTNA * 100 : null;
  const stepUpSince = STEP_UP_SINCE[bond.ticker];
  if (!first || (flows.length === 1 && ratePct === null)) return [];
  // Primer cupón largo o corto, cargado desde la emisión: antes no hubo ningún pago.
  if (first.accrualStart !== undefined && first.accrualStart === bond.issueDate) return [];
  const period = isCorporate(bond) ? 12 / Math.max(1, bond.paymentsPerYear) : flows.length > 1 ? monthsBetween(first.date, flows[1].date) : 6;
  if (!Number.isInteger(period) || period < 1) return [];
  // El catálogo corre alguna fecha al hábil siguiente (TX28): el día contractual es el del vencimiento.
  const anchor = monthsBetween(first.date, bond.maturityDate) % period === 0 ? bond.maturityDate : first.date;
  const issue = bond.issueDate ?? ISSUE_DATES[bond.ticker];

  const principal = 100 * (("capitalizationFactor" in bond ? bond.capitalizationFactor : undefined) ?? 1);
  const pending = flows.reduce((sum, f) => sum + amortizationOf(f), 0);
  const installment = amortizationOf(first);
  const isIntact = Math.abs(pending - principal) < 0.01;
  const isCer = !isCorporate(bond) && bond.type === "CER";
  // En los CER que ya amortizaron, las cuotas pagadas fueron iguales a las que faltan (TX28, DICP, DIP0).
  const isLevel = isCer && flows.every((f) => Math.abs(amortizationOf(f) - installment) < 0.01);
  const is30360 = bond.dayCount === "30/360" || (isCorporate(bond) && bond.dayCount === undefined);
  const flowOf = (date: string, interest: number, amortization: number): DatedFlow =>
    isCer
      ? { date, realInterest: interest, realAmortization: amortization, realAmount: interest + amortization }
      : { date, interest, amortization, amount: interest + amortization };

  const out: DatedFlow[] = [];
  let residual = pending;
  let steps = Math.floor(monthsBetween(first.date, anchor) / period);
  const dateAt = (n: number) => format(addMonths(parseISO(`${anchor}T12:00:00`), -n * period), "yyyy-MM-dd");
  while (dateAt(steps).slice(0, 7) >= first.date.slice(0, 7)) steps += 1;
  for (; ; steps++) {
    const date = dateAt(steps);
    if (date < fromISO || (issue !== undefined && date <= issue)) break;
    const paid = residual < principal - 0.01 ? installment : 0;
    residual += paid;
    if (stepUpSince !== undefined) {
      out.push(date > stepUpSince ? { ...first, date } : { date, isUnknown: true });
      continue;
    }
    if (ratePct === null || !is30360 || !(isIntact || isLevel)) {
      out.push({ date, isUnknown: true });
      continue;
    }
    const previous = dateAt(steps + 1);
    const days = issue !== undefined && previous < issue ? diffDays30_360(issue, date) : period * 30;
    out.push(flowOf(date, (residual * ratePct * days) / 36_000, paid));
  }
  return out.reverse();
}

/** Los pagos de un bono desde una fecha: los que ya hizo, reconstruidos, y los del catálogo. */
export function bondFlowsSince(bond: PayingBond, fromISO: string): DatedFlow[] {
  if (!isCorporate(bond) && contractualUsdFlows(bond) !== null) return fullUsdFlows(bond);
  return [...pastFlows(bond, fromISO), ...bond.cashflows];
}

const addDaysISO = (iso: string, n: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Primera rueda cuyo precio ya no incluye el pago de esa fecha contractual, y el día en que se cobra. */
export function exSessionOf(bond: PayingBond, contractualDate: string): { exSession: string; paidOn: string } {
  const { adjustedPaymentDate: paidOn, recordDate } = computeFlowRecordDates(contractualDate, bond);
  // Los del canje 2020 siguen el criterio de bondTrack: el precio incluye lo que se paga después de liquidar.
  const isContractual = !isCorporate(bond) && contractualUsdFlows(bond) !== null;
  const lastPayable = isContractual ? addDaysISO(paidOn, -1) : recordDate;
  let exSession = addDaysISO(lastPayable, -10);
  while (!isArgTradingDay(exSession) || historicalSettlementDate(exSession) <= lastPayable) exSession = addDaysISO(exSession, 1);
  return { exSession, paidOn };
}
