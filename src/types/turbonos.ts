export type BondType = "FIXED" | "CER" | "TAMAR";

export type PriceMode = "ask" | "mid";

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
  updatedAt: string;
  source?: "bcra" | "fallback";
}

/**
 * Punto mensual del sendero macroeconómico (inflación mensual y TAMAR TNA).
 */
export interface MonthlyMacroPoint {
  /** Formato YYYY-MM, ej: "2027-01" */
  month: string;
  /** Inflación mensual esperada en %, ej: 2.0 significa 2.0% mensual */
  inflationMonthlyPct: number;
  /** Tasa TAMAR TNA esperada en %, ej: 25.5 significa 25.5% TNA */
  tamarTNA: number;
}

export interface LongTermAssumptions {
  /** Inflación mensual esperada (%) más allá del horizonte de 12 meses */
  inflationMonthlyPct: number;
  /** Tasa TAMAR TNA esperada (%) más allá del horizonte de 12 meses */
  tamarTNA: number;
}

/**
 * Capa 1 (REM): referencia inmutable de rem_defaults.json.
 */
export interface RemDefaults {
  asOfDate: string;
  referenceLabel: string;
  cerCurrent: number;
  defaultDiscountRateTNA: number;
  monthly: MonthlyMacroPoint[];
  longTerm: LongTermAssumptions;
}

/**
 * Capa 2 (Global Editable): copia editable que aplica a todos los bonos sin override.
 */
export interface ScenarioAssumptions {
  cerCurrent: number;
  discountRateTNA: number;
  monthly: MonthlyMacroPoint[];
  longTerm: LongTermAssumptions;
}

export interface MonthlyMacroOverride {
  inflationMonthlyPct?: number;
  tamarTNA?: number;
}

/**
 * Capa 3 (Override por Ticker): pisa únicamente las variables definidas para un bono puntual.
 */
export interface TickerOverride {
  discountRateTNA?: number;
  cerCurrent?: number;
  spreadTNA?: number;
  monthlyOverrides?: Record<string, MonthlyMacroOverride>;
  longTerm?: Partial<LongTermAssumptions>;
}

export type OverridesByTicker = Record<string, TickerOverride>;

/**
 * Flujo base definido en el catálogo de bonos (por cada 100 VN).
 */
export interface BaseCashFlow {
  /** Fecha de pago en formato ISO YYYY-MM-DD */
  date: string;
  /** Etiqueta descriptiva del flujo */
  label: string;
  /**
   * - FIXED: amortización/capital fijo en ARS por cada 100 VN
   * - CER: amortización real base por cada 100 VN (se multiplica por CER_proy / cerBase)
   * - TAMAR: amortización de capital base por cada 100 VN
   */
  principal: number;
  /**
   * - FIXED: cupón/interés fijo adicional en ARS por cada 100 VN
   * - CER: cupón real adicional por cada 100 VN (ajustado por CER)
   * - TAMAR: cupón fijo adicional si aplica (generalmente 0; el interés flotante se proyecta)
   */
  coupon: number;
  /** Para TAMAR: indica si este flujo liquida intereses devengados sobre TAMAR + spread */
  paysFloatingInterest?: boolean;
  /** Para TAMAR con cupones periódicos: inicio del período de devengamiento (YYYY-MM-DD) */
  accrualStartDate?: string;
}

export interface BondCatalogItem {
  ticker: string;
  name: string;
  type: BondType;
  issuer: string;
  currency: "ARS";
  issueDate: string;
  maturityDate: string;
  /** Unidad de cotización en mercado (estándar BYMA: 100 VN) */
  quoteUnit: number;
  /** Solo CER: valor del CER base de emisión */
  cerBase?: number;
  /** Solo TAMAR: margen fijo sobre TAMAR en puntos porcentuales de TNA (ej. 3.75) */
  spreadTNA?: number;
  /** Solo TAMAR capitalizable: valor técnico devengado por cada 100 VN a la fecha base */
  accruedValueAtAsOf?: number;
  /** Solo TAMAR: si capitaliza mensualmente intereses hasta el pago */
  capitalizes?: boolean;
  cashFlows: BaseCashFlow[];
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
  settlementDate: string;
  source: ScenarioSource;
  effectiveDiscountRateTNA: number;
  effectiveDiscountRateTEA: number;
  effectiveCerCurrent?: number;
  effectiveSpreadTNA?: number;
  marketPrice: number | null;
  marketPriceField: "ask" | "mid" | "last" | "bid" | null;
  quote: MarketQuote | null;
  presentValue: number;
  diffARS: number | null;
  upsidePct: number | null;
  bidAskSpreadPct: number | null;
  netEdgeARS: number | null;
  isExecutableArbitrage: boolean;
  totalNominalFlow: number;
  daysToMaturity: number;
  impliedTEA: number | null;
  projectedFlows: ProjectedCashFlow[];
  /** Meses (YYYY-MM) relevantes para proyectar los flujos de este bono */
  relevantMonths: string[];
}
