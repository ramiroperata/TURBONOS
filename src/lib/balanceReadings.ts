/**
 * Lecturas a mano de los balances en PDF (data/credit/balance_readings.json): lo que la planilla de la CNV trae mal
 * o no trae. Las aplica `npm run issuers:update` antes de los controles entre trimestres. Módulo puro.
 */
import readingsData from "@/data/credit/balance_readings.json";
import type { EquityFiling } from "@/engine/equity/fundamentals";
import type { FilingIssue, IssuerFiling } from "@/engine/issuerCredit";
import type { DraftFiling } from "./cnvFilings";

const CREDIT_FIELDS = ["debtShort", "debtLong", "investments", "ebitda"] as const;
type CreditField = (typeof CREDIT_FIELDS)[number];
type EquityField = "capital" | "netIncomeOwners" | "minorityInterest" | "investingCashFlow" | "financingCashFlow" | "associates";

export interface BalanceCorrection {
  issuer: string;
  field: CreditField | EquityField;
  /** La empresa lo informa siempre así: hay que leerlo en cada balance nuevo. */
  everyClose: boolean;
  reason: string;
  /** Por cierre. `reported` es lo que trae la planilla, o null si no lo trae; `page`, la hoja del PDF. */
  values: Record<string, { reported: number | null; value: number; page: number }>;
}

/** Un balance que la CNV tiene solo en PDF. */
export type ManualFiling = Pick<IssuerFiling, "closeISO" | "basis" | "filingId" | "filedISO" | "url" | "assets" | "equity" | "revenue"> &
  Pick<EquityFiling, "capital" | "netIncome" | "netIncomeOwners" | "minorityInterest"> & { pages: number[] };

export interface BalanceReadings {
  corrections: readonly BalanceCorrection[];
  filings: Readonly<Record<string, readonly ManualFiling[]>>;
}

export const BALANCE_READINGS = readingsData as unknown as BalanceReadings;

const isCreditField = (field: BalanceCorrection["field"]): field is CreditField => (CREDIT_FIELDS as readonly string[]).includes(field);

const withIssue = (filing: DraftFiling, issue: FilingIssue): DraftFiling =>
  filing.issues?.includes(issue) ? filing : { ...filing, issues: [...(filing.issues ?? []), issue] };

/**
 * Reemplaza lo leído en el balance. Si la planilla ya no trae el valor que se corrigió, la empresa la rectificó:
 * la lectura no se aplica y vuelve en `stale`. `missing` son los balances nuevos en los que falta leer un rubro.
 */
export function applyCorrections(
  issuer: string,
  drafts: readonly DraftFiling[],
  extras: readonly EquityFiling[],
  { corrections }: Pick<BalanceReadings, "corrections"> = BALANCE_READINGS
): { drafts: DraftFiling[]; extras: EquityFiling[]; stale: string[]; missing: string[] } {
  let nextDrafts = [...drafts];
  let nextExtras = [...extras];
  const stale: string[] = [];
  const missing: string[] = [];
  for (const { field, values, everyClose } of corrections.filter((c) => c.issuer === issuer)) {
    const correct = <T extends { closeISO: string }>(rows: T[], key: keyof T, mark: (row: T) => T): T[] =>
      rows.map((row) => {
        const reading = values[row.closeISO];
        if (!reading) return row;
        if ((row[key] ?? null) !== reading.reported) {
          stale.push(`${row.closeISO} ${field}: la planilla trae ${row[key]} y se había leído ${reading.reported}`);
          return row;
        }
        return mark({ ...row, [key]: reading.value });
      });
    if (isCreditField(field)) nextDrafts = correct(nextDrafts, field, (row) => withIssue(row, "leido-del-balance"));
    else nextExtras = correct(nextExtras, field, (row) => row);
    const lastRead = Object.keys(values).sort().at(-1) ?? "";
    if (everyClose) missing.push(...drafts.filter((d) => d.closeISO > lastRead).map((d) => `${d.closeISO} ${field}`));
  }
  return { drafts: nextDrafts, extras: nextExtras, stale, missing };
}

/** Los balances leídos del PDF, con la misma forma que los de planilla. Lo que no se leyó queda en null. */
export function manualFilings(
  issuer: string,
  rates: (closeISO: string) => { fxClose: number; fxAverage: number },
  { filings }: Pick<BalanceReadings, "filings"> = BALANCE_READINGS
): Array<{ draft: DraftFiling; extra: EquityFiling }> {
  return (filings[issuer] ?? []).map(({ closeISO, basis, filingId, filedISO, url, assets, equity, revenue, capital, netIncome, netIncomeOwners, minorityInterest }) => ({
    draft: {
      closeISO,
      basis,
      filingId,
      filedISO,
      url,
      ...rates(closeISO),
      assets,
      equity,
      cash: null,
      investments: null,
      debtShort: null,
      debtLong: null,
      revenue,
      operatingResult: null,
      ebitda: null,
      financeCosts: null,
      depreciation: null,
      issues: ["sin-planilla"],
    },
    extra: {
      closeISO,
      filingId,
      capital,
      netIncome,
      netIncomeOwners,
      minorityInterest,
      eps: null,
      operatingCashFlow: null,
      investingCashFlow: null,
      financingCashFlow: null,
    },
  }));
}
