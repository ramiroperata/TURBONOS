/**
 * Fundamentales de empresas de afuera de EE.UU. con CEDEAR. A la SEC le mandan un balance por año (20-F o 40-F), así que
 * los trimestres salen de Yahoo Finance, que no es una fuente oficial. Cada renglón se controla contra el último balance
 * anual que se pueda leer: el que no coincide, o no se puede controlar, queda sin dato.
 *
 * Las cuentas se pasan a dólares, que es en lo que cotiza el papel: los resultados y flujos, al dólar promedio de su
 * período; los saldos, al del cierre.
 */
import type { UsFinancialsFile, UsFundamentalPoint } from "./usFundamentals";

/** Importes por fecha de cierre, en la moneda de la empresa y sin redondear. */
export type ByClose = Readonly<Record<string, number>>;

/** Lo que trae Yahoo, por concepto. `trailing` son 12 meses ya sumados. */
export interface YahooAccounts {
  currency: string;
  annual: Readonly<Record<string, ByClose>>;
  quarterly: Readonly<Record<string, ByClose>>;
  trailing: Readonly<Record<string, ByClose>>;
}

/** Lo que trae el balance anual oficial para una etiqueta y un cierre. Vacío: no la usa. */
export type ReadOfficial = (concept: string, closeISO: string) => readonly number[];

type Kind = "flow" | "balance";

/**
 * Una forma de leer un renglón. `value` y `against` son cuentas con conceptos de Yahoo, y `official` con etiquetas de la
 * SEC: "A+B-C", con "?" en lo que puede faltar cuando es cero. `against` es lo que se compara, si no es el valor mismo.
 */
interface Way {
  value: string;
  against?: string;
  official: readonly string[];
}

interface LineSpec {
  kind: Kind;
  /** Con `isStrict`, manda la primera forma que tenga dato oficial: las otras son otra cosa y no lo reemplazan. */
  isStrict?: true;
  ways: readonly Way[];
}

const ways = (values: readonly string[], ...official: string[]): Way[] => values.map((value) => ({ value, official }));

const DEBT_TAGS = [
  "Borrowings",
  "NoncurrentPortionOfNoncurrentBorrowings+CurrentBorrowingsAndCurrentPortionOfNoncurrentBorrowings",
  "NoncurrentPortionOfNoncurrentBorrowings+CurrentPortionOfLongtermBorrowings",
  "NoncurrentPortionOfNoncurrentBorrowings+ShorttermBorrowings",
  "LongtermBorrowings+CurrentPortionOfLongtermBorrowings+ShorttermBorrowings",
  "LongtermBorrowings+CurrentPortionOfLongtermBorrowings",
  "LongtermBorrowings+CurrentBorrowingsAndCurrentPortionOfNoncurrentBorrowings",
  "LongtermBorrowings+ShorttermBorrowings",
  "LongTermDebtNoncurrent+LongTermDebtCurrent",
  "LongTermDebt",
  "DebtInstrumentCarryingAmount",
  "DebtLongtermAndShorttermCombinedAmount",
  "DebtSecurities",
  "Borrowings-LeaseLiabilities",
  "Borrowings-CurrentLeaseLiabilities-NoncurrentLeaseLiabilities",
];

const INTEREST_IN_FINANCING = "InterestPaidClassifiedAsFinancingActivities";

