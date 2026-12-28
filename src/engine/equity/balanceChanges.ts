import type { EquityModel } from "@/types/equityData";
import { companyResults, type ResultChange, type ResultRow } from "./companyResults";
import { fundamentalYearBefore, type CompanyAccounts } from "./fundamentals";

/** Un renglón de lo que cambió: el número de ahora, el de un año antes y la variación. */
export type BalanceChange = Pick<ResultRow, "key" | "label" | "unit" | "now" | "before" | "change">;

/** Qué se mira primero en cada negocio. Si un renglón no se puede comparar, entra el que sigue. */
const FIRST: Record<EquityModel, readonly string[]> = {
  no_financiera: ["revenue", "ebitda", "operatingResult", "netDebt", "netIncomeOwners", "roe"],
  inmobiliaria: ["revenue", "netIncomeOwners", "netDebt", "roe"],
  mercado: ["revenue", "operatingResult", "netIncomeOwners", "roe"],
  aseguradora: ["revenue", "netIncomeOwners", "equityOwners", "roe"],
  banco: ["netIncomeOwners", "roe", "equityOwners", "roa"],
};
export const MAX_CHANGES = 3;

/** Un saldo contra el de un año antes. Si cambia de signo o parte de cero, el porcentaje no diría nada. */
function balanceRow(data: CompanyAccounts, key: "netDebt" | "equityOwners", label: string): BalanceChange {
  const now = data.latest?.[key] ?? null;
  const before = fundamentalYearBefore(data)?.[key] ?? null;
  const change: ResultChange =
    now === null || before === null
      ? null
      : now > 0 && before > 0
        ? { kind: "pct", value: (now / before - 1) * 100 }
        : { kind: "sign", text: key === "netDebt" ? (now <= 0 ? "más caja que deuda" : "antes tenía más caja que deuda") : now > 0 ? "pasó a positivo" : "negativo" };
  return { key, label, unit: "amount", now, before, change };
}

/** Hasta tres renglones de lo que cambió contra un año antes, con la misma cuenta que la tabla de resultados. */
export function balanceChanges(data: CompanyAccounts, model: EquityModel): BalanceChange[] {
  if (!data.latest) return [];
  const rows = [...companyResults(data, model), balanceRow(data, "netDebt", "Deuda neta"), balanceRow(data, "equityOwners", "Patrimonio de los accionistas")];
  return FIRST[model]
    .flatMap((key) => rows.find((r) => r.key === key && r.change !== null) ?? [])
    .slice(0, MAX_CHANGES)
    .map(({ key, label, unit, now, before, change }) => ({ key, label, unit, now, before, change }));
}
