export type BondType =
  | "FIXED"
  | "CER"
  | "TAMAR"
  | "DUAL_CER_TAMAR"
  | "DUAL_TAMAR_DL"
  | "DOLLAR_LINKED"
  | "HARD_DOLLAR"
  | "BOPREAL";

export type PriceMode = "ask" | "mid" | "bid";

export type ScenarioSource = "REM" | "Global" | "Custom";

/**
 * Contrato normalizado de cotización por ticker.
 * Independiente del proveedor (Primary, IOL, Data912 o BYMA).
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
  pctChange?: number | null;
  operationsCount?: number | null;
  /** true si la cotización no vino del feed sino que se derivó (p. ej. especie C desde la D por canje). */
  isDerived?: boolean;
  quoteSource?: "data912" | "bymadata" | "primary" | "iol";
  /** true si la especie no tuvo operaciones/volumen hoy o no tiene puntas bid/ask. */
  isStaleOrIlliquid?: boolean;
  stalenessReason?: "no_volume_today" | "no_two_sided_book" | null;
  /** Hora de la última actualización de la especie (epoch ms o ISO), si el proveedor la informa. */
  quoteTimestamp?: number | string | null;
}

/**
 * Diagnóstico de calidad de una cotización:
 * - FRESH: libro de dos puntas con spread dentro del umbral de la familia.
 * - WIDE: dos puntas pero spread mayor al umbral ("puntas abiertas").
 * - ONE_SIDED: una sola punta con rueda abierta.
 * - CROSSED: bid >= ask.
 * - STALE: rueda abierta sin puntas activas ni volumen, o timestamp vencido.
 * - CLOSED_REF: rueda cerrada; el precio es de cierre o referencia.
 * - MISSING: sin precio utilizable.
 */
export type QuoteQualityStatus =
  | "FRESH"
  | "WIDE"
  | "ONE_SIDED"
  | "CROSSED"
  | "STALE"
  | "CLOSED_REF"
  | "MISSING";

export interface QuoteQuality {
  status: QuoteQualityStatus;
  /** (ask − bid) / mid, solo con ambas puntas > 0 y ask > bid. */
  bidAskSpreadPct: number | null;
  /** Peso para calibrar curvas, en [0, 1]. */
  curveWeight: number;
  excludedFromCurve: boolean;
  /** Motivo breve para tooltip. */
  reason?: string;
}

/** Familia para umbrales de spread: tipos del catálogo soberano más provinciales y ONs. */
export type QuoteQualityFamily = BondType | "PROVINCIAL" | "CORPORATE";

export type CurveCalibrationQuality = "OK" | "DEGRADED";

export interface CurveCalibrationReport {
  calibrationQuality: CurveCalibrationQuality;
  usedTickers: string[];
  excludedTickers: Array<{ ticker: string; reason: string }>;
}

export interface UncatalogedTickerInfo {
  ticker: string;
  last: number | null;
  bid: number | null;
  ask: number | null;
  volume: number | null;
  operationsCount: number | null;
  feed: "arg_bonds" | "arg_notes" | "bymadata";
}

export interface PricesApiResponse {
  /** Fuentes que aportaron precio, unidas con "+" en orden de prioridad (ej. "iol+data912"). */
  source: string;
  updatedAt: string;
  quotes: Record<string, MarketQuote>;
  fallbackUsed?: boolean;
  staleCount?: number;
  uncatalogedTickers?: UncatalogedTickerInfo[];
  /** Salud del feed multi-fuente. Opcional: respuestas viejas o mocks pueden no traerlo. */
  meta?: PriceFeedMeta;
}

/** Fuentes de precios en orden de prioridad; STALE_CACHE = último snapshot válido en memoria. */
export type PriceSourceId = "PRIMARY" | "IOL" | "DATA912" | "BYMA" | "STALE_CACHE";

/** Estado del circuit breaker de un proveedor. */
export type ProviderCircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export interface ProviderHealth {
  source: PriceSourceId;
  state: ProviderCircuitState;
  ok: boolean;
  tickerCount: number;
  latencyMs?: number;
  error?: string;
}

export interface PriceFeedMeta {
  primarySource: PriceSourceId;
  activeSources: PriceSourceId[];
  degraded: boolean;
  degradedReason?: string;
  /** ISO del dato servido (en STALE_CACHE, la hora del snapshot guardado). */
  fetchedAt: string;
  /** % del catálogo configurado con precio utilizable (0 a 100). */
  coveragePct: number;
  providers: ProviderHealth[];
}

export interface DailySeriesPoint {
  date: string;
  value: number;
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
  cerByDate?: Record<string, number>;
  cerLastPublishedDate?: string;
  tamarHistory?: DailySeriesPoint[];
  /** Serie diaria A3500 publicada (Com. A 3500), para liquidar flujos Dólar Linked vencidos */
  fxA3500ByDate?: Record<string, number>;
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
  /**
   * Fecha del relevamiento REM. asOfDate se pisa con la fecha del ancla macro en
   * vivo (CER), así que la antigüedad de las expectativas se mide con este campo.
   */
  remSurveyDate?: string;
  /** Cuándo publicó el BCRA ese relevamiento. */
  remPublishedDate?: string;
  /** De dónde sale cada tramo del sendero. */
  methodology?: string;
  cerCurrent: number;
  fxA3500Current: number;
  /** Última TAMAR observada (TNA %). El sendero mensual es expectativa; esto es dato. */
  tamarCurrent?: number;
  /**
   * IPC de meses anteriores al sendero (YYYY-MM → % mensual): el publicado por el INDEC o, si
   * todavía no salió, el que esperaba el REM. El CER de hoy capitaliza el de hace uno o dos meses.
   */
  ipcByMonth?: Record<string, number>;
  cerAsOfDate?: string;
  tamarAsOfDate?: string;
  fxA3500AsOfDate?: string;
  cerByDate?: Record<string, number>;
  cerLastPublishedDate?: string;
  tamarHistory?: DailySeriesPoint[];
  /** Serie diaria A3500 publicada (Com. A 3500), para liquidar flujos Dólar Linked vencidos */
  fxA3500ByDate?: Record<string, number>;
  defaultDiscountRateTNA: number;
  defaultDiscountRateUSD: number;
  monthly: MonthlyMacroPoint[];
  longTerm: LongTermAssumptions;
}

export type DiscountCurveMode = "flat" | "market_curve" | "fisher_real";

export type MarketDevalSource = "dl" | "rofex";

export interface MarketImpliedCurvesMeta {
  fixedCount: number;
  cerCount: number;
  dlCount: number;
  tamarCount: number;
  rofexCount: number;
  devalSourceRequested: MarketDevalSource;
  devalSourceUsed: "dl" | "rofex" | "rem";
  inflationSourceUsed: "cer_vs_fixed" | "rem";
  tamarSourceUsed: "tamar_bonds" | "fixed_proxy" | "rem";
  hasLiveMarketData: boolean;
}

export interface MarketImpliedCurvesResult {
  monthly: MonthlyMacroPoint[];
  longTerm: LongTermAssumptions;
  meta: MarketImpliedCurvesMeta;
}

export type StrategyFxBasis = "a3500" | "mep" | "ccl";

export type ScenarioPresetId =
  | "rem_base"
  | "desinflacion"
  | "rebrote_inflacion"
  | "salto_cambiario"
  | "compresion_embi";

/**
 * Capa 2 (Global Editable): copia editable que aplica a todos los bonos sin override.
 */
export interface ScenarioAssumptions {
  cerCurrent: number;
  fxA3500Current: number;
  discountRateTNA: number;
  discountRateUSD: number;
  discountCurveMode?: DiscountCurveMode;
  marketDevalSource?: MarketDevalSource;
  targetRealRatePct?: number;
  /** Prima sobre TAMAR forward del empalme largo de la curva en pesos (pb, default 200). */
  longEndSpreadBps?: number;
  mepBrechaTarget12mPct?: number;
  monthly: MonthlyMacroPoint[];
  longTerm: LongTermAssumptions;
}

export interface GlobalScenarioOverrides {
  discountRateTNA?: number;
  discountRateUSD?: number;
  cerCurrent?: number;
  fxA3500Current?: number;
  discountCurveMode?: DiscountCurveMode;
  marketDevalSource?: MarketDevalSource;
  targetRealRatePct?: number;
  longEndSpreadBps?: number;
  /** Nombre anterior de longEndSpreadBps: se lee para compatibilidad y no se vuelve a escribir. */
  longTermTamarSpreadBps?: number;
  mepBrechaTarget12mPct?: number;
  monthly?: Record<string, MonthlyMacroOverride>;
  longTerm?: Partial<LongTermAssumptions>;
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
  usdInterest?: number;
  usdAmortization?: number;
  isVariableCoupon?: boolean;
  isDualOption?: boolean;
  residualBefore?: number;
  /**
   * Inicio del devengamiento cuando el período no es el regular (primer cupón largo o corto).
   * Si falta, el período arranca en el cupón anterior.
   */
  accrualStart?: string;
}

export interface EmbeddedPutOption {
  date: string;
  strikePrice: number;
  description?: string;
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
  /**
   * Indenture de los Globales Ley NY. "2005": GD38/GD41, CACs más exigentes (85% agregado y 66,67% por serie);
   * "2016": GD29/GD30/GD35/GD46 (66,67% agregado y 50% por serie).
   */
  indenture?: "2005" | "2016";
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
  /**
   * Valor residual (% del nominal) al corte del catálogo. En bonos con capitalización
   * (DICP, DIP0, CUAP) está expresado sobre el nominal capitalizado, no sobre los 100 VN
   * originales: DICP 75 ⇒ quedan 75% de un nominal que ya capitalizó (capitalizationFactor),
   * por eso las amortizaciones reales futuras suman más de 75 por cada 100 VN. Los motores
   * no deben usarlo como principal remanente: el residual se calcula sumando las
   * amortizaciones futuras de los flujos (ver projectedFlows).
   */
  residualPct?: number;
  capitalizationFactor?: number;
  compounding?: string;
  fxReference?: string;
  fxBase?: number;
  accruedValueAtAsOf?: number;
  embeddedPut?: EmbeddedPutOption;
  /**
   * Días hábiles argentinos entre la fecha de registro y la fecha de pago ajustada
   * (Following). Por defecto 1 (Caja de Valores): cobra quien tiene los títulos
   * acreditados al cierre del día hábil anterior al pago. Cargar solo con el
   * prospecto verificado del ticker.
   */
  recordDateLagBdays?: number;
  /**
   * Días corridos entre la fecha de registro y la fecha de pago contractual, para
   * indentures (Ley NY, ONs) que definen el registro en días calendario. Si está
   * presente prevalece sobre recordDateLagBdays.
   */
  recordDateLagCalendarDays?: number;
  notes?: string;
  cashflows: BaseCashFlow[];
}

