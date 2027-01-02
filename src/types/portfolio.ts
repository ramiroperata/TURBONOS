import type { NormalTurnover } from "./equity";
import type { CashCurrency } from "./portfolioV2";
import type { CalculatorSpecies, PortfolioLedgerAnalytics } from "./turbonos";

/**
 * Cartera completa. Los bonos y ONs del catálogo siguen en `PortfolioTrade` y `PortfolioPosition`
 * (turbonos.ts), que también usan Macro, los cobros y las alertas. Acá va lo que no está en el
 * catálogo: acciones, CEDEARs, fondos y efectivo.
 */
export type AssetClass = "stock" | "cedear" | "fci" | "cash" | "other";
export type HoldingClass = AssetClass | "bond" | "on";
export type Ccy = "ARS" | "USD";

/** Tenencia sin operaciones: una foto del broker o una carga a mano. */
export interface AssetPosition {
  id: string;
  assetClass: AssetClass;
  /** GGAL, AAPL, el nombre del fondo, o "ARS" / "USD" para el efectivo. */
  symbol: string;
  name?: string;
  /** Moneda de `avgCost` y `refPrice`. */
  currency: Ccy;
  quantity: number;
  /** Día en que la cantidad era esta: un split posterior la cambia. */
  asOfISO?: string;
  /** Precio promedio de compra por unidad. */
  avgCost?: number;
  /** MEP del día de la compra, para medir el resultado en dólares. */
  costFxMep?: number;
  /** Último precio que trajo el archivo o que cargó el usuario, por unidad. */
  refPrice?: number;
  refPriceDate?: string;
  source: "cocos" | "manual";
}

/**
 * `transfer`: vino de otra cuenta con su costo, o se fue sin venderse: no realiza resultado.
 * `unknownCost`: entró y no se sabe cuánto costó. `adjust`: corrige la cantidad y deja el costo total.
 */
export type InKind = "transfer" | "unknownCost" | "adjust";

export interface AssetTrade {
  id: string;
  /** Concertación, YYYY-MM-DD. */
  date: string;
  side: "BUY" | "SELL";
  assetClass: AssetClass;
  symbol: string;
  name?: string;
  currency: Ccy;
  quantity: number;
  /** Por unidad, en `currency`, sin gastos. */
  price: number;
  /** Comisión, derechos e IVA, en `currency`. */
  feeAmount: number;
  /** null: no se conoce. El costo en la otra moneda queda sin dato. */
  fxMepAtTrade: number | null;
  /** Entró o salió sin plata de por medio. Ver `InKind`. */
  inKind?: InKind;
  source: "cocos" | "manual";
}

/** Dividendos y otras rentas. Los cupones de los bonos del catálogo los calcula el libro. */
export interface AssetIncome {
  id: string;
  date: string;
  kind: "DIVIDEND" | "INTEREST" | "OTHER";
  assetClass: AssetClass;
  symbol: string;
  currency: Ccy;
  /** Neto de retenciones, en `currency`. */
  amount: number;
  fxMepAtDate: number | null;
}

export interface PortfolioAssets {
  positions: AssetPosition[];
  trades: AssetTrade[];
  incomes: AssetIncome[];
}

export const EMPTY_ASSETS: PortfolioAssets = { positions: [], trades: [], incomes: [] };

// ---------------------------------------------------------------------------
// Precios e historia
// ---------------------------------------------------------------------------

export type FeedKind = "bonds" | "stocks" | "cedears";
/** De dónde sale la historia de un precio, p. ej. `cedears:AAPL` o `bonds:AL30D`. */
export type FeedKey = `${FeedKind}:${string}`;

export interface AssetQuote {
  symbol: string;
  assetClass: "stock" | "cedear";
  currency: Ccy;
  last: number | null;
  bid: number | null;
  ask: number | null;
  /** Variación de la rueda, en %. Con `volume` en null es la de la última que operó, que puede no ser la última. */
  pctChange: number | null;
  /** Nominales operados en la rueda. null: la fuente ya los borró, como hace con el mercado cerrado. */
  volume: number | null;
}

export interface FundQuote {
  name: string;
  /** Valor de una cuotaparte, en la moneda del fondo. */
  price: number;
  currency: Ccy;
  /** `metadata` si vino de la fuente; `name` si se dedujo del nombre del fondo. */
  currencySource?: "metadata" | "name";
  date: string;
  /** El fondo rescata en el día (mercado de dinero). */
  isMoneyMarket: boolean;
}

/** `GET /api/portfolio/quotes?symbols=GGAL,AAPL&funds=Cocos%20Ahorro` */
export interface PortfolioQuotesResponse {
  updatedAt: string;
  quotes: Record<string, AssetQuote>;
  /** Por el nombre pedido, no por el que publica la CNV. */
  funds: Record<string, FundQuote>;
  /** Todos los símbolos que cotizan hoy: sirve para reconocer un papel del archivo. */
  universe: { stocks: string[]; cedears: string[] };
  missing: string[];
}

