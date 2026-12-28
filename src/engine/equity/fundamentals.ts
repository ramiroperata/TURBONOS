import { daysBetween } from "@/engine/calendar/dates";
import {
  buildIssuerCredit,
  isInflationAdjusted,
  trailingTwelveMonths,
  type CreditIssuer,
  type IssuerFiling,
} from "@/engine/issuerCredit";
import type { StatementLines } from "./statementLines";

/**
 * Fundamentales de una acción a partir de sus balances trimestrales en la CNV.
 *
 * Deuda, caja, EBITDA y ventas son los mismos números que muestra la ficha de ONs (`issuerCredit.ts`). Acá se
 * suma lo que le importa al accionista: capital, parte de terceros y resultado de los dueños.
 *
 * Todo queda en una sola base por empresa, para no mezclar tipos de cambio:
 * - Con ajuste por inflación (NIC 29): pesos del último IPC publicado.
 * - Con moneda funcional dólar: dólares, que es la moneda en la que la empresa mide su resultado.
 */

/**
 * Lo que el balance le agrega a `IssuerFiling`. Importes en millones de pesos, como los informó la empresa;
 * los resultados y los flujos son acumulados desde el inicio del ejercicio.
 */
export interface EquityFiling {
  closeISO: string;
  /** El mismo balance que usa la deuda: si no coincide, no se combinan. */
  filingId: string;
  /** Capital en circulación a valor nominal, sin ajuste por inflación ni acciones propias en cartera. */
  capital: number | null;
  /** Resultado del período completo, con la parte de terceros. */
  netIncome: number | null;
  /** Resultado que les corresponde a los accionistas de la empresa. */
  netIncomeOwners: number | null;
  /** Parte del patrimonio que es de otros accionistas de las controladas. Cero solo si consta que no hay. */
  minorityInterest: number | null;
  /** Resultado por acción informado, en pesos. Es un control, no se usa en los múltiplos. */
  eps: number | null;
  operatingCashFlow: number | null;
  investingCashFlow: number | null;
  financingCashFlow: number | null;
  /** Lo pagado por bienes de uso e intangibles, sin compras de empresas. Positivo. No está en la planilla: se lee del balance. */
  capex?: number | null;
  /** Intereses pagados que la empresa informa entre los flujos de financiación: el flujo operativo no los resta. Cero si ya los resta. */
  interestInFinancing?: number | null;
  /**
   * Lo que valen en libros sus participaciones en empresas que no controla. Solo está cargado donde pesa y el EBITDA
   * no incluye lo que ganan esas empresas.
   */
  associates?: number | null;
  /** De dónde sale el resultado de los dueños cuando no es el mismo balance. */
  ownersUrl?: string;
  /** El resto de los rubros de la planilla. Falta en un balance que solo está en PDF. */
  lines?: StatementLines;
}

/** ARS: pesos del mes `ipcMonth`. USD: dólares. */
export type FundamentalBase = "ARS" | "USD";

/** Lo que piden DuPont, solvencia, los controles y los indicadores de un banco. Resultados de 12 meses, en la base del cierre. */
export interface AccountDetail {
  grossProfit: number | null;
  /** Positivo: es un costo. */
  financeCosts: number | null;
  currentAssets: number | null;
  currentLiabilities: number | null;
  debtShort: number | null;
  debtLong: number | null;
  /** Lo pagado por bienes de uso e intangibles, sin compras de empresas. Positivo. */
  capex?: number | null;
  /** Intereses pagados que el flujo operativo no resta, porque van en financiación. */
  interestInFinancing?: number | null;
  /** Resultado antes de impuestos e impuesto a las ganancias (positivo: es un costo). */
  pretaxResult?: number | null;
  incomeTax?: number | null;
  /** Solo en empresas del exterior. */
  stockCompensation?: number | null;
  /** Solo en empresas de EE.UU. */
  dividendsPaid?: number | null;
  shareRepurchases?: number | null;
  /** Solo en bancos de la CNV. */
  bank?: {
    /** Intereses cobrados menos pagados. */
    netInterest: number | null;
    /** Personal, administración, otros gastos y amortizaciones. Positivo. */
    expenses: number | null;
    netOperatingIncome: number | null;
    loans: number | null;
    deposits: number | null;
  };
}