export interface BondsCatalogFile {
  _metadata?: Record<string, unknown>;
  bonds: BondCatalogItem[];
}

/** matured_bonds.json: lo que salió de los catálogos después de su último pago. */
export interface MaturedBondsFile {
  _metadata?: Record<string, unknown>;
  bonds: BondCatalogItem[];
  corporate: CorporateBondItem[];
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
  paymentDate?: string;
  /** Fecha de registro del flujo (ver couponCutEngine). */
  recordDate?: string;
  /** true si la liquidación de la valuación ya no cobra este flujo (ex-cupón). */
  exCoupon?: boolean;
  label: string;
  daysFromSettlement: number;
  nominalPrincipal: number;
  nominalCoupon: number;
  nominalAmount: number;
  projectionDetail: string;
  discountFactor: number;
  presentValue: number;
  /** CER (y pata CER de duales): fecha de referencia = pago − lag hábil. */
  cerRefDate?: string;
  /** CER aplicado al flujo. */
  cerValue?: number;
  /** Dato oficial publicado por el BCRA o proyección por escalón 16→15. */
  cerSource?: "BCRA_PUBLISHED" | "PROJECTED_16_15";
}

export type UsdPriceBasis = "mep" | "ccl";

export type UsdYieldConvention = "tea" | "sa";

/** Unidad en que se muestran las tasas nominales en pesos (tasa fija, TAMAR y duales). */
export type ArsYieldMetric = "tna" | "tem" | "tea";

export type YieldUnit = UsdYieldConvention | ArsYieldMetric;

export interface RateShockResult {
  minus200: number;
  minus100: number;
  minus50: number;
  plus50: number;
  plus100: number;
  plus200: number;
}

/**
 * Estado de corte entre Contado Inmediato (ciDate) y 24 hs (t1Date):
 * - NONE: ningún flujo corta entre los dos plazos ni está ya ex y pendiente de pago.
 * - CUTS_TODAY_IN_CI: ciDate <= recordDate < t1Date; CI cobra el flujo y 24 hs opera ex.
 * - EX_COUPON_BOTH: recordDate < ciDate y el pago todavía no se hizo; ambos plazos ex.
 */
export type CouponCutoffStatusCode = "NONE" | "CUTS_TODAY_IN_CI" | "EX_COUPON_BOTH";

export interface CouponCutFlow {
  /** Fecha contractual del flujo (catálogo). */
  contractualDate: string;
  /** Fecha de pago ajustada con Following en días hábiles argentinos. */
  adjustedPaymentDate: string;
  /** Fecha de registro: cobra quien liquida a más tardar este día. */
  recordDate: string;
  /** Renta por 100 VN originales, en `currency`. null si no se pudo proyectar. */
  interest: number | null;
  /** Amortización por 100 VN originales, en `currency`. null si no se pudo proyectar. */
  amortization: number | null;
  /** Total por 100 VN originales, en `currency`. null si no se pudo proyectar. */
  total: number | null;
  currency: "ARS" | "USD" | null;
  /** true si el monto sale de una proyección (CER, TAMAR, A3500) y no es fijo. */
  isProjected: boolean;
}

export interface CouponCutoffStatus {
  status: CouponCutoffStatusCode;
  tradeDate: string;
  ciDate: string;
  t1Date: string;
  /** Flujos afectados por el estado (vacío en NONE). */
  cutFlows: CouponCutFlow[];
}

export interface BondValuation {
  bond: BondCatalogItem;
  quoteTicker: string;
  displayCurrency: "ARS" | "USD";
  settlementDate: string;
  source: ScenarioSource;
  effectiveDiscountRateTNA: number;
  effectiveDiscountRateTEA: number;
  discountCurveModeUsed?: DiscountCurveMode;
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
  isAnomalousQuote?: boolean;
  /** Valor contra una curva extrapolada: el desvío es informativo, no operable. */
  isExtrapolatedValue?: boolean;
  totalNominalFlow: number;
  daysToMaturity: number;
  /** Presente cuando plazo, tasa y duration están medidos al PUT del tenedor (ver putHorizon.ts). */
  putHorizon?: {
    date: string;
    flows: Array<{ daysFromSettlement: number; nominalAmount: number }>;
    maturityTeaPct: number | null;
    maturityDays: number;
    /** Con la curva del escenario, el día del PUT seguir vale menos que el strike. */
    exerciseExpected: boolean;
  };
  impliedTEA: number | null;
  impliedTeaAsk: number | null;
  impliedTeaBid: number | null;
  macaulayDuration: number | null;
  modifiedDuration: number | null;
  convexity: number | null;
  dv01: number | null;
  impliedTEM: number | null;
  impliedTNA: number | null;
  impliedTirSA: number | null;
  realTIR: number | null;
  usdOfficialTIR: number | null;
  accruedInterest: number | null;
  technicalValue: number | null;
  cleanPrice: number | null;
  parityPct: number | null;
  currentYieldPct: number | null;
  /** Cupones por año al ritmo del que corre; en un cupón largo o corto no es el regular. */
  couponsPerYear: number;
  edgeBps: number | null;
  edgePerDuration: number | null;
  bidDepthMoney: number | null;
  askDepthMoney: number | null;
  tradedVolumeMoney: number | null;
  rateShocks?: RateShockResult;
  dualPayoff?: DualPayoffBreakdown;
  /** VP de los flujos sin opcionalidad; presentValue = straight + opción embebida. */
  straightPresentValue?: number;
  /** Valor presente de la opción embebida incluida en presentValue (0 si no tiene). */
  embeddedOptionValuePV?: number;
  embeddedOptionKind?: "dual_time_value" | "holder_put" | null;
  projectedFlows: ProjectedCashFlow[];
  /**
   * Flujos con pago futuro que la liquidación ya no cobra (settlementDate > recordDate):
   * proyectados con la misma lógica que projectedFlows pero fuera del VP.
   */
  exCouponFlows?: ProjectedCashFlow[];
  /**
   * Flujos con pago posterior a la fecha de valuación pero en o antes de la próxima rueda
   * (hoy no hábil): ninguna liquidación los cobra, la tenencia registrada sí. Fuera del VP
   * y de exCouponFlows; los usa el calendario de cobros de cartera.
   */
  pendingPaymentFlows?: ProjectedCashFlow[];
  /** Flujos que se pagan en la fecha de valuación: ya no son de quien compra hoy. Van en la agenda de Macro. */
  paidTodayFlows?: ProjectedCashFlow[];
  /** Estado de corte entre CI (fecha de valuación) y la liquidación de la valuación. */
  couponCutoff?: CouponCutoffStatus;
  /** Calidad de la cotización usada para valuar (mismo diagnóstico para todas las vistas). */
  quoteQuality?: QuoteQuality;
  /**
   * Bonos CER y duales CER: último dato de la serie diaria BCRA (null sin serie). Con
   * serie, el override de CER spot no cambia la valuación.
   */
  cerAnchoredUntil?: string | null;
  /** Meses (YYYY-MM) relevantes para proyectar los flujos de este bono */
  relevantMonths: string[];
}

export interface LiveFxSnapshot {
  mep: number | null;
  ccl: number | null;
  canjePct: number | null;
  brechaMepPct: number | null;
  brechaCclPct: number | null;
  mepPctChange: number | null;
  cclPctChange: number | null;
  sourceTicker: string | null;
}

export interface CurvePoint {
  x: number;
  y: number;
}

export interface CurveFitResult {
  points: CurvePoint[];
  predict: (x: number) => number | null;
  spreadBpsByTicker: Record<string, number>;
}

export interface ForwardMatrixCell {
  fromTicker: string;
  toTicker: string;
  daysDiff: number;
  forwardTemPct: number;
}

export interface LecapForwardMatrix {
  orderedTickers: string[];
  consecutiveForwardByTicker: Record<string, number | null>;
  matrix: Record<string, Record<string, ForwardMatrixCell>>;
}

export interface ProvincialBondItem {
  ticker: string;
  tickerMEP?: string;
  tickerCCL?: string;
  name: string;
  province: string;
  /** En qué moneda cotiza el ticker principal, no en cuál paga el bono. */
  currency: "ARS" | "USD";
  maturityDate?: string;
  law?: string;
  issueDate?: string;
  dayCount?: "30/360";
  /** Tasa nominal anual desde cada fecha. Los flujos ya la tienen aplicada. */
  couponSteps?: Array<{ from: string; tnaPct: number }>;
  /** Cada 100 de valor nominal original, en dólares y con fecha contractual. Solo con el documento de emisión leído. */
  cashflows?: BaseCashFlow[];
  /** Norma o prospecto de donde salen el vencimiento y los flujos. */
  termsSource?: { label: string; url: string };
}

export interface CrossCurveBondMetrics {
  ticker: string;
  spreadVsCurveBps: number | null;
  forwardToNextPct: number | null;
  breakevenPct: number | null;
  spreadVsFixedPct: number | null;
  dualSwitchCondition?: string;
  dualSwitchThresholdPct?: number | null;
  legislationSpreadBps?: number | null;
  /** TAMAR y duales: margen sobre TAMAR que paga el precio de hoy (TNA, %). */
  marketMarginPct?: number | null;
  /** Duales CER/TAMAR: TIR real si al vencimiento paga la pata CER. */
  cerLegRealPct?: number | null;
}

