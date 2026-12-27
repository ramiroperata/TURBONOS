import { daysBetween } from "@/engine/calendar/dates";
import {
  buildIssuerCredit,
  isInflationAdjusted,
  trailingTwelveMonths,
  type CreditIssuer,
  type IssuerFiling,
} from "@/engine/issuerCredit";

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
  /**
   * Lo que valen en libros sus participaciones en empresas que no controla. Solo está cargado donde pesa y el EBITDA
   * no incluye lo que ganan esas empresas.
   */
  associates?: number | null;
  /** De dónde sale el resultado de los dueños cuando no es el mismo balance. */
  ownersUrl?: string;
}

/** ARS: pesos del mes `ipcMonth`. USD: dólares. */
export type FundamentalBase = "ARS" | "USD";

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
}

export interface FundamentalPoint extends AccountPoint {
  filing: IssuerFiling;
  /** Capital en circulación, en millones de pesos de valor nominal. */
  capital: number | null;
}

/** Los balances de una empresa: lo que necesitan las cuentas y las pantallas, sin importar quién los publica. */
export interface CompanyAccounts {
  issuer: Pick<CreditIssuer, "name" | "isBank" | "isEbitdaRead">;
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
const CREDIT_FLOWS = ["revenue", "operatingResult", "ebitda"] as const;

type CompanyFiling = IssuerFiling & Partial<EquityFiling>;

export function buildFundamentals(
  issuer: CreditIssuer,
  filings: readonly IssuerFiling[],
  extras: readonly EquityFiling[],
  ipc: Readonly<Record<string, number>>
): Fundamentals {
  const ipcMonth = Object.keys(ipc).sort().at(-1) ?? "";
  const extraById = new Map(extras.map((e) => [e.filingId, e]));
  const joined: CompanyFiling[] = filings.map((f) => ({ ...f, ...extraById.get(f.filingId), closeISO: f.closeISO }));
  const byClose = new Map(joined.map((f) => [f.closeISO, f]));

  const points = buildIssuerCredit(issuer, filings, ipc).points.flatMap((credit): FundamentalPoint[] => {
    const filing = byClose.get(credit.closeISO)!;
    const base: FundamentalBase = isInflationAdjusted(issuer, credit.closeISO) ? "ARS" : "USD";
    // Los importes llegan en dólares al A3500 del cierre. En las que ajustan, se deshace ese pase y se reexpresa.
    const toBase = base === "USD" ? 1 : filing.fxClose * (ipc[ipcMonth] / ipc[credit.closeISO.slice(0, 7)]);
    if (!Number.isFinite(toBase)) return [];
    const scaled = (usd: number | null) => (usd === null ? null : usd * toBase);
    const atClose = (pesos: number | null | undefined) => scaled(pesos == null ? null : pesos / filing.fxClose);
    const flow = (key: (typeof EXTRA_FLOWS)[number]) =>
      scaled(trailingTwelveMonths((f: CompanyFiling) => f[key] ?? null, filing, byClose, issuer, ipc));
    const minorityInterest = atClose(filing.minorityInterest);
    const equity = scaled(credit.equity)!;
    return [
      {
        closeISO: credit.closeISO,
        base,
        filing: credit.filing,
        capital: filing.capital ?? null,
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
