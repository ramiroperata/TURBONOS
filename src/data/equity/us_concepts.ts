import type { UsConcepts } from "@/engine/equity/usFundamentals";

/**
 * Con qué etiqueta de la SEC informa cada empresa cada renglón. Solo lo usa `npm run us:update`. Cada una se controló
 * contra su balance: una empresa nueva no se suma sin ese control.
 */

const sum = (...lines: string[][]) => ({ sumOf: lines.map((anyOf) => ({ anyOf })) });
/** Lo primero tiene que estar; lo demás falta cuando es cero. */
const sumWith = (main: string[], ...others: string[][]) => ({ sumOf: [{ anyOf: main }, ...others.map((anyOf) => ({ anyOf, optional: true as const }))] });
const only = (...anyOf: string[]) => ({ anyOf });

const DEPRECIATION_AND_INTANGIBLES = sum(["Depreciation"], ["AmortizationOfIntangibleAssets"]);
/** Dividendos de las preferidas: lo que separa el resultado del que les queda a las acciones comunes. */
const NOT_FOR_COMMON = { sumOf: [{ anyOf: ["NetIncomeLoss"] }, { anyOf: ["NetIncomeLossAvailableToCommonStockholdersBasic"], minus: true as const }] };
/** Para las que no publican resultado operativo: el EBITDA sale de sumarle los intereses al resultado antes de impuestos. */
const INTEREST: UsConcepts = { interestExpense: only("InterestExpense", "InterestExpenseNonoperating", "InterestExpenseDebt") };
/** Para las que no publican el resultado antes de impuestos con su etiqueta. */
const PRETAX_FROM_TAX = sum(["ProfitLoss", "NetIncomeLoss"], ["IncomeTaxExpenseBenefit"]);
/** La parte de otros socios, cuando el balance no la abre en algún trimestre porque es casi cero. */
const PARTNERS_LEFT = { sumOf: [{ anyOf: ["StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"] }, { anyOf: ["StockholdersEquity"], minus: true as const }] };
/** Ventas menos todos los costos y gastos: para las que no publican el resultado operativo o publican otro. */
const salesLess = (...costs: string[]) => ({
  sumOf: [{ anyOf: ["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "RevenueFromContractWithCustomerIncludingAssessedTax"] }, ...costs.map((cost) => ({ anyOf: [cost], minus: true as const }))],
});
/** Preferidas que el balance pone afuera del patrimonio: se suman a los dos lados, y a la acción le queda lo mismo. */
const outsidePreferred = (since: string, until?: string): UsConcepts => {
  const preferred = { anyOf: ["TemporaryEquityCarryingAmountAttributableToParent"], since, until };
  return { equity: { sumOf: [{ anyOf: ["StockholdersEquity"] }, { ...preferred, optional: true }] }, preferredEquity: { sumOf: [{ ...preferred, optional: true }] } };
};
const EQUITY_LESS_PARTNERS = {
  sumOf: [{ anyOf: ["StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"] }, { anyOf: ["MinorityInterest"], minus: true as const, optional: true as const }],
};

/** Lo que le toca a los socios de las controladas, esté adentro o afuera del patrimonio. */
const PARTNERS_AND_REDEEMABLE = {
  sumOf: [
    { anyOf: ["StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"] },
    { anyOf: ["StockholdersEquity"], minus: true as const },
    { anyOf: ["RedeemableNoncontrollingInterestEquityCarryingAmount"], optional: true as const },
  ],
};
/** Intereses pagados menos cobrados: la etiqueta trae el neto, con signo menos. */
const netInterest = (concept: string) => ({ sumOf: [{ anyOf: [concept], minus: true as const }] });

/**
 * Regla general. Preferidas y socios de las controladas valen cero salvo que la regla de la empresa diga dónde están:
 * el control es que el patrimonio de los accionistas sea el que publica.
 */
export const US_DEFAULT_CONCEPTS: UsConcepts = {
  revenue: only("Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax"),
  operatingIncome: only("OperatingIncomeLoss"),
  depreciation: only("DepreciationDepletionAndAmortization", "DepreciationAmortizationAndAccretionNet", "DepreciationAndAmortization"),
  pretaxIncome: only(
    "IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest",
    "IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments"
  ),
  netIncome: only("NetIncomeLoss"),
  preferredDividends: "no-tiene",
  operatingCashFlow: only("NetCashProvidedByUsedInOperatingActivities"),
  assets: only("Assets"),
  equity: only("StockholdersEquity"),
  preferredEquity: "no-tiene",
  minorityInterest: "no-tiene",
  debt: sumWith(["LongTermDebtNoncurrent"], ["LongTermDebtCurrent"], ["CommercialPaper"]),
  cash: only("CashAndCashEquivalentsAtCarryingValue"),
  shortInvestments: "no-tiene",
  longInvestments: "no-tiene",
  // Lo de abajo solo va a los estados: no entra en ningún múltiplo.
  costOfRevenue: only("CostOfRevenue", "CostOfGoodsAndServicesSold"),
  grossProfit: only("GrossProfit"),
  incomeTax: only("IncomeTaxExpenseBenefit"),
  interestCost: only("InterestExpense", "InterestExpenseNonoperating", "InterestExpenseDebt"),
  investingCashFlow: only("NetCashProvidedByUsedInInvestingActivities"),
  financingCashFlow: only("NetCashProvidedByUsedInFinancingActivities"),
  dividendsPaid: only("PaymentsOfDividendsCommonStock", "PaymentsOfOrdinaryDividends", "PaymentsOfDividends"),
  shareRepurchases: only("PaymentsForRepurchaseOfCommonStock"),
  capex: only("PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets"),
  stockCompensation: only("ShareBasedCompensation", "AllocatedShareBasedCompensationExpense"),
  currentAssets: only("AssetsCurrent"),
  currentLiabilities: only("LiabilitiesCurrent"),
  debtLong: only("LongTermDebtNoncurrent", "LongTermDebtAndCapitalLeaseObligations", "LongTermLoansPayable", "LongTermNotesAndLoans", "LongTermNotesPayable"),
};

/** Por símbolo en EE.UU. Lo que falta va por la regla general. */
export const US_CONCEPTS: Readonly<Record<string, UsConcepts>> = {
  AAL: {
    depreciation: only("DepreciationAndAmortization"),
    debt: sumWith(["LongTermDebt"], ["LongTermDebtCurrent"], ["ShortTermBankLoansAndNotesPayable"]),
    debtLong: only("LongTermDebt"),
    cash: only("Cash"),
    shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent"),
  },
  AAP: { interestCost: netInterest("InterestIncomeExpenseNonoperatingNet") },
  AAPL: { shortInvestments: only("MarketableSecuritiesCurrent"), longInvestments: only("MarketableSecuritiesNoncurrent") },
  ABBV: {
    depreciation: DEPRECIATION_AND_INTANGIBLES,
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligations"], ["ShortTermBorrowings"], ["LongTermDebtAndCapitalLeaseObligationsCurrent"]),
    shortInvestments: { anyOf: ["ShortTermInvestments"], until: "2026-01-01" },
  },
  ABNB: { depreciation: undefined, shortInvestments: only("ShortTermInvestments") },
  ABT: { depreciation: DEPRECIATION_AND_INTANGIBLES, minorityInterest: only("MinorityInterest"), shortInvestments: only("ShortTermInvestments") },
  ACN: {
    depreciation: DEPRECIATION_AND_INTANGIBLES,
    minorityInterest: sumWith(["MinorityInterest"], ["RedeemableNoncontrollingInterestEquityCarryingAmount"]),
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligations"], ["DebtCurrent"]),
    shortInvestments: only("ShortTermInvestments"),
  },
  ADBE: { debt: sumWith(["LongTermDebt"], ["DebtCurrent", "LongTermDebtCurrent"]), debtLong: only("LongTermDebt"), shortInvestments: only("ShortTermInvestments") },
  ADI: { depreciation: DEPRECIATION_AND_INTANGIBLES, shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent") },
  ADP: {
    interestExpense: only("InterestExpense", "InterestExpenseOperating"),
    shortInvestments: only("MarketableSecuritiesCurrent"),
    interestCost: only("InterestExpense", "InterestExpenseOperating"),
  },
  AI: { debt: "no-tiene", debtLong: "no-tiene", shortInvestments: only("MarketableSecuritiesCurrent") },
  AIG: {
    netIncome: only("NetIncomeLossAvailableToCommonStockholdersBasic"),
    preferredEquity: { anyOf: ["PreferredStockIncludingAdditionalPaidInCapital"], until: "2024-03-31" },
    minorityInterest: only("MinorityInterest"),
    debt: only("LongTermDebt"),
    cash: only("Cash"),
    interestCost: undefined,
  },
  ALAB: { debt: "no-tiene", debtLong: "no-tiene", shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent") },
  // La deuda corta del balance ya incluye la porción corriente de la larga.
  AMAT: { debt: sumWith(["LongTermDebtNoncurrent"], ["ShortTermBorrowings", "LongTermDebtCurrent"]), shortInvestments: only("ShortTermInvestments"), longInvestments: only("LongTermInvestments") },
  AMD: {
    depreciation: sumWith(["AmortizationOfIntangibleAssets"], ["OtherDepreciationAndAmortization", "Depreciation"]),
    debt: sumWith(["LongTermDebtNoncurrent"], ["LongTermDebtCurrent"], ["ShortTermBorrowings"]),
    shortInvestments: only("ShortTermInvestments"),
  },
  AMGN: { debt: only("LongTermDebt"), shortInvestments: { anyOf: ["AvailableForSaleSecuritiesDebtSecuritiesCurrent"], until: "2023-06-01" } },
  AMZN: { debt: sumWith(["LongTermDebtNoncurrent"], ["LongTermDebtCurrent"], ["ShortTermBorrowings"]), shortInvestments: only("MarketableSecuritiesCurrent") },
  ANET: { debt: "no-tiene", debtLong: "no-tiene", shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent", "MarketableSecuritiesCurrent") },
  ANF: {
    debt: { anyOf: ["LongTermDebtNoncurrent"], until: "2024-08-01" },
    debtLong: { anyOf: ["LongTermDebtNoncurrent"], until: "2024-08-01" },
    minorityInterest: only("MinorityInterest"),
    shortInvestments: { anyOf: ["MarketableSecuritiesCurrent"], since: "2024-11-01" },
  },
  ASTS: {
    revenue: only("RevenueFromContractWithCustomerIncludingAssessedTax", "Revenues"),
    operatingIncome: salesLess("OperatingExpenses"),
    equity: EQUITY_LESS_PARTNERS,
    minorityInterest: only("MinorityInterest"),
  },
  AVGO: {
    depreciation: DEPRECIATION_AND_INTANGIBLES,
    netIncome: only("NetIncomeLoss", "ProfitLoss"),
    equity: only("StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"),
    debt: sumWith(["LongTermDebtNoncurrent"], ["LongTermDebtCurrent", "DebtCurrent"]),
  },
  AVY: {
    interestExpense: only("InterestExpenseNonoperating", "InterestExpense"),
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligations"], ["DebtCurrent"]),
    interestCost: only("InterestExpenseNonoperating", "InterestExpense"),
  },
  AXP: { revenue: only("RevenuesNetOfInterestExpense"), preferredEquity: undefined, preferredDividends: only("DividendsPreferredStock"), interestCost: undefined },
  BA: {
    // Las preferidas convertibles de octubre de 2024 están adentro del capital adicional: se leen a mano (us_readings.json).
    preferredEquity: { anyOf: [], since: "2024-10-01" },
    preferredDividends: { anyOf: ["PreferredStockDividendsIncomeStatementImpact"], since: "2024-10-01" },
    minorityInterest: PARTNERS_LEFT,
    debt: sum(["LongTermDebtAndCapitalLeaseObligations", "LongTermDebtNoncurrent"], ["DebtCurrent"]),
    debtLong: only("LongTermDebtAndCapitalLeaseObligations", "LongTermDebtNoncurrent"),
    shortInvestments: only("ShortTermInvestments"),
    interestCost: only("InterestAndDebtExpense"),
  },
  BAC: { preferredEquity: only("PreferredStockIncludingAdditionalPaidInCapital"), preferredDividends: NOT_FOR_COMMON, interestCost: undefined },
  BB: { debt: only("LongTermDebt"), debtLong: only("LongTermDebt"), shortInvestments: only("ShortTermInvestments") },
  BG: {
    interestExpense: only("InterestExpense"),
    minorityInterest: sumWith(["MinorityInterest"], ["RedeemableNoncontrollingInterestEquityCarryingAmount"]),
    debt: only("DebtLongtermAndShorttermCombinedAmount"),
    shortInvestments: only("MarketableSecuritiesCurrent"),
    interestCost: only("InterestExpense"),
  },
  BIIB: {
    interestExpense: only("InterestExpense"),
    equity: only("StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"),
    minorityInterest: { anyOf: ["MinorityInterest"], until: "2023-12-31" },
    debt: only("NotesPayable"),
    debtLong: { sumOf: [{ anyOf: ["NotesPayable", "LongTermNotesPayable"] }, { anyOf: ["SecuredDebtCurrent"], minus: true, optional: true }] },
    cash: only("CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"),
    shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent"),
    interestCost: only("InterestExpense"),
  },
  BKNG: { netIncome: only("NetIncomeLossAvailableToCommonStockholdersBasic"), shortInvestments: { anyOf: ["ShortTermInvestments"], until: "2024-09-01" } },
  BKR: {
    interestExpense: netInterest("InterestIncomeExpenseNet"),
    minorityInterest: only("MinorityInterest"),
    debt: only("DebtLongtermAndShorttermCombinedAmount"),
    cash: only("CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"),
    interestCost: netInterest("InterestIncomeExpenseNet"),
  },
  BMNR: {
    ...outsidePreferred("2026-08-01"),
    depreciation: only("Depreciation", "DepreciationDepletionAndAmortization"),
    netIncome: only("NetIncomeLossAvailableToCommonStockholdersBasic", "NetIncomeLoss"),
    minorityInterest: { anyOf: ["MinorityInterest"], since: "2026-05-01" },
    debt: "no-tiene",
    debtLong: "no-tiene",
  },
  BMY: {
    interestExpense: only("InterestExpenseNonoperating", "InterestExpense"),
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebtNoncurrent"], ["DebtCurrent"]),
    shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent"),
    interestCost: only("InterestExpenseNonoperating", "InterestExpense"),
  },
  BNY: {
    revenue: sum(["InterestIncomeExpenseNet"], ["NoninterestIncome"]),
    pretaxIncome: PRETAX_FROM_TAX,
    preferredDividends: only("PreferredStockDividendsIncomeStatementImpact"),
    preferredEquity: only("PreferredStockValue"),
    minorityInterest: sumWith(["MinorityInterest"], ["TemporaryEquityCarryingAmountIncludingPortionAttributableToNoncontrollingInterests"]),
    interestCost: undefined,
  },
  "BRK.B": { minorityInterest: only("MinorityInterest"), interestCost: undefined },
  BX: { depreciation: only("AmortizationOfIntangibleAssets"), minorityInterest: PARTNERS_AND_REDEEMABLE, debt: undefined, debtLong: undefined },
  CAH: { minorityInterest: only("MinorityInterest"), debt: sumWith(["LongTermDebtAndCapitalLeaseObligations"], ["LongTermDebtAndCapitalLeaseObligationsCurrent"]) },
  CAR: {
    depreciation: undefined,
    interestExpense: only("InterestExpenseDebt", "InterestExpense"),
    minorityInterest: sumWith(["MinorityInterest"], ["RedeemableNoncontrollingInterestEquityCarryingAmount"]),
    debt: sumWith(["DebtAndCapitalLeaseObligations"], ["LineOfCredit"]),
    interestCost: only("InterestExpenseDebt", "InterestExpense"),
  },
  CAT: {
    netIncome: only("NetIncomeLossAvailableToCommonStockholdersBasic", "NetIncomeLoss"),
    equity: EQUITY_LESS_PARTNERS,
    minorityInterest: only("MinorityInterest"),
    // El 10-Q abre la deuda entre máquinas y financiera; el total está solo en el 10-K.
    debt: undefined,
    debtLong: undefined,
  },
  CCL: {
    minorityInterest: { anyOf: ["MinorityInterest"], since: "2025-11-01" },
    debt: only("LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities"),
    shortInvestments: { anyOf: ["ShortTermInvestments"], until: "2022-08-01" },
  },
  CDE: { debt: undefined, debtLong: undefined },
  CEG: {
    // El total del flujo de caja suma el combustible nuclear, que es un costo de generar.
    depreciation: only("CostOfGoodsAndServicesSoldDepreciationAndAmortization"),
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebtNoncurrent"], ["LongTermDebtCurrent"], ["ShortTermBorrowings"]),
  },
  CL: { minorityInterest: only("MinorityInterest"), debt: sumWith(["LongTermDebtNoncurrent"], ["ShortTermBankLoansAndNotesPayable"]) },
  CLS: { debt: only("LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities") },
  COIN: { debt: sumWith(["LongTermDebtNoncurrent"], ["LongTermDebtCurrent"], ["ShortTermBorrowings"]), shortInvestments: { anyOf: ["MarketableSecuritiesCurrent"], since: "2025-07-01" } },
  COP: {
    interestExpense: only("InterestAndDebtExpense", "InterestExpenseDebt"),
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligations"], ["DebtCurrent"]),
    shortInvestments: only("ShortTermInvestments"),
    costOfRevenue: undefined,
    interestCost: only("InterestAndDebtExpense", "InterestExpenseDebt"),
  },
  COST: { pretaxIncome: PRETAX_FROM_TAX, shortInvestments: only("ShortTermInvestments") },
  CRM: {
    // La otra etiqueta trae solo la de equipos, redondeada.
    depreciation: only("DepreciationAndAmortization"),
    debt: only("LongTermDebt"),
    shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent", "MarketableSecuritiesCurrent"),
  },
  CRWD: {
    revenue: only("RevenueFromContractWithCustomerIncludingAssessedTax"),
    minorityInterest: only("MinorityInterest"),
  },
  CRWV: {
    // Desde junio de 2026 el balance usa etiquetas propias para la deuda: queda la de la nota, a valor nominal.
    debt: only("DebtInstrumentCarryingAmount"),
    costOfRevenue: undefined,
    preferredDividends: only("PreferredStockDividendsIncomeStatementImpact"),
    shortInvestments: only("MarketableSecuritiesCurrent"),
    interestCost: { sumOf: [{ anyOf: ["InterestIncomeExpenseNonoperatingNet"], minus: true }] },
  },
  CSCO: { depreciation: undefined, debt: sum(["LongTermDebtNoncurrent"], ["DebtCurrent"]), shortInvestments: only("ShortTermInvestments") },
  CVS: {
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligations"], ["ShortTermBorrowings"], ["LongTermDebtAndCapitalLeaseObligationsCurrent"]),
    shortInvestments: only("ShortTermInvestments"),
    costOfRevenue: undefined,
  },
  CVX: {
    ...INTEREST,
    revenue: only("RevenueFromContractWithCustomerExcludingAssessedTax"),
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities", "LongTermDebtAndCapitalLeaseObligations"], ["ShortTermBorrowings"]),
    cash: only("CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"),
  },
  DAL: {
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligations"], ["LongTermDebtAndCapitalLeaseObligationsCurrent"]),
    shortInvestments: { anyOf: ["ShortTermInvestments"], until: "2024-12-01" },
    interestCost: netInterest("InterestIncomeExpenseNonoperatingNet"),
  },
  DD: {
    depreciation: undefined,
    interestExpense: only("InterestAndDebtExpense"),
    operatingCashFlow: only("NetCashProvidedByUsedInOperatingActivitiesContinuingOperations", "NetCashProvidedByUsedInOperatingActivities"),
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligations"], ["DebtCurrent"]),
    shortInvestments: { anyOf: ["MarketableSecuritiesCurrent"], until: "2023-12-01" },
    interestCost: only("InterestAndDebtExpense"),
    investingCashFlow: only("NetCashProvidedByUsedInInvestingActivitiesContinuingOperations", "NetCashProvidedByUsedInInvestingActivities"),
    financingCashFlow: only("NetCashProvidedByUsedInFinancingActivitiesContinuingOperations", "NetCashProvidedByUsedInFinancingActivities"),
  },
  DE: {
    interestExpense: only("InterestExpense"),
    minorityInterest: sumWith(["MinorityInterest"], ["RedeemableNoncontrollingInterestEquityCarryingAmount"]),
    debt: undefined,
    debtLong: undefined,
    shortInvestments: only("MarketableSecurities"),
    interestCost: only("InterestExpense"),
  },
  DECK: { pretaxIncome: PRETAX_FROM_TAX, debt: "no-tiene", debtLong: "no-tiene" },
  DELL: { minorityInterest: PARTNERS_LEFT, debt: sum(["LongTermDebtNoncurrent"], ["DebtCurrent"]) },
  DHR: {
    depreciation: DEPRECIATION_AND_INTANGIBLES,
    preferredDividends: { anyOf: ["PreferredStockDividendsIncomeStatementImpact"], until: "2024-03-31" },
    preferredEquity: { anyOf: ["PreferredStockValue"], until: "2023-06-30" },
    minorityInterest: only("MinorityInterest"),
    debt: only("LongTermDebt"),
    cash: only("CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"),
  },
  // Lo que publica como resultado operativo es la suma de sus segmentos, sin los gastos centrales. Los intereses van netos de lo que gana.
  DIS: { operatingIncome: { sumOf: [{ anyOf: ["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax"] }, { anyOf: ["CostsAndExpenses"], minus: true }] }, minorityInterest: only("MinorityInterest"), interestCost: undefined },
  DOCU: {
    debt: { sumOf: [{ anyOf: ["ConvertibleDebtNoncurrent"], since: "2018-09-01", until: "2024-01-31", optional: true }, { anyOf: ["ConvertibleDebtCurrent"], since: "2018-09-01", until: "2024-01-31", optional: true }] },
    debtLong: { anyOf: ["ConvertibleDebtNoncurrent"], since: "2018-09-01", until: "2023-01-31" },
    shortInvestments: only("DebtSecuritiesAvailableForSaleExcludingAccruedInterestCurrent"),
  },
  DOW: {
    interestExpense: only("InterestExpenseDebt", "InterestExpense"),
    netIncome: only("NetIncomeLossAvailableToCommonStockholdersBasic", "NetIncomeLoss"),
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligations"], ["LongTermDebtAndCapitalLeaseObligationsCurrent"], ["ShortTermBankLoansAndNotesPayable", "ShortTermBorrowings"]),
    debtLong: only("LongTermDebtAndCapitalLeaseObligations"),
    interestCost: only("InterestExpenseDebt", "InterestExpense"),
  },
  EBAY: {
    depreciation: only("DepreciationAndAmortization", "DepreciationDepletionAndAmortization"),
    debt: only("DebtAndCapitalLeaseObligations"),
    shortInvestments: only("AvailableForSaleSecuritiesDebtMaturitiesWithinOneYearFairValue"),
  },
  ECL: {
    depreciation: DEPRECIATION_AND_INTANGIBLES,
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligations"], ["DebtCurrent"]),
  },
  EFX: { minorityInterest: sumWith(["MinorityInterest"], ["RedeemableNoncontrollingInterestEquityCarryingAmount"]), debt: only("DebtInstrumentCarryingAmount") },
  ETSY: {
    debt: sumWith(["LongTermDebt"], ["ShortTermBorrowings"]),
    debtLong: only("LongTermDebt"),
    shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent"),
  },
  F: {
    depreciation: only("Depreciation"),
    netIncome: only("NetIncomeLossAvailableToCommonStockholdersBasic"),
    minorityInterest: only("MinorityInterest"),
    debt: undefined,
    debtLong: undefined,
    shortInvestments: only("MarketableSecuritiesCurrent"),
    costOfRevenue: undefined,
  },
  FCX: {
    netIncome: only("NetIncomeLoss", "NetIncomeLossAvailableToCommonStockholdersBasic"),
    minorityInterest: only("MinorityInterest"),
    interestCost: netInterest("InterestIncomeExpenseNet"),
  },
  FISV: {
    depreciation: undefined,
    minorityInterest: sumWith(["MinorityInterest"], ["RedeemableNoncontrollingInterestEquityCarryingAmount"]),
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligations"], ["LongTermDebtAndCapitalLeaseObligationsCurrent", "DebtCurrent"]),
  },
  FSLR: { debt: only("DebtLongtermAndShorttermCombinedAmount"), shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent", "MarketableSecuritiesCurrent") },
  GE: {
    depreciation: sum(["DepreciationAmortizationAndAccretionNet"], ["AmortizationOfIntangibleAssets"]),
    preferredDividends: NOT_FOR_COMMON,
    minorityInterest: only("MinorityInterest"),
    debt: only("DebtLongtermAndShorttermCombinedAmount"),
    cash: only("CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"),
  },
  GEV: {
    depreciation: DEPRECIATION_AND_INTANGIBLES,
    minorityInterest: only("MinorityInterest"),
    debt: only("LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities"),
    cash: only("CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"),
  },
  GILD: {
    depreciation: sumWith(["Depreciation"], ["AdjustmentForAmortization"]),
    minorityInterest: only("MinorityInterest"),
    debt: only("LongTermDebt"),
    cash: only("CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"),
    shortInvestments: only("MarketableSecuritiesCurrent"),
  },
  GLW: {
    depreciation: DEPRECIATION_AND_INTANGIBLES,
    preferredDividends: { anyOf: ["PreferredStockDividendsIncomeStatementImpact", "DividendsPreferredStockCash"], until: "2021-06-30" },
    preferredEquity: { anyOf: ["PreferredStockValue"], until: "2021-06-30" },
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligations"], ["DebtCurrent"]),
    cash: only("CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"),
  },
  GM: {
    preferredDividends: only("PreferredStockDividendsAndOtherAdjustments"),
    minorityInterest: sumWith(["MinorityInterest"], ["RedeemableNoncontrollingInterestEquityCarryingAmount"]),
    debt: undefined,
    debtLong: undefined,
    shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent"),
  },
  // El 10-K de 2025 no abre la amortización de intangibles. Las preferidas convertibles son de junio de 2026.
  GOOGL: {
    depreciation: sumWith(["Depreciation"], ["AmortizationOfIntangibleAssets"]),
    preferredDividends: { anyOf: ["PreferredStockDividendsIncomeStatementImpact"], since: "2026-04-01" },
    preferredEquity: { anyOf: ["ConvertiblePreferredStockNonredeemableOrRedeemableIssuerOptionValue"], since: "2026-04-01" },
    shortInvestments: only("MarketableSecuritiesCurrent"),
  },
  GRMN: {
    depreciation: sumWith(["Depreciation"], ["AdjustmentForAmortization", "AmortizationOfIntangibleAssets"]),
    debt: "no-tiene",
    debtLong: "no-tiene",
    shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent"),
  },
  GS: {
    revenue: only("RevenuesNetOfInterestExpense"),
    preferredDividends: NOT_FOR_COMMON,
    preferredEquity: only("PreferredStockValue"),
    interestCost: undefined,
  },
  GT: {
    interestExpense: only("InterestExpenseNonoperating", "InterestExpense"),
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligations"], ["LongTermDebtAndCapitalLeaseObligationsCurrent"], ["ShortTermBorrowings"]),
    interestCost: only("InterestExpenseNonoperating", "InterestExpense"),
  },
  HAL: {
    revenue: only("Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "RevenueFromContractWithCustomerIncludingAssessedTax"),
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebtNoncurrent", "LongTermDebt"], ["LongTermDebtCurrent"]),
    debtLong: only("LongTermDebtNoncurrent", "LongTermDebt"),
    cash: only("CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"),
    interestCost: netInterest("InterestIncomeExpenseNonoperatingNet"),
  },
  HD: {
    depreciation: sumWith(["DepreciationDepletionAndAmortization"], ["AmortizationOfIntangibleAssets"]),
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligations"], ["CommercialPaper"], ["LongTermDebtAndCapitalLeaseObligationsCurrent"]),
  },
  HIMS: {
    debt: { anyOf: ["ConvertibleDebtNoncurrent"], since: "2025-05-01" },
    debtLong: { anyOf: ["ConvertibleDebtNoncurrent"], since: "2025-05-01" },
    shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent"),
  },
  HL: {
    revenue: only("Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "RevenueFromContractWithCustomerIncludingAssessedTax"),
    preferredDividends: only("DividendsPreferredStock"),
    preferredEquity: only("PreferredStockValue"),
    debt: sumWith(["LongTermNotesPayable"], ["DebtCurrent"]),
    shortInvestments: { anyOf: ["ShortTermInvestments"], since: "2025-12-01" },
  },
  HOG: { minorityInterest: only("MinorityInterest"), debt: only("DebtLongtermAndShorttermCombinedAmount"), costOfRevenue: undefined },
  HON: {
    depreciation: undefined,
    minorityInterest: sumWith(["MinorityInterest"], ["RedeemableNoncontrollingInterestEquityCommonCarryingAmount"]),
    debt: sumWith(["LongTermDebt"], ["ShortTermBorrowings"]),
    shortInvestments: only("ShortTermInvestments"),
  },
  HOOD: {
    interestExpense: only("InterestExpenseBorrowings"),
    equity: { sumOf: [{ anyOf: ["StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest", "StockholdersEquity"] }, { anyOf: ["MinorityInterest"], minus: true, optional: true }] },
    minorityInterest: { anyOf: ["MinorityInterest"], since: "2025-12-01" },
    debt: undefined,
    debtLong: undefined,
    interestCost: only("InterestExpenseBorrowings"),
  },
  HPQ: { debt: only("DebtAndCapitalLeaseObligations") },
  HUT: { debt: only("DebtInstrumentCarryingAmount"), minorityInterest: only("MinorityInterest") },
  HWM: {
    preferredDividends: only("PreferredStockDividendsAndOtherAdjustments"),
    preferredEquity: { anyOf: ["PreferredStockValue"], until: "2025-12-31" },
    debt: sumWith(["LongTermDebtNoncurrent"], ["LongTermDebtCurrent"], ["ShortTermBorrowings"]),
  },
  IBKR: {
    revenue: only("RevenuesNetOfInterestExpense"),
    netIncome: only("NetIncomeLossAvailableToCommonStockholdersBasic"),
    minorityInterest: only("MinorityInterest"),
    debt: undefined,
    debtLong: undefined,
  },
  IBM: {
    ...INTEREST,
    depreciation: DEPRECIATION_AND_INTANGIBLES,
    minorityInterest: only("MinorityInterest"),
    debt: sum(["LongTermDebtNoncurrent"], ["ShortTermBorrowings"]),
    shortInvestments: { sumOf: [{ anyOf: ["DebtSecuritiesAvailableForSaleExcludingAccruedInterestCurrent", "ShortTermInvestments"], optional: true }] },
  },
  IFF: {
    netIncome: only("NetIncomeLoss", "NetIncomeLossAvailableToCommonStockholdersBasic", "ProfitLoss"),
    minorityInterest: sumWith(["MinorityInterest"], ["RedeemableNoncontrollingInterestEquityCarryingAmount"]),
    debt: only("DebtInstrumentCarryingAmount"),
  },
  INTC: {
    depreciation: DEPRECIATION_AND_INTANGIBLES,
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebtNoncurrent"], ["DebtCurrent"]),
    shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent", "ShortTermInvestments"),
  },
  IREN: {
    debt: only("LongTermDebt", "ConvertibleNotesPayable", "ConvertibleLongTermNotesPayable"),
    debtLong: only("LongTermDebtNoncurrent", "ConvertibleLongTermNotesPayable"),
    costOfRevenue: undefined,
  },
  ISRG: {
    depreciation: undefined,
    minorityInterest: only("MinorityInterest"),
    debt: "no-tiene",
    debtLong: "no-tiene",
    shortInvestments: only("MarketableSecuritiesCurrent"),
  },
  JCI: {
    interestExpense: only("InterestExpense"),
    operatingCashFlow: only("NetCashProvidedByUsedInOperatingActivitiesContinuingOperations", "NetCashProvidedByUsedInOperatingActivities"),
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligations"], ["ShortTermBorrowings"], ["LongTermDebtAndCapitalLeaseObligationsCurrent"]),
    interestCost: only("InterestExpense"),
    investingCashFlow: only("NetCashProvidedByUsedInInvestingActivitiesContinuingOperations", "NetCashProvidedByUsedInInvestingActivities"),
    financingCashFlow: only("NetCashProvidedByUsedInFinancingActivitiesContinuingOperations", "NetCashProvidedByUsedInFinancingActivities"),
  },
  JNJ: { ...INTEREST, debt: sum(["LongTermDebtNoncurrent"], ["ShortTermBorrowings", "DebtCurrent"]), shortInvestments: only("MarketableSecuritiesCurrent") },
  JPM: {
    revenue: only("RevenuesNetOfInterestExpense", "Revenues"),
    preferredDividends: NOT_FOR_COMMON,
    preferredEquity: only("PreferredStockIncludingAdditionalPaidInCapitalNetOfDiscount", "PreferredStockValue"),
  },
  KEEL: { cash: only("Cash", "CashAndCashEquivalentsAtCarryingValue") },
  KLAC: {
    interestExpense: only("InterestExpenseNonoperating", "InterestExpense"),
    debt: sumWith(["LongTermDebt"], ["LongTermDebtCurrent"]),
    debtLong: only("LongTermDebt"),
    shortInvestments: only("AvailableForSaleSecuritiesDebtSecurities"),
    interestCost: only("InterestExpenseNonoperating", "InterestExpense"),
  },
  KO: {
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligations"], ["LongTermDebtAndCapitalLeaseObligationsCurrent"], ["NotesAndLoansPayable"]),
    shortInvestments: sumWith(["MarketableSecurities"], ["OtherShortTermInvestments", "ShortTermInvestments"]),
  },
  LAC: {
    // Todavía no vende. La etiqueta del resultado es el total, y la de los socios viene restando.
    revenue: "no-tiene",
    operatingIncome: { sumOf: [{ anyOf: ["OperatingExpenses"], minus: true }] },
    netIncome: sum(["NetIncomeLoss"], ["NetIncomeLossAttributableToNoncontrollingInterest"]),
    minorityInterest: only("MinorityInterest"),
    debt: undefined,
    debtLong: undefined,
  },
  LIN: {
    minorityInterest: sumWith(["MinorityInterest"], ["RedeemableNoncontrollingInterestEquityCarryingAmount"]),
    debt: only("DebtLongtermAndShorttermCombinedAmount"),
  },
  LLY: { debt: sum(["LongTermDebtNoncurrent"], ["DebtCurrent"]) },
  LMT: { depreciation: only("DepreciationDepletionAndAmortization", "DepreciationAmortizationAndAccretionNet") },
  LRCX: { debt: sum(["LongTermDebtAndCapitalLeaseObligations"], ["LongTermDebtAndCapitalLeaseObligationsCurrent"]), debtLong: only("LongTermDebtAndCapitalLeaseObligations"), shortInvestments: { anyOf: ["ShortTermInvestments"], until: "2024-06-30" } },
  LVS: {
    depreciation: only("DepreciationAndAmortization"),
    minorityInterest: only("MinorityInterest"),
    debt: only("LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities"),
  },
  MA: { netIncome: only("NetIncomeLoss", "ProfitLoss"), minorityInterest: only("MinorityInterest") },
  // Su costo es solo el de los locales propios, y las ventas incluyen lo que cobra a las franquicias.
  MCD: { costOfRevenue: undefined, pretaxIncome: PRETAX_FROM_TAX, depreciation: only("DepreciationAndAmortization"), debt: sumWith(["LongTermDebtNoncurrent"], ["LongTermDebtCurrent"], ["ShortTermBorrowings"]) },
  MDLZ: {
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligations"], ["ShortTermBorrowings"], ["LongTermDebtAndCapitalLeaseObligationsCurrent"]),
    cash: only("CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"),
  },
  MDT: {
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligations"], ["DebtCurrent"]),
    shortInvestments: only("ShortTermInvestments"),
  },
  MELI: { debt: sum(["LoansPayableCurrent"], ["LongTermLoansPayable"]), shortInvestments: only("ShortTermInvestments") },
  META: { shortInvestments: only("MarketableSecuritiesCurrent") },
  MMM: {
    minorityInterest: sumWith(["MinorityInterest"], ["RedeemableNoncontrollingInterestEquityCarryingAmount"]),
    debt: sumWith(["LongTermDebtNoncurrent"], ["DebtCurrent", "LongTermDebtCurrent"]),
    cash: only("CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"),
    shortInvestments: only("DebtSecuritiesAvailableForSaleExcludingAccruedInterestCurrent"),
  },
  MO: { minorityInterest: only("MinorityInterest"), interestCost: { sumOf: [{ anyOf: ["InterestIncomeExpenseNonoperatingNet"], minus: true }] } },
  MOS: {
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligations"], ["LongTermDebtAndCapitalLeaseObligationsCurrent"], ["OtherShortTermBorrowings"]),
  },
  MP: { ...outsidePreferred("2025-07-01"), shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent", "ShortTermInvestments") },
  MRK: {
    depreciation: sumWith(["Depreciation"], ["AdjustmentForAmortization"]),
    interestExpense: only("InterestExpenseNonoperating", "InterestExpense"),
    minorityInterest: only("MinorityInterest"),
    debt: only("DebtLongtermAndShorttermCombinedAmount"),
    shortInvestments: only("MarketableSecuritiesCurrent"),
    interestCost: only("InterestExpenseNonoperating", "InterestExpense"),
  },
  MRNA: {
    debt: { sumOf: [{ anyOf: ["LongTermDebtNoncurrent", "LongTermLineOfCredit"], since: "2025-11-01" }, { anyOf: ["ConvertibleLongTermNotesPayable"], since: "2025-11-01", optional: true }] },
    debtLong: { sumOf: [{ anyOf: ["LongTermDebtNoncurrent", "LongTermLineOfCredit"], since: "2025-11-01" }, { anyOf: ["ConvertibleLongTermNotesPayable"], since: "2025-11-01", optional: true }] },
    shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent"),
    longInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesNoncurrent"),
  },
  MRSH: {
    depreciation: sumWith(["DepreciationDepletionAndAmortization"], ["AmortizationOfIntangibleAssets"]),
    equity: EQUITY_LESS_PARTNERS,
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebtNoncurrent"], ["DebtCurrent"]),
  },
  MRVL: { pretaxIncome: PRETAX_FROM_TAX, depreciation: sum(["AmortizationOfIntangibleAssets"], ["OtherDepreciationAndAmortization", "Depreciation"]) },
  MS: {
    revenue: only("RevenuesNetOfInterestExpense", "Revenues"),
    preferredDividends: only("PreferredStockDividendsIncomeStatementImpact"),
    preferredEquity: { anyOf: [] },
    minorityInterest: only("NonredeemableNoncontrollingInterest", "MinorityInterest"),
    interestCost: undefined,
  },
  MSFT: { depreciation: DEPRECIATION_AND_INTANGIBLES, shortInvestments: only("ShortTermInvestments"), longInvestments: only("LongTermInvestments") },
  MSI: { minorityInterest: only("MinorityInterest"), debt: only("DebtInstrumentCarryingAmount") },
  MSTR: {
    ...outsidePreferred("2025-01-01"),
    preferredDividends: { anyOf: ["PreferredStockDividendsIncomeStatementImpact"], since: "2025-01-01" },
    shortInvestments: { anyOf: ["AvailableForSaleSecuritiesDebtSecuritiesCurrent"], since: "2026-06-01" },
  },
  MU: {
    pretaxIncome: PRETAX_FROM_TAX,
    debt: sum(["LongTermDebtAndCapitalLeaseObligations"], ["DebtCurrent"]),
    shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent"),
    longInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesNoncurrent"),
  },
  MUX: {
    netIncome: only("NetIncomeLossAvailableToCommonStockholdersBasic", "NetIncomeLoss"),
    equity: only("StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"),
    shortInvestments: only("MarketableSecuritiesCurrent"),
  },
  NEE: {
    revenue: only("Revenues", "RegulatedAndUnregulatedOperatingRevenue"),
    depreciation: only("DepreciationAndAmortization"),
    minorityInterest: sumWith(["MinorityInterest"], ["RedeemableNoncontrollingInterestEquityCarryingAmount"]),
    debt: sumWith(["LongTermDebtNoncurrent"], ["LongTermDebtCurrent"], ["CommercialPaper"], ["OtherShortTermBorrowings"]),
  },
  NEM: {
    interestExpense: netInterest("InterestIncomeExpenseNonoperatingNet"),
    minorityInterest: only("MinorityInterest"),
    debt: only("LongTermDebt"),
    shortInvestments: only("ShortTermInvestments"),
    interestCost: netInterest("InterestIncomeExpenseNonoperatingNet"),
  },
  NFLX: { debt: sumWith(["LongTermDebtNoncurrent"], ["ShortTermBorrowings", "LongTermDebtCurrent"]), shortInvestments: only("ShortTermInvestments") },
  NKE: {
    depreciation: only("DepreciationDepletionAndAmortization", "Depreciation"),
    operatingIncome: salesLess("CostOfGoodsAndServicesSold", "SellingGeneralAndAdministrativeExpense"),
    shortInvestments: only("DebtSecuritiesAvailableForSaleExcludingAccruedInterestCurrent", "ShortTermInvestments"),
  },
  NOW: {
    debt: sumWith(["LongTermDebt", "ConvertibleLongTermNotesPayable"], ["ShortTermBorrowings"]),
    debtLong: only("LongTermDebt", "ConvertibleLongTermNotesPayable"),
    shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent"),
    longInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesNoncurrent"),
  },
  NTRA: {
    debt: sumWith(["ShortTermBorrowings"], ["LongTermDebt"]),
    debtLong: undefined,
    cash: only("CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"),
    shortInvestments: { anyOf: ["MarketableSecuritiesCurrent"], until: "2025-12-01" },
  },
  NUE: {
    depreciation: DEPRECIATION_AND_INTANGIBLES,
    interestExpense: only("InterestExpense"),
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligations"], ["LongTermDebtAndCapitalLeaseObligationsCurrent", "LongTermDebtCurrent"], ["ShortTermBorrowings"]),
    shortInvestments: only("ShortTermInvestments"),
    interestCost: only("InterestExpense"),
  },
  NVDA: { debt: sumWith(["LongTermDebtNoncurrent"], ["DebtCurrent", "LongTermDebtCurrent"]), shortInvestments: only("DebtSecuritiesCurrent", "MarketableSecuritiesCurrent") },
  O: {
    interestExpense: only("InterestExpenseOperating", "InterestExpense"),
    interestCost: only("InterestExpenseOperating", "InterestExpense"),
    netIncome: only("NetIncomeLossAvailableToCommonStockholdersBasic", "NetIncomeLoss"),
    minorityInterest: sumWith(["MinorityInterest"], ["RedeemableNoncontrollingInterestEquityCarryingAmount"]),
    debt: sumWith(["NotesPayable"], ["LoansPayable"], ["CommercialPaper"], ["SecuredDebt"]),
  },
  OKLO: {
    revenue: { anyOf: ["RevenueFromContractWithCustomerExcludingAssessedTax"], since: "2026-04-01" },
    debt: "no-tiene",
    debtLong: "no-tiene",
    shortInvestments: only("DebtSecuritiesAvailableForSaleExcludingAccruedInterestCurrent"),
  },
  ONDS: {
    depreciation: DEPRECIATION_AND_INTANGIBLES,
    netIncome: only("NetIncomeLossAvailableToCommonStockholdersBasic", "NetIncomeLoss"),
    minorityInterest: sumWith(["MinorityInterest"], ["RedeemableNoncontrollingInterestEquityCarryingAmount"]),
    debt: sumWith(["ConvertibleDebtCurrent", "ConvertibleNotesPayableCurrent"], ["ConvertibleDebtNoncurrent", "ConvertibleLongTermNotesPayable"], ["NotesPayableCurrent"]),
    shortInvestments: only("ShortTermInvestments"),
  },
  ORCL: {
    pretaxIncome: PRETAX_FROM_TAX,
    depreciation: DEPRECIATION_AND_INTANGIBLES,
    preferredDividends: { anyOf: ["PreferredStockDividendsIncomeStatementImpact"], since: "2026-02-01" },
    preferredEquity: { anyOf: ["PreferredStockValue"], since: "2026-02-01" },
    minorityInterest: only("MinorityInterest"),
    debt: sum(["LongTermNotesAndLoans", "LongTermNotesPayable"], ["NotesPayableCurrent", "DebtCurrent"]),
    shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent", "MarketableSecuritiesCurrent"),
  },
  OXY: {
    interestExpense: only("InterestAndDebtExpense"),
    netIncome: sum(["NetIncomeLossAvailableToCommonStockholdersBasic"], ["PreferredStockDividendsAndOtherAdjustments"]),
    preferredDividends: only("PreferredStockDividendsAndOtherAdjustments"),
    preferredEquity: only("PreferredStockValue"),
    minorityInterest: only("MinorityInterest"),
    debt: only("LongTermDebt"),
    interestCost: only("InterestAndDebtExpense"),
  },
  PANW: {
    // Terminó de cancelar su convertible en julio de 2025 y volvió a tener deuda en abril de 2026.
    debt: {
      sumOf: [
        { anyOf: ["ConvertibleDebtCurrent"], until: "2025-07-01" },
        { anyOf: ["ConvertibleDebtNoncurrent"], until: "2022-01-01", optional: true },
        { anyOf: ["ConvertibleDebtNoncurrent"], since: "2026-04-01", optional: true },
        { anyOf: ["ConvertibleDebtCurrent"], since: "2026-04-01", optional: true },
      ],
    },
    debtLong: { anyOf: ["ConvertibleDebtNoncurrent"], since: "2026-04-01" },
    shortInvestments: only("ShortTermInvestments"),
    longInvestments: only("LongTermInvestments"),
  },
  PATH: { debt: "no-tiene", debtLong: "no-tiene", shortInvestments: only("MarketableSecuritiesCurrent") },
  PBI: {
    interestExpense: netInterest("InterestIncomeExpenseNet"),
    debt: only("LongTermDebt"),
    shortInvestments: only("ShortTermInvestments"),
    interestCost: netInterest("InterestIncomeExpenseNet"),
  },
  PCAR: {
    depreciation: only("DepreciationAndAmortization"),
    debt: undefined,
    debtLong: undefined,
    cash: only("CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalentsIncludingDisposalGroupAndDiscontinuedOperations"),
    costOfRevenue: undefined,
  },
  PEP: { minorityInterest: only("MinorityInterest"), debt: sum(["LongTermDebtAndCapitalLeaseObligations", "LongTermDebtNoncurrent"], ["ShortTermBorrowings", "DebtCurrent"]), shortInvestments: only("ShortTermInvestments") },
  PFE: {
    ...INTEREST,
    minorityInterest: only("MinorityInterest"),
    debt: sum(["LongTermDebtNoncurrent"], ["DebtCurrent"]),
    shortInvestments: only("ShortTermInvestments", "OtherShortTermInvestments"),
  },
  PG: {
    pretaxIncome: PRETAX_FROM_TAX,
    preferredDividends: NOT_FOR_COMMON,
    equity: EQUITY_LESS_PARTNERS,
    preferredEquity: only("PreferredStockValue"),
    minorityInterest: only("MinorityInterest"),
    debt: sum(["LongTermDebtNoncurrent"], ["DebtCurrent"]),
    cash: only("CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"),
  },
  PINS: {
    debt: { anyOf: ["ConvertibleDebtNoncurrent"], since: "2026-01-01" },
    debtLong: { anyOf: ["ConvertibleDebtNoncurrent"], since: "2026-01-01" },
    shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent"),
  },
  PLD: {
    preferredDividends: only("PreferredStockDividendsIncomeStatementImpact"),
    preferredEquity: only("PreferredStockValue"),
    minorityInterest: only("MinorityInterest"),
    debt: only("LongTermDebt"),
  },
  PLTR: { debt: "no-tiene", debtLong: "no-tiene", minorityInterest: only("MinorityInterest"), shortInvestments: only("MarketableSecuritiesCurrent") },
  PM: { minorityInterest: only("MinorityInterest"), debt: sumWith(["LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities"], ["ShortTermBorrowings"]) },
  PSX: {
    pretaxIncome: PRETAX_FROM_TAX,
    interestExpense: only("InterestAndDebtExpense", "InterestExpenseDebt"),
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligations"], ["DebtCurrent"]),
    costOfRevenue: undefined,
    interestCost: only("InterestAndDebtExpense", "InterestExpenseDebt"),
  },
  PYPL: {
    pretaxIncome: PRETAX_FROM_TAX,
    debt: sumWith(["LongTermDebtNoncurrent"], ["DebtCurrent"]),
    shortInvestments: only("ShortTermInvestments"),
    longInvestments: only("LongTermInvestments"),
  },
  QCOM: {
    equity: only("StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"),
    debt: sumWith(["LongTermDebt"], ["DebtCurrent"]),
    debtLong: only("LongTermDebt"),
    shortInvestments: only("MarketableSecuritiesCurrent"),
  },
  RBLX: {
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebtNoncurrent"], ["ShortTermBorrowings"]),
    shortInvestments: only("ShortTermInvestments", "MarketableSecuritiesCurrent"),
  },
  RGTI: {
    revenue: only("RevenueFromContractWithCustomerIncludingAssessedTax"),
    depreciation: only("DepreciationDepletionAndAmortization", "Depreciation"),
    debt: { sumOf: [{ anyOf: ["LongTermDebtNoncurrent"], until: "2024-12-31" }, { anyOf: ["DebtCurrent"], until: "2024-12-31" }] },
    debtLong: { anyOf: ["LongTermDebtNoncurrent"], until: "2024-12-31" },
    shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent", "DebtSecuritiesAvailableForSaleExcludingAccruedInterestCurrent"),
  },
  RIOT: {
    pretaxIncome: only("IncomeLossFromContinuingOperationsBeforeInterestExpenseInterestIncomeIncomeTaxesExtraordinaryItemsNoncontrollingInterestsNet"),
    incomeTax: only("IncomeTaxExpenseBenefit", "CurrentIncomeTaxExpenseBenefit"),
  },
  RKLB: { debt: { sumOf: [{ anyOf: ["LongTermDebt"] }, { anyOf: ["LongTermDebtNoncurrent"], optional: true }] }, debtLong: undefined, shortInvestments: only("MarketableSecuritiesCurrent") },
  ROST: { debt: only("LongTermDebt") },
  RTX: {
    minorityInterest: sumWith(["MinorityInterest"], ["TemporaryEquityCarryingAmountIncludingPortionAttributableToNoncontrollingInterests"]),
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities"], ["ShortTermBorrowings"]),
    interestCost: netInterest("InterestIncomeExpenseNonoperatingNet"),
  },
  SATL: { depreciation: only("Depreciation"), debt: only("ConvertibleDebtNoncurrent"), debtLong: only("ConvertibleDebtNoncurrent") },
  SBUX: {
    minorityInterest: only("MinorityInterest"),
    debt: only("LongTermDebt"),
    cash: only("CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"),
    shortInvestments: only("ShortTermInvestments"),
  },
  SCCO: {
    netIncome: only("NetIncomeLossAvailableToCommonStockholdersBasic", "NetIncomeLoss"),
    minorityInterest: only("MinorityInterest"),
    shortInvestments: only("ShortTermInvestments"),
    costOfRevenue: undefined,
    interestCost: netInterest("InterestIncomeExpenseNonoperatingNet"),
  },
  SCHW: {
    // Desde 2024 abre la amortización de intangibles y no la depreciación.
    depreciation: undefined,
    preferredDividends: NOT_FOR_COMMON,
    preferredEquity: only("PreferredStockValue"),
    interestCost: undefined,
  },
  SHOP: {
    pretaxIncome: PRETAX_FROM_TAX,
    debt: { sumOf: [{ anyOf: ["ConvertibleDebtNoncurrent"], until: "2025-12-01", optional: true }, { anyOf: ["ConvertibleDebtCurrent"], until: "2025-12-01", optional: true }] },
    debtLong: { anyOf: ["ConvertibleDebtNoncurrent"], until: "2025-12-01" },
    shortInvestments: only("MarketableSecuritiesCurrent"),
  },
  SHW: {
    depreciation: DEPRECIATION_AND_INTANGIBLES,
    interestExpense: only("InterestExpenseNonoperating", "InterestExpense"),
    debt: only("DebtLongtermAndShorttermCombinedAmount"),
    interestCost: only("InterestExpenseNonoperating", "InterestExpense"),
  },
  SLB: {
    interestExpense: only("InterestExpense"),
    minorityInterest: only("MinorityInterest"),
    debt: undefined,
    debtLong: undefined,
    cash: only("Cash"),
    shortInvestments: only("ShortTermInvestments"),
    interestCost: only("InterestExpense"),
  },
  SNA: {
    depreciation: sumWith(["Depreciation"], ["AmortizationOfIntangibleAssets"]),
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebt", "LongTermDebtNoncurrent"], ["NotesPayableCurrent"]),
    debtLong: only("LongTermDebtNoncurrent"),
  },
  SNAP: { debt: only("LongTermDebt"), shortInvestments: only("MarketableSecuritiesCurrent") },
  SNDK: {
    debt: { sumOf: [{ anyOf: ["LongTermDebtNoncurrent"], until: "2026-08-01" }, { anyOf: ["LongTermDebtCurrent"], until: "2026-08-01", optional: true }] },
    debtLong: { anyOf: ["LongTermDebtNoncurrent"], until: "2026-08-01" },
  },
  SNOW: {
    equity: only("StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"),
    minorityInterest: { anyOf: ["MinorityInterest"], until: "2025-10-31" },
    debt: { sumOf: [{ anyOf: ["ConvertibleDebtNoncurrent"], since: "2024-09-01" }, { anyOf: ["ConvertibleDebtCurrent"], since: "2024-09-01", optional: true }] },
    debtLong: { anyOf: ["ConvertibleDebtNoncurrent"], since: "2024-09-01" },
    shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent"),
  },
  SPCE: {
    debt: sumWith(["LongTermDebtNoncurrent", "ConvertibleDebtNoncurrent"], ["LongTermDebtCurrent"]),
    debtLong: only("LongTermDebtNoncurrent", "ConvertibleDebtNoncurrent"),
    shortInvestments: only("MarketableSecuritiesCurrent"),
  },
  SPGI: {
    depreciation: DEPRECIATION_AND_INTANGIBLES,
    minorityInterest: sumWith(["MinorityInterest"], ["RedeemableNoncontrollingInterestEquityCarryingAmount"]),
    debt: only("LongTermDebt"),
    shortInvestments: { anyOf: ["ShortTermInvestments"], until: "2026-01-01" },
  },
  T: {
    preferredDividends: NOT_FOR_COMMON,
    operatingCashFlow: only("NetCashProvidedByUsedInOperatingActivities", "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"),
    equity: EQUITY_LESS_PARTNERS,
    preferredEquity: { anyOf: [] },
    minorityInterest: sumWith(["MinorityInterest"], ["RedeemableNoncontrollingInterestEquityCarryingAmount"]),
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligations"], ["DebtCurrent"]),
    investingCashFlow: only("NetCashProvidedByUsedInInvestingActivities", "NetCashProvidedByUsedInInvestingActivitiesContinuingOperations"),
    financingCashFlow: only("NetCashProvidedByUsedInFinancingActivities", "NetCashProvidedByUsedInFinancingActivitiesContinuingOperations"),
  },
  TEAM: { shortInvestments: { anyOf: ["MarketableSecuritiesCurrent"], until: "2026-03-01" } },
  TGT: {
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligations"], ["LongTermDebtAndCapitalLeaseObligationsCurrent"]),
    cash: only("CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"),
  },
  TJX: {
    revenue: only("Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "RevenueFromContractWithCustomerIncludingAssessedTax"),
    operatingIncome: salesLess("CostOfGoodsAndServicesSold", "SellingGeneralAndAdministrativeExpense"),
  },
  TLN: {
    depreciation: only("DepreciationAmortizationAndAccretionNet"),
    netIncome: only("NetIncomeLoss", "ProfitLoss"),
    minorityInterest: { anyOf: ["MinorityInterest"], since: "2026-06-01" },
  },
  TMO: {
    depreciation: DEPRECIATION_AND_INTANGIBLES,
    minorityInterest: sumWith(["MinorityInterest"], ["RedeemableNoncontrollingInterestEquityCarryingAmount"]),
    debt: only("DebtInstrumentCarryingAmount"),
    shortInvestments: only("ShortTermInvestments"),
  },
  TMUS: { debt: undefined, debtLong: undefined, interestCost: netInterest("InterestIncomeExpenseNonoperatingNet") },
  TRIP: {
    debt: sumWith(["LongTermDebtNoncurrent"], ["ShortTermBorrowings"]),
    cash: only("CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"),
  },
  TRV: { debt: only("DebtLongtermAndShorttermCombinedAmount"), cash: only("Cash", "CashAndCashEquivalentsAtCarryingValue"), interestCost: undefined },
  TSLA: {
    depreciation: only("DepreciationDepletionAndAmortization", "Depreciation"),
    minorityInterest: sumWith(["MinorityInterest"], ["RedeemableNoncontrollingInterestEquityCarryingAmount"]),
    debt: sum(["LongTermDebt", "LongTermDebtNoncurrent"], ["DebtCurrent"]),
    shortInvestments: only("ShortTermInvestments"),
  },
  TWLO: { debt: only("LongTermDebt"), debtLong: only("LongTermDebt"), shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent") },
  TXN: {
    depreciation: sum(["Depreciation"], ["AmortizationOfIntangibleAssets", "CapitalizedComputerSoftwareAmortization1"]),
    shortInvestments: only("ShortTermInvestments"),
  },
  UAL: {
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligations"], ["LongTermDebtAndCapitalLeaseObligationsCurrent"]),
    debtLong: only("LongTermDebtAndCapitalLeaseObligations"),
    shortInvestments: only("ShortTermInvestments"),
  },
  UBER: {
    minorityInterest: {
      sumOf: [
        { anyOf: ["StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"] },
        { anyOf: ["StockholdersEquity"], minus: true },
        { anyOf: ["RedeemableNoncontrollingInterestEquityCarryingAmount"], optional: true },
      ],
    },
    debt: sumWith(["LongTermDebtNoncurrent"], ["LongTermDebtCurrent"], ["ShortTermBorrowings"]),
    shortInvestments: only("MarketableSecuritiesCurrent", "ShortTermInvestments"),
  },
  UNH: {
    equity: EQUITY_LESS_PARTNERS,
    minorityInterest: sumWith(["MinorityInterest"], ["RedeemableNoncontrollingInterestEquityCarryingAmount"]),
    debt: sumWith(["LongTermDebtNoncurrent"], ["DebtCurrent"]),
    shortInvestments: only("ShortTermInvestments"),
    costOfRevenue: undefined,
  },
  UNP: {
    depreciation: only("Depreciation"),
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligations"], ["LongTermDebtAndCapitalLeaseObligationsCurrent"]),
    shortInvestments: only("HeldToMaturitySecuritiesCurrent"),
  },
  UPST: { pretaxIncome: PRETAX_FROM_TAX, debt: only("DebtLongtermAndShorttermCombinedAmount"), interestCost: only("InterestExpenseOperating", "InterestExpense") },
  URBN: { debt: "no-tiene", debtLong: "no-tiene", shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent") },
  USB: {
    depreciation: sumWith(["AmortizationOfIntangibleAssets"], ["DepreciationNonproduction"]),
    preferredDividends: only("DividendsPreferredStock"),
    preferredEquity: only("PreferredStockIncludingAdditionalPaidInCapitalNetOfDiscount"),
    minorityInterest: only("MinorityInterest"),
    interestCost: undefined,
  },
  V: {
    equity: only("StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"),
    // Las preferidas se convierten en acciones clase A y ya están contadas entre las acciones.
    preferredEquity: "no-tiene",
    shortInvestments: only("Investments"),
  },
  VRSN: {
    netIncome: only("ProfitLoss"),
    debt: sumWith(["SeniorLongTermNotes"], ["SeniorNotesCurrent"]),
    debtLong: only("SeniorLongTermNotes"),
    shortInvestments: only("MarketableSecuritiesCurrent"),
  },
  VRTX: {
    debt: { sumOf: [{ anyOf: ["LongTermDebtNoncurrent"], since: "2026-07-01" }, { anyOf: ["LongTermDebtCurrent"], since: "2026-07-01" }] },
    debtLong: { anyOf: ["LongTermDebtNoncurrent"], since: "2026-07-01" },
    shortInvestments: only("MarketableSecuritiesCurrent"),
  },
  VST: {
    // Sin el combustible nuclear, que es un costo de generar.
    depreciation: only("DepreciationDepletionAndAmortization"),
    preferredDividends: only("PreferredStockDividendsIncomeStatementImpact"),
    preferredEquity: only("PreferredStockValue"),
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities"], ["ShortTermBorrowings"]),
    debtLong: only("LongTermDebtAndCapitalLeaseObligations"),
  },
  VZ: { equity: EQUITY_LESS_PARTNERS, minorityInterest: only("MinorityInterest"), debt: sumWith(["LongTermDebtAndCapitalLeaseObligations"], ["LongTermDebtCurrent"]) },
  WDC: {
    ...outsidePreferred("2023-01-01", "2026-03-01"),
    preferredDividends: only("PreferredStockDividendsIncomeStatementImpact"),
    debt: sumWith(["LongTermDebtCurrent"], ["LongTermDebtNoncurrent"]),
    debtLong: { sumOf: [{ anyOf: ["LongTermDebtNoncurrent"], until: "2026-08-01" }] },
  },
  WELL: {
    depreciation: only("OtherDepreciationAndAmortization", "DepreciationAndAmortization"),
    pretaxIncome: PRETAX_FROM_TAX,
    interestExpense: only("InterestExpenseBorrowings", "InterestExpense"),
    netIncome: only("NetIncomeLossAvailableToCommonStockholdersBasic"),
    minorityInterest: sumWith(["MinorityInterest"], ["RedeemableNoncontrollingInterestEquityCarryingAmount", "RedeemableNoncontrollingInterestEquityOtherFairValue"]),
    debt: sumWith(["LongTermDebt"], ["LineOfCredit"]),
    costOfRevenue: undefined,
    interestCost: only("InterestExpenseBorrowings", "InterestExpense"),
  },
  WFC: {
    revenue: only("RevenuesNetOfInterestExpense", "Revenues"),
    preferredDividends: only("PreferredStockDividendsAndOtherAdjustments"),
    preferredEquity: only("PreferredStockValue"),
    minorityInterest: only("MinorityInterest"),
    interestCost: undefined,
  },
  WMT: {
    minorityInterest: sumWith(["MinorityInterest"], ["RedeemableNoncontrollingInterestEquityCarryingAmount"]),
    debt: sumWith(["LongTermDebtNoncurrent"], ["LongTermDebtCurrent"], ["ShortTermBorrowings"]),
  },
  XOM: {
    ...INTEREST,
    minorityInterest: only("MinorityInterest"),
    debt: sum(["LongTermDebtAndCapitalLeaseObligations"], ["DebtCurrent"]),
    debtLong: only("LongTermDebtAndCapitalLeaseObligations"),
  },
  XRX: {
    ...outsidePreferred("2016-12-01"),
    pretaxIncome: PRETAX_FROM_TAX,
    interestExpense: only("InterestExpense"),
    preferredDividends: only("PreferredStockDividendsAndOtherAdjustments"),
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebt"], ["DebtCurrent"]),
    debtLong: only("LongTermDebt"),
    costOfRevenue: undefined,
    interestCost: only("InterestExpense"),
  },
  XYZ: {
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermLineOfCredit"], ["OtherLongTermDebtNoncurrent"], ["SecuredDebtCurrent"], ["OtherLongTermDebtCurrent"]),
    shortInvestments: only("DebtSecuritiesAvailableForSaleExcludingAccruedInterestCurrent", "AvailableForSaleSecuritiesDebtSecuritiesCurrent"),
  },
  YELP: {
    debt: { anyOf: ["LongTermLineOfCredit"], since: "2026-01-01" },
    debtLong: { anyOf: ["LongTermLineOfCredit"], since: "2026-01-01" },
    shortInvestments: only("MarketableSecuritiesCurrent", "ShortTermInvestments"),
  },
  ZM: { debt: "no-tiene", debtLong: "no-tiene", shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent") },
};

const PLANT = ["PaymentsToAcquirePropertyPlantAndEquipment"];
const INTANGIBLES = ["PaymentsToAcquireIntangibleAssets"];
const OWN_SOFTWARE = ["PaymentsToDevelopSoftware"];
const LEASED = ["PaymentsToAcquireEquipmentOnLease"];

/**
 * Lo que cada empresa pagó por bienes de uso e intangibles, sin compras de empresas ni de investigación en curso, cuando
 * no alcanza con la regla general. Va aparte porque la mayoría lo informa en un solo renglón y estas lo abren.
 * `undefined`: no lo publica, o el renglón no es la inversión del negocio.
 */
export const US_CAPEX: Readonly<Record<string, UsConcepts["capex"]>> = {
  ADP: sum(["PaymentsToAcquireOtherPropertyPlantAndEquipment"], INTANGIBLES),
  ASTS: sumWith(PLANT, INTANGIBLES),
  BB: sumWith(PLANT, INTANGIBLES),
  BIIB: sumWith(PLANT, INTANGIBLES),
  // Las que tienen una financiera suman las máquinas que compran para alquilar: son parte del negocio.
  CAT: sum(PLANT, LEASED),
  DE: sum(PLANT, LEASED),
  PCAR: sum(PLANT, LEASED),
  CRWD: sumWith(PLANT, INTANGIBLES, OWN_SOFTWARE),
  CVX: only("PaymentsToAcquireProductiveAssets"),
  DAL: sum(["PaymentsForFlightEquipment"], ["PaymentsToAcquireOtherProductiveAssets"]),
  DOW: only("PaymentsToAcquireMachineryAndEquipment"),
  ETSY: sum(PLANT, OWN_SOFTWARE),
  GLW: only("PaymentsForCapitalImprovements"),
  HIMS: only("PaymentsToAcquireProductiveAssets"),
  HL: only(...PLANT),
  HOOD: sum(["PaymentsToAcquireOtherProductiveAssets"], OWN_SOFTWARE),
  HUT: only("PaymentsToAcquireMachineryAndEquipment"),
  IFF: sumWith(PLANT, INTANGIBLES),
  IREN: sumWith(PLANT, INTANGIBLES),
  LLY: only("PaymentsToAcquireOtherPropertyPlantAndEquipment"),
  MA: sum(PLANT, ["PaymentsToAcquireSoftware"]),
  MCD: only(...PLANT),
  MRNA: sumWith(PLANT, INTANGIBLES),
  MRVL: sumWith(PLANT, INTANGIBLES),
  MUX: only("PaymentsToAcquireMiningAssets"),
  NOW: sumWith(PLANT, INTANGIBLES),
  NTRA: sumWith(PLANT, INTANGIBLES),
  // Un fondo inmobiliario crece comprando propiedades: ese renglón no es lo que gasta para sostener el negocio.
  O: undefined,
  PLD: undefined,
  WELL: undefined,
  RBLX: sumWith(PLANT, INTANGIBLES),
  RIOT: sum(PLANT, ["PaymentsToAcquireMachineryAndEquipment"]),
  RTX: sumWith(PLANT, INTANGIBLES),
  SLB: sumWith(PLANT, INTANGIBLES),
  SNA: only("PaymentsForCapitalImprovements"),
  SNOW: sumWith(PLANT, INTANGIBLES),
  TMUS: sumWith(PLANT, INTANGIBLES),
  TWLO: sum(["PaymentsToAcquireOtherProductiveAssets"], OWN_SOFTWARE),
  UPST: sum(PLANT, ["PaymentsForSoftware"]),
  VST: sumWith(PLANT, INTANGIBLES),
  VZ: sumWith(["PaymentsToAcquireOtherProductiveAssets"], INTANGIBLES),
  XRX: sum(PLANT, OWN_SOFTWARE),
  ZM: sumWith(PLANT, INTANGIBLES),
};

/** Todas las reglas de una empresa. */
export const usConceptsOf = (symbol: string): UsConcepts => ({
  ...US_DEFAULT_CONCEPTS,
  ...(symbol in US_CAPEX && { capex: US_CAPEX[symbol] }),
  ...US_CONCEPTS[symbol],
});