export interface SovereignCurveStats {
  medianTirPct: number | null;
  medianDuration: number | null;
  medianParityPct: number | null;
  totalVolumeARS: number;
  shortLegTirPct: number | null;
  longLegTirPct: number | null;
  medianLegislationSpreadBps: number | null;
}

export type FamilyKey =
  | "SOBERANOS"
  | "BOPREAL"
  | "PROVINCIALES"
  | "CORPORATES"
  | "FIXED"
  | "TAMAR"
  | "DUAL"
  | "CER"
  | "DL";

export interface CrossCurveAnalytics {
  metricsByTicker: Record<string, CrossCurveBondMetrics>;
  fixedTemCurve: CurveFitResult;
  fixedTeaCurve: CurveFitResult;
  cerRealCurve: CurveFitResult;
  sovereignArgCurve: CurveFitResult;
  sovereignNyCurve: CurveFitResult;
  boprealCurve: CurveFitResult;
  tamarCurve: CurveFitResult;
  dualCurve: CurveFitResult;
  dlCurve: CurveFitResult;
  lecapForwards: LecapForwardMatrix;
  cerConsecutiveForwards: Record<string, number | null>;
  sovereignStats: SovereignCurveStats;
  headlinesByFamily: Record<FamilyKey, string>;
}

export type CalculatorSpecies = "mep" | "ccl" | "ars";

export type SensitivityMode = "yield" | "price";

export interface CalculatorPricingFlow {
  date: string;
  paymentDate: string;
  daysFromSettlement: number;
  amount: number;
  principal: number;
  coupon: number;
  label: string;
}

export interface PaybackBarItem {
  date: string;
  paymentDate: string;
  label: string;
  daysFromSettlement: number;
  amount: number;
  recoveryAmount: number;
  profitAmount: number;
  cumulativeBefore: number;
  cumulativeAfter: number;
  isFirst: boolean;
  isPaybackFlow: boolean;
}

export interface BondPaybackSummary {
  nextPaymentDays: number | null;
  nextPaymentDate: string | null;
  nextPaymentAmountPer100: number | null;
  nextPaymentRecoveryPer100: number | null;
  nextPaymentForPosition: number | null;
  paybackDate: string | null;
  paybackDays: number | null;
  paybackYears: number | null;
  totalNominalPer100: number;
  totalReturnPer100Invested: number | null;
  bars: PaybackBarItem[];
}

export interface BondCalculatorSnapshot {
  species: CalculatorSpecies;
  quoteTicker: string;
  currency: "ARS" | "USD";
  fxApplied: number | null;
  yieldMode: "tea" | "real_cer" | "usd_a3500";
  yieldConvention: YieldUnit;
  yieldLabel: string;
  pricePer100: number;
  /**
   * false si el solver no encontró TIR para el precio (precio fuera de rango para los
   * flujos). Los campos de TIR quedan en 0 por compatibilidad y la UI muestra "—";
   * duration, convexidad y DV01 vienen en null.
   */
  yieldSolved: boolean;
  yieldTeaPct: number;
  yieldSaPct: number;
  displayYieldPct: number;
  temPct: number;
  tnaPct: number;
  accruedInterest: number;
  technicalValue: number | null;
  cleanPrice: number;
  parityPct: number | null;
  currentYieldPct: number | null;
  macaulayDuration: number | null;
  modifiedDuration: number | null;
  convexity: number | null;
  dv01: number | null;
  nominalVN: number;
  investmentAmount: number;
  totalNominalForPosition: number;
  payback: BondPaybackSummary;
}

export interface SensitivityRow {
  isBase: boolean;
  deltaBps: number;
  deltaPricePct: number;
  yieldPct: number;
  yieldTeaPct: number;
  exactPrice: number;
  approxPrice: number;
  convexityDiff: number;
  pnlPosition: number;
  pnlPct: number;
}

export interface ReinvestmentRow {
  label: string;
  reinvestRatePct: number;
  terminalValuePer100: number;
  realizedYieldPct: number;
  isBaseTir: boolean;
}

export interface HorizonReturnResult {
  horizonDays: number;
  exitDateISO: string;
  targetPrice: number;
  defaultConstantYieldPrice: number;
  exitImpliedYieldPct: number | null;
  pricePnl: number;
  couponsCollected: number;
  couponsCount: number;
  totalPnl: number;
  simpleReturnPct: number;
  annualizedTeaPct: number | null;
  isPastMaturity: boolean;
}

export interface DiscountCurveNode {
  days: number;
  years: number;
  spotTeaPct: number;
  source: "lecap" | "tamar_splice" | "fisher" | "flat" | "usd_ny" | "usd_arg";
}

export interface DiscountTermStructureSummary {
  mode: DiscountCurveMode;
  argLawSpreadBps: number;
  /** Prima anual de la Ley ARG sobre la curva NY antes y después del cambio de gobierno (pb). */
  argLawStep?: { date: string; beforeBps: number; afterBps: number } | null;
  /** z-spread de BOPREAL sobre la curva NY (solo en market_curve) */
  boprealSpreadBps?: number;
  usdNyCurveMethod?: "nelson_siegel" | "regression" | "flat";
  maxLecapDays: number;
  /** Plazo (días desde liquidación) de T_cut: último nodo LECAP/BONCAP líquido. null sin curva de mercado. */
  extrapolationStartDays?: number | null;
  /** Fecha de T_cut (YYYY-MM-DD). */
  extrapolationStartDate?: string | null;
  /** Ticker del último nodo líquido incluido tras el filtro de calidad. */
  lastLiquidMarketTicker?: string | null;
  /** Prima efectiva del empalme largo sobre TAMAR forward (pb): mercado + ajuste del escenario. */
  longEndSpreadBps?: number;
  /** Prima de mercado entre T_cut y el último TAMAR (pb). null si no hay con qué inferirla. */
  marketLongEndSpreadBps?: number | null;
  /** Prima efectiva después del último TAMAR, según los duales CER/TAMAR (pb). */
  longEndFarSpreadBps?: number | null;
  longEndFarFrom?: string | null;
  /** Bonos que fijan el tramo largo en pesos: casi no muestran upside propio. */
  longEndAnchorTickers?: string[];
  arsPoints: DiscountCurveNode[];
  usdNyPoints: DiscountCurveNode[];
  usdArgPoints: DiscountCurveNode[];
  summaryLabel: string;
  /** Calibración de la curva en pesos (LECAP/BONCAP), solo en market_curve. */
  arsCalibration?: CurveCalibrationReport;
  /** Calibración de la curva USD Ley NY (Nelson-Siegel), solo en market_curve. */
  usdCalibration?: CurveCalibrationReport;
  /** Calidad del ajuste Nelson-Siegel de la curva USD Ley NY (null sin ajuste NS). */
  usdFitMetrics?: NelsonSiegelFitMetrics | null;
  /** Error en TIR (pb, mercado − modelo) de cada Global usado en el ajuste NS. */
  usdFitResidualBpsByTicker?: Record<string, number>;
}

export interface ScenarioPresetDefinition {
  id: ScenarioPresetId;
  label: string;
  shortDescription: string;
  build: (rem: RemDefaults, liveFx: LiveFxSnapshot) => ScenarioAssumptions;
}

export interface BreakevenInflationRow {
  ticker: string;
  maturityDate: string;
  daysToMaturity: number;
  /** Plazo al que se compara: el vencimiento, o la duration si el bono paga cupones. */
  horizonDays: number;
  realTirPct: number;
  fixedRefTeaPct: number;
  fixedRefSource: "fixed_curve" | "tamar_splice";
  beiTeaPct: number;
  beiMonthlyPct: number;
  scenarioAvgIpcMonthlyPct: number;
  gapMonthlyPct: number;
  signal: "CER" | "FIXED" | "NEUTRAL";
  /** El CER del pago final ya se conoce: la implícita no es una expectativa. */
  cerFixed: boolean;
}

export interface ImpliedDevalRow {
  ticker: string;
  maturityDate: string;
  daysToMaturity: number;
  usdOfficialTirPct: number;
  arsRefTeaPct: number;
  arsRefSource: "fixed_curve" | "tamar_splice";
  impliedDevalTeaPct: number;
  impliedDevalMonthlyPct: number;
  impliedFxAtMaturity: number;
  scenarioAvgDevalMonthlyPct: number;
  scenarioFxAtMaturity: number;
  gapMonthlyPct: number;
  signal: "DL" | "FIXED" | "NEUTRAL";
}

export interface CarryTradeRow {
  ticker: string;
  quoteTicker: string;
  bondType: BondType;
  maturityDate: string;
  daysToMaturity: number;
  /** El plazo y la fecha son los del PUT del tenedor, no los del vencimiento final. */
  toPut?: boolean;
  marketPrice: number;
  impliedArsTeaPct: number;
  impliedArsTemPct: number;
  spotFx: number;
  breakevenFx: number;
  cushionVsSpotPct: number;
  projectedFxAtMaturity: number;
  marginVsScenarioPct: number;
  projectedUsdDirectPct: number;
  projectedUsdTeaPct: number;
}

export interface StrategiesAnalytics {
  /** Contra qué se compara el mercado: el REM o el escenario cargado por el usuario. */
  benchmark: "rem" | "scenario";
  beiRows: BreakevenInflationRow[];
  devalRows: ImpliedDevalRow[];
  carryRows: CarryTradeRow[];
  fxBasis: StrategyFxBasis;
  spotFxUsed: number;
  currentBrechaPct: number;
  targetBrecha12mPct: number;
  headlineBei: string;
  headlineDeval: string;
  headlineCarry: string;
}

export interface DualOptionVolConfig {
  volCerPct: number;
  volTamarPct: number;
  volDlPct: number;
  corrCerTamar: number;
  corrDlTamar: number;
}

export interface DualOptionPricing {
  legALabel: string;
  legBLabel: string;
  legAPV: number;
  legBPV: number;
  intrinsicPV: number;
  timeValuePV: number;
  totalOptionPV: number;
  timeValuePctOfIntrinsic: number;
  timeValuePctOfMarket: number | null;
  deltaLegA: number;
  deltaLegB: number;
  probLegAWins: number;
  spreadVolPct: number;
  volAPct: number;
  volBPct: number;
  correlation: number;
  yearsToMaturity: number;
  /** Supuestos y bandas de valor tiempo por correlación (±0,25) y volatilidad (±5 pp). */
  transparency?: ModelTransparency;
}

