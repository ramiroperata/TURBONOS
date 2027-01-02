/**
 * Modelo de dominio unificado v2 para Cartera (Fase 1, RFC §2).
 * Ledger append-only, triple moneda explícita y separación estricta entre valuación de mercado
 * y valores teóricos (DCF). No reemplaza todavía a `src/types/portfolio.ts` para preservar cero
 * regresiones durante la migración progresiva.
 */

export type BaseCurrency = "ARS" | "MEP" | "CCL" | "REAL_CER" | "REAL_IPC";
export type ReportCurrency = "ARS" | "MEP" | "CCL";
export type CashCurrency = "ARS" | "USD_MEP" | "USD_CCL" | "USD_EXT";
export type BrokerId = "cocos" | "iol" | "balanz" | "bmb" | "ppi" | "manual" | "other";

export interface Portfolio {
  id: string;
  name: string;
  baseCurrency: BaseCurrency;
  createdAt: string;
  archivedAt: string | null;
  tags: string[];
}

export interface Account {
  id: string;
  portfolioId: string;
  broker: BrokerId;
  label: string;
  currencyScope: CashCurrency[];
  createdAt: string;
}

export type AssetKind =
  | "bond"
  | "on"
  | "provincial"
  | "stock"
  | "cedear"
  | "fci"
  | "cash"
  | "caucion"
  | "other";

export type EconomicExposure =
  | "ARS_FIXED"
  | "ARS_CER"
  | "ARS_TAMAR"
  | "ARS_DL"
  | "USD_HD"
  | "USD_EQUITY"
  | "ARS_EQUITY"
  | "MIXED"
  | "CASH";

export type CatalogSource =
  | "bonds_catalog"
  | "corporate_catalog"
  | "provinciales_catalog"
  | "equity_catalog"
  | "argentinadatos_fci"
  | "manual";

/** Triple moneda explícita para eliminar confusiones entre ARS, MEP, CCL y USD exterior. */
export interface InstrumentRef {
  /** Canónico: "BONO:AL30", "ON:YMCQO", "EQ:GGAL", "CEDEAR:AAPL", "FCI:<id>", "CASH:ARS". */
  instrumentId: string;
  /** Compartido entre especies: AL30, AL30D y AL30C => "BONO:AL30". */
  underlyingId: string;
  assetKind: AssetKind;
  symbol: string;
  /** Nombre para mostrar, cuando el archivo del broker trae uno. */
  name?: string;
  species: "ars" | "mep" | "ccl" | null;
  quoteCurrency: CashCurrency;
  paymentCurrency: CashCurrency;
  economicExposure: EconomicExposure;
  catalogSource: CatalogSource;
}

export interface FxSnapshotRef {
  /** Pesos por USD MEP. */
  mep: number | null;
  /** Pesos por USD CCL. */
  ccl: number | null;
  /** Pesos por USD oficial mayorista (A3500). */
  a3500: number | null;
  source: "bcra" | "al30_close" | "live" | "user" | "legacy_missing";
  asOf: string;
}

export type FeeOrTaxKind = "broker" | "byma" | "iva" | "sellos" | "withholding" | "iigg" | "other";

export interface FeeOrTaxLine {
  kind: FeeOrTaxKind;
  /** Siempre >= 0, en `currency`. */
  amount: number;
  currency: CashCurrency;
}

export type SettlementTerm = "CI" | "24H" | "CUSTOM";
export type EventSource = "manual" | "import" | "system_flow" | "migration_v1";

/** Por qué se hizo una operación. No entra en ninguna cuenta: es lo único de un evento que se puede cambiar. */
export interface TradeRationale {
  reason?: string;
  /** Qué tendría que pasar para cambiar de idea. */
  invalidation?: string;
  /** YYYY-MM-DD. */
  reviewDate?: string;
}

export interface EventEnvelope {
  id: string;
  portfolioId: string;
  accountId: string;
  /** Concertación YYYY-MM-DD (Buenos Aires). */
  tradeDate: string;
  /** Liquidación YYYY-MM-DD (calendarAR.ts; T+0 CI, T+1 24H). */
  settlementDate: string;
  settlementTerm: SettlementTerm;
  settlementCurrency: CashCurrency;
  fxRefs: FxSnapshotRef;
  fees: FeeOrTaxLine[];
  taxes: FeeOrTaxLine[];
  source: EventSource;
  importBatchId: string | null;
  /** Hash corto para deduplicar reimportaciones. */
  sourceRowHash: string | null;
  /** Si no es null, anula contablemente al evento apuntado sin borrarlo del libro. */
  reversesEventId: string | null;
  userProvided?: boolean;
  /** Foto de una tenencia sin fecha de compra: `tradeDate` es la del dato, no la de la compra. */
  snapshot?: boolean;
  /** Id con el que lo conocen las pantallas y los importadores v1. Sin él, se usa `id`. */
  legacyId?: string;
  origin?: "cocos" | "manual";
  note?: string;
  /** Falta en todo lo guardado antes de enero de 2027. */
  rationale?: TradeRationale;
  /** ISO-8601 UTC. */
  createdAt: string;
}

