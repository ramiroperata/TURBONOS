export type BondType =
  | "FIXED"
  | "CER"
  | "TAMAR"
  | "DUAL_CER_TAMAR"
  | "DUAL_TAMAR_DL"
  | "DOLLAR_LINKED"
  | "HARD_DOLLAR";

export type PriceMode = "ask" | "mid" | "bid";

export type ScenarioSource = "REM" | "Global" | "Custom";

/**
 * Contrato normalizado de cotización por ticker.
 * Independiente del proveedor (Data912 hoy, pyRofex en el futuro).
 */
export interface MarketQuote {
  ticker: string;
  bid: number | null;
  ask: number | null;
  last: number | null;
  mid: number | null;
  bidSize?: number | null;
  askSize?: number | null;
  volume?: number | null;
}

export interface PricesApiResponse {
  source: "data912" | "pyrofex";
  updatedAt: string;
  quotes: Record<string, MarketQuote>;
}

/**
 * Indicador macroeconómico en vivo desde BCRA (/api/macro).
 */
export interface MacroIndicator {
  value: number;
  date: string;
}

export interface MacroApiResponse {
  cer: MacroIndicator;
  tamarTNA: MacroIndicator;
  fxA3500?: MacroIndicator;
  updatedAt: string;
  source?: "bcra" | "fallback";
}

/**
 * Punto mensual del sendero macroeconómico (inflación mensual, TAMAR TNA y devaluación A3500).
 */
export interface MonthlyMacroPoint {
  /** Formato YYYY-MM, ej: "2027-01" */
  month: string;
  /** Inflación mensual esperada en %, ej: 2.0 significa 2.0% mensual */
  inflationMonthlyPct: number;
  /** Tasa TAMAR TNA esperada en %, ej: 25.5 significa 25.5% TNA */
  tamarTNA: number;
  /** Devaluación mensual esperada del TC oficial A3500 en % */
  devalMonthlyPct: number;
}

export interface LongTermAssumptions {
  /** Inflación mensual esperada (%) más allá del horizonte de 12 meses */
  inflationMonthlyPct: number;
  /** Tasa TAMAR TNA esperada (%) más allá del horizonte de 12 meses */
  tamarTNA: number;
  /** Devaluación mensual esperada del TC A3500 (%) más allá del horizonte de 12 meses */
  devalMonthlyPct: number;
}

/**
 * Capa 1 (REM): referencia inmutable de rem_defaults.json.
 */
export interface RemDefaults {
  asOfDate: string;
  referenceLabel: string;
  cerCurrent: number;
  fxA3500Current: number;
  defaultDiscountRateTNA: number;
  defaultDiscountRateUSD: number;
  monthly: MonthlyMacroPoint[];
  longTerm: LongTermAssumptions;
}

/**
 * Capa 2 (Global Editable): copia editable que aplica a todos los bonos sin override.
 */
export interface ScenarioAssumptions {
  cerCurrent: number;
  fxA3500Current: number;
  discountRateTNA: number;
  discountRateUSD: number;
  monthly: MonthlyMacroPoint[];
  longTerm: LongTermAssumptions;
}

export interface MonthlyMacroOverride {
  inflationMonthlyPct?: number;
  tamarTNA?: number;
  devalMonthlyPct?: number;
}

/**
 * Capa 3 (Override por Ticker): pisa únicamente las variables definidas para un bono puntual.
 */
export interface TickerOverride {
  discountRateTNA?: number;
  discountRateUSD?: number;
  cerCurrent?: number;
  fxA3500Current?: number;
  spreadTNA?: number;
  monthlyOverrides?: Record<string, MonthlyMacroOverride>;
  longTerm?: Partial<LongTermAssumptions>;
}

export type OverridesByTicker = Record<string, TickerOverride>;

/**
 * Flujo base definido en el catálogo de bonos (por cada 100 VN).
 */