export interface EmbeddedPutAnalysis {
  putDate: string;
  putPaymentDate: string;
  daysToPut: number;
  /** Cobros si se ejerce: los cupones hasta el PUT y el strike. */
  putFlows: Array<{ daysFromSettlement: number; nominalAmount: number }>;
  strikePrice: number;
  ytmPct: number | null;
  ytpPct: number | null;
  ytwPct: number | null;
  ytbPct: number | null;
  mdToMaturity: number | null;
  mdToPut: number | null;
  isPutInTheMoney: boolean;
  recommendedExercise: "PUT" | "HOLD_TO_MATURITY";
  putFloorValuePV: number;
  pvToMaturity: number;
  pvToPut: number;
  description?: string;
  /** Supuestos y banda del valor de la opción por volatilidad de tasa (±5 pp). */
  transparency?: ModelTransparency;
}

export type CostProfileId = "institucional" | "activa" | "minorista";

export interface ExecutionCostConfig {
  brokerFeeBps: number;
  bymaFeeBps: number;
  /** Suma 21% de IVA sobre la comisión del broker (los derechos BYMA de títulos están exentos). */
  ivaOnBroker?: boolean;
  shortBorrowTnaPct: number;
  shortHorizonDays: number;
}

export interface NetExecutionMetrics {
  totalOneWayBps: number;
  effectiveAsk: number | null;
  effectiveBidRotate: number | null;
  netLongEdge: number | null;
  netLongEdgePct: number | null;
  isNetLongExecutable: boolean;
  netRotateEdge: number | null;
  netRotateEdgePct: number | null;
  isNetRotateExecutable: boolean;
  borrowCostPct: number;
  netShortWithBorrowPct: number | null;
  isNetShortExecutable: boolean;
}

export type SwitchSizingMode = "cash_neutral" | "dv01_neutral";

export interface SwitchSimulationResult {
  sellTicker: string;
  buyTicker: string;
  sellQuoteTicker: string;
  buyQuoteTicker: string;
  sellCurrency: "ARS" | "USD";
  buyCurrency: "ARS" | "USD";
  fxConversionUsed: number | null;
  sizingMode: SwitchSizingMode;
  nominalSellVN: number;
  nominalBuyVN: number;
  switchRatio: number;
  sellBidGross: number;
  sellBidNet: number;
  buyAskGross: number;
  buyAskNet: number;
  sellGrossProceeds: number;
  sellNetProceeds: number;
  buyGrossCost: number;
  buyNetCost: number;
  cashDeltaInBuyCurrency: number;
  totalFeesInBuyCurrency: number;
  totalFrictionBps: number;
  sellYieldPct: number | null;
  buyYieldPct: number | null;
  yieldPickupGrossBps: number | null;
  yieldPickupNetBps: number | null;
  yieldMetricLabel: string;
  netPvGainInBuyCurrency: number;
  netPvGainPct: number;
  deltaModDuration: number | null;
  deltaParityPct: number | null;
  maxExecutableSellVN: number | null;
  maxExecutableMoneySell: number | null;
  limitingLeg: "sell_bid" | "buy_ask" | "unknown";
  exceedsTopOfBook: boolean;
}

export interface MaturityYearBucket {
  year: number;
  capitalUsdM: number;
  interestUsdM: number;
  totalUsdM: number;
}

/** Un pago en dólares de un bono del catálogo. */
export interface PaymentScheduleRow {
  date: string;
  contractualDate: string;
  ticker: string;
  isBopreal: boolean;
  /** En millones. null sin el monto en circulación. */
  stockAmountUsdM: number | null;
}

export interface MaturitiesAnalytics {
  byYear: MaturityYearBucket[];
  scheduleRows: PaymentScheduleRow[];
  totalCapitalUsdM: number;
  totalInterestUsdM: number;
  next12mUsdM: number;
  lastPaymentDate: string | null;
}

export interface VolumeFamilyBucket {
  key: string;
  label: string;
  color: string;
  volumeArsM: number;
  shareExAl30Pct: number;
  bondCount: number;
  operationsCount: number;
}

export interface TopVolumeBondRow {
  ticker: string;
  familyLabel: string;
  color: string;
  volumeArsM: number;
  volumeUsdM: number | null;
  pctChange: number | null;
  operationsCount: number | null;
  isAl30: boolean;
}

export interface VolumeAnalytics {
  families: VolumeFamilyBucket[];
  totalExAl30ArsM: number;
  al30TotalArsM: number;
  al30Breakdown: { arsM: number; mepM: number; cclM: number };
  grandTotalArsM: number;
  al30ShareOfGrandTotalPct: number;
  /** Las 20 especies más operadas (para mostrar). */
  topBonds: TopVolumeBondRow[];
  /** Volumen en millones de ARS de todos los bonos del catálogo que operaron, por ticker. */
  volumeArsMByTicker: Record<string, number>;
  headline: string;
}

// ============================================================
// Fase 6 — Históricos, Licitaciones, Ecosistema Pro y Cartera
// ============================================================

export type HistoryRange = "1M" | "3M" | "6M" | "1A";

export interface HistoricalPoint {
  date: string;
  price: number | null;
  yieldPct: number | null;
  spreadVsCurveBps: number | null;
  volumeArsM: number | null;
  /**
   * false = precio en vivo de hoy, todavía sin guardar como cierre: se dibuja, pero no entra
   * en percentil, VaR ni volumen. undefined o true = rueda guardada.
   */
  isReal?: boolean;
}

export interface BondHistoryStats {
  ticker: string;
  minYield1Y: number | null;
  maxYield1Y: number | null;
  currentYield: number | null;
  percentile1Y: number | null;
  var95DailyPct: number | null;
  ggalVar95DailyPct: number;
  /** false = VaR de GGAL de referencia, por falta de ruedas reales. */
  ggalVar95IsReal?: boolean;
  avgVolume20dArsM: number | null;
  relativeVolume20d: number | null;
  sparkline: number[];
  source: "kv_cron" | "local_store" | "none";
  /** Cantidad de ruedas guardadas (snapshots) usadas para percentil, VaR y volumen relativo. */
  realPoints: number;
}

export interface DailySnapshotBondEntry {
  price: number | null;
  yieldPct: number | null;
  spreadVsCurveBps: number | null;
  volumeArsM: number | null;
  /** Diferencia entre puntas al cierre, en % del precio medio. Sin el campo si no había dos puntas. */
  bidAskPct?: number;
}

export interface DailyMarketSnapshot {
  date: string;
  capturedAt: string;
  mep: number | null;
  ccl: number | null;
  embiBps: number | null;
  caucion1dTna: number | null;
  ggalPctChange: number | null;
  familyVolumesArsM: Record<string, number>;
  bonds: Record<string, DailySnapshotBondEntry>;
}

/** Una especie de ON en dólares (D = MEP, C = cable) al cierre. Los campos sin dato se omiten. */
export interface CorporateSnapshotEntry {
  /** Último operado en la rueda, c/100 VN y con interés corrido. */
  last?: number;
  bid?: number;
  ask?: number;
  /** Valor nominal operado, como lo informa Data912. */
  volume?: number;
  /** Precio usado para la TIR: punto medio con puntas cerradas, si no el último. Solo ONs del catálogo. */
  price?: number;
  teaPct?: number;
  worstTeaPct?: number;
  duration?: number;
  /** TIR semestral menos Treasury al plazo medio; solo con la curva oficial. */
  ustSpreadBps?: number;
}

export interface DailyCorporateSnapshot {
  date: string;
  capturedAt: string;
  /** Fecha de la curva del Tesoro usada en los spreads; null si no se pudo leer. */
  ustAsOf: string | null;
  species: Record<string, CorporateSnapshotEntry>;
}

/** Cierre de una rueda guardada: lo que no es de un bono en particular. */
export interface MarketHistoryPoint {
  date: string;
  mep: number | null;
  ccl: number | null;
  caucion1dTna: number | null;
}

export interface HistoryApiResponse {
  backend: "kv_cron" | "local_store" | "none";
  snapshotDays: number;
  updatedAt: string;
  ggalVar95DailyPct: number;
  /** true si sale de los retornos diarios de GGAL guardados; false si es la referencia estática. */
  ggalVar95IsReal?: boolean;
  familyAvgVolume20dArsM: Record<string, number>;
  /** "real" si el promedio de 20 ruedas sale de snapshots; "reference" si son anclas estáticas. */
  familyAvgVolumeSource?: "real" | "reference";
  statsByTicker: Record<string, BondHistoryStats>;
  seriesByTicker: Record<string, HistoricalPoint[]>;
  /** MEP, CCL y caución a 1 día del último año. Vacía si no hay historia guardada. */
  marketSeries?: MarketHistoryPoint[];
}

export interface TreasuryAuctionInstrument {
  ticker: string;
  maturityDate: string;
  family: "FIXED" | "CER" | "DOLLAR_LINKED" | "TAMAR";
  awardedBillionsArs: number;
  cutoffRatePct: number;
  cutoffRateType: "TEA" | "TEM" | "REAL" | "USD_DL";
  isNew?: boolean;
}

export interface TreasuryAuction {
  id: string;
  date: string;
  settlementDate: string;
  label: string;
  offeredBillionsArs: number;
  awardedBillionsArs: number;
  maturingBillionsArs: number;
  /** Comunicado de resultados de la Secretaría de Finanzas. */
  sourceUrl?: string;
  /** Aclaración sobre qué vencimientos cuenta el rollover. */
  rolloverNote?: string;
  instruments: TreasuryAuctionInstrument[];
}

export interface AuctionInstrumentEnriched extends TreasuryAuctionInstrument {
  secondaryRatePct: number | null;
  vsMarketBps: number | null;
  cutoffDisplayLabel: string;
}