/** Cantidad de acciones de un balance, en millones y en acciones de hoy. */
export interface ShareCount {
  closeISO: string;
  sharesM: number | null;
}

/**
 * Un cierre, venga de la CNV o de la SEC. Importes en millones, en la base de la empresa. Los resultados son de los
 * últimos 12 meses.
 */
export interface AccountPoint {
  closeISO: string;
  base: FundamentalBase;
  filing: { url: string };
  revenue: number | null;
  operatingResult: number | null;
  ebitda: number | null;
  netIncome: number | null;
  netIncomeOwners: number | null;
  operatingCashFlow: number | null;
  assets: number | null;
  equity: number | null;
  minorityInterest: number | null;
  /** Acciones preferidas. Solo en empresas de EE.UU. */
  preferredEquity?: number | null;
  equityOwners: number | null;
  /** Participaciones en empresas que no controla y que el EBITDA no incluye, a valor de libros. */
  associates?: number | null;
  debt: number | null;
  liquidity: number | null;
  netDebt: number | null;
  detail?: AccountDetail;
}

export interface FundamentalPoint extends AccountPoint {
  filing: IssuerFiling;
  /** Capital en circulación, en millones de pesos de valor nominal. */
  capital: number | null;
  /** Por cuánto se multiplicó el capital desde este cierre por capitalizaciones: acciones nuevas sin plata nueva. Sin dato, 1. */
  capitalizedSince?: number;
}

/** Los balances de una empresa: lo que necesitan las cuentas y las pantallas, sin importar quién los publica. */
export interface CompanyAccounts {
  issuer: Pick<CreditIssuer, "name" | "isBank" | "isEbitdaRead"> & {
    /** Por qué el flujo libre no dice nada de esta empresa. */
    noFreeCashFlow?: string;
  };
  /** Mes del IPC al que está llevado todo lo que va en pesos (YYYY-MM). Vacío si todo está en dólares. */
  ipcMonth: string;
  /** Del más viejo al más nuevo. */
  points: AccountPoint[];
  latest: AccountPoint | null;
}

export interface Fundamentals extends CompanyAccounts {
  issuer: CreditIssuer;
  points: FundamentalPoint[];
  latest: FundamentalPoint | null;
}

const EXTRA_FLOWS = ["netIncome", "netIncomeOwners", "operatingCashFlow"] as const;
const READ_FLOWS = ["capex", "interestInFinancing"] as const;
const CREDIT_FLOWS = ["revenue", "operatingResult", "ebitda"] as const;

type CompanyFiling = IssuerFiling & Partial<EquityFiling>;

/** Un aumento chico no se distingue del redondeo del índice. */
const CAPITALIZATION_FROM = 1.2;
const CAPITALIZATION_TOLERANCE = 0.05;
const SAME_RATIO = 0.005;

/**
 * Por cuánto se multiplicó el capital entre dos balances si fue una capitalización: las acciones nuevas salen del ajuste
 * de capital, que baja en lo mismo en pesos del mismo mes. Con plata nueva, el ajuste no baja y da 1. `known` son las
 * proporciones de los dividendos en acciones del catálogo: los que salen de resultados acumulados no tocan el ajuste.
 */
