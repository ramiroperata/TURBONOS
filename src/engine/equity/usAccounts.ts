import type { UsCompany } from "@/data/equity/us_companies";
import type { ForeignCheck } from "./foreignFundamentals";
import type { AccountPoint, CompanyAccounts } from "./fundamentals";
import { nextUsBalance, type DueBalance } from "./nextEvents";
import { FUNDAMENTAL_ISSUES, type UsFinancialsFile, type UsFundamentalPoint } from "./usFundamentals";

export const total = (...values: Array<number | null>): number | null => (values.some((v) => v === null) ? null : values.reduce<number>((sum, v) => sum + v!, 0));
export const less = (value: number | null, part: number | null) => (value === null || part === null ? null : value - part);

/**
 * EBITDA: resultado operativo más depreciación y amortización. La que no publica un resultado operativo parte del
 * resultado antes de impuestos y le suma los intereses, que es la definición; ahí quedan otros ingresos y gastos.
 */
export const usEbitda = ({ operatingIncome, pretaxIncome, interestExpense, depreciation }: Pick<UsFundamentalPoint, "operatingIncome" | "pretaxIncome" | "interestExpense" | "depreciation">) =>
  total(operatingIncome ?? total(pretaxIncome, interestExpense), depreciation);

/** Desde qué parte del resultado antes de impuestos vale avisar que no viene del negocio. */
const NON_OPERATING_FROM = 0.2;

/** Cuando el P/E no habla de la operación: ganancias por participaciones, o una pérdida que viene de afuera del negocio. */
function nonOperatingNote({ operatingIncome, pretaxIncome }: UsFundamentalPoint): string | null {
  if (operatingIncome === null || pretaxIncome === null || operatingIncome <= 0) return null;
  if (pretaxIncome <= 0) return "La operación dio ganancia: la pérdida viene de inversiones, intereses y otros renglones.";
  const share = (pretaxIncome - operatingIncome) / pretaxIncome;
  return share < NON_OPERATING_FROM
    ? null
    : `El ${Math.round(share * 100)}% del resultado antes de impuestos no viene de la operación, sino de inversiones y otros ingresos: el P/E da más bajo que el del negocio solo.`;
}

function accountPoint(p: UsFundamentalPoint): AccountPoint {
  const liquidity = total(p.cash, p.shortInvestments);
  return {
    closeISO: p.closeISO,
    base: "USD",
    filing: { url: p.url },
    revenue: p.revenue,
    operatingResult: p.operatingIncome,
    ebitda: usEbitda(p),
    netIncome: p.netIncome,
    // Lo de las preferidas no es de quien tiene la acción.
    netIncomeOwners: less(p.netIncome, p.preferredDividends),
    operatingCashFlow: p.operatingCashFlow,
    assets: p.assets,
    equity: total(p.equity, p.minorityInterest),
    minorityInterest: p.minorityInterest,
    preferredEquity: p.preferredEquity,
    equityOwners: less(p.equity, p.preferredEquity),
    debt: p.debt,
    liquidity,
    netDebt: less(p.debt, liquidity),
    detail: {
      grossProfit: p.grossProfit ?? null,
      financeCosts: p.interestCost ?? null,
      currentAssets: p.currentAssets ?? null,
      currentLiabilities: p.currentLiabilities ?? null,
      debtShort: less(p.debt, p.debtLong ?? null),
      debtLong: p.debtLong ?? null,
      capex: p.capex ?? null,
      // Con normas de EE.UU. los intereses pagados van siempre en el flujo operativo: el renglón está solo en las de otros países.
      interestInFinancing: p.interestInFinancing === undefined ? 0 : p.interestInFinancing,
      stockCompensation: p.stockCompensation ?? null,
      pretaxResult: p.pretaxIncome,
      incomeTax: p.incomeTax ?? null,
      dividendsPaid: p.dividendsPaid ?? null,
      shareRepurchases: p.shareRepurchases ?? null,
    },
  };
}

/** Los balances de una empresa con CEDEAR, con las mismas cuentas que los de una acción argentina. En dólares. */
export interface UsAccounts extends CompanyAccounts {
  sharesM: number | null;
  sharesAsOfISO: string | null;
  sharesBasis: UsFundamentalPoint["sharesBasis"];
  /** Las acciones de cada cierre, como se informaron: sin los splits que vinieron después. */
  shares: Array<Pick<UsFundamentalPoint, "closeISO" | "shares" | "sharesAsOfISO">>;
  /** Inversiones de más de un año, en millones. No bajan la deuda neta. */
  longInvestments: number | null;
  /** Lo que hay que saber para leer sus números. */
  notes: string[];
  /** El balance que falta presentar. null: no está el del mismo trimestre de un año antes. */
  nextBalance: DueBalance | null;
  /** Los números son de Yahoo y se controlaron contra este balance. null: salen de la SEC. */
  foreign: ForeignCheck | null;
}

/** Lo que no se puede mostrar de una empresa con números de Yahoo. */
const FOREIGN_NOTES = [
  "Los renglones de Yahoo que no coinciden con el balance anual, o que no se pueden controlar, quedan sin dato: por eso puede faltar algún múltiplo.",
  "No hay historia de los múltiplos: Yahoo trae pocos cierres y no dice cuándo se publicó cada uno.",
];

export function buildUsAccounts(company: UsCompany, { companies }: Pick<UsFinancialsFile, "companies">, foreign: ForeignCheck | null = null): UsAccounts | null {
  const filed = companies[company.symbol];
  const last = filed?.at(-1);
  if (!last) return null;
  const points = filed.map(accountPoint);
  // Las presentaciones son trimestrales: la que falta es la del mismo trimestre que la de cuatro lugares atrás.
  const sameQuarter = filed.at(-4);
  const isYearRound = sameQuarter !== undefined && Date.parse(last.closeISO) - Date.parse(sameQuarter.closeISO) < 300 * 86_400_000;
  return {
    issuer: { name: company.name, isBank: company.model === "banco", ...(company.noFreeCashFlow && { noFreeCashFlow: company.noFreeCashFlow }) },
    ipcMonth: "",
    points,
    latest: points.at(-1)!,
    sharesM: last.shares,
    sharesAsOfISO: last.sharesAsOfISO,
    sharesBasis: last.sharesBasis,
    shares: filed.map(({ closeISO, shares, sharesAsOfISO }) => ({ closeISO, shares, sharesAsOfISO })),
    longInvestments: last.longInvestments,
    notes: [nonOperatingNote(last), company.note, ...new Set(Object.values(last.issues ?? {}).map((issue) => FUNDAMENTAL_ISSUES[issue])), ...(foreign ? FOREIGN_NOTES : [])].filter((n) => n != null),
    nextBalance: isYearRound && !foreign ? nextUsBalance(sameQuarter) : null,
    foreign,
  };
}