export interface AuctionAnalytics {
  auction: TreasuryAuction;
  rolloverPct: number;
  bidToCover: number;
  mixByFamily: Array<{
    family: "FIXED" | "CER" | "DOLLAR_LINKED" | "TAMAR";
    label: string;
    color: string;
    awardedBillionsArs: number;
    sharePct: number;
  }>;
  groupedInstruments: Array<{
    family: "FIXED" | "CER" | "DOLLAR_LINKED" | "TAMAR";
    label: string;
    color: string;
    awardedBillionsArs: number;
    sharePct: number;
    rateNote: string;
    rows: AuctionInstrumentEnriched[];
  }>;
  headline: string;
}

export interface UstCurvePoint {
  years: number;
  label: string;
  yieldPct: number;
}

/** Curva par del Tesoro de EE.UU. con su procedencia. */
export interface UstCurve {
  points: UstCurvePoint[];
  source: "US_TREASURY_OFFICIAL" | "STATIC_FALLBACK";
  /** Rueda a la que corresponde la curva (YYYY-MM-DD). */
  asOfDate: string;
}

/** Escalón de rescate a opción del emisor: desde `from` y hasta el siguiente, a `pricePct`% del residual. */
export interface CorporateCallStep {
  from: string;
  /** Precio limpio, en % del capital residual; el interés corrido se paga aparte. */
  pricePct: number;
}

/** Rescate a opción del emisor, según el prospecto. No incluye rescates por impuestos ni cambio de control. */
export interface CorporateCallTerms {
  /** Del más cercano al más lejano; el precio no sube. Vacío: se leyó el aviso y el emisor no puede rescatarla a su opción. */
  steps: CorporateCallStep[];
  /** Antes del primer escalón solo se puede rescatar compensando al tenedor (Treasury + spread). */
  makeWholeBeforeFirst?: boolean;
  /** Preaviso mínimo en días hábiles. Si el prospecto no se leyó completo, se asume DEFAULT_CALL_NOTICE_BDAYS. */
  minNoticeBdays?: number;
  /** Preaviso mínimo en días corridos, como lo fijan las emisiones internacionales. Prevalece sobre el de días hábiles. */
  minNoticeDays?: number;
  source: string;
  /** Documento de la CNV donde se leyó. */
  sourceUrl?: string;
}

/** Documento del que salió la fecha de registro de una ON. */
export interface CorporateRecordDateSource {
  label: string;
  url: string;
  /** El documento se contradice: no hay plazo cargado y se cuenta qué dice. */
  conflict?: string;
}

/** Dónde paga una ON: de eso depende si lo cobrado se vende al MEP o al CCL. */
export interface CorporatePaymentPlace {
  /** AR: en el país. ABROAD: en el exterior, aunque después se acredite en una cuenta local. null: se leyó y no queda claro. */
  where: "AR" | "ABROAD" | null;
  label: string;
  url: string;
  /** Solo sin lugar: qué dicen los documentos. */
  conflict?: string;
}

/** Rendimiento más bajo entre llegar al vencimiento y cada rescate posible. */
export interface YieldToWorst {
  kind: "MATURITY" | "CALL";
  /** Fecha de cobro del peor caso. */
  date: string;
  /** Precio de rescate (% del residual); null si el peor caso es el vencimiento. */
  callPricePct: number | null;
  daysToDate: number;
  /** null si la pérdida anualizada queda fuera de escala. */
  teaPct: number | null;
  saPct: number | null;
  /** Resultado directo (sin anualizar) sobre lo pagado. */
  directReturnPct: number;
}

export interface CorporateBondItem {
  ticker: string;
  tickerMEP?: string;
  tickerCCL?: string;
  issuer: string;
  sector: string;
  law: "NY" | "ARG";
  couponTnaPct: number;
  maturityDate: string;
  paymentsPerYear: number;
  /** Valor residual (% del nominal). Con cronograma cargado es la suma de las amortizaciones listadas. */
  residualPct?: number;
  isin?: string;
  issueDate?: string;
  /** Base de devengamiento de los cupones (por defecto 30/360). */
  dayCount?: "30/360" | "ACT/365";
  /** Registro en días hábiles / corridos, igual que BondCatalogItem. Cargar solo con el prospecto. */
  recordDateLagBdays?: number;
  recordDateLagCalendarDays?: number;
  recordDateSource?: CorporateRecordDateSource;
  /** Si falta, no se leyó en el prospecto. */
  paymentPlace?: CorporatePaymentPlace;
  /** Rescate a opción del emisor. Si falta, la cláusula no está verificada (no significa que no exista). */
  callTerms?: CorporateCallTerms;
  /** De dónde salió el cronograma. */
  scheduleSource?: string;
  /**
   * Cronograma contractual verificado (c/100 VN). Si falta, la ON se valúa como bullet
   * con los datos de cabecera y no se ofrece en Cartera.
   */
  cashflows?: BaseCashFlow[];
}

export type RatingAgency = "sp" | "moodys" | "fitch";

export type RatingOutlook = "Positiva" | "Estable" | "Negativa" | "En revisión";

export type RatingBucket = "IG" | "BB" | "B" | "CCC_OR_BELOW" | "NR";

/** Calificación soberana de largo plazo en moneda extranjera. Agencia ausente = no califica o sin verificar. */
export interface SovereignRatings {
  sp?: string;
  moodys?: string;
  fitch?: string;
}

export interface SovereignRatingInfo {
  ratings: SovereignRatings;
  /** Perspectiva por agencia. */
  outlooks?: Partial<Record<RatingAgency, RatingOutlook>>;
  /** Perspectiva mayoritaria (al menos dos agencias coinciden). */
  outlook?: RatingOutlook;
  /** Fecha en que se verificaron las calificaciones (YYYY-MM-DD). */
  ratingsAsOf: string;
}

/** EMBI con su fuente y fecha de corte. Sin dato verificable: embiBps null. */
export interface EmbiQuote {
  embiBps: number | null;
  embiSource?: string;
  embiAsOf?: string;
  /** Serie diaria EMBIG del BCRP que actualiza el valor en vivo. */
  embigSeries?: string;
}

/** Eurobono puntual del que sale la TIR. */
export interface EmYieldInstrument {
  name: string;
  isin?: string;
  couponPct: number;
  maturityDate: string;
  /** Duration publicada por la fuente; sin ella se calcula como bullet semestral. */
  modifiedDuration?: number;
}

interface EmPeerBase extends SovereignRatingInfo, EmbiQuote {
  country: string;
  note: string;
}

export type EmComparablePeer = EmPeerBase &
  (
    | {
        yieldMethod: "EUROBOND";
        /** TIR en USD con capitalización semestral, como la publica la fuente. */
        yieldUsdPct: number;
        yieldsSource: string;
        yieldsAsOf: string;
        instrument: EmYieldInstrument;
      }
    /** Sin cotización propia: TIR aproximada como Treasury a 5 años + EMBIG. */
    | { yieldMethod: "UST_PLUS_EMBIG" }
  );

export interface EmComparablesFile {
  argentina: SovereignRatingInfo & EmbiQuote;
  peers: EmComparablePeer[];
  ratingAnchors: Array<{ rating: string; label: string; targetTirPct: number }>;
}

export interface DatedValue {
  value: number;
  /** YYYY-MM-DD */
  asOf: string;
}

/** Respuesta de /api/em-comparables: solo lo que respondió en vivo. */
export interface EmLiveData {
  updatedAt: string;
  /** Último EMBIG publicado por código de serie del BCRP. */
  embig: Record<string, DatedValue>;
}

/** Dato con procedencia; live = llegó de la API en esta sesión. */
export interface SourcedValue extends DatedValue {
  source: string;
  live: boolean;
}

export interface CompositeRating {
  /** Escalón 1 (AAA/Aaa) a 21 (C/D); null si ninguna agencia califica. */
  notch: number | null;
  /** Letra equivalente en escala S&P/Fitch. */
  label: string;
  bucket: RatingBucket;
}

/** Comparable EM con rating de consenso y spread argentino a igual duration. */
export interface EmPeerRow {
  peer: EmComparablePeer;
  composite: CompositeRating;
  embi: SourcedValue | null;
  /** TIR en TEA, comparable con la curva argentina. Null si no hay dato verificable. */
  tir: SourcedValue | null;
  /** Fecha del Treasury y del EMBIG cuando la TIR es derivada. */
  derivedFrom: { ust: SourcedValue; embi: SourcedValue } | null;
  modifiedDuration: number | null;
  /** TIR argentina interpolada en esa duration (null si la curva no llega a ese tramo). */
  argYieldPct: number | null;
  /** TIR argentina − TIR del país, en pb. */
  argSpreadBps: number | null;
}

export interface EmBucketSummary {
  bucket: Exclude<RatingBucket, "NR">;
  /** Países con TIR verificada, los que entran en la mediana. */
  countries: string[];
  count: number;
  medianModifiedDuration: number;
  medianYieldPct: number;
  medianSpreadBps: number | null;
  /** Países con EMBI, los que entran en medianSpreadBps. */
  embiCountries: string[];
  argYieldPct: number | null;
  argVsMedianBps: number | null;
  /** Países cuya TIR es Treasury + EMBIG y no un eurobono. */
  derivedCountries: string[];
  sources: string[];
  /** Corte más viejo y más nuevo de las TIR incluidas. */
  oldestAsOf: string;
  newestAsOf: string;
  /** Verificación de ratings más antigua entre los países incluidos. */
  ratingsAsOf: string;
}

/** ON que ya no está en circulación: se informa, no se valúa. */
export interface RetiredCorporateBond {
  ticker: string;
  issuer: string;
  status: "MATURED" | "REDEEMED";
  /** YYYY-MM-DD, o YYYY-MM si la fuente no informa el día. */
  endedOn: string;
  source: string;
}

export interface CorporateBondsFile {
  _metadata?: Record<string, unknown>;
  bonds: CorporateBondItem[];
  retired?: RetiredCorporateBond[];
}

