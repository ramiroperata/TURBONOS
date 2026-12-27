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
const EQUITY_LESS_PARTNERS = {
  sumOf: [{ anyOf: ["StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"] }, { anyOf: ["MinorityInterest"], minus: true as const, optional: true as const }],
};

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
  currentAssets: only("AssetsCurrent"),
  currentLiabilities: only("LiabilitiesCurrent"),
  debtLong: only("LongTermDebtNoncurrent", "LongTermDebtAndCapitalLeaseObligations", "LongTermLoansPayable", "LongTermNotesAndLoans", "LongTermNotesPayable"),
};

/** Por símbolo en EE.UU. Lo que falta va por la regla general. */
export const US_CONCEPTS: Readonly<Record<string, UsConcepts>> = {
  AAPL: { shortInvestments: only("MarketableSecuritiesCurrent"), longInvestments: only("MarketableSecuritiesNoncurrent") },
  // La deuda corta del balance ya incluye la porción corriente de la larga.
  AMAT: { debt: sumWith(["LongTermDebtNoncurrent"], ["ShortTermBorrowings", "LongTermDebtCurrent"]), shortInvestments: only("ShortTermInvestments"), longInvestments: only("LongTermInvestments") },
  AMD: {
    depreciation: sumWith(["AmortizationOfIntangibleAssets"], ["OtherDepreciationAndAmortization", "Depreciation"]),
    debt: sumWith(["LongTermDebtNoncurrent"], ["LongTermDebtCurrent"], ["ShortTermBorrowings"]),
    shortInvestments: only("ShortTermInvestments"),
  },
  AMZN: { debt: sumWith(["LongTermDebtNoncurrent"], ["LongTermDebtCurrent"], ["ShortTermBorrowings"]), shortInvestments: only("MarketableSecuritiesCurrent") },
  AVGO: {
    depreciation: DEPRECIATION_AND_INTANGIBLES,
    netIncome: only("NetIncomeLoss", "ProfitLoss"),
    equity: only("StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"),
    debt: sumWith(["LongTermDebtNoncurrent"], ["LongTermDebtCurrent", "DebtCurrent"]),
  },
  CVX: {
    ...INTEREST,
    revenue: only("RevenueFromContractWithCustomerExcludingAssessedTax"),
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities", "LongTermDebtAndCapitalLeaseObligations"], ["ShortTermBorrowings"]),
    cash: only("CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"),
  },
  // Lo que publica como resultado operativo es la suma de sus segmentos, sin los gastos centrales. Los intereses van netos de lo que gana.
  DIS: { operatingIncome: { sumOf: [{ anyOf: ["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax"] }, { anyOf: ["CostsAndExpenses"], minus: true }] }, minorityInterest: only("MinorityInterest"), interestCost: undefined },
  // El 10-K de 2025 no abre la amortización de intangibles. Las preferidas convertibles son de junio de 2026.
  GOOGL: {
    depreciation: sumWith(["Depreciation"], ["AmortizationOfIntangibleAssets"]),
    preferredDividends: { anyOf: ["PreferredStockDividendsIncomeStatementImpact"], since: "2026-04-01" },
    preferredEquity: { anyOf: ["ConvertiblePreferredStockNonredeemableOrRedeemableIssuerOptionValue"], since: "2026-04-01" },
    shortInvestments: only("MarketableSecuritiesCurrent"),
  },
  IBM: {
    ...INTEREST,
    depreciation: DEPRECIATION_AND_INTANGIBLES,
    minorityInterest: only("MinorityInterest"),
    debt: sum(["LongTermDebtNoncurrent"], ["ShortTermBorrowings"]),
    shortInvestments: { sumOf: [{ anyOf: ["DebtSecuritiesAvailableForSaleExcludingAccruedInterestCurrent", "ShortTermInvestments"], optional: true }] },
  },
  INTC: {
    depreciation: DEPRECIATION_AND_INTANGIBLES,
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebtNoncurrent"], ["DebtCurrent"]),
    shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent", "ShortTermInvestments"),
  },
  JNJ: { ...INTEREST, debt: sum(["LongTermDebtNoncurrent"], ["ShortTermBorrowings", "DebtCurrent"]), shortInvestments: only("MarketableSecuritiesCurrent") },
  JPM: {
    revenue: only("RevenuesNetOfInterestExpense", "Revenues"),
    preferredDividends: NOT_FOR_COMMON,
    preferredEquity: only("PreferredStockIncludingAdditionalPaidInCapitalNetOfDiscount", "PreferredStockValue"),
  },
  KO: {
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligations"], ["LongTermDebtAndCapitalLeaseObligationsCurrent"], ["NotesAndLoansPayable"]),
    shortInvestments: sumWith(["MarketableSecurities"], ["OtherShortTermInvestments", "ShortTermInvestments"]),
  },
  LLY: { debt: sum(["LongTermDebtNoncurrent"], ["DebtCurrent"]) },
  MA: { netIncome: only("NetIncomeLoss", "ProfitLoss"), minorityInterest: only("MinorityInterest") },
  // Su costo es solo el de los locales propios, y las ventas incluyen lo que cobra a las franquicias.
  MCD: { costOfRevenue: undefined, pretaxIncome: PRETAX_FROM_TAX, depreciation: only("DepreciationAndAmortization"), debt: sumWith(["LongTermDebtNoncurrent"], ["LongTermDebtCurrent"], ["ShortTermBorrowings"]) },
  MELI: { debt: sum(["LoansPayableCurrent"], ["LongTermLoansPayable"]), shortInvestments: only("ShortTermInvestments") },
  META: { shortInvestments: only("MarketableSecuritiesCurrent") },
  MRVL: { pretaxIncome: PRETAX_FROM_TAX, depreciation: sum(["AmortizationOfIntangibleAssets"], ["OtherDepreciationAndAmortization", "Depreciation"]) },
  MSFT: { depreciation: DEPRECIATION_AND_INTANGIBLES, shortInvestments: only("ShortTermInvestments"), longInvestments: only("LongTermInvestments") },
  MU: {
    pretaxIncome: PRETAX_FROM_TAX,
    debt: sum(["LongTermDebtAndCapitalLeaseObligations"], ["DebtCurrent"]),
    shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent"),
    longInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesNoncurrent"),
  },
  NFLX: { debt: sumWith(["LongTermDebtNoncurrent"], ["ShortTermBorrowings", "LongTermDebtCurrent"]), shortInvestments: only("ShortTermInvestments") },
  NVDA: { debt: sumWith(["LongTermDebtNoncurrent"], ["DebtCurrent", "LongTermDebtCurrent"]), shortInvestments: only("DebtSecuritiesCurrent", "MarketableSecuritiesCurrent") },
  ORCL: {
    pretaxIncome: PRETAX_FROM_TAX,
    depreciation: DEPRECIATION_AND_INTANGIBLES,
    preferredDividends: { anyOf: ["PreferredStockDividendsIncomeStatementImpact"], since: "2026-02-01" },
    preferredEquity: { anyOf: ["PreferredStockValue"], since: "2026-02-01" },
    minorityInterest: only("MinorityInterest"),
    debt: sum(["LongTermNotesAndLoans", "LongTermNotesPayable"], ["NotesPayableCurrent", "DebtCurrent"]),
    shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent", "MarketableSecuritiesCurrent"),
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
  TSLA: {
    depreciation: only("DepreciationDepletionAndAmortization", "Depreciation"),
    minorityInterest: sumWith(["MinorityInterest"], ["RedeemableNoncontrollingInterestEquityCarryingAmount"]),
    debt: sum(["LongTermDebt", "LongTermDebtNoncurrent"], ["DebtCurrent"]),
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
  WMT: {
    minorityInterest: sumWith(["MinorityInterest"], ["RedeemableNoncontrollingInterestEquityCarryingAmount"]),
    debt: sumWith(["LongTermDebtNoncurrent"], ["LongTermDebtCurrent"], ["ShortTermBorrowings"]),
  },
};