export interface BuyEvent extends EventEnvelope {
  type: "BUY";
  instrument: InstrumentRef;
  quantity: number;
  unitPrice: number;
  priceUnit: 1 | 100;
  grossAmount: number;
}

export interface SellEvent extends EventEnvelope {
  type: "SELL";
  instrument: InstrumentRef;
  quantity: number;
  unitPrice: number;
  priceUnit: 1 | 100;
  grossAmount: number;
}

export interface DepositEvent extends EventEnvelope {
  type: "DEPOSIT";
  cashCurrency: CashCurrency;
  amount: number;
}

export interface WithdrawalEvent extends EventEnvelope {
  type: "WITHDRAWAL";
  cashCurrency: CashCurrency;
  amount: number;
}

export interface TransferInEvent extends EventEnvelope {
  type: "TRANSFER_IN";
  instrument: InstrumentRef;
  quantity: number;
  carryCostArs: number | null;
  carryCostUsdMep: number | null;
  /** Costo total en la moneda de la especie. Hace falta en cable, que no es ni pesos ni MEP. */
  carryCostNative?: number | null;
  /** Último precio conocido, por unidad, de lo que no cotiza en vivo. */
  refPrice?: number;
  refPriceDate?: string;
  counterpartyAccountId?: string;
}

export interface TransferOutEvent extends EventEnvelope {
  type: "TRANSFER_OUT";
  instrument: InstrumentRef;
  quantity: number;
  counterpartyAccountId?: string;
}

export interface FxConversionEvent extends EventEnvelope {
  type: "FX_CONVERSION";
  fromCurrency: CashCurrency;
  fromAmount: number;
  toCurrency: CashCurrency;
  toAmount: number;
  impliedRate: number;
}

export interface CouponEvent extends EventEnvelope {
  type: "COUPON";
  instrument: InstrumentRef;
  nominalHeld: number;
  grossAmount: number;
  recordDate: string;
  paymentDate: string;
  detail?: string;
}

export interface AmortizationEvent extends EventEnvelope {
  type: "AMORTIZATION";
  instrument: InstrumentRef;
  nominalHeld: number;
  grossAmount: number;
  amortUnitsPer100: number;
  residualBeforePer100: number;
  recordDate: string;
  paymentDate: string;
  detail?: string;
}

export interface DividendEvent extends EventEnvelope {
  type: "DIVIDEND";
  instrument: InstrumentRef;
  grossAmount: number;
  sharesHeld: number | null;
  exDate?: string;
  paymentDate: string;
}

export interface FeeEvent extends EventEnvelope {
  type: "FEE";
  amount: number;
  description: string;
}

export interface TaxEvent extends EventEnvelope {
  type: "TAX";
  amount: number;
  taxKind: FeeOrTaxKind;
  description: string;
}

export interface SplitEvent extends EventEnvelope {
  type: "SPLIT";
  instrument: InstrumentRef;
  /** 0.5 => split 2:1 (misma convención que PriceAdjustment). */
  factor: number;
  effectiveDate: string;
}

export interface CaucionOpenEvent extends EventEnvelope {
  type: "CAUCION_OPEN";
  caucionId: string;
  principal: number;
  tnaPct: number;
  termDays: number;
  maturityDate: string;
  expectedGrossInterest: number;
}

export interface CaucionMatureEvent extends EventEnvelope {
  type: "CAUCION_MATURE";
  caucionId: string;
  principal: number;
  grossInterest: number;
  realizedDate: string;
}