export interface CorporateBondRow {
  item: CorporateBondItem;
  /** Especie que se muestra: la D en MEP y la C en cable, tenga o no precio. */
  displayTicker: string;
  /** Precio en esa especie; null si no cotiza. Nunca el de la otra. */
  price: number | null;
  /** Qué precio es: "Punto medio", "Último" o la única punta. */
  priceLabel: string;
  bid: number | null;
  ask: number | null;
  spreadPct: number | null;
  pctChange: number | null;
  volumeArsM: number | null;
  impliedTirTeaPct: number | null;
  impliedTirSaPct: number | null;
  /** Peor rendimiento contando rescates; null sin precio o con la cláusula sin verificar. */
  yieldToWorst: YieldToWorst | null;
  modifiedDuration: number | null;
  /** G-spread: TIR menos el Treasury interpolado a la vida promedio, en pb. */
  spreadOverUstBps: number | null;
  /** Motivo por el que el precio no es un punto medio con puntas activas; null si lo es. */
  priceWarning: string | null;
  spreadVsSovereignNyBps: number | null;
}

/** Compra de una ON a la punta vendedora, en una especie. */
export interface CorporatePurchaseSide {
  ticker: string | null;
  ask: number | null;
  /** Precio de venta más comisión, IVA y derechos de mercado. */
  paidPrice: number | null;
  teaPct: number | null;
  saPct: number | null;
  /** null sin TIR o con la cláusula de rescate sin verificar. */
  yieldToWorst: YieldToWorst | null;
  /** Por qué no hay TIR de compra; null si la hay. */
  missing: "NO_SPECIES" | "NO_QUOTE" | "NO_ASK" | "NOT_COMPUTABLE" | null;
  warning: string | null;
}

export interface CorporatePurchase {
  mep: CorporatePurchaseSide;
  cable: CorporatePurchaseSide;
}

export interface CaucionRates {
  d1Tna: number | null;
  d7Tna: number | null;
  d30Tna: number | null;
  source: "iol" | "argentinadatos" | "estimated";
  /**
   * El plazo más corto con cotización, para mostrarlo con su nombre: si no hay de 1 día, `d1Tna`
   * se completa con otro plazo. `date` es su rueda. null si las tasas son estimadas o si la fuente
   * trae puntas de una rueda que todavía no abrió.
   */
  shortest: { days: 1 | 7 | 30; tna: number; date: string | null } | null;
}

export interface RofexContractInput {
  symbol: string;
  label: string;
  expiryDate: string;
  price: number;
}

export interface MarketExtraApiResponse {
  updatedAt: string;
  caucion: CaucionRates;
  embiBps: number | null;
  /** Rueda del riesgo país publicado. null si no hay dato o la fuente no la dice. */
  embiDate?: string | null;
  embiSource: "argentinadatos" | "sovereign_derived";
  ust: UstCurve;
  corpQuotes: Record<string, MarketQuote>;
  corpSource: "iol" | "data912" | "empty";
  /** Data912 no contestó y alguna ON muestra lo último guardado: la hora de esos precios. */
  corpStaleSince?: string | null;
  ggalPctChange: number | null;
  rofexContracts: RofexContractInput[];
  rofexSource: "live" | "reference";
}

export interface PortfolioPosition {
  id: string;
  ticker: string;
  nominalVN: number;
  /** Día en que se cargó la cantidad: desde ahí se cuentan sus cobros. */
  asOfISO?: string;
  avgCostPrice?: number;
  species: CalculatorSpecies;
  notes?: string;
}

export interface PortfolioHoldingValuation {
  position: PortfolioPosition;
  bondName: string;
  familyLabel: string;
  currency: "ARS" | "USD";
  pricePer100: number | null;
  marketValueArs: number;
  /** null cuando falta el tipo de cambio en vivo necesario para convertir a USD MEP. */
  marketValueUsd: number | null;
  /** Valor teórico DCF informativo cuando falta precio de mercado: nunca se suma al total. */
  theoreticalValueArs?: number | null;
  theoreticalValueUsd?: number | null;
  /** true si el bono tiene precio de mercado pero falta el MEP o CCL en vivo para valuarlo. */
  missingLiveFx?: boolean;
  costValueArs: number | null;
  unrealizedPnlArs: number | null;
  unrealizedPnlPct: number | null;
  weightPct: number;
  modifiedDuration: number | null;
  dv01Ars: number;
  dv01Usd: number;
  nativeYieldPct: number | null;
  nativeYieldLabel: string;
}

export interface PortfolioCashflowItem {
  date: string;
  ticker: string;
  currency: "ARS" | "USD";
  couponAmount: number;
  principalAmount: number;
  totalAmount: number;
}

export interface PortfolioFamilyAllocation {
  label: string;
  color: string;
  valueArs: number;
  sharePct: number;
}

export interface PortfolioCurrencyAllocation {
  label: string;
  valueArs: number;
  sharePct: number;
}

export interface PortfolioTrade {
  id: string;
  /** Fecha de concertación (YYYY-MM-DD); la liquidación sale del plazo */
  date: string;
  side: "BUY" | "SELL";
  ticker: string;
  species: CalculatorSpecies;
  nominalVN: number;
  /** Precio por cada 100 VN en la moneda de la especie */
  pricePer100: number;
  /** Comisión total de la operación (%) */
  feePct: number;
  /** Tipo de cambio MEP histórico en la fecha de la operación; null si falta (nunca se inventa). */
  fxMepAtTrade: number | null;
  /** Tipo de cambio CCL histórico en la fecha de la operación (especie cable). */
  fxCclAtTrade?: number | null;
  /** Entró o salió sin plata de por medio (transferencia o ajuste de cantidad). */
  inKind?: "transfer" | "unknownCost" | "adjust";
  notes?: string;
  /**
   * Plazo de liquidación. Sin dato se toma CI (la fecha de la operación es la de
   * liquidación), igual que el libro de cartera.
   */
  settlementTerm?: TradeSettlementTerm;
  /** Fecha de liquidación explícita (YYYY-MM-DD); prevalece sobre el plazo. */
  settlementDate?: string;
}

export type TradeSettlementTerm = "CI" | "24H";

export interface CollectedCashflowItem {
  date: string;
  ticker: string;
  species: CalculatorSpecies;
  currency: "ARS" | "USD";
  nominalHeld: number;
  couponAmount: number;
  principalAmount: number;
  totalAmount: number;
  amountArs: number;
  amountUsd: number;
  /** Índice usado para liquidar el flujo (CER/TAMAR/A3500) */
  detail?: string;
  /** Fecha de registro que fijó el derecho al cobro. */
  recordDate?: string;
  /** Fecha de pago ajustada (Following). */
  paymentDate?: string;
  /**
   * true si la fecha de registro ya pasó pero el pago todavía no se acreditó: el flujo
   * es de la tenencia (los precios ya cotizan ex) y queda como cobro a recibir.
   */
  pendingPayment?: boolean;
  /** Unidades de capital que devuelve cada 100 VN, y las que quedaban antes: definen cuánto costo se va. */
  amortUnitsPer100?: number;
  residualBeforePer100?: number;
}

/** Flujo vencido que todavía no se puede liquidar porque falta el índice publicado */
/** Pago vencido que no se puede liquidar: falta el índice, o el monto si es anterior al catálogo. */
export interface PendingIndexCashflow {
  date: string;
  ticker: string;
  nominalHeld: number;
  reason: string;
}

export interface PortfolioLedgerHolding extends PortfolioHoldingValuation {
  costValueUsd: number | null;
  unrealizedPnlUsd: number | null;
  unrealizedPnlUsdPct: number | null;
  avgCostPriceNative: number | null;
  avgFxMep: number | null;
  firstBuyDate: string | null;
  isFromTrades: boolean;
  /** La especie que se tiene no cotiza: el precio se pasó de esta otra con el MEP y el CCL. */
  estimatedFrom?: CalculatorSpecies;
}

/** Resultado de un lote (bono y especie) desde la primera compra, siga abierto o no. */
export interface PortfolioLotResult {
  ticker: string;
  species: CalculatorSpecies;
  bondName: string;
  familyLabel: string;
  isOpen: boolean;
  isFromTrades: boolean;
  /** false si alguna operación del lote careció del FX histórico necesario para medir en ARS. */
  hasArsCost?: boolean;
  /** false si alguna operación del lote careció del FX histórico necesario para medir en USD MEP. */
  hasUsdCost?: boolean;
  /** Plata puesta en compras, con comisiones. */
  investedArs: number;
  investedUsd: number;
  /** Ventas y amortizaciones contra su costo. */
  realizedArs: number;
  realizedUsd: number;
  couponsArs: number;
  couponsUsd: number;
}

export interface PortfolioLedgerAnalytics {
  holdings: PortfolioLedgerHolding[];
  lotResults: PortfolioLotResult[];
  totalValueArs: number;
  /** null cuando falta el dólar MEP en vivo. */
  totalValueUsd: number | null;
  openCostArs: number;
  openCostUsd: number;
  unrealizedPnlArs: number;
  unrealizedPnlUsd: number;
  realizedPnlArs: number;
  realizedPnlUsd: number;
  totalFeesArs: number;
  totalFeesUsd: number;
  collectedCouponsArs: number;
  collectedCouponsUsd: number;
  collectedAmortArs: number;
  collectedAmortUsd: number;
  totalPnlArs: number;
  totalPnlUsd: number;
  totalReturnArsPct: number | null;
  totalReturnUsdPct: number | null;
  weightedModDuration: number | null;
  weightedTirArsPct: number | null;
  weightedTirUsdPct: number | null;
  totalDv01Ars: number;
  totalDv01Usd: number;
  allocationByFamily: PortfolioFamilyAllocation[];
  allocationByCurrency: PortfolioCurrencyAllocation[];
  upcomingCashflows: PortfolioCashflowItem[];
  collectedCashflows: CollectedCashflowItem[];
  pendingIndexCashflows: PendingIndexCashflow[];
  /** Ventas por más VN que la tenencia a esa fecha: el excedente se ignora (sin comisiones fantasma). */
  oversoldTrades: Array<{ date: string; ticker: string; excessVN: number }>;
  /** Operaciones a las que les falta el MEP o CCL histórico de su fecha. */
  missingFxTrades: Array<{
    id: string;
    date: string;
    ticker: string;
    species: CalculatorSpecies;
    missing: "mep" | "ccl" | "both";
  }>;
  next12mArs: number;
  next12mUsd: number;
}