/** Un pago que el precio deja de incluir. */
export interface HistoryPayment {
  /** Primera rueda en la que el precio ya no lo incluye. */
  date: string;
  /** Cada 100 VN y en la moneda de la serie. null: hubo pago y no se sabe de cuánto. */
  amount: number | null;
}

/** Split o cambio de ratio. Los precios anteriores ya vienen multiplicados por `factor`. */
export interface PriceAdjustment {
  key: FeedKey;
  /** Primera rueda con el precio nuevo. */
  date: string;
  /** 0,1 en un split 10 a 1: antes de `date`, cada unidad equivale a 1/factor de las de hoy. */
  factor: number;
}

export interface LastTrade {
  date: string;
  volume: number;
}

export type FxRoute = "mep" | "ccl" | "official";

/**
 * `GET /api/portfolio/history?keys=cedears:AAPL,bonds:AL30D`. Todas las series van alineadas con
 * `dates` (ruedas, de la más vieja a la más nueva) y llevan null donde no hay dato.
 */
export interface PortfolioHistoryResponse {
  updatedAt: string;
  dates: string[];
  /** Cierre por unidad (cada 100 VN en bonos), en `currency[key]`, ajustado por splits. */
  prices: Record<string, Array<number | null>>;
  currency: Record<string, Ccy>;
  payments: Record<string, HistoryPayment[]>;
  adjustments: PriceAdjustment[];
  /** Última rueda con operaciones de cada acción y CEDEAR, y los nominales operados. */
  lastTrades: Record<string, LastTrade>;
  /** Operado mediano en pesos en las 20 ruedas previas. En un bono suma sus especies. */
  normalTurnover?: Record<string, NormalTurnover>;
  /** Claves pedidas sin historia. */
  missing: string[];
  /** Pesos por dólar. */
  fx: Record<FxRoute, Array<number | null>>;
  /** CER del día. */
  cer: Array<number | null>;
  /** TNA en %. */
  rates: Record<"plazoFijo" | "tamar", Array<number | null>>;
  /** Alguna fuente no contestó: puede faltar un precio, el dólar o el CER de algunos días. */
  isPartial?: boolean;
}

// ---------------------------------------------------------------------------
// Libro de tenencias
// ---------------------------------------------------------------------------

export interface BookHolding {
  /** `clase:símbolo:especie o moneda`. Es la clave de React y la de los resultados. */
  key: string;
  holdingClass: HoldingClass;
  symbol: string;
  name: string;
  /** Soberanos, BOPREAL, Tasa fija, CER, ONs, Acciones, CEDEARs, Fondos, Efectivo… */
  familyLabel: string;
  /** Solo bonos y ONs. */
  species: CalculatorSpecies | null;
  /** Moneda de `price` y `avgCost`. */
  currency: Ccy;
  /** Solo el efectivo de la caja: separa los dólares MEP de los cable y los del exterior. */
  cashCurrency?: CashCurrency;
  /** VN en bonos, unidades en el resto, importe en el efectivo. */
  quantity: number;
  /** Cuántas unidades cubre `price`: 100 en bonos y ONs, 1 en el resto. */
  priceUnit: 1 | 100;
  price: number | null;
  /** `live`: cotización. `file`: del archivo importado o cargado a mano. `missing`: sin precio de mercado (no suma al total). */
  priceSource: "live" | "file" | "missing";
  /** Bono en dólares cuya especie no cotiza: el precio se pasó desde esta otra con el MEP y el CCL. */
  priceEstimatedFrom?: "ars" | "mep" | "ccl";
  /** Fecha del precio cuando no es una cotización. */
  priceDate: string | null;
  /** Variación de la rueda en la moneda del precio, en %. */
  dayChangePct: number | null;
  dayPnlArs: number | null;
  dayPnlUsd: number | null;
  /** Lo que entró por ventas de esa rueda. */
  daySoldArs?: number;
  daySoldUsd?: number;
  valueArs: number;
  /** Al MEP. null si falta el tipo de cambio en vivo. */
  valueUsd: number | null;
  /** Valor teórico DCF informativo cuando falta precio de mercado: nunca entra al total. */
  theoreticalValueArs?: number | null;
  theoreticalValueUsd?: number | null;
  /** true si tiene precio pero falta el MEP o CCL en vivo para convertirlo. */
  missingLiveFx?: boolean;
  weightPct: number;
  avgCost: number | null;
  costArs: number | null;
  costUsd: number | null;
  /** Resultado no realizado. null si no se cargó el costo. */
  pnlArs: number | null;
  pnlArsPct: number | null;
  pnlUsd: number | null;
  pnlUsdPct: number | null;
  firstBuyDate: string | null;
  modifiedDuration: number | null;
  dv01Usd: number | null;
  /** Fecha del put si el tenedor tiene uno por delante; si no, el vencimiento. */
  maturityDate: string | null;
  yieldPct: number | null;
  yieldLabel: string | null;
  /** Monto operado en la rueda, en pesos, sumando la especie en pesos y la D de los bonos. */
  tradedArs: number | null;
  /** Historia de su precio. null: no hay (efectivo, fondos). */
  feedKey: FeedKey | null;
  /** true si sale de operaciones cargadas; false si es una foto sin fecha de compra. */
  fromTrades: boolean;
  /** Id de la posición guardada, cuando no sale de operaciones. */
  positionId: string | null;
  /** Solo en los renglones que arma el libro de caja. Una caución o un cobro pendiente no es plata disponible. */
  cashKind?: "balance" | "caucion" | "receivable";
  /** Cuándo vuelve a la caja una caución o entra un cobro pendiente. */
  availableISO?: string;
}