export interface AdjustEvent extends EventEnvelope {
  type: "ADJUST";
  instrument: InstrumentRef | null;
  cashCurrency: CashCurrency | null;
  quantityDelta: number | null;
  amountDelta: number | null;
  /** Una renta que no es dividendo (interés u otra): suma al resultado y no es un aporte. */
  income?: { kind: "DIVIDEND" | "INTEREST" | "OTHER"; assetClass: "stock" | "cedear" | "fci" | "cash" | "other"; symbol: string };
  /** Foto que no cuenta porque el papel ya tiene operaciones: se guarda por su precio y para no perderla. */
  coveredSnapshot?: { quantity: number; avgCost?: number; refPrice?: number; refPriceDate?: string };
  reason: string;
}

/** Unión discriminada de 16 variantes append-only (incluye ambas puntas de transferencia). */
export type PortfolioEvent =
  | BuyEvent
  | SellEvent
  | DepositEvent
  | WithdrawalEvent
  | TransferInEvent
  | TransferOutEvent
  | FxConversionEvent
  | CouponEvent
  | AmortizationEvent
  | DividendEvent
  | FeeEvent
  | TaxEvent
  | SplitEvent
  | CaucionOpenEvent
  | CaucionMatureEvent
  | AdjustEvent;

export type ImportAdapterId =
  | "cocos_csv"
  | "iol_xlsx"
  | "balanz_xlsx"
  | "bmb_csv"
  | "turbonos_template"
  | "generic_table"
  | "legacy_migration";

export interface ImportBatch {
  id: string;
  accountId: string;
  adapterId: ImportAdapterId;
  fileName: string;
  fileHash: string;
  importedAt: string;
  rowCount: number;
  eventIds: string[];
  warnings: string[];
  revertedAt: string | null;
}

export type MarketStatus = "live" | "close" | "stale" | "missing";

export interface ValuationResult<T> {
  /** null cuando marketStatus === "missing" o falta tipo de cambio requerido. */
  value: T | null;
  marketStatus: MarketStatus;
  priceDate: string | null;
  source: string;
  /** INVARIANTE: si es true, prohibido sumar al NAV. */
  isTheoretical: boolean;
  warnings: string[];
}

export interface NegativeCashAccount {
  accountId: string;
  currency: CashCurrency;
  balance: number;
}

export interface DataQualityMeta {
  asOfDate: string;
  /** % del patrimonio con precio real de mercado (no stale crítico). */
  /** Parte del patrimonio con precio de estos días, con lo que no tiene precio a su costo. null: falta también el costo o el dólar. */
  coveragePct: number | null;
  pricedCount: number;
  missingPriceIds: string[];
  staleIds: string[];
  missingFxEventIds: string[];
  missingCostIds: string[];
  /** Acciones y CEDEARs sin dividendos históricos cargados. */
  priceReturnOnlyIds: string[];
  negativeCashAccounts: NegativeCashAccount[];
  excludedByReason: Record<string, string[]>;
  /** Diferencia entre el patrimonio de los dos libros; invariante < 0,01. null: no se pudo comparar. */
  reconciliationDiff: number | null;
  /** Activos cuyo resultado no explica la plata que entró y salió por ellos. */
  resultGaps: Array<{ symbol: string; diffArs: number }>;
}

export interface CashBucketBalance {
  accountId: string;
  currency: CashCurrency;
  available: number;
  pendingT1: number;
  lockedCaucion: number;
  /** Saldo trade-date no comprometido en caución (available + pendingT1). */
  netTotal: number;
}

export interface CashLedgerEntry {
  eventId: string;
  accountId: string;
  currency: CashCurrency;
  bucket: "available" | "pendingT1" | "lockedCaucion";
  amount: number;
  tradeDate: string;
  valueDate: string;
  eventType: PortfolioEvent["type"];
}

export interface ReceivableItem {
  eventId: string;
  accountId: string;
  instrumentId: string;
  symbol: string;
  kind: "COUPON" | "AMORTIZATION" | "DIVIDEND";
  currency: CashCurrency;
  netAmount: number;
  recordDate: string;
  paymentDate: string;
}

export interface OpenCaucionState {
  caucionId: string;
  eventId: string;
  accountId: string;
  currency: CashCurrency;
  principal: number;
  tnaPct: number;
  termDays: number;
  openDate: string;
  maturityDate: string;
  elapsedDays: number;
  expectedGrossInterest: number;
  accruedInterest: number;
  carryingValue: number;
}

export interface CashLedgerState {
  asOfDate: string;
  balances: CashBucketBalance[];
  entries: CashLedgerEntry[];
  receivables: ReceivableItem[];
  openCauciones: OpenCaucionState[];
  negativeCashAccounts: NegativeCashAccount[];
}

