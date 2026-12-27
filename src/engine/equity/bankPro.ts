import { fundamentalYearBefore, type AccountPoint, type CompanyAccounts } from "./fundamentals";

/**
 * Margen, eficiencia y préstamos sobre depósitos de un banco, con la misma fórmula para todos y sobre la planilla de la
 * CNV. Cada banco publica los suyos con su propio criterio, así que pueden no coincidir. Todo en pesos del mismo mes.
 * La mora no está en la planilla: sale del BCRA.
 */
export interface BankOperations {
  closeISO: string;
  /** Intereses cobrados menos pagados en 12 meses, sobre el activo promedio, en %. */
  netInterestMarginPct: number | null;
  /** Gastos de 12 meses sobre ingreso operativo neto, en %. Más bajo: gasta menos por cada peso que ingresa. */
  efficiencyPct: number | null;
  /** Préstamos sobre depósitos al cierre, en %. */
  loansToDepositsPct: number | null;
}

const pct = (a: number | null | undefined, b: number | null | undefined) => (a == null || b == null || b <= 0 ? null : (a / b) * 100);

function operationsAt(point: AccountPoint, before: AccountPoint | null): BankOperations | null {
  const bank = point.detail?.bank;
  if (!bank) return null;
  const averageAssets = point.assets === null || before?.assets == null ? null : (point.assets + before.assets) / 2;
  return {
    closeISO: point.closeISO,
    netInterestMarginPct: pct(bank.netInterest, averageAssets),
    efficiencyPct: pct(bank.expenses, bank.netOperatingIncome),
    loansToDepositsPct: pct(bank.loans, bank.deposits),
  };
}

export interface BankPro {
  now: BankOperations;
  yearBefore: BankOperations | null;
}

/** null si la empresa no es un banco o su planilla no trae los rubros. */
export function buildBankPro(data: CompanyAccounts): BankPro | null {
  const { issuer, latest } = data;
  if (!issuer.isBank || !latest) return null;
  const before = fundamentalYearBefore(data);
  const now = operationsAt(latest, before);
  return now && { now, yearBefore: before && operationsAt(before, fundamentalYearBefore({ ...data, latest: before })) };
}
