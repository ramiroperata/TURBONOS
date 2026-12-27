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
  ADBE: { debt: sumWith(["LongTermDebt"], ["DebtCurrent", "LongTermDebtCurrent"]), debtLong: only("LongTermDebt"), shortInvestments: only("ShortTermInvestments") },
  ALAB: { debt: "no-tiene", debtLong: "no-tiene", shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent") },
  // La deuda corta del balance ya incluye la porción corriente de la larga.
  AMAT: { debt: sumWith(["LongTermDebtNoncurrent"], ["ShortTermBorrowings", "LongTermDebtCurrent"]), shortInvestments: only("ShortTermInvestments"), longInvestments: only("LongTermInvestments") },
  AMD: {
    depreciation: sumWith(["AmortizationOfIntangibleAssets"], ["OtherDepreciationAndAmortization", "Depreciation"]),
    debt: sumWith(["LongTermDebtNoncurrent"], ["LongTermDebtCurrent"], ["ShortTermBorrowings"]),
    shortInvestments: only("ShortTermInvestments"),
  },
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
  AXP: { preferredEquity: undefined, preferredDividends: only("DividendsPreferredStock"), interestCost: undefined },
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
  "BRK.B": { minorityInterest: only("MinorityInterest"), interestCost: undefined },
  CAT: {
    netIncome: only("NetIncomeLossAvailableToCommonStockholdersBasic", "NetIncomeLoss"),
    equity: EQUITY_LESS_PARTNERS,
    minorityInterest: only("MinorityInterest"),
    // El 10-Q abre la deuda entre máquinas y financiera; el total está solo en el 10-K.
    debt: undefined,
    debtLong: undefined,
  },
  CEG: {
    // El total del flujo de caja suma el combustible nuclear, que es un costo de generar.
    depreciation: only("CostOfGoodsAndServicesSoldDepreciationAndAmortization"),
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebtNoncurrent"], ["LongTermDebtCurrent"], ["ShortTermBorrowings"]),
  },
  COIN: { debt: sumWith(["LongTermDebtNoncurrent"], ["LongTermDebtCurrent"], ["ShortTermBorrowings"]), shortInvestments: { anyOf: ["MarketableSecuritiesCurrent"], since: "2025-07-01" } },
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
  CVX: {
    ...INTEREST,
    revenue: only("RevenueFromContractWithCustomerExcludingAssessedTax"),
    minorityInterest: only("MinorityInterest"),
    debt: sumWith(["LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities", "LongTermDebtAndCapitalLeaseObligations"], ["ShortTermBorrowings"]),
    cash: only("CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"),
  },
  DELL: { minorityInterest: PARTNERS_LEFT, debt: sum(["LongTermDebtNoncurrent"], ["DebtCurrent"]) },
  // Lo que publica como resultado operativo es la suma de sus segmentos, sin los gastos centrales. Los intereses van netos de lo que gana.
  DIS: { operatingIncome: { sumOf: [{ anyOf: ["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax"] }, { anyOf: ["CostsAndExpenses"], minus: true }] }, minorityInterest: only("MinorityInterest"), interestCost: undefined },
  EBAY: {
    depreciation: only("DepreciationAndAmortization", "DepreciationDepletionAndAmortization"),
    debt: only("DebtAndCapitalLeaseObligations"),
    shortInvestments: only("AvailableForSaleSecuritiesDebtMaturitiesWithinOneYearFairValue"),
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
  // El 10-K de 2025 no abre la amortización de intangibles. Las preferidas convertibles son de junio de 2026.
  GOOGL: {
    depreciation: sumWith(["Depreciation"], ["AmortizationOfIntangibleAssets"]),
    preferredDividends: { anyOf: ["PreferredStockDividendsIncomeStatementImpact"], since: "2026-04-01" },
    preferredEquity: { anyOf: ["ConvertiblePreferredStockNonredeemableOrRedeemableIssuerOptionValue"], since: "2026-04-01" },
    shortInvestments: only("MarketableSecuritiesCurrent"),
  },
  GS: {
    revenue: only("RevenuesNetOfInterestExpense"),
    preferredDividends: NOT_FOR_COMMON,
    preferredEquity: only("PreferredStockValue"),
    interestCost: undefined,
  },
  HIMS: {
    debt: { anyOf: ["ConvertibleDebtNoncurrent"], since: "2025-05-01" },
    debtLong: { anyOf: ["ConvertibleDebtNoncurrent"], since: "2025-05-01" },
    shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent"),
  },
  HUT: { debt: only("DebtInstrumentCarryingAmount"), minorityInterest: only("MinorityInterest") },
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
  IREN: {
    debt: only("LongTermDebt", "ConvertibleNotesPayable", "ConvertibleLongTermNotesPayable"),
    debtLong: only("LongTermDebtNoncurrent", "ConvertibleLongTermNotesPayable"),
    costOfRevenue: undefined,
  },
  JNJ: { ...INTEREST, debt: sum(["LongTermDebtNoncurrent"], ["ShortTermBorrowings", "DebtCurrent"]), shortInvestments: only("MarketableSecuritiesCurrent") },
  JPM: {
    revenue: only("RevenuesNetOfInterestExpense", "Revenues"),
    preferredDividends: NOT_FOR_COMMON,
    preferredEquity: only("PreferredStockIncludingAdditionalPaidInCapitalNetOfDiscount", "PreferredStockValue"),
  },
  KEEL: { cash: only("Cash", "CashAndCashEquivalentsAtCarryingValue") },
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
  LLY: { debt: sum(["LongTermDebtNoncurrent"], ["DebtCurrent"]) },
  LMT: { depreciation: only("DepreciationDepletionAndAmortization", "DepreciationAmortizationAndAccretionNet") },
  LRCX: { debt: sum(["LongTermDebtAndCapitalLeaseObligations"], ["LongTermDebtAndCapitalLeaseObligationsCurrent"]), debtLong: only("LongTermDebtAndCapitalLeaseObligations"), shortInvestments: { anyOf: ["ShortTermInvestments"], until: "2024-06-30" } },
  MA: { netIncome: only("NetIncomeLoss", "ProfitLoss"), minorityInterest: only("MinorityInterest") },
  // Su costo es solo el de los locales propios, y las ventas incluyen lo que cobra a las franquicias.
  MCD: { costOfRevenue: undefined, pretaxIncome: PRETAX_FROM_TAX, depreciation: only("DepreciationAndAmortization"), debt: sumWith(["LongTermDebtNoncurrent"], ["LongTermDebtCurrent"], ["ShortTermBorrowings"]) },
  MELI: { debt: sum(["LoansPayableCurrent"], ["LongTermLoansPayable"]), shortInvestments: only("ShortTermInvestments") },
  META: { shortInvestments: only("MarketableSecuritiesCurrent") },
  MO: { minorityInterest: only("MinorityInterest"), interestCost: { sumOf: [{ anyOf: ["InterestIncomeExpenseNonoperatingNet"], minus: true }] } },
  MP: { ...outsidePreferred("2025-07-01"), shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent", "ShortTermInvestments") },
  MRNA: {
    debt: { sumOf: [{ anyOf: ["LongTermDebtNoncurrent", "LongTermLineOfCredit"], since: "2025-11-01" }, { anyOf: ["ConvertibleLongTermNotesPayable"], since: "2025-11-01", optional: true }] },
    debtLong: { sumOf: [{ anyOf: ["LongTermDebtNoncurrent", "LongTermLineOfCredit"], since: "2025-11-01" }, { anyOf: ["ConvertibleLongTermNotesPayable"], since: "2025-11-01", optional: true }] },
    shortInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesCurrent"),
    longInvestments: only("AvailableForSaleSecuritiesDebtSecuritiesNoncurrent"),
  },
  MRVL: { pretaxIncome: PRETAX_FROM_TAX, depreciation: sum(["AmortizationOfIntangibleAssets"], ["OtherDepreciationAndAmortization", "Depreciation"]) },
  MSFT: { depreciation: DEPRECIATION_AND_INTANGIBLES, shortInvestments: only("ShortTermInvestments"), longInvestments: only("LongTermInvestments") },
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
  NVDA: { debt: sumWith(["LongTermDebtNoncurrent"], ["DebtCurrent", "LongTermDebtCurrent"]), shortInvestments: only("DebtSecuritiesCurrent", "MarketableSecuritiesCurrent") },
  O: {
    interestExpense: only("InterestExpenseOperating", "InterestExpense"),
    interestCost: only("InterestExpenseOperating", "InterestExpense"),
    netIncome: only("NetIncomeLossAvailableToCommonStockholdersBasic", "NetIncomeLoss"),
    minorityInterest: sumWith(["MinorityInterest"], ["RedeemableNoncontrollingInterestEquityCarryingAmount"]),
    debt: sumWith(["NotesPayable"], ["LoansPayable"], ["CommercialPaper"], ["SecuredDebt"]),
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
  PLTR: { debt: "no-tiene", debtLong: "no-tiene", minorityInterest: only("MinorityInterest"), shortInvestments: only("MarketableSecuritiesCurrent") },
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
  SATL: { depreciation: only("Depreciation"), debt: only("ConvertibleDebtNoncurrent"), debtLong: only("ConvertibleDebtNoncurrent") },
  SNDK: {
    debt: { sumOf: [{ anyOf: ["LongTermDebtNoncurrent"], until: "2026-08-01" }, { anyOf: ["LongTermDebtCurrent"], until: "2026-08-01", optional: true }] },
    debtLong: { anyOf: ["LongTermDebtNoncurrent"], until: "2026-08-01" },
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
  V: {
    equity: only("StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"),
    // Las preferidas se convierten en acciones clase A y ya están contadas entre las acciones.
    preferredEquity: "no-tiene",
    shortInvestments: only("Investments"),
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
  WDC: {
    ...outsidePreferred("2023-01-01", "2026-03-01"),
    preferredDividends: only("PreferredStockDividendsIncomeStatementImpact"),
    debt: sumWith(["LongTermDebtCurrent"], ["LongTermDebtNoncurrent"]),
    debtLong: { sumOf: [{ anyOf: ["LongTermDebtNoncurrent"], until: "2026-08-01" }] },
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
};