export interface OrderBookLevel {
  price: number;
  size: number;
}

export interface PrimaryOrderBook {
  ticker: string;
  primarySymbol: string;
  /** Liquidación real de las puntas mostradas. */
  settlement: "CI" | "24hs";
  /** Liquidación pedida; difiere de settlement cuando el fallback no la tiene. */
  requestedSettlement: "CI" | "24hs";
  source: "primary_live" | "iol_live" | "data912_l1";
  updatedAt: string;
  last: number | null;
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
  note: string;
}

export interface PrimaryConnectorConfig {
  enabled: boolean;
  environment: "remarkets" | "production";
  settlement: "24hs" | "CI";
  wsBridgeUrl: string;
}

// ============================================================
// Módulo Sintéticos (Dollar-Linked + Futuros ROFEX DLR)
// ============================================================

export interface RofexFutureQuote {
  symbol: string; // ej. "DLR/ENE27", "DLR/FEB27", "DLR/MAR27"
  maturityDate: string; // último día hábil del mes (YYYY-MM-DD)
  bid: number | null;
  ask: number | null;
  last: number;
  settlement: number;
}

export interface RofexApiResponse {
  source: string;
  updatedAt: string;
  spotA3500: { value: number; date: string };
  /** Rueda de los ajustes (o fecha de carga de la curva de respaldo). */
  futuresDate: string;
  /** El A3500 de esa rueda, o el último anterior. No es `spotA3500` cuando el BCRA ya publicó el de hoy. */
  futuresSpot?: { value: number; date: string };
  futures: RofexFutureQuote[];
  /** Lo operado y la rueda anterior. No viene con la curva de respaldo. */
  session?: FuturesSession & { previousSpot: { value: number; date: string } | null };
}

/** Lo operado de un contrato en la última rueda, en contratos de US$ 1.000. */
export interface ContractActivity {
  symbol: string;
  /** Ajuste de la rueda anterior. null si el contrato es nuevo. */
  previousSettlement: number | null;
  volume: number | null;
  /** Promedio de las ruedas anteriores, hasta 20. */
  normalVolume: number | null;
  /** Con cuántas ruedas se hizo ese promedio. */
  normalSessions: number;
  /** Contratos abiertos al cierre. */
  openInterest: number | null;
  openInterestChange: number | null;
}

export interface FuturesSession {
  previousDate: string | null;
  contracts: ContractActivity[];
  /** Total de todos los contratos por rueda, de la más vieja a la última. */
  daily: Array<{ date: string; volume: number | null; openInterest: number | null }>;
}

export interface SyntheticsRofexOverrides {
  spotA3500?: number;
  pricesBySymbol?: Record<string, number>;
  extraFutures?: RofexFutureQuote[];
}

export type SyntheticsMode = "SYNTHETIC_FIXED" | "SYNTHETIC_DL";
export type FutureMatchMode = "nearest" | "interpolated";
export type SyntheticsPriceBasis = "executable" | "mid";
export type SyntheticsRateMetric = "tem" | "tea";

export interface RofexCurvePoint extends RofexFutureQuote {
  label: string;
  days: number;
  midPrice: number;
  directDevalPct: number;
  /** Simple sobre 365 días. null a menos de 10 días del vencimiento, igual que las demás tasas. */
  impliedTnaPct: number | null;
  impliedTeaPct: number | null;
  impliedTemPct: number | null;
  monthlyForwardPassPct: number | null;
  isOverridden: boolean;
}

export interface SyntheticOpportunityRow {
  mode: SyntheticsMode;
  bondTicker: string;
  bondName: string;
  maturityDate: string;
  days: number;
  futureLabel: string;
  futureSymbol: string;
  futureMaturityDate: string;
  mismatchDays: number;
  isInterpolated: boolean;
  bondPriceRaw: number;
  /** En Modo A: ARS por USD 1 VN. En Modo B: ARS por 100 VN */
  bondPriceUnit: number;
  bondPriceWasNormalized: boolean;
  bondPriceField: "ask" | "mid" | "last" | "bid";
  /** En Modo B: valor final V_f por 100 VN */
  bondFinalPayoffPer100VN: number;
  futurePrice: number;
  futurePriceField: "bid" | "ask" | "mid" | "settlement" | "last";
  /** Tasas en % (ej. 32.5 significa 32.5%) */
  teaGrossPct: number;
  temGrossPct: number;
  tnaGrossPct: number;
  teaNetPct: number;
  temNetPct: number;
  tnaNetPct: number;
  benchmarkLabel: string;
  benchmarkTicker: string | null;
  benchmarkTeaPct: number | null;
  benchmarkTemPct: number | null;
  benchmarkDaysDiff: number | null;
  /** null si el bono directo vence mucho antes: ahí la comparación es `reinvestment`. */
  spreadBps: number | null;
  /** Lo que tendría que rendir el bono directo, desde que vence hasta que vence el sintético, para empatarlo. */
  reinvestment: { fromISO: string; temPct: number; teaPct: number } | null;
  /** Dólar linked: el día en que se fija el A3500 con el que paga. */
  fxFixDate: string | null;
  /** El dólar llevado con los futuros al día en que se liquida el bono. */
  spotAtSettlement: number;
  hedgeNotionalUsdPer100VN: number;
  /** A3500 spot usado (para pasar a USD el resultado del Modo B). */
  spotA3500: number;
}

export interface SyntheticsCurveBenchmarkPoint {
  ticker: string;
  days: number;
  maturityDate: string;
  teaPct: number;
  temPct: number;
  priceUnit: number;
}

export interface SyntheticTradeSizing {
  investmentArs: number;
  bondTicker: string;
  bondDirection: "BUY";
  bondNominalVN: number;
  bondInvestmentArs: number;
  bondPriceDisplay: number;
  bondPriceUnitLabel: string;
  futureSymbol: string;
  futureDirection: "SELL" | "BUY";
  futurePrice: number;
  contractSizeUsd: number;
  exactContracts: number;
  roundedContracts: number;
  coveredUsd: number;
  residualUsd: number;
  coveragePct: number;
  futuresNotionalArs: number;
  marginPct: number;
  estimatedMarginArs: number;
  estimatedFeesArs: number;
  projectedFinalPayoffArs: number;
  projectedProfitArs: number;
  /** Costo de oportunidad de la garantía inmovilizada en ROFEX hasta el vencimiento. */
  collateralCostArs: number;
  /** Modo A: impacto en ARS de un 10% de desvío del dólar sobre los USD sin cubrir (contratos redondeados). */
  residualFxRiskArsPer10Pct: number;
  /**
   * Modo B: resultado en USD (el objetivo del sintético dollar-linked). En ARS el
   * pago final depende del dólar al vencimiento; el valor en ARS supone dólar = futuro.
   */
  projectedFinalPayoffUsd: number | null;
  projectedProfitUsd: number | null;
}


// ─── Comparador de licitación primaria vs curva secundaria ───────────────────

/** Reapertura de un ticker del catálogo o emisión nueva (bono sintético cupón cero). */
export type AuctionInstrumentMode = "REOPENING" | "NEW_ISSUE";
/** Suscripción en efectivo o por canje con precio de tabla. */
export type AuctionEntryType = "CASH" | "SWAP";
/** Cómo se cargó la oferta: precio c/100 VN, precio c/1.000 VN o tasa nativa. */
export type AuctionBidInputMode = "PRICE_PER_100" | "PRICE_PER_1000" | "RATE";
export type AuctionFamily = "FIXED" | "CER" | "TAMAR" | "DOLLAR_LINKED";

export interface PrimaryAuctionItem {
  id: string;
  label: string;
  mode: AuctionInstrumentMode;
  entryType: AuctionEntryType;
  family: AuctionFamily;
  /** Ticker del catálogo que se reabre (REOPENING). */
  reopeningTicker?: string;
  /** Obligatorio en NEW_ISSUE; en REOPENING se hereda del catálogo. */
  maturityDate?: string;
  /** Pago final c/100 VN de una emisión nueva (default 100; en CER, en términos reales). */
  finalPaymentPer100VN?: number;
  /** CER base de una emisión nueva; si falta, CER(liquidación − 10 hábiles) con la regla oficial. */
  cerBase?: number;
  /** Margen sobre TAMAR de una emisión nueva, en % TNA (4 = 4,00%). */
  tamarSpreadTNA?: number;
  bidInputMode: AuctionBidInputMode;
  /**
   * Oferta: precio en la escala de bidInputMode o tasa nativa (%): TEM para FIXED,
   * TIR real para CER, TEA para TAMAR y TIR en USD para DOLLAR_LINKED.
   */
  bidValue: number;
  /** SWAP: ticker que se entrega. */
  deliveredTicker?: string;
  /** SWAP: precio de tabla del título entregado, c/100 VN. */
  tablePricePer100VN?: number;
}

export interface PrimaryAuctionCall {
  schemaVersion: 1;
  title: string;
  auctionDate: string;
  /** Default: auctionDate + 2 días hábiles AR. */
  settlementDate: string;
  /** Comisión de suscripción primaria en % (0,25 = 0,25%), dentro de [0, 5]. */
  primaryCommissionPct: number;
  /** Override manual de la caución de fondeo (% TNA). */
  fundingCaucionTNA?: number;
  items: PrimaryAuctionItem[];
}

export type AuctionBenchmarkSource = "SECONDARY_ASK" | "CURVE_FALLBACK" | "CURVE_INTERPOLATED";
export type AuctionSignal = "CONVIENE" | "NEUTRO" | "CARO";
export type AuctionFundingSource = "MANUAL" | "CAUCION_1D" | "CAUCION_7D" | "CURVE_SHORT";

