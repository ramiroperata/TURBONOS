import { addDaysISO } from "@/engine/curveEngine";
import { shiftMonth } from "@/engine/macro/months";
import type { MacroPoint } from "@/types/macro";
import type { PaymentScheduleRow } from "@/types/turbonos";

/**
 * Vencimientos en dólares de los próximos doce meses contra los dólares que el Tesoro tiene en el
 * BCRA. Los pagos salen de la agenda de la vista Vencimientos: los flujos del catálogo por lo que hay
 * en circulación de cada bono. El BOPREAL va aparte porque lo paga el BCRA, no el Tesoro.
 */
export interface DebtMonth {
  /** YYYY-MM */
  month: string;
  /** Bonares, Globales y demás títulos del Tesoro, en millones de dólares. */
  treasury: number;
  /** BOPREAL. */
  centralBank: number;
  /** Lo que tiene que pagar el Tesoro desde hoy hasta ese mes. */
  treasuryToDate: number;
  /** Dólares del Tesoro sobre ese acumulado, en %. null sin pagos o sin el dato de los dólares. */
  coveredPct: number | null;
}

export interface DebtCoverage {
  months: DebtMonth[];
  /** Dólares del Tesoro en el BCRA, en millones, con su fecha. */
  cash: MacroPoint | null;
  treasury: number;
  centralBank: number;
  /** El mes con más pagos del Tesoro entre los próximos seis. null si no vence nada. */
  heaviest: DebtMonth | null;
}

const WINDOW_DAYS = 365;
const NEAR_MONTHS = 6;

export function buildDebtCoverage(input: {
  schedule: readonly PaymentScheduleRow[];
  cash: MacroPoint | null;
  /** Liquidación de los bonos: los pagos se cuentan desde el día siguiente, igual que en Vencimientos. */
  settlementISO: string;
}): DebtCoverage {
  const { schedule, cash, settlementISO } = input;
  const until = addDaysISO(settlementISO, WINDOW_DAYS);
  const due = schedule.filter((row) => row.currency === "USD" && row.stockAmountUsdM !== null && row.date > settlementISO && row.date <= until);
  const months: DebtMonth[] = [];
  let treasuryToDate = 0;
  for (let month = settlementISO.slice(0, 7); month <= until.slice(0, 7); month = shiftMonth(month, 1)) {
    const rows = due.filter((row) => row.date.slice(0, 7) === month);
    const total = (isCentralBank: boolean) =>
      rows.reduce((sum, row) => sum + ((row.familyLabel === "BOPREAL") === isCentralBank ? row.stockAmountUsdM! : 0), 0);
    const treasury = total(false);
    treasuryToDate += treasury;
    const coveredPct = cash && treasuryToDate > 0 ? (cash[1] / treasuryToDate) * 100 : null;
    months.push({ month, treasury, centralBank: total(true), treasuryToDate, coveredPct });
  }
  const near = months.slice(0, NEAR_MONTHS + 1).filter((m) => m.treasury > 0);
  return {
    months,
    cash,
    treasury: treasuryToDate,
    centralBank: months.reduce((sum, m) => sum + m.centralBank, 0),
    heaviest: near.length > 0 ? near.reduce((a, b) => (b.treasury > a.treasury ? b : a)) : null,
  };
}
