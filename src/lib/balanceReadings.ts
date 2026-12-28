/**
 * Lecturas a mano de los balances en PDF (data/credit/balance_readings.json): lo que la planilla de la CNV trae mal
 * o no trae. Las aplica `npm run issuers:update` antes de los controles entre trimestres. Módulo puro.
 */
import readingsData from "@/data/credit/balance_readings.json";
import type { EquityFiling } from "@/engine/equity/fundamentals";
import type { CreditIssuer, FilingIssue, IssuerFiling } from "@/engine/issuerCredit";
import type { DraftFiling } from "./cnvFilings";

const CREDIT_FIELDS = ["debtShort", "debtLong", "investments", "ebitda"] as const;
type CreditField = (typeof CREDIT_FIELDS)[number];
type EquityField =
  | "capital"
  | "netIncomeOwners"
  | "minorityInterest"
  | "operatingCashFlow"
  | "investingCashFlow"
  | "financingCashFlow"
  | "associates"
  | "capex"
  | "interestInFinancing";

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

/** Desde este cierre se revisó cada rubro de la planilla contra el balance. */
const REVIEWED_FROM = "2023-12-31";
/** Hasta acá, lo que gana o pierde la parte de otros socios no cambia el resultado de los accionistas en más que eso. */
const SMALL_MINORITY = 0.025;
/** El resultado por acción es siempre el de los accionistas: si por el capital da el total, no hay otros socios que pesen. */
const EPS_TOLERANCE = 0.04;
/** Un capital que va y vuelve en uno o dos balances es un error de carga: la planilla trae el capital ajustado. */
const MAX_BAD_CAPITAL = 2;
const isNear = (a: number, b: number, tolerance: number) => Math.abs(a / b - 1) <= tolerance;

function ownersOf(filing: EquityFiling, equity: number, later: readonly EquityFiling[]): Pick<EquityFiling, "netIncomeOwners" | "minorityInterest"> {
  const { netIncome, netIncomeOwners, minorityInterest, eps, capital } = filing;
  const isWhole = !!eps && !!capital && !!netIncome && isNear(eps * capital, netIncome, EPS_TOLERANCE);
  const isSmall = minorityInterest !== null && Math.abs(minorityInterest) <= Math.abs(equity) * SMALL_MINORITY;
  return {
    netIncomeOwners: netIncomeOwners ?? (isWhole || isSmall ? netIncome : null),
    // Vacío no quiere decir cero, salvo que después conste que no hay.
    minorityInterest: minorityInterest ?? (isWhole && later.find((l) => l.minorityInterest !== null)?.minorityInterest === 0 ? 0 : null),
  };
}

function steadyCapital(extras: readonly EquityFiling[], at: number): number | null {
  const own = extras[at].capital;
  for (let before = at - 1; own && before >= Math.max(0, at - MAX_BAD_CAPITAL); before--) {
    for (let after = at + 1; after <= before + MAX_BAD_CAPITAL + 1 && after < extras.length; after++) {
      const [a, b] = [extras[before].capital, extras[after].capital];
      if (a && b && isNear(a, b, 0.01) && !isNear(own, a, 0.1)) return a;
    }
  }
  return own;
}

/**
 * Los balances viejos, para la historia de los múltiplos. Nadie los leyó en PDF, así que van sin lo que se sabe que la
 * planilla trae mal: si un rubro se corrige en todos los balances desde que se revisan, antes tampoco vale. El capital
 * queda: la diferencia son las acciones propias en cartera. De los renglones va solo el ajuste de capital, que distingue
 * una capitalización de una emisión.
 */
export function historyFilings(
  { name, historyFrom }: Pick<CreditIssuer, "name" | "historyFrom">,
  filings: readonly IssuerFiling[],
  extras: readonly EquityFiling[],
  { corrections }: Pick<BalanceReadings, "corrections"> = BALANCE_READINGS
): { filings: IssuerFiling[]; extras: EquityFiling[] } {
  const unread = corrections.filter((c) => c.issuer === name && c.everyClose && c.field !== "capital" && Object.keys(c.values).sort()[0] <= REVIEWED_FROM);
  const without = (isCredit: boolean) => Object.fromEntries(unread.filter((c) => isCreditField(c.field) === isCredit).map((c) => [c.field, null]));
  const kept = filings.filter((f) => !historyFrom || f.closeISO >= historyFrom);
  const equityAt = new Map(kept.map((f) => [f.closeISO, f.equity]));
  const sorted = [...extras].sort((a, b) => a.closeISO.localeCompare(b.closeISO));
  return {
    filings: kept.map((f) => ({ ...f, ...without(true) })),
    extras: sorted.flatMap((extra, i) => {
      const equity = equityAt.get(extra.closeISO);
      if (equity === undefined) return [];
      const { lines, ...rest } = extra;
      return [
        {
          ...rest,
          capital: steadyCapital(sorted, i),
          ...ownersOf(extra, equity, sorted.slice(i + 1)),
          ...without(false),
          ...(lines?.capitalAdjustment !== undefined && { lines: { capitalAdjustment: lines.capitalAdjustment } }),
        },
      ];
    }),
  };
}