/** Salió de una cuenta más de lo que tenía, y el resto estaba en otra cuenta propia: se descuenta de ahí. */
export interface WrongAccountWarning {
  eventId: string;
  /** La cuenta en la que se cargó. */
  accountId: string;
  /** Las que tenían el papel. */
  heldInAccountIds: string[];
  symbol: string;
  date: string;
  quantity: number;
}

export interface OversoldWarning {
  eventId: string;
  accountId: string;
  instrumentId: string;
  symbol: string;
  date: string;
  requestedQty: number;
  availableQty: number;
  excessQty: number;
}

/** Lo que queda de una compra. Los costos son de lo que queda, con comisiones; null: sin dato. */
export interface CostTranche {
  /** null: tenencia cargada sin fecha de compra. */
  date: string | null;
  quantity: number;
  costNative: number | null;
  costArs: number | null;
  costUsdMep: number | null;
}

export interface UnifiedPositionLot {
  key: string;
  accountId: string;
  instrument: InstrumentRef;
  priceUnit: 1 | 100;
  quantity: number;
  openCostNative: number | null;
  openCostArs: number | null;
  openCostUsdMep: number | null;
  openCostUsdCcl: number | null;
  avgCostNative: number | null;
  realizedPnlNative: number;
  realizedPnlArs: number | null;
  realizedPnlUsdMep: number | null;
  realizedPnlUsdCcl: number | null;
  couponsNative: number;
  couponsArs: number | null;
  couponsUsdMep: number | null;
  couponsUsdCcl: number | null;
  dividendsNative: number;
  dividendsArs: number | null;
  dividendsUsdMep: number | null;
  dividendsUsdCcl: number | null;
  feesNative: number;
  taxesNative: number;
  firstBuyDate: string | null;
  /** Las compras que siguen abiertas si cada venta sale de la más vieja (FIFO). El resto del lote usa el precio promedio. */
  tranches: CostTranche[];
  /** Resultado de lo vendido y amortizado, con el costo FIFO. null: falta un costo o un tipo de cambio. */
  fifoRealizedArs: number | null;
  fifoRealizedUsdMep: number | null;
  hasMissingFx: boolean;
  hasMissingCost: boolean;
}

export interface UnifiedBookState {
  asOfDate: string;
  lots: UnifiedPositionLot[];
  cash: CashLedgerState;
  oversold: OversoldWarning[];
  wrongAccount: WrongAccountWarning[];
  missingFxEventIds: string[];
  missingCostIds: string[];
  reversedIds: string[];
  auditLog: PortfolioEvent[];
}

export interface MarketPriceInput {
  price: number | null;
  priceUnit?: 1 | 100;
  currency?: CashCurrency;
  marketStatus: MarketStatus;
  priceDate: string | null;
  source: string;
  /** Precio teórico (ej. DCF) separado del precio de mercado; nunca suma al NAV. */
  theoreticalPrice?: number | null;
  theoreticalSource?: string;
}

export interface EvaluatedPosition {
  lot: UnifiedPositionLot;
  marketValue: ValuationResult<number>;
  theoreticalValue: ValuationResult<number> | null;
  costBasis: number | null;
  unrealizedPnl: number | null;
  weightPct: number | null;
}

export interface UnifiedValuationSnapshot {
  asOfDate: string;
  reportCurrency: ReportCurrency;
  nav: number | null;
  positionsTotal: number;
  cashTotal: number;
  caucionesTotal: number;
  receivablesTotal: number;
  theoreticalTotal: number;
  positions: EvaluatedPosition[];
  quality: DataQualityMeta;
}

/**
 * Genera un UUID v7 (RFC 9562) ordenable por tiempo (timestamp de 48 bits en ms + aleatoriedad),
 * sin dependencias externas.
 */
export function newUuidV7(now: Date = new Date()): string {
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    throw new Error("El entorno no dispone de crypto.getRandomValues para generar UUID v7");
  }
  const ms = Math.max(0, Math.floor(now.getTime()));
  bytes[0] = Math.floor(ms / 2 ** 40) & 0xff;
  bytes[1] = Math.floor(ms / 2 ** 32) & 0xff;
  bytes[2] = Math.floor(ms / 2 ** 24) & 0xff;
  bytes[3] = Math.floor(ms / 2 ** 16) & 0xff;
  bytes[4] = Math.floor(ms / 2 ** 8) & 0xff;
  bytes[5] = ms & 0xff;
  // Versión 7 (0111xxxx) y variante RFC 4122/9562 (10xxxxxx).
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