export function capitalizationFactor(before: EquityFiling, after: EquityFiling, ipc: Readonly<Record<string, number>>, known: readonly number[] = []): number {
  const growth = before.capital && after.capital ? after.capital / before.capital : 1;
  if (growth < CAPITALIZATION_FROM) return 1;
  if (known.some((ratio) => Math.abs(ratio / growth - 1) < SAME_RATIO)) return growth;
  const inflation = ipc[after.closeISO.slice(0, 7)] / ipc[before.closeISO.slice(0, 7)];
  const [from, to] = [before.lines?.capitalAdjustment, after.lines?.capitalAdjustment];
  if (!before.capital || !after.capital || from === undefined || to === undefined || !Number.isFinite(inflation)) return 1;
  const issued = after.capital - before.capital * inflation;
  const released = from * inflation - to;
  return issued > 0 && Math.abs(released - issued) <= issued * CAPITALIZATION_TOLERANCE ? growth : 1;
}

/** De cada balance, el producto de las capitalizaciones que vinieron después. */
function capitalizationsSince(extras: readonly EquityFiling[], ipc: Readonly<Record<string, number>>, known: readonly number[]): Map<string, number> {
  const sorted = [...extras].sort((a, b) => b.closeISO.localeCompare(a.closeISO));
  let factor = 1;
  return new Map(
    sorted.map((filing, i) => {
      if (i > 0) factor *= capitalizationFactor(filing, sorted[i - 1], ipc, known);
      return [filing.filingId, factor];
    })
  );
}

export function buildFundamentals(
  issuer: CreditIssuer,
  filings: readonly IssuerFiling[],
  extras: readonly EquityFiling[],
  ipc: Readonly<Record<string, number>>,
  /** Acciones de después por cada una de antes, en los splits y dividendos en acciones del catálogo. */
  shareRatios: readonly number[] = []
): Fundamentals {
  const ipcMonth = Object.keys(ipc).sort().at(-1) ?? "";
  const extraById = new Map(extras.map((e) => [e.filingId, e]));
  const joined: CompanyFiling[] = filings.map((f) => ({ ...f, ...extraById.get(f.filingId), closeISO: f.closeISO }));
  const byClose = new Map(joined.map((f) => [f.closeISO, f]));
  const capitalized = capitalizationsSince(extras, ipc, shareRatios);

  const points = buildIssuerCredit(issuer, filings, ipc).points.flatMap((credit): FundamentalPoint[] => {
    const filing = byClose.get(credit.closeISO)!;
    const base: FundamentalBase = isInflationAdjusted(issuer, credit.closeISO) ? "ARS" : "USD";
    // Los importes llegan en dólares al A3500 del cierre. En las que ajustan, se deshace ese pase y se reexpresa.
    const toBase = base === "USD" ? 1 : filing.fxClose * (ipc[ipcMonth] / ipc[credit.closeISO.slice(0, 7)]);
    if (!Number.isFinite(toBase)) return [];
    const scaled = (usd: number | null) => (usd === null ? null : usd * toBase);
    const atClose = (pesos: number | null | undefined) => scaled(pesos == null ? null : pesos / filing.fxClose);
    const flow = (key: (typeof EXTRA_FLOWS)[number] | (typeof READ_FLOWS)[number]) =>
      scaled(trailingTwelveMonths((f: CompanyFiling) => f[key] ?? null, filing, byClose, issuer, ipc));
    const lineFlow = (read: (lines: StatementLines, filing: CompanyFiling) => number | undefined) =>
      scaled(trailingTwelveMonths((f: CompanyFiling) => (f.lines && read(f.lines, f)) ?? null, filing, byClose, issuer, ipc));
    const minorityInterest = atClose(filing.minorityInterest);
    const { lines } = filing;
    const detail: AccountDetail = {
      grossProfit: issuer.isBank ? null : lineFlow((l) => (l.costOfSales ? l.grossProfit : undefined)),
      financeCosts: issuer.isBank ? null : scaled(credit.financeCosts),
      currentAssets: atClose(lines?.currentAssets),
      currentLiabilities: atClose(lines?.currentLiabilities),
      debtShort: issuer.isBank ? null : atClose(filing.debtShort),
      debtLong: issuer.isBank ? null : atClose(filing.debtLong),
      ...(!issuer.isBank && {
        ...Object.fromEntries(READ_FLOWS.map((key) => [key, flow(key)])),
        pretaxResult: lineFlow((l) => l.pretaxResult),
        // En la planilla el impuesto es un renglón del resultado: negativo si se paga.
        incomeTax: lineFlow((l) => (l.incomeTax === undefined ? undefined : -l.incomeTax)),
      }),
      ...(issuer.isBank && {
        bank: {
          netInterest: lineFlow((l, f) => (l.interestExpense === undefined || f.revenue === null ? undefined : f.revenue + l.interestExpense)),
          expenses: lineFlow((l) =>
            l.personnel === undefined ? undefined : -(l.personnel + (l.adminExpenses ?? 0) + (l.otherExpenses ?? 0) + (l.depreciationExpense ?? 0))
          ),
          netOperatingIncome: lineFlow((l) => l.netOperatingIncome),
          loans: atClose(lines?.loans),
          deposits: atClose(lines?.deposits),
        },
      }),
    };
    const equity = scaled(credit.equity)!;
    return [
      {
        closeISO: credit.closeISO,
        base,
        filing: credit.filing,
        capital: filing.capital ?? null,
        capitalizedSince: capitalized.get(filing.filingId) ?? 1,
        ...(Object.fromEntries(CREDIT_FLOWS.map((key) => [key, scaled(credit[key])])) as Record<(typeof CREDIT_FLOWS)[number], number | null>),
        ...(Object.fromEntries(EXTRA_FLOWS.map((key) => [key, flow(key)])) as Record<(typeof EXTRA_FLOWS)[number], number | null>),
        assets: atClose(filing.assets)!,
        equity,
        minorityInterest,
        equityOwners: minorityInterest === null ? null : equity - minorityInterest,
        ...(filing.associates != null && { associates: atClose(filing.associates) }),
        debt: scaled(credit.debt),
        liquidity: scaled(credit.liquidity),
        netDebt: scaled(credit.netDebt),
        detail,
      },
    ];
  });
  return { issuer, ipcMonth, points, latest: points.at(-1) ?? null };
}

