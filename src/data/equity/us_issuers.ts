import type { CompanyModel } from "@/engine/equity/fundamentals";
import type { UsConcepts } from "@/engine/equity/usFundamentals";

/**
 * Empresas de EE.UU. con CEDEAR y fundamentales cargados. Presentan 10-Q y 10-K, en dólares y con normas de EE.UU.
 *
 * Cada empresa elige con qué etiqueta informa cada renglón, así que `concepts` corrige la regla general donde
 * hace falta. Cada una se controló contra su balance: una empresa nueva no se suma sin ese control.
 */
export interface UsIssuer {
  /** Especie en pesos en BYMA. */
  cedear: string;
  /** Símbolo en EE.UU. */
  symbol: string;
  name: string;
  /** Identificador en la SEC. */
  cik: number;
  model: CompanyModel;
  /**
   * De dónde sale la cantidad de acciones: la tapa de la presentación, el balance o, si hay más de una clase,
   * la suma de la tapa.
   */
  shares: "tapa" | "balance" | "clases";
  concepts?: UsConcepts;
  /** Lo que hay que saber para leer sus números. */
  notes?: readonly string[];
}

/** Regla general. La que no tiene deuda, preferidas o terceros lo dice en su propia regla: acá quedaría "sin dato". */
export const US_DEFAULT_CONCEPTS: UsConcepts = {
  revenue: { anyOf: ["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax"] },
  operatingIncome: { anyOf: ["OperatingIncomeLoss"] },
  depreciation: { anyOf: ["DepreciationDepletionAndAmortization", "DepreciationAmortizationAndAccretionNet", "DepreciationAndAmortization"] },
  pretaxIncome: {
    anyOf: [
      "IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest",
      "IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments",
    ],
  },
  incomeTax: { anyOf: ["IncomeTaxExpenseBenefit"] },
  netIncome: { anyOf: ["NetIncomeLoss"] },
  operatingCashFlow: { anyOf: ["NetCashProvidedByUsedInOperatingActivities"] },
  capex: { anyOf: ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets"] },
  buybacks: { anyOf: ["PaymentsForRepurchaseOfCommonStock"] },
  dividends: { anyOf: ["PaymentsOfDividendsCommonStock", "PaymentsOfOrdinaryDividends", "PaymentsOfDividends"] },
  stockCompensation: { anyOf: ["ShareBasedCompensation"] },
  equity: { anyOf: ["StockholdersEquity"] },
  cash: { anyOf: ["CashAndCashEquivalentsAtCarryingValue"] },
};

export const US_ISSUERS: readonly UsIssuer[] = [];