/** Compra, venta o cobro, en una sola lista para bonos y para el resto. */
export interface BookMove {
  date: string;
  /** Clave de la tenencia, aunque ya esté cerrada. */
  key: string;
  kind: "BUY" | "SELL" | "INCOME";
  /** VN o unidades de hoy (ya ajustadas por splits). 0 en los cobros. */
  quantity: number;
  /** Plata que se pagó (compra, con gastos) o que entró (venta neta de gastos, cobro). Siempre positiva. */
  amountArs: number;
  amountUsd: number;
  /** Sin plata de por medio: para medir el rendimiento vale el precio de mercado, no `amountArs`. */
  inKind?: InKind;
  /** No se conoce el dólar de esa fecha: el importe en la otra moneda está en 0 y no se puede usar. */
  fxMissing?: boolean;
}

/** Resultado de un activo desde que se compró: lo realizado, lo cobrado y lo abierto. */
export interface AssetResult {
  key: string;
  symbol: string;
  name: string;
  holdingClass: HoldingClass;
  familyLabel: string;
  isOpen: boolean;
  /** Plata puesta en compras, con gastos. */
  investedArs: number;
  investedUsd: number;
  unrealizedArs: number;
  unrealizedUsd: number;
  realizedArs: number;
  realizedUsd: number;
  incomeArs: number;
  incomeUsd: number;
  totalArs: number;
  totalUsd: number;
}

export interface PortfolioBook {
  dateISO: string;
  fx: { mep: number | null; ccl: number | null; official: number | null };
  /** De mayor a menor valor. Incluye el efectivo. */
  holdings: BookHolding[];
  /** Cerradas incluidas. No trae el efectivo, lo que no tiene costo ni lo abierto que no tiene precio. */
  results: AssetResult[];
  moves: BookMove[];
  totalArs: number;
  /** Lo que se tiene, sin restar los saldos negativos: sobre esto se miden los pesos y las coberturas. */
  ownedArs: number;
  /** null si falta el dólar MEP en vivo. */
  totalUsd: number | null;
  /** Pesos en la caja, sin lo colocado en cauciones ni lo que falta cobrar. */
  cashArs: number;
  /** Dólares en efectivo, en dólares. */
  cashUsd: number;
  dayPnlArs: number;
  /** null si falta el dólar MEP en vivo. */
  dayPnlUsd: number | null;
  dayPct: number | null;
  /** Vendidos enteros en la rueda: ya no son tenencias y su resultado del día no está en la cuenta. */
  daySoldOut: string[];
  /** Qué parte del valor tiene variación del día, en %. */
  dayCoveragePct: number;
  investedArs: number;
  investedUsd: number;
  /** Gastos e impuestos sueltos, interés de cauciones y rentas del efectivo: van en el total, no en `results`. */
  cashResult: { ars: number; usd: number; missingFx: number };
  totalPnlArs: number;
  totalPnlUsd: number;
  /** Sobre lo invertido. null si no hay ningún costo cargado. */
  returnArsPct: number | null;
  returnUsdPct: number | null;
  unrealizedArs: number;
  unrealizedUsd: number;
  realizedArs: number;
  realizedUsd: number;
  incomeArs: number;
  incomeUsd: number;
  feesArs: number;
  feesUsd: number;
  /** Tenencias sin costo (menos el efectivo): su resultado no se puede medir. */
  withoutCost: string[];
  /** Sin ningún precio de mercado: no suman al total y quedan fuera de los resultados. */
  withoutPrice: string[];
  /** Con precio pero sin el MEP o CCL en vivo necesario para valuarlas. */
  withoutFx: string[];
  /** El libro de bonos y ONs, con cobros, duration y DV01. */
  ledger: PortfolioLedgerAnalytics;
}

// ---------------------------------------------------------------------------
// Benchmarks
// ---------------------------------------------------------------------------

export type BenchmarkRef =
  | { kind: "feed"; key: FeedKey }
  | { kind: "fx"; route: FxRoute }
  | { kind: "cer" }
  | { kind: "rate"; rate: "plazoFijo" | "tamar" };

export interface BenchmarkComponent {
  ref: BenchmarkRef;
  weightPct: number;
}

export interface Benchmark {
  id: string;
  name: string;
  /** Los pesos se llevan a 100 y se rebalancean cada rueda. */
  components: BenchmarkComponent[];
  custom?: boolean;
}

/** En qué se miden los retornos. `REAL`: pesos descontando el CER. */
export type ReturnCurrency = "ARS" | "MEP" | "CCL" | "OFFICIAL" | "REAL";