/** Deuda neta sobre EBITDA de 12 meses, en veces. Negativa si tiene más caja que deuda. Con EBITDA negativo no dice nada: null. */
export const netDebtToEbitda = (point: Pick<AccountPoint, "netDebt" | "ebitda"> | null): number | null =>
  point === null || point.netDebt === null || point.ebitda === null || point.ebitda <= 0 ? null : point.netDebt / point.ebitda;

/** Los renglones de 12 meses que se comparan contra un año antes. */
export type FlowKey = "revenue" | "ebitda" | "operatingResult" | "netIncomeOwners" | "operatingCashFlow";

/** Un ejercicio de 52 o 53 semanas no cierra siempre el mismo día. */
const CLOSE_TOLERANCE_DAYS = 10;

/** El mismo cierre del año anterior; null si no está o si la empresa cambió de base. */
export function fundamentalYearBefore({ points, latest }: CompanyAccounts): AccountPoint | null {
  const before = latest && points.find((p) => Math.abs(daysBetween(p.closeISO, latest.closeISO) - 365) <= CLOSE_TOLERANCE_DAYS);
  return before && before.base === latest.base ? before : null;
}

/**
 * Crecimiento interanual, en %, de un resultado de 12 meses. En las que ajustan por inflación es real y en las
 * demás es en dólares: nunca es nominal en pesos. null si alguno de los dos no es positivo.
 */
export function yearGrowthPct(data: CompanyAccounts, key: FlowKey): number | null {
  const now = data.latest?.[key] ?? null;
  const before = fundamentalYearBefore(data)?.[key] ?? null;
  return now === null || before === null || before <= 0 || now <= 0 ? null : (now / before - 1) * 100;
}

/** Millones de acciones. Un split cambia el valor nominal y no el capital: con el valor nominal vigente, da la cantidad de hoy. */
export const sharesOutstandingM = (capital: number | null, nominalValue: number): number | null =>
  capital === null || capital <= 0 || !(nominalValue > 0) ? null : capital / nominalValue;