export type AuctionWarningCode =
  | "CURVE_DEGRADED"
  | "EXTRAPOLATED"
  | "QUOTE_WIDE"
  | "QUOTE_FALLBACK"
  | "NON_POSITIVE_FUNDING_DAYS"
  | "FUNDING_CURVE_FALLBACK"
  | "FUNDING_ESTIMATED"
  | "COUPON_CUT"
  | "DELIVERED_QUOTE"
  | "TAMAR_SPREAD_DEFAULT";

export interface AuctionWarning {
  code: AuctionWarningCode;
  message: string;
}

export interface AuctionFundingResolution {
  /** Tasa de fondeo % TNA (ACT/365). */
  tnaPct: number;
  source: AuctionFundingSource;
  /** Días corridos entre la liquidación T+1 del secundario y la de la licitación. */
  days: number;
  /** 1 + r · días / 365. */
  factor: number;
  warnings: AuctionWarning[];
}

/** Tasa nativa más sus expresiones TEA y TEM (TEM solo en FIXED). */
export interface AuctionRateSet {
  nativePct: number;
  teaPct: number;
  temPct: number | null;
}

interface AuctionEvaluationBase {
  itemId: string;
  label: string;
  family: AuctionFamily;
  mode: AuctionInstrumentMode;
  /** Ticker reabierto o identificador sintético de la emisión nueva. */
  ticker: string;
  maturityDate: string;
  /** Días corridos de la liquidación de la licitación al vencimiento ajustado. */
  daysToMaturity: number;
  /** Días desde la liquidación T+1 del secundario (para ubicar la oferta sobre la curva). */
  daysFromSecondarySettlement: number;
  bidPricePer100: number;
  bidPricePer1000: number;
  bidRate: AuctionRateSet | null;
  benchmarkSource: AuctionBenchmarkSource;
  quoteStatus: QuoteQualityStatus | null;
  /** Precio de referencia del secundario (Ask o curva) en T+1, c/100 VN. */
  benchmarkPricePer100: number;
  secondaryCostPct: number;
  primaryCostPct: number;
  funding: AuctionFundingResolution;
  signal: AuctionSignal;
  warnings: AuctionWarning[];
}

export interface CashAuctionEvaluation extends AuctionEvaluationBase {
  entryType: "CASH";
  breakevenPricePer100: number;
  breakevenPricePer1000: number;
  breakevenRate: AuctionRateSet | null;
  /** (P_be − P_lic) / P_lic, en %. */
  pickupPricePct: number;
  premiumNativeBps: number | null;
  premiumTeaBps: number | null;
  premiumTemBps: number | null;
}

export interface SwapAuctionEvaluation extends AuctionEvaluationBase {
  entryType: "SWAP";
  deliveredTicker: string;
  deliveredBidPer100: number;
  deliveredPriceSource: "SECONDARY_BID" | "CURVE_FALLBACK";
  tablePricePer100: number;
  /** P_B^ref llevado a la liquidación de la licitación (× factor de fondeo). */
  benchmarkPriceAtSettlementPer100: number;
  /** VN de B recibidos por cada VN de A entregado. */
  ratioVN: number;
  /** Valor de vender A en T+1 y fondearlo hasta la licitación, c/100 VN de A. */
  saleValuePer100: number;
  /** Pickup del canje frente a vender A, en %. */
  pickupPct: number;
  maxBidPricePer100: number;
  maxBidPricePer1000: number;
  /** Tasa mínima equivalente a P_B,max. */
  minBidRate: AuctionRateSet | null;
  couponCutOnDelivered: boolean;
}

export type PrimaryAuctionEvaluation = CashAuctionEvaluation | SwapAuctionEvaluation;

export type PrimaryAuctionItemResult =
  | { ok: true; evaluation: PrimaryAuctionEvaluation }
  | { ok: false; itemId: string; label: string; error: string };

// ─── Transparencia de modelos y umbrales del semáforo ────────────────────────

/** Umbrales del semáforo de estrategias (decisionEngine). */
export interface SignalThresholds {
  /** EMBI (pb) desde el que se activa la compresión de riesgo país. */
  embiGo: number;
  /** EMBI (pb) por debajo del cual la compresión deja de aplicar. */
  embiOff: number;
  /** TIR mediana del tramo corto (%) para activar el soberano defensivo. */
  shortLegGoPct: number;
  /** TIR mediana del tramo corto (%) para vigilar. */
  shortLegWatchPct: number;
  /** Margen del carry vs dólar del escenario (pp). */
  carryMarginGoPct: number;
  /** Canje alto (%): comprar C y vender D. */
  canjeHighPct: number;
  /** Canje bajo (%): dolarizar en el exterior. */
  canjeLowPct: number;
  /** Pendiente largo − corto (pb) que se considera inversión extrema. */
  slopeExtremeBps: number;
  /** Dispersión de MEP implícito entre especies (%). */
  mepDispersionGoPct: number;
  /** Spread TEA del activo vs caución (pp) para apalancarse. */
  leverageSpreadGoPct: number;
  /** Ventaja total mínima (%) para rotar entre tasa fija y CER o dólar linked. */
  rotationMinEdgePct: number;
}

export interface SensitivityBand {
  low: number;
  base: number;
  high: number;
  lowLabel: string;
  baseLabel: string;
  highLabel: string;
  unit: "pct" | "bps" | "price" | "usd";
  /** Qué mide la banda (p. ej. "PD 5 años Ley NY"). */
  metricLabel?: string;
}

export interface ModelTransparency {
  modelLabel: string;
  assumptions: string[];
  bands?: SensitivityBand[];
  warnings: string[];
}

/** Calidad de ajuste de una curva Nelson-Siegel. */
export interface NelsonSiegelFitMetrics {
  nodeCount: number;
  /** RMSE del error en TIR (pb), sin ponderar por calidad. */
  rmseBps: number;
  /** Mayor |error en TIR| entre los nodos (pb). */
  maxAbsErrorBps: number;
  tau: number;
  lowNodeCountWarning: boolean;
  highFitErrorWarning: boolean;
}

// ─── Calendario personal de cobros ───────────────────────────────────────────

/**
 * CONTRACTUAL: monto fijo por contrato (tasa fija, hard dollar, BOPREAL o CER ya publicado).
 * PROJECTED: monto que depende del escenario (CER, TAMAR, A3500, duales).
 * CONFIRMED_EX_COUPON: la fecha de registro ya pasó con tenencia elegible y el pago está pendiente.
 */
export type PortfolioCashflowStatus = "CONTRACTUAL" | "PROJECTED" | "CONFIRMED_EX_COUPON";

export interface PortfolioCashflowEvent {
  ticker: string;
  bondName: string;
  family: string;
  /** Fecha de pago ajustada (Following, hábiles AR). */
  paymentDate: string;
  /** Fecha contractual del flujo en el catálogo. */
  contractualDate: string;
  /** Fecha de registro: cobran los nominales liquidados a más tardar este día. */
  recordDate: string;
  /** Moneda contractual de pago (no la especie con la que se compró). */
  currency: "ARS" | "USD";
  eligibleNominals: number;
  interestAmount: number;
  amortizationAmount: number;
  totalAmount: number;
  status: PortfolioCashflowStatus;
  /** true si el monto sale de una proyección del escenario. */
  isProjected: boolean;
  /** Detalle de la proyección (índice usado), tomado del motor DCF. */
  projectionDetail?: string;
}

export interface CurrencySplitTotals {
  arsInterest: number;
  arsAmortization: number;
  arsTotal: number;
  usdInterest: number;
  usdAmortization: number;
  usdTotal: number;
  /** usdTotal + arsTotal / MEP, solo si se informó un MEP > 0. */
  totalUsdEquivalent?: number;
}

export interface PortfolioCashflowMonthBucket extends CurrencySplitTotals {
  /** YYYY-MM */
  month: string;
  eventCount: number;
}

export interface PortfolioCashflowWindows {
  next30Days: CurrencySplitTotals;
  next90Days: CurrencySplitTotals;
  next12Months: CurrencySplitTotals;
  allFuture: CurrencySplitTotals;
}

export interface PortfolioCashflowCalendar {
  todayDate: string;
  events: PortfolioCashflowEvent[];
  monthlyBuckets: PortfolioCashflowMonthBucket[];
  windows: PortfolioCashflowWindows;
  mepRate: number | null;
}

// ─── Alertas operativas ──────────────────────────────────────────────────────

export type AlertRuleType = "BOND_METRIC" | "PAIR_SPREAD_BPS" | "MARKET_METRIC";
export type BondAlertMetric = "TIR" | "TEM" | "PRICE_MID" | "PARITY" | "EDGE_LONG" | "EDGE_SHORT";
export type MarketAlertMetric = "MEP" | "CCL" | "CANJE_PCT" | "BRECHA_PCT" | "EMBI_BPS";
export type AlertOperator = "ABOVE" | "BELOW";

export interface AlertRule {
  id: string;
  label?: string;
  type: AlertRuleType;
  enabled: boolean;
  /** BOND_METRIC */
  ticker?: string;
  bondMetric?: BondAlertMetric;
  /** PAIR_SPREAD_BPS: (TIR_A − TIR_B) en pb de TIR. */
  tickerA?: string;
  tickerB?: string;
  /** MARKET_METRIC */
  marketMetric?: MarketAlertMetric;
  operator: AlertOperator;
  threshold: number;
  cooldownMinutes: number;
  /** true: también pausa con puntas abiertas (WIDE). STALE/CROSSED/ONE_SIDED/MISSING pausan siempre. */
  onlyFreshQuotes: boolean;
  createdAt: string;
  lastTriggeredAt?: string;
}

export interface AlertTriggerEvent {
  id: string;
  ruleId: string;
  ruleSummary: string;
  triggeredAt: string;
  observedValue: number;
  threshold: number;
  unit: string;
  read: boolean;
  qualityNote?: string;
}

export type AlertRuleStatus = "WATCHING" | "TRIGGERED" | "COOLDOWN" | "PAUSED_QUALITY" | "DISABLED";

export interface AlertRuleEvaluation {
  ruleId: string;
  status: AlertRuleStatus;
  currentValue: number | null;
  /** currentValue − threshold, en la unidad de la regla. */
  distanceToThreshold: number | null;
  pauseReason?: string;
}
