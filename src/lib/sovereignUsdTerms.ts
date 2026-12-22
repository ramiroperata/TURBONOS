/**
 * Contratos completos de los soberanos en dólares del canje 2020. El catálogo solo lista los
 * flujos por cobrar; para medir rendimientos y retornos de años anteriores hacen falta también
 * los ya pagados. Tasas y cuotas del Decreto 701/2020 (los Bonares AL y AE replican al Global
 * del mismo vencimiento). El test exige que los flujos futuros coincidan con los del catálogo.
 */
import type { BaseCashFlow, BondCatalogItem } from "@/types/turbonos";

interface UsdStepUpTerms {
  /** [desde, TNA %]: cada tasa rige hasta el escalón siguiente. */
  coupons: Array<[from: string, ratePct: number]>;
  firstAmortization: string;
  /** Cuotas semestrales, en % del nominal original; la última cierra el 100%. */
  installments: number[];
  /** Vencimiento, para poder generar todas las fechas. */
  maturity: string;
}

const equal = (n: number): number[] => Array.from({ length: n }, () => 100 / n);

const TERMS_BY_MATURITY: Record<string, UsdStepUpTerms> = {
  "29": {
    coupons: [["2020-09-04", 1]],
    firstAmortization: "2025-01-09",
    installments: equal(10),
    maturity: "2029-07-09",
  },
  "30": {
    coupons: [["2020-09-04", 0.125], ["2021-07-09", 0.5], ["2023-07-09", 0.75], ["2027-07-09", 1.75]],
    firstAmortization: "2024-07-09",
    installments: [4, ...Array.from({ length: 12 }, () => 8)],
    maturity: "2030-07-09",
  },
  "35": {
    coupons: [
      ["2020-09-04", 0.125], ["2021-07-09", 1.125], ["2022-07-09", 1.5], ["2023-07-09", 3.625],
      ["2024-07-09", 4.125], ["2027-07-09", 4.75], ["2028-07-09", 5],
    ],
    firstAmortization: "2031-01-09",
    installments: equal(10),
    maturity: "2035-07-09",
  },
  "38": {
    coupons: [["2020-09-04", 0.125], ["2021-07-09", 2], ["2022-07-09", 3.875], ["2023-07-09", 4.25], ["2024-07-09", 5]],
    firstAmortization: "2027-07-09",
    installments: equal(22),
    maturity: "2038-01-09",
  },
  "41": {
    coupons: [["2020-09-04", 0.125], ["2021-07-09", 2.5], ["2022-07-09", 3.5], ["2029-07-09", 4.875]],
    firstAmortization: "2028-01-09",
    installments: equal(28),
    maturity: "2041-07-09",
  },
  "46": {
    coupons: [
      ["2020-09-04", 0.125], ["2021-07-09", 1.125], ["2022-07-09", 1.5], ["2023-07-09", 3.625],
      ["2024-07-09", 4.125], ["2027-07-09", 4.375], ["2028-07-09", 5],
    ],
    firstAmortization: "2025-01-09",
    installments: equal(44),
    maturity: "2046-07-09",
  },
};

/** Primer pago modelado. El de julio de 2021 fue un período largo, anterior a cualquier precio disponible. */
const FIRST_MODELED_PAYMENT = "2022-01-09";

/** Desde esta liquidación, los flujos reconstruidos están completos. */
export const USD_TERMS_VALID_FROM = "2021-07-12";

function termsOf(bond: Pick<BondCatalogItem, "ticker" | "subType" | "maturityDate">): UsdStepUpTerms | null {
  if (bond.subType !== "GLOBAL_2020" && bond.subType !== "BONAR_2020") return null;
  const terms = TERMS_BY_MATURITY[bond.ticker.slice(-2)];
  return terms?.maturity === bond.maturityDate ? terms : null;
}

/** Todos los flujos semestrales desde enero de 2022, c/100 VN original. null si el bono no es del canje 2020. */
export function contractualUsdFlows(
  bond: Pick<BondCatalogItem, "ticker" | "subType" | "maturityDate">
): BaseCashFlow[] | null {
  const terms = termsOf(bond);
  if (!terms) return null;
  const flows: BaseCashFlow[] = [];
  let residual = 100;
  let installment = 0;
  let periodStart = "2021-07-09";
  for (let date = FIRST_MODELED_PAYMENT; date <= terms.maturity; ) {
    const start = periodStart;
    const rate = terms.coupons.reduce((acc, [from, r]) => (from <= start ? r : acc), 0);
    const interest = (residual * rate) / 200;
    const amortization = date >= terms.firstAmortization ? (terms.installments[installment++] ?? 0) : 0;
    flows.push({ date, interest, amortization, residualBefore: residual, amount: interest + amortization });
    residual -= amortization;
    periodStart = date;
    const year = Number(date.slice(0, 4));
    date = date.slice(5) === "01-09" ? `${year}-07-09` : `${year + 1}-01-09`;
  }
  return flows;
}

/** Flujos ya pagados (los anteriores al primero del catálogo) más los del catálogo. */
export function fullUsdFlows(bond: BondCatalogItem): BaseCashFlow[] {
  const first = bond.cashflows[0]?.date;
  const contract = first === undefined ? null : contractualUsdFlows(bond);
  return contract ? [...contract.filter((f) => f.date < first), ...bond.cashflows] : bond.cashflows;
}