export interface BaseCashFlow {
  date: string;
  label?: string;
  interest?: number;
  amortization?: number;
  amount?: number;
  realInterest?: number;
  realAmortization?: number;
  realAmount?: number;
  usdAmount?: number;
  isVariableCoupon?: boolean;
  isDualOption?: boolean;
  residualBefore?: number;
}

export interface BondCatalogItem {
  ticker: string;
  tickerMEP?: string;
  tickerCCL?: string;
  name: string;
  type: BondType;
  subType?: string;
  currency: "ARS" | "USD" | "USD_LINKED_ARS";
  law?: string;
  issueDate?: string;
  maturityDate: string;
  dayCount?: string;
  priceUnit: number;
  cerBase?: number;
  cerLagBusinessDays?: number;
  tamarLagBusinessDays?: number;
  /** Promedio aritmético simple histórico de TAMAR TNA (%) desde issueDate - lag hasta historicalTamarAsOf */
  historicalTamarAvgTNA?: number;
  /** Cantidad de días hábiles BCRA observados incluidos en historicalTamarAvgTNA */
  historicalTamarObsDays?: number;
  /** Última fecha incluida en historicalTamarAvgTNA (YYYY-MM-DD) */
  historicalTamarAsOf?: string;
  /** Margen sobre TAMAR en decimal (ej: 0.06 = 6.00% TNA) */
  spreadTNA?: number;
  couponTNA?: number;
  couponFrequency?: string;
  residualPct?: number;
  capitalizationFactor?: number;
  compounding?: string;
  fxReference?: string;
  fxBase?: number;
  accruedValueAtAsOf?: number;
  notes?: string;
  cashflows: BaseCashFlow[];
}

export interface BondsCatalogFile {
  _metadata?: Record<string, unknown>;
  bonds: BondCatalogItem[];
}

export interface DualLegBreakdown {
  shortLabel: string; // "CER" | "TAMAR" | "DL A3500"
  title: string;
  nominalAmount: number;
  presentValue: number;
  detail: string;
}

export interface DualPayoffBreakdown {
  legA: DualLegBreakdown;
  legB: DualLegBreakdown;
  winner: "A" | "B";
  winnerShortLabel: string;
  advantagePct: number; // (max / min - 1) * 100
  advantageNominal: number; // |legA - legB|
  advantagePV: number; // |pvA - pvB|
}

export interface ProjectedCashFlow {
  date: string;
  label: string;
  daysFromSettlement: number;
  nominalPrincipal: number;
  nominalCoupon: number;
  nominalAmount: number;
  projectionDetail: string;
  discountFactor: number;
  presentValue: number;
}

export interface BondValuation {
  bond: BondCatalogItem;
  quoteTicker: string;
  displayCurrency: "ARS" | "USD";
  settlementDate: string;
  source: ScenarioSource;
  effectiveDiscountRateTNA: number;
  effectiveDiscountRateTEA: number;
  effectiveCerCurrent?: number;
  effectiveFxA3500Current?: number;
  effectiveSpreadTNA?: number;
  marketPrice: number | null;
  marketPriceField: "ask" | "mid" | "last" | "bid" | null;
  quote: MarketQuote | null;
  presentValue: number;
  diffARS: number | null;
  upsidePct: number | null;
  bidAskSpreadPct: number | null;
  netEdgeARS: number | null;
  longEdge: number | null;
  longEdgePct: number | null;
  shortEdge: number | null;
  shortEdgePct: number | null;
  isExecutableArbitrage: boolean;
  isExecutableShort: boolean;
  totalNominalFlow: number;
  daysToMaturity: number;
  impliedTEA: number | null;
  impliedTeaAsk: number | null;
  impliedTeaBid: number | null;
  dualPayoff?: DualPayoffBreakdown;
  projectedFlows: ProjectedCashFlow[];
  /** Meses (YYYY-MM) relevantes para proyectar los flujos de este bono */
  relevantMonths: string[];
}