/** De dónde sale cada renglón y contra qué se controla. */
export const FOREIGN_LINES = {
  assets: { kind: "balance", ways: ways(["TotalAssets"], "Assets") },
  equity: {
    kind: "balance",
    isStrict: true,
    ways: [
      { value: "StockholdersEquity", official: ["EquityAttributableToOwnersOfParent"] },
      { value: "StockholdersEquity", official: ["StockholdersEquity"] },
      { value: "StockholdersEquity", against: "StockholdersEquity+MinorityInterest?", official: ["Equity"] },
    ],
  },
  minorityInterest: { kind: "balance", ways: ways(["MinorityInterest"], "NoncontrollingInterests", "MinorityInterest", "Equity-EquityAttributableToOwnersOfParent") },
  netIncome: {
    kind: "flow",
    isStrict: true,
    ways: [
      { value: "NetIncome", official: ["ProfitLossAttributableToOwnersOfParent"] },
      { value: "NetIncome", official: ["NetIncomeLoss"] },
      { value: "NetIncome", official: ["ProfitLoss-ProfitLossAttributableToNoncontrollingInterests"] },
      { value: "NetIncome", against: "NetIncomeCommonStockholders", official: ["ProfitLossAttributableToOrdinaryEquityHoldersOfParentEntity"] },
      { value: "NetIncome", against: "NetIncomeIncludingNoncontrollingInterests", official: ["ProfitLoss"] },
    ],
  },
  commonIncome: {
    kind: "flow",
    ways: ways(["NetIncomeCommonStockholders"], "ProfitLossAttributableToOrdinaryEquityHoldersOfParentEntity", "NetIncomeLossAvailableToCommonStockholdersBasic"),
  },
  revenue: {
    kind: "flow",
    // Primero las netas, que son las que suman con el costo: OperatingRevenue a veces va antes de impuestos.
    ways: ways(["CostOfRevenue+GrossProfit", "OperatingRevenue"], "Revenue", "Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "RevenueFromContractsWithCustomers", "RevenueFromSaleOfGoods"),
  },
  operatingIncome: { kind: "flow", ways: ways(["TotalOperatingIncomeAsReported", "OperatingIncome"], "ProfitLossFromOperatingActivities", "OperatingIncomeLoss") },
  depreciation: {
    kind: "flow",
    ways: ways(
      ["ReconciledDepreciation"],
      "DepreciationAndAmortisationExpense",
      "AdjustmentsForDepreciationAndAmortisationExpense",
      "DepreciationDepletionAndAmortization",
      "DepreciationAndAmortization",
      "DepreciationAmortizationAndAccretionNet",
      "AdjustmentsForDepreciationExpense",
      "DepreciationAmortisationAndImpairmentLossReversalOfImpairmentLossRecognisedInProfitOrLoss",
      "AdjustmentsForDepreciationAndAmortisationExpenseAndImpairmentLossReversalOfImpairmentLossRecognisedInProfitOrLoss"
    ),
  },
  pretaxIncome: {
    kind: "flow",
    ways: ways(
      ["PretaxIncome"],
      "ProfitLossBeforeTax",
      "IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest",
      "IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments"
    ),
  },
  incomeTax: { kind: "flow", ways: ways(["TaxProvision"], "IncomeTaxExpenseContinuingOperations", "IncomeTaxExpenseBenefit") },
  costOfRevenue: { kind: "flow", ways: ways(["CostOfRevenue"], "CostOfSales", "CostOfRevenue", "CostOfGoodsAndServicesSold") },
  grossProfit: { kind: "flow", ways: ways(["GrossProfit"], "GrossProfit") },
  operatingCashFlow: { kind: "flow", ways: ways(["OperatingCashFlow"], "CashFlowsFromUsedInOperatingActivities", "NetCashProvidedByUsedInOperatingActivities") },
  investingCashFlow: { kind: "flow", ways: ways(["InvestingCashFlow"], "CashFlowsFromUsedInInvestingActivities", "NetCashProvidedByUsedInInvestingActivities") },
  financingCashFlow: { kind: "flow", ways: ways(["FinancingCashFlow"], "CashFlowsFromUsedInFinancingActivities", "NetCashProvidedByUsedInFinancingActivities") },
  // Si el balance abre los intangibles, tienen que estar: con los bienes de uso solos, falta una parte.
  capex: {
    kind: "flow",
    isStrict: true,
    ways: [
      {
        value: "-CapitalExpenditure",
        official: [
          "PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities+PurchaseOfIntangibleAssetsClassifiedAsInvestingActivities",
          "PaymentsToAcquirePropertyPlantAndEquipment+PaymentsToAcquireIntangibleAssets",
          "PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities+PurchaseOfIntangibleAssetsClassifiedAsInvestingActivities+PurchaseOfBiologicalAssets",
          "PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities+PurchaseOfExplorationAndEvaluationAssets",
        ],
      },
      {
        value: "-CapitalExpenditure",
        official: [
          "PurchaseOfPropertyPlantAndEquipmentIntangibleAssetsOtherThanGoodwillInvestmentPropertyAndOtherNoncurrentAssets",
          "PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities",
          "PaymentsToAcquirePropertyPlantAndEquipment",
          "PaymentsToAcquireProductiveAssets",
          "PurchaseOfOtherLongtermAssetsClassifiedAsInvestingActivities",
        ],
      },
    ],
  },
  interestInFinancing: { kind: "flow", ways: ways(["-InterestPaidCFF"], INTEREST_IN_FINANCING) },
  stockCompensation: { kind: "flow", ways: ways(["StockBasedCompensation"], "AdjustmentsForSharebasedPayments", "ShareBasedCompensation") },
  cash: { kind: "balance", ways: ways(["CashAndCashEquivalents"], "CashAndCashEquivalents", "CashAndCashEquivalentsAtCarryingValue") },
  shortInvestments: {
    kind: "balance",
    ways: ways(
      ["OtherShortTermInvestments"],
      "CurrentInvestments",
      "OtherCurrentFinancialAssets",
      "ShorttermDepositsNotClassifiedAsCashEquivalents",
      "CurrentFinancialAssets",
      "CurrentFinancialAssetsAtFairValueThroughProfitOrLoss",
      "CurrentFinancialAssetsAtAmortisedCost",
      "ShortTermInvestments",
      "MarketableSecuritiesCurrent",
      "AvailableForSaleSecuritiesDebtSecuritiesCurrent"
    ),
  },
  // Sin los alquileres, como en las empresas de EE.UU.
  debt: { kind: "balance", ways: ways(["TotalDebt-CapitalLeaseObligations?"], ...DEBT_TAGS) },
  currentAssets: { kind: "balance", ways: ways(["CurrentAssets"], "CurrentAssets", "AssetsCurrent") },
  currentLiabilities: { kind: "balance", ways: ways(["CurrentLiabilities"], "CurrentLiabilities", "LiabilitiesCurrent") },
  debtLong: { kind: "balance", ways: ways(["LongTermDebt"], "NoncurrentPortionOfNoncurrentBorrowings", "LongtermBorrowings", "LongTermDebtNoncurrent") },
} satisfies Record<string, LineSpec>;
export type ForeignLine = keyof typeof FOREIGN_LINES;
const LINES = Object.keys(FOREIGN_LINES) as ForeignLine[];

/** Sin estos tres, la empresa no entra. */
export const REQUIRED_LINES: readonly ForeignLine[] = ["assets", "equity", "netIncome"];

/** Hasta acá, el número de Yahoo y el del balance son el mismo. */
const SAME = 0.01;
/** Las acciones cambian entre el cierre y la tapa, que a veces suma las que la empresa tiene en su poder. */
const SAME_SHARES = 0.1;

const termsOf = (expression: string) =>
  [...expression.matchAll(/([+-]?)(\w+)(\??)/g)].map(([, sign, name, optional]) => ({ sign: sign === "-" ? -1 : 1, name, isOptional: optional === "?" }));

/** Una cuenta con los datos de un cierre. null si falta algo que tiene que estar. */
function evaluate(expression: string, read: (name: string) => number | null | undefined): number | null {
  let [sum, hasAny] = [0, false];
  for (const { sign, name, isOptional } of termsOf(expression)) {
    const value = read(name);
    if (value == null) {
      if (isOptional) continue;
      return null;
    }
    sum += sign * value;
    hasAny = true;
  }
  return hasAny ? sum : null;
}

/** Todos los valores que puede dar una cuenta oficial: una etiqueta trae más de uno si la empresa corrigió el balance. */
function officialValues(expression: string, read: ReadOfficial, closeISO: string): number[] {
  return termsOf(expression).reduce<number[]>((sums, { sign, name }) => sums.flatMap((sum) => read(name, closeISO).map((v) => sum + sign * v)), [0]);
}

const matches = (value: number, official: number, tolerance = SAME) => Math.abs(value - official) <= Math.abs(official) * tolerance;

/** Un renglón controlado: con qué cuenta se lee y contra qué cierre dio bien. */
export interface CheckedLine {
  value: string;
  closeISO: string;
}

/**
 * Controla un renglón contra el último balance anual que lo traiga. null: no coincide o no hay con qué controlarlo.
 */
function checkLine({ ways: options, isStrict }: LineSpec, yahoo: YahooAccounts, read: ReadOfficial, closes: readonly string[]): CheckedLine | null {
  for (const closeISO of closes) {
    const at = (name: string) => yahoo.annual[name]?.[closeISO];
    let hasOfficial = false;
    for (const { value, against, official } of options) {
      const known = official.flatMap((expression) => officialValues(expression, read, closeISO));
      if (known.length === 0) continue;
      hasOfficial = true;
      const own = evaluate(against ?? value, at);
      if (own !== null && evaluate(value, at) !== null && known.some((v) => matches(own, v))) return { value, closeISO };
      if (isStrict) return null;
    }
    if (hasOfficial) return null;
  }
  return null;
}

/** Ni Yahoo ni el balance traen intereses entre los flujos de financiación: el flujo operativo ya los resta. */
export function hasNoFinancingInterest({ annual, quarterly, trailing }: YahooAccounts, read: ReadOfficial): boolean {
  const inYahoo = [annual, quarterly, trailing].some(({ InterestPaidCFF = {} }) => Object.values(InterestPaidCFF).some((v) => v !== 0));
  return !inYahoo && !Object.keys(annual.TotalAssets ?? {}).some((closeISO) => read(INTEREST_IN_FINANCING, closeISO).some((v) => v !== 0));
}

/** Los renglones que coinciden con el balance anual. Mira los dos últimos ejercicios. */
export function checkLines(yahoo: YahooAccounts, read: ReadOfficial): Partial<Record<ForeignLine, CheckedLine>> {
  const closes = Object.keys(yahoo.annual.TotalAssets ?? {})
    .sort()
    .reverse()
    .slice(0, 2);
  const lines: Partial<Record<ForeignLine, CheckedLine>> = Object.fromEntries(LINES.flatMap((key) => {
    const checked = checkLine(FOREIGN_LINES[key], yahoo, read, closes);
    return checked ? [[key, checked]] : [];
  }));
  // Si las dos cuentas de las ventas dan lo mismo, va la directa: con la otra se controla después cada trimestre.
  const { revenue } = lines;
  const direct = revenue && yahoo.annual.OperatingRevenue?.[revenue.closeISO];
  const known = revenue && evaluate(revenue.value, (name) => yahoo.annual[name]?.[revenue.closeISO]);
  if (revenue && direct != null && known != null && matches(direct, known)) revenue.value = "OperatingRevenue";
  // Hay quien suma otros ingresos al resultado bruto: ese no sale de estas ventas.
  const own = (line: CheckedLine | undefined) => (revenue && line ? evaluate(line.value, (name) => yahoo.annual[name]?.[revenue.closeISO]) : null);
  const [sales, cost, gross] = [own(revenue), own(lines.costOfRevenue), own(lines.grossProfit)];
  if (sales !== null && cost !== null && gross !== null && !matches(Math.abs(cost) + gross, sales)) delete lines.grossProfit;
  return lines;
}

/** Acciones que declara el balance: las de la tapa, las del cierre o el promedio del año. */
const SHARE_TAGS = ["EntityCommonStockSharesOutstanding", "NumberOfSharesOutstanding", "NumberOfSharesIssued", "CommonStockSharesOutstanding", "WeightedAverageShares", "WeightedAverageNumberOfSharesOutstandingBasic"];

export interface SharesCheck {
  /** Hay un balance que confirma la cantidad. */
  isChecked: boolean;
  /** Ejercicios en los que Yahoo trae otra cantidad que el balance. */
  wrongCloses: string[];
}

/** Controla las acciones de los dos últimos ejercicios. `perCoverUnit`: acciones por unidad de la tapa. */
export function checkShares(yahoo: YahooAccounts, read: ReadOfficial, perCoverUnit = 1): SharesCheck {
  const shares = yahoo.annual.OrdinarySharesNumber ?? {};
  const closes = Object.keys(shares).sort().slice(-2);
  const state = closes.map((closeISO) => {
    const known = SHARE_TAGS.flatMap((tag) => read(tag, closeISO)).flatMap((v) => [v, v * perCoverUnit]);
    return { closeISO, isRight: known.length === 0 ? null : known.some((v) => matches(shares[closeISO], v, SAME_SHARES)) };
  });
  return { isChecked: state.some((s) => s.isRight === true), wrongCloses: state.filter((s) => s.isRight === false).map((s) => s.closeISO) };
}

// ---------------------------------------------------------------------------
// Doce meses y dólares
// ---------------------------------------------------------------------------

const DAY_MS = 86_400_000;
const toDay = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / DAY_MS;
const shift = (iso: string, days: number) => new Date((toDay(iso) + days) * DAY_MS).toISOString().slice(0, 10);

/** Los cuatro trimestres que terminan en ese cierre. null si falta alguno. */
function lastFour(quarterly: Readonly<Record<string, ByClose>>, closeISO: string): string[] | null {
  const closes = Object.keys(quarterly.NetIncome ?? {}).filter((d) => d <= closeISO).sort().slice(-4);
  if (closes.length < 4 || closes[3] !== closeISO) return null;
  const isFullYear = closes.every((d, i) => i === 0 || (toDay(d) - toDay(closes[i - 1]) >= 80 && toDay(d) - toDay(closes[i - 1]) <= 100));
  return isFullYear ? closes : null;
}

/** 12 meses de un renglón: el ejercicio, los cuatro trimestres sumados o, si informa por semestre, los que ya suma Yahoo. */
function twelveMonths(yahoo: YahooAccounts, expression: string, closeISO: string): number | null {
  const annual = evaluate(expression, (name) => yahoo.annual[name]?.[closeISO]);
  if (annual !== null) return annual;
  const quarters = lastFour(yahoo.quarterly, closeISO);
  if (quarters) {
    const each = quarters.map((d) => evaluate(expression, (name) => yahoo.quarterly[name]?.[d]));
    return each.some((v) => v === null) ? null : each.reduce<number>((sum, v) => sum + v!, 0);
  }
  return evaluate(expression, (name) => yahoo.trailing[name]?.[closeISO]);
}

/** Unidades de la moneda de la empresa por dólar, rueda por rueda. */
export type Rates = ReadonlyArray<readonly [dateISO: string, perUsd: number]>;

export function closingRate(rates: Rates, dateISO: string): number | null {
  const last = rates.findLast(([d]) => d <= dateISO);
  return last && toDay(dateISO) - toDay(last[0]) <= 7 ? last[1] : null;
}

/** El promedio de las ruedas de un período. null si faltan ruedas para que lo represente. */
export function averageRate(rates: Rates, untilISO: string, days: number): number | null {
  const inside = rates.filter(([d]) => d > shift(untilISO, -days) && d <= untilISO);
  return inside.length < days / 2 ? null : inside.reduce((sum, [, v]) => sum + v, 0) / inside.length;
}

const YEAR_DAYS = 365;
const QUARTER_DAYS = 91;

export interface ForeignTerms {
  /** Acciones de la empresa que representa un papel de Nueva York. */
  sharesPerPaper: number;
  /** Bonos perpetuos que el balance cuenta como patrimonio, por cierre anual, en la moneda de la empresa. */
  hybrids?: ByClose;
  /** Ejercicios con una cantidad de acciones que no es la del balance: quedan sin el dato. */
  wrongShares?: readonly string[];
  /** El flujo operativo ya resta todos los intereses pagados. */
  noFinancingInterest?: boolean;
}

const toMillions = (value: number | null) => (value === null ? null : Math.round(value / 1e5) / 10);
const abs = (value: number | null) => (value === null ? null : Math.abs(value));

/**
 * Los cierres de una empresa, en millones de dólares, del más viejo al más nuevo: los ejercicios y los trimestres que
 * trae Yahoo. Termina en el último con 12 meses de resultado.
 */
export function buildForeignPoints(
  yahoo: YahooAccounts,
  checked: Partial<Record<ForeignLine, CheckedLine>>,
  /** null: la empresa lleva sus cuentas en dólares. */
  rates: Rates | null,
  { sharesPerPaper, hybrids, wrongShares = [], noFinancingInterest = false }: ForeignTerms,
  sourceOf: (closeISO: string, isAnnual: boolean) => Pick<UsFundamentalPoint, "form" | "filedISO" | "url">
): UsFundamentalPoint[] {
  const annualCloses = new Set(Object.keys(yahoo.annual.TotalAssets ?? {}));
  const closes = [...new Set([...annualCloses, ...Object.keys(yahoo.quarterly.TotalAssets ?? {})])].sort();
  const hasPartners = Object.values(yahoo.annual.MinorityInterest ?? {}).some((v) => v !== 0);
  const points = closes.flatMap((closeISO): UsFundamentalPoint[] => {
    const isAnnual = annualCloses.has(closeISO);
    const [atClose, overYear, overQuarter] = rates === null ? [1, 1, 1] : [closingRate(rates, closeISO), averageRate(rates, closeISO, YEAR_DAYS), averageRate(rates, closeISO, QUARTER_DAYS)];
    if (atClose === null || overYear === null || overQuarter === null) return [];
    const balance = (key: ForeignLine) => {
      const line = checked[key];
      const value = line ? evaluate(line.value, (name) => yahoo.quarterly[name]?.[closeISO] ?? yahoo.annual[name]?.[closeISO]) : null;
      return value === null ? null : toMillions(value / atClose);
    };
    const year = (key: ForeignLine) => {
      const line = checked[key];
      const value = line ? twelveMonths(yahoo, line.value, closeISO) : null;
      return value === null ? null : toMillions(value / overYear);
    };
    const quarter = (key: ForeignLine) => {
      const line = checked[key];
      const value = line ? evaluate(line.value, (name) => yahoo.quarterly[name]?.[closeISO]) : null;
      return value === null ? null : toMillions(value / overQuarter);
    };
    const flows = (read: (key: ForeignLine) => number | null) => {
      const netIncome = read("netIncome");
      const common = read("commonIncome");
      const [revenue, costOfRevenue, grossProfit] = consistentSales(read("revenue"), read("costOfRevenue"), read("grossProfit"));
      return {
        revenue,
        operatingIncome: read("operatingIncome"),
        depreciation: abs(read("depreciation")),
        pretaxIncome: read("pretaxIncome"),
        interestExpense: null,
        netIncome,
        // Solo si el balance publica lo que les queda a las comunes: si no, lo dice la nota de la empresa.
        preferredDividends: netIncome === null ? null : common === null ? 0 : Math.max(0, Math.round((netIncome - common) * 10) / 10),
        operatingCashFlow: read("operatingCashFlow"),
        costOfRevenue,
        grossProfit,
        incomeTax: read("incomeTax"),
        interestCost: null,
        investingCashFlow: read("investingCashFlow"),
        financingCashFlow: read("financingCashFlow"),
        dividendsPaid: null,
        shareRepurchases: null,
        capex: read("capex"),
        interestInFinancing: noFinancingInterest ? 0 : read("interestInFinancing"),
        stockCompensation: read("stockCompensation"),
      };
    };
    const count = sharesAt(yahoo, closeISO, wrongShares);
    const hybridClose = hybrids && Object.keys(hybrids).filter((d) => d <= closeISO).sort().at(-1);
    return [
      {
        closeISO,
        ...sourceOf(closeISO, isAnnual),
        ...flows(year),
        assets: balance("assets"),
        equity: balance("equity"),
        preferredEquity: !hybrids ? 0 : hybridClose ? toMillions(hybrids[hybridClose] / atClose) : null,
        minorityInterest: hasPartners ? balance("minorityInterest") : 0,
        debt: balance("debt"),
        cash: balance("cash"),
        shortInvestments: checked.shortInvestments ? (balance("shortInvestments") ?? 0) : isSmall(yahoo) ? 0 : null,
        longInvestments: null,
        currentAssets: balance("currentAssets"),
        currentLiabilities: balance("currentLiabilities"),
        debtLong: balance("debtLong"),
        quarter: flows(quarter),
        shares: count && Math.round(count.shares / sharesPerPaper / 1e3) / 1e3,
        sharesAsOfISO: count && count.asOfISO,
        sharesBasis: count && "balance",
      },
    ];
  });
  return points.slice(0, points.findLastIndex((p) => p.netIncome !== null) + 1);
}

/** Si ventas menos costo no da el resultado bruto, uno de los tres está mal y no se sabe cuál: no va ninguno. */
function consistentSales(revenue: number | null, cost: number | null, gross: number | null): Array<number | null> {
  const isWrong = revenue !== null && cost !== null && gross !== null && !matches(cost + gross, revenue);
  return isWrong ? [null, null, null] : [revenue, cost, gross];
}

/** Un balance semestral puede venir sin las acciones: van las últimas que se publicaron. */
const SHARES_AGE_DAYS = 200;
function sharesAt({ annual, quarterly }: YahooAccounts, closeISO: string, wrongShares: readonly string[]): { shares: number; asOfISO: string } | null {
  if (wrongShares.includes(closeISO)) return null;
  const all = { ...annual.OrdinarySharesNumber, ...quarterly.OrdinarySharesNumber };
  const asOfISO = Object.keys(all).filter((d) => d <= closeISO && !wrongShares.includes(d)).sort().at(-1);
  return asOfISO && toDay(closeISO) - toDay(asOfISO) <= SHARES_AGE_DAYS ? { shares: all[asOfISO], asOfISO } : null;
}

/** Inversiones de corto plazo que no mueven la deuda neta: menos de un centésimo del activo en cada cierre. */
function isSmall({ annual, quarterly }: YahooAccounts): boolean {
  return [annual, quarterly].every(({ OtherShortTermInvestments: short = {}, TotalAssets: assets = {} }) =>
    Object.entries(short).every(([d, v]) => assets[d] !== undefined && Math.abs(v) < assets[d] * 0.01)
  );
}

/** Con qué se controló una empresa. */
export interface ForeignCheck {
  /** Moneda en la que lleva sus cuentas. */
  currency: string;
  /** El balance anual más viejo de los que se usaron para controlar. */
  closeISO: string;
  form: string;
  url: string;
  /** Las acciones de Yahoo coinciden con las de un balance. */
  isSharesChecked: boolean;
}

/** `src/data/equity/foreign_financials.json`. Lo escribe `npm run foreign:update`. */
export interface ForeignFinancialsFile extends UsFinancialsFile {
  checks: Record<string, ForeignCheck>;
}
