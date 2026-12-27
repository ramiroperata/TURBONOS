import { fundamentalYearBefore, type CompanyAccounts } from "./fundamentals";

/**
 * Rentabilidad y apalancamiento de un banco o de su holding, con el balance de la sociedad que cotiza.
 * Un banco no se mide con EV/EBITDA ni con deuda neta: los depósitos son su materia prima.
 */
export interface BankMetrics {
  closeISO: string;
  /** `returnOnEquityPct`. Real: todo en pesos del mismo mes. */
  roePct: number | null;
  /** Resultado de 12 meses, con terceros, sobre el activo promedio, en %. */
  roaPct: number | null;
  /** Activo sobre patrimonio total, en veces. */
  leverage: number | null;
}

/** El promedio se toma entre el último cierre y el de un año antes. */
const onAverage = (flow: number | null, end: number | null, start: number | null | undefined) => {
  if (flow === null || end === null || start == null) return null;
  const average = (end + start) / 2;
  return average > 0 ? (flow / average) * 100 : null;
};

/** Resultado de 12 meses de los accionistas sobre su patrimonio promedio, en %. Sirve para cualquier empresa. */
export function returnOnEquityPct(data: CompanyAccounts): number | null {
  const { latest } = data;
  return latest && onAverage(latest.netIncomeOwners, latest.equityOwners, fundamentalYearBefore(data)?.equityOwners);
}

/** Los mismos balances, como estaban un año antes: para comparar una medida con la de entonces. */
export function asOfYearBefore(data: CompanyAccounts): CompanyAccounts | null {
  const latest = fundamentalYearBefore(data);
  return latest && { ...data, latest, points: data.points.filter((p) => p.closeISO <= latest.closeISO) };
}

/** null si la empresa no es un banco o no tiene balances. */
export function buildBankMetrics(data: CompanyAccounts): BankMetrics | null {
  const { issuer, latest } = data;
  if (!issuer.isBank || !latest) return null;
  const before = fundamentalYearBefore(data);
  return {
    closeISO: latest.closeISO,
    roePct: returnOnEquityPct(data),
    roaPct: onAverage(latest.netIncome, latest.assets, before?.assets),
    leverage: latest.assets !== null && latest.equity !== null && latest.equity > 0 ? latest.assets / latest.equity : null,
  };
}
