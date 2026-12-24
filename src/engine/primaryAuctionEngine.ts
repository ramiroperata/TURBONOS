/**
 * Comparador de licitación primaria del Tesoro vs curva secundaria.
 *
 * Funciones puras: toda la valuación sale de dcfEngine (valuateBond, CER oficial 16→15,
 * TAMAR, A3500), la curva de curveEngine, los costos de executionEngine, el calendario
 * de calendarAR y la fecha de registro de couponCutEngine. Acá solo se arma el
 * instrumento, se busca numéricamente la tasa o el precio y se aplican las fórmulas de
 * breakeven y pickup.
 */
import { DAYS_PER_MONTH } from "@/lib/dayCount";
import { formatTamarPlusSpread } from "@/engine/curveNodes";
import type {
  AuctionBenchmarkSource,
  AuctionFamily,
  AuctionFundingResolution,
  AuctionRateSet,
  AuctionSignal,
  AuctionWarning,
  BondCatalogItem,
  BondValuation,
  CaucionRates,
  DiscountTermStructureSummary,
  ExecutionCostConfig,
  MarketQuote,
  OverridesByTicker,
  PrimaryAuctionCall,
  PrimaryAuctionEvaluation,
  PrimaryAuctionItem,
  PrimaryAuctionItemResult,
  QuoteQuality,
  QuoteQualityStatus,
  RemDefaults,
  ScenarioAssumptions,
  TickerOverride,
} from "@/types/turbonos";
import {
  type DiscountCurveResolver,
  computeCerRefAtSettlement,
  diffCalendarDays,
  getSettlementDateTPlus1,
  teaToTem,
  valuateBond,
} from "@/engine/dcfEngine";
import { oneWayCostBps } from "@/engine/executionEngine";
import { isFlowPayableForSettlement } from "@/engine/couponCutEngine";
import { DEFAULT_CER_LAG_BUSINESS_DAYS } from "@/engine/cerProjection";
import { addArgBusinessDays, adjustFollowingBusinessDay } from "@/lib/calendarAR";

export const UPCOMING_AUCTION_STORAGE_KEY = "turbonos:v2:upcoming_auction";
export const PRIMARY_AUCTION_SCHEMA_VERSION = 1;
export const AUCTION_SETTLEMENT_LAG_BDAYS = 2;
/** Premio mínimo (pb de TEA) para marcar "Conviene" en contado. */
export const CASH_PREMIUM_THRESHOLD_BPS = 15;
/** Pickup mínimo (%) para marcar "Conviene" en canje. */
export const SWAP_PICKUP_THRESHOLD_PCT = 0.15;
export const MAX_PRIMARY_COMMISSION_PCT = 5;
export const MAX_AUCTION_ITEMS = 40;
export const TEMPLATE_TITLE =
  "Plantilla editable de prueba — reemplazar con datos oficiales del llamado";

/** Cotizaciones que sirven como referencia ejecutable (Ask). */
const USABLE_QUOTE_STATUSES: ReadonlySet<QuoteQualityStatus> = new Set([
  "FRESH",
  "WIDE",
  "CLOSED_REF",
]);

const FIXED_PRICE_QUALITY: QuoteQuality = {
  status: "FRESH",
  bidAskSpreadPct: 0,
  curveWeight: 1,
  excludedFromCurve: false,
};

export interface PrimaryAuctionContext {
  catalog: BondCatalogItem[];
  rem: RemDefaults;
  globalScenario: ScenarioAssumptions;
  overridesByTicker?: OverridesByTicker;
  quotes: Record<string, MarketQuote>;
  quoteQualityByTicker?: Record<string, QuoteQuality>;
  discountCurve: DiscountCurveResolver & { summary: DiscountTermStructureSummary };
  /** Fecha de concertación del secundario; el secundario liquida en T+1 hábil. */
  valuationDateISO: string;
  executionCosts: ExecutionCostConfig;
  caucion?: CaucionRates | null;
}

// ─── Instrumento ──────────────────────────────────────────────────────────────

export interface ResolvedAuctionInstrument {
  bond: BondCatalogItem;
  tickerOverride?: TickerOverride;
  isSynthetic: boolean;
  warnings: AuctionWarning[];
}

function familyOfBond(bond: BondCatalogItem): AuctionFamily | null {
  if (
    bond.type === "FIXED" ||
    bond.type === "CER" ||
    bond.type === "TAMAR" ||
    bond.type === "DOLLAR_LINKED"
  ) {
    return bond.type;
  }
  return null;
}

export function findCatalogBond(
  catalog: BondCatalogItem[],
  ticker: string | undefined
): BondCatalogItem | undefined {
  if (!ticker) return undefined;
  const t = ticker.trim().toUpperCase();
  return catalog.find((b) => b.ticker.toUpperCase() === t);
}

/** Identificador sintético de una emisión nueva (no colisiona con tickers reales). */
export function syntheticAuctionTicker(itemId: string): string {
  return `LIC-${itemId}`;
}

/**
 * Bono del catálogo (reapertura) o bono sintético cupón cero (emisión nueva) con la
 * misma estructura que los del catálogo, para valuarlo con los motores existentes.
 */
export function resolveAuctionInstrument(
  item: PrimaryAuctionItem,
  settlementDate: string,
  ctx: Pick<PrimaryAuctionContext, "catalog" | "rem" | "globalScenario" | "overridesByTicker">
): { ok: true; instrument: ResolvedAuctionInstrument } | { ok: false; error: string } {
  if (item.mode === "REOPENING") {
    const bond = findCatalogBond(ctx.catalog, item.reopeningTicker);
    if (!bond) return { ok: false, error: `No encuentro ${item.reopeningTicker ?? "el ticker"} en el catálogo.` };
    const fam = familyOfBond(bond);
    if (fam !== item.family) {
      return { ok: false, error: `${bond.ticker} no es de la familia elegida.` };
    }
    if (adjustFollowingBusinessDay(bond.maturityDate) <= settlementDate) {
      return { ok: false, error: `${bond.ticker} vence antes de la liquidación.` };
    }
    return {
      ok: true,
      instrument: {
        bond,
        tickerOverride: ctx.overridesByTicker?.[bond.ticker],
        isSynthetic: false,
        warnings: [],
      },
    };
  }

  const maturity = item.maturityDate;
  if (!maturity || !isIsoDate(maturity)) {
    return { ok: false, error: "La emisión nueva necesita fecha de vencimiento." };
  }
  if (adjustFollowingBusinessDay(maturity) <= settlementDate) {
    return { ok: false, error: "El vencimiento tiene que ser posterior a la liquidación." };
  }
  const finalPayment = item.finalPaymentPer100VN ?? 100;
  const ticker = syntheticAuctionTicker(item.id);
  const base = {
    ticker,
    name: item.label,
    law: "ARG",
    issueDate: settlementDate,
    maturityDate: maturity,
    dayCount: "ACT/365",
    priceUnit: 100,
  };
  const warnings: AuctionWarning[] = [];

  let bond: BondCatalogItem;
  if (item.family === "FIXED") {
    bond = {
      ...base,
      type: "FIXED",
      subType: "LECAP",
      currency: "ARS",
      cashflows: [
        {
          date: maturity,
          interest: Number((finalPayment - 100).toFixed(10)),
          amortization: 100,
          amount: finalPayment,
        },
      ],
    };
  } else if (item.family === "CER") {
    const lag = { cerLagBusinessDays: DEFAULT_CER_LAG_BUSINESS_DAYS };
    const draft: BondCatalogItem = {
      ...base,
      ...lag,
      type: "CER",
      subType: "LECER",
      currency: "ARS",
      cashflows: [
        { date: maturity, realInterest: 0, realAmortization: finalPayment, realAmount: finalPayment },
      ],
    };
    // CER base = CER(liquidación − 10 hábiles): dato BCRA publicado o escalón 16→15.
    const cerBase =
      item.cerBase && item.cerBase > 0
        ? item.cerBase
        : computeCerRefAtSettlement(draft, ctx.rem, ctx.globalScenario, settlementDate);
    bond = { ...draft, cerBase };
  } else if (item.family === "TAMAR") {
    if (item.tamarSpreadTNA === undefined) {
      warnings.push({
        code: "TAMAR_SPREAD_DEFAULT",
        message: "Sin margen sobre TAMAR cargado: se usa 0%.",
      });
    }
    bond = {
      ...base,
      type: "TAMAR",
      subType: "LETAMAR",
      currency: "ARS",
      dayCount: "30/360",
      spreadTNA: (item.tamarSpreadTNA ?? 0) / 100,
      compounding: "MONTHLY_TEM_CAPITALIZED",
      tamarLagBusinessDays: 10,
      cashflows: [{ date: maturity, amortization: finalPayment, isVariableCoupon: true }],
    };
  } else {
    bond = {
      ...base,
      type: "DOLLAR_LINKED",
      subType: "LELINK",
      currency: "USD_LINKED_ARS",
      fxReference: "BCRA_A3500",
      cashflows: [{ date: maturity, usdAmount: finalPayment }],
    };
  }
  return { ok: true, instrument: { bond, isSynthetic: true, warnings } };
}

function priceQuote(ticker: string, price: number): MarketQuote {
  return { ticker, bid: price, ask: price, last: price, mid: price };
}

/** Valuación del instrumento a una fecha de liquidación, opcionalmente a un precio dado. */
function valueInstrument(
  inst: ResolvedAuctionInstrument,
  ctx: PrimaryAuctionContext,
  settlementDateISO: string,
  price: number | null
): BondValuation {
  return valuateBond({
    bond: inst.bond,
    rem: ctx.rem,
    globalScenario: ctx.globalScenario,
    tickerOverride: inst.tickerOverride,
    quote: price !== null ? priceQuote(inst.bond.ticker, price) : null,
    priceMode: "mid",
    valuationDateISO: ctx.valuationDateISO,
    settlementDateISO,
    discountCurve: ctx.discountCurve,
    quoteQuality: FIXED_PRICE_QUALITY,
  });
}

// ─── Precio ⇄ tasa ────────────────────────────────────────────────────────────

/** Pago final y plazo de una LECAP/BONCAP de un solo flujo (null si tiene cupones). */
function singleFixedFlow(
  bond: BondCatalogItem,
  settlementDate: string
): { finalPayment: number; days: number } | null {
  if (bond.type !== "FIXED") return null;
  const future = bond.cashflows.filter(
    (f) => adjustFollowingBusinessDay(f.date) > settlementDate
  );
  if (future.length !== 1) return null;
  const f = future[0];
  const finalPayment = f.amount ?? (f.amortization ?? 0) + (f.interest ?? 0);
  const days = diffCalendarDays(settlementDate, adjustFollowingBusinessDay(f.date));
  if (!(finalPayment > 0) || days <= 0) return null;
  return { finalPayment, days };
}

/** LECAP: TEM = (F/P)^((365/12)/d) − 1 y TEA = (F/P)^(365/d) − 1, en %. */
export function fixedRatesFromPrice(
  finalPayment: number,
  price: number,
  days: number
): { temPct: number; teaPct: number } {
  const ratio = finalPayment / price;
  return {
    temPct: (Math.pow(ratio, DAYS_PER_MONTH / days) - 1) * 100,
    teaPct: (Math.pow(ratio, 365 / days) - 1) * 100,
  };
}

/** LECAP: P = F / (1 + TEM)^(d/30). */
export function fixedPriceFromTem(finalPayment: number, temPct: number, days: number): number {
  return finalPayment / Math.pow(1 + temPct / 100, days / DAYS_PER_MONTH);
}

export function temToTea(temPct: number): number {
  return (Math.pow(1 + temPct / 100, 12) - 1) * 100;
}

function rateSetFromNative(family: AuctionFamily, nativePct: number): AuctionRateSet {
  if (family === "FIXED") {
    return { nativePct, teaPct: temToTea(nativePct), temPct: nativePct };
  }
  return { nativePct, teaPct: nativePct, temPct: null };
}

/** Tasa nativa que calcula el motor DCF para una valuación ya hecha a un precio. */
function nativeRateFromValuation(family: AuctionFamily, v: BondValuation): number | null {
  if (family === "CER") return v.realTIR;
  if (family === "DOLLAR_LINKED") return v.usdOfficialTIR;
  if (family === "FIXED") return v.impliedTEA !== null ? teaToTem(v.impliedTEA) : null;
  return v.impliedTEA;
}

/**
 * Tasa nativa (%) del instrumento a un precio c/100 VN, liquidando en settlementDate:
 * TEM para FIXED, TIR real para CER, TEA para TAMAR y TIR en USD para DL.
 */
export function auctionPriceToRate(
  inst: ResolvedAuctionInstrument,
  family: AuctionFamily,
  price: number,
  settlementDate: string,
  ctx: PrimaryAuctionContext
): AuctionRateSet | null {
  if (!(price > 0) || !Number.isFinite(price)) return null;
  const single = singleFixedFlow(inst.bond, settlementDate);
  if (family === "FIXED" && single) {
    const r = fixedRatesFromPrice(single.finalPayment, price, single.days);
    return { nativePct: r.temPct, teaPct: r.teaPct, temPct: r.temPct };
  }
  const native = nativeRateFromValuation(family, valueInstrument(inst, ctx, settlementDate, price));
  return native === null ? null : rateSetFromNative(family, native);
}

const PRICE_SEARCH_ITERATIONS = 80;
const PRICE_SEARCH_REL_TOL = 1e-12;

/**
 * Precio c/100 VN que rinde la tasa nativa pedida. FIXED de un flujo es cerrado; el
 * resto busca por bisección en log-precio sobre la tasa que calcula el motor DCF
 * (decreciente en el precio), así no se duplica la matemática de CER, TAMAR o A3500.
 */
export function auctionRateToPrice(
  inst: ResolvedAuctionInstrument,
  family: AuctionFamily,
  nativeRatePct: number,
  settlementDate: string,
  ctx: PrimaryAuctionContext
): number | null {
  if (!Number.isFinite(nativeRatePct)) return null;
  const single = singleFixedFlow(inst.bond, settlementDate);
  if (family === "FIXED" && single) {
    if (nativeRatePct <= -100) return null;
    return fixedPriceFromTem(single.finalPayment, nativeRatePct, single.days);
  }

  const probe = valueInstrument(inst, ctx, settlementDate, null);
  const anchor = probe.totalNominalFlow * 0.8;
  if (!(anchor > 0)) return null;
  const rateAt = (p: number) =>
    nativeRateFromValuation(family, valueInstrument(inst, ctx, settlementDate, p));
  if (rateAt(anchor) === null) return null;

  // La tasa baja cuando sube el precio. Fuera del rango del solver de TIR la tasa es
  // null: por arriba del ancla equivale a "tasa demasiado baja", por debajo a "alta".
  let lo = Math.log(anchor) - 12;
  let hi = Math.log(anchor) + 6;
  for (let i = 0; i < PRICE_SEARCH_ITERATIONS && hi - lo > PRICE_SEARCH_REL_TOL; i++) {
    const mid = (lo + hi) / 2;
    const p = Math.exp(mid);
    const r = rateAt(p);
    const rateTooHigh = r === null ? p < anchor : r > nativeRatePct;
    if (rateTooHigh) lo = mid;
    else hi = mid;
  }
  const price = Math.exp((lo + hi) / 2);
  const check = rateAt(price);
  if (check === null || Math.abs(check - nativeRatePct) > 1e-6) return null;
  return price;
}

// ─── Fondeo y costos ─────────────────────────────────────────────────────────

export function secondarySettlementDate(valuationDateISO: string): string {
  return getSettlementDateTPlus1(valuationDateISO);
}

export function defaultAuctionSettlementDate(auctionDate: string): string {
  return addArgBusinessDays(auctionDate, AUCTION_SETTLEMENT_LAG_BDAYS);
}

/** Tasa corta de la curva en pesos (TEA del primer nodo) como TNA simple equivalente al plazo. */
function shortCurveTna(summary: DiscountTermStructureSummary, days: number): number | null {
  const node = summary.arsPoints.find((p) => p.days > 0);
  if (!node) return null;
  const tea = node.spotTeaPct / 100;
  const d = Math.max(1, days);
  return ((Math.pow(1 + tea, d / 365) - 1) * 365) / d * 100;
}

/**
 * Fondeo entre la liquidación T+1 del secundario y la de la licitación:
 * override manual > caución en vivo (1 día hasta 4 corridos, 7 días si es más largo) >
 * tasa corta de la curva, con aviso. Factor = 1 + r · Δt / 365.
 */
export function resolveAuctionFunding(params: {
  secondarySettlement: string;
  auctionSettlement: string;
  manualTnaPct?: number;
  caucion?: CaucionRates | null;
  curveSummary?: DiscountTermStructureSummary;
}): AuctionFundingResolution {
  const days = diffCalendarDays(params.secondarySettlement, params.auctionSettlement);
  const warnings: AuctionWarning[] = [];
  if (days <= 0) {
    warnings.push({
      code: "NON_POSITIVE_FUNDING_DAYS",
      message:
        days === 0
          ? "La licitación liquida el mismo día que el secundario: sin costo de fondeo."
          : "La licitación liquida antes que el secundario T+1: revisá las fechas.",
    });
  }

  let tnaPct: number | null = null;
  let source: AuctionFundingResolution["source"] = "MANUAL";
  if (params.manualTnaPct !== undefined && Number.isFinite(params.manualTnaPct)) {
    tnaPct = params.manualTnaPct;
  } else {
    const c = params.caucion;
    const preferShort = days <= 4;
    const first = preferShort ? c?.d1Tna : c?.d7Tna;
    const second = preferShort ? c?.d7Tna : c?.d1Tna;
    if (first != null && Number.isFinite(first) && first > 0) {
      tnaPct = first;
      source = preferShort ? "CAUCION_1D" : "CAUCION_7D";
    } else if (second != null && Number.isFinite(second) && second > 0) {
      tnaPct = second;
      source = preferShort ? "CAUCION_7D" : "CAUCION_1D";
    }
    if (tnaPct !== null && c?.source === "estimated") {
      warnings.push({
        code: "FUNDING_ESTIMATED",
        message: "Caución estimada (sin dato en vivo): conviene cargar la tasa a mano.",
      });
    }
    if (tnaPct === null && params.curveSummary) {
      tnaPct = shortCurveTna(params.curveSummary, days);
      source = "CURVE_SHORT";
      warnings.push({
        code: "FUNDING_CURVE_FALLBACK",
        message: "Sin caución disponible: el fondeo usa la tasa corta de la curva en pesos.",
      });
    }
  }
  const r = tnaPct ?? 0;
  const factor = days > 0 ? 1 + (r / 100) * (days / 365) : 1;
  return { tnaPct: r, source, days, factor, warnings };
}

/** Costo por punta en el secundario (fracción) con el perfil activo. */
export function secondaryCostFraction(costs: ExecutionCostConfig, bond?: BondCatalogItem): number {
  return oneWayCostBps(costs, bond) / 10_000;
}

// ─── Referencia de secundario ────────────────────────────────────────────────

interface BenchmarkResolution {
  pricePer100: number;
  source: AuctionBenchmarkSource;
  quoteStatus: QuoteQualityStatus | null;
  warnings: AuctionWarning[];
}

function curveWarnings(
  inst: ResolvedAuctionInstrument,
  ctx: PrimaryAuctionContext
): AuctionWarning[] {
  const out: AuctionWarning[] = [];
  const summary = ctx.discountCurve.summary;
  if (summary.arsCalibration?.calibrationQuality === "DEGRADED") {
    out.push({
      code: "CURVE_DEGRADED",
      message: "Curva en pesos degradada (pocos nodos líquidos): la referencia es menos confiable.",
    });
  }
  const tCut = summary.extrapolationStartDate;
  if (tCut && adjustFollowingBusinessDay(inst.bond.maturityDate) > tCut) {
    out.push({
      code: "EXTRAPOLATED",
      message: `Vence después del último nodo líquido${
        summary.lastLiquidMarketTicker ? ` (${summary.lastLiquidMarketTicker})` : ""
      }: tramo extrapolado con ${formatTamarPlusSpread(summary.longEndSpreadBps ?? 0)}.`,
    });
  }
  return out;
}

/**
 * Precio de referencia en T+1: Ask de BYMA si la cotización es utilizable; si no, valor
 * de la curva. Una emisión nueva siempre usa la curva.
 */
function resolveBenchmark(
  inst: ResolvedAuctionInstrument,
  ctx: PrimaryAuctionContext,
  secondarySettlement: string
): BenchmarkResolution | null {
  if (!inst.isSynthetic) {
    const ticker = inst.bond.ticker;
    const quote = ctx.quotes[ticker] ?? null;
    const status: QuoteQualityStatus =
      ctx.quoteQualityByTicker?.[ticker]?.status ?? (quote ? "FRESH" : "MISSING");
    const ask = quote?.ask ?? null;
    if (USABLE_QUOTE_STATUSES.has(status) && ask !== null && ask > 0) {
      const warnings: AuctionWarning[] = [];
      if (status === "WIDE") {
        warnings.push({
          code: "QUOTE_WIDE",
          message: `Puntas abiertas en ${ticker}: el Ask puede no ser representativo.`,
        });
      }
      return { pricePer100: ask, source: "SECONDARY_ASK", quoteStatus: status, warnings };
    }
    const pv = valueInstrument(inst, ctx, secondarySettlement, null).presentValue;
    if (!(pv > 0)) return null;
    return {
      pricePer100: pv,
      source: "CURVE_FALLBACK",
      quoteStatus: status,
      warnings: [
        {
          code: "QUOTE_FALLBACK",
          message: `Cotización de ${ticker} ${quoteStatusLabel(status)}: se usa el valor de la curva.`,
        },
        ...curveWarnings(inst, ctx),
      ],
    };
  }
  const pv = valueInstrument(inst, ctx, secondarySettlement, null).presentValue;
  if (!(pv > 0)) return null;
  return {
    pricePer100: pv,
    source: "CURVE_INTERPOLATED",
    quoteStatus: null,
    warnings: curveWarnings(inst, ctx),
  };
}

export function quoteStatusLabel(status: QuoteQualityStatus): string {
  switch (status) {
    case "STALE":
      return "vieja";
    case "ONE_SIDED":
      return "con una sola punta";
    case "CROSSED":
      return "cruzada";
    case "MISSING":
      return "sin datos";
    case "WIDE":
      return "con puntas abiertas";
    case "CLOSED_REF":
      return "de cierre";
    default:
      return "en vivo";
  }
}

// ─── Evaluación ──────────────────────────────────────────────────────────────

export function bidPriceFromInput(
  item: Pick<PrimaryAuctionItem, "bidInputMode" | "bidValue">
): number | null {
  if (item.bidInputMode === "PRICE_PER_100") return item.bidValue;
  if (item.bidInputMode === "PRICE_PER_1000") return item.bidValue / 10;
  return null;
}

export function classifyCashSignal(premiumTeaBps: number | null): AuctionSignal {
  if (premiumTeaBps === null) return "NEUTRO";
  if (premiumTeaBps > CASH_PREMIUM_THRESHOLD_BPS) return "CONVIENE";
  if (premiumTeaBps >= 0) return "NEUTRO";
  return "CARO";
}

export function classifySwapSignal(pickupPct: number): AuctionSignal {
  if (pickupPct > SWAP_PICKUP_THRESHOLD_PCT) return "CONVIENE";
  if (pickupPct >= 0) return "NEUTRO";
  return "CARO";
}

interface PreparedItem {
  inst: ResolvedAuctionInstrument;
  secondarySettlement: string;
  funding: AuctionFundingResolution;
  benchmark: BenchmarkResolution;
  bidPrice: number;
  bidRate: AuctionRateSet | null;
  primaryCost: number;
  maturityAdjusted: string;
}

function prepareItem(
  item: PrimaryAuctionItem,
  call: PrimaryAuctionCall,
  ctx: PrimaryAuctionContext
): { ok: true; prep: PreparedItem } | { ok: false; error: string } {
  const resolved = resolveAuctionInstrument(item, call.settlementDate, ctx);
  if (!resolved.ok) return resolved;
  const inst = resolved.instrument;
  const secondarySettlement = secondarySettlementDate(ctx.valuationDateISO);
  const funding = resolveAuctionFunding({
    secondarySettlement,
    auctionSettlement: call.settlementDate,
    manualTnaPct: call.fundingCaucionTNA,
    caucion: ctx.caucion,
    curveSummary: ctx.discountCurve.summary,
  });
  const benchmark = resolveBenchmark(inst, ctx, secondarySettlement);
  if (!benchmark) return { ok: false, error: "No hay referencia de secundario ni de curva." };

  const directPrice = bidPriceFromInput(item);
  const bidPrice =
    directPrice ??
    auctionRateToPrice(inst, item.family, item.bidValue, call.settlementDate, ctx);
  if (bidPrice === null || !(bidPrice > 0)) {
    return { ok: false, error: "No pude convertir la tasa ofertada a precio." };
  }
  const bidRate =
    directPrice === null
      ? rateSetFromNative(item.family, item.bidValue)
      : auctionPriceToRate(inst, item.family, bidPrice, call.settlementDate, ctx);

  return {
    ok: true,
    prep: {
      inst,
      secondarySettlement,
      funding,
      benchmark,
      bidPrice,
      bidRate,
      primaryCost: call.primaryCommissionPct / 100,
      maturityAdjusted: adjustFollowingBusinessDay(inst.bond.maturityDate),
    },
  };
}

function diffBps(a: number | null | undefined, b: number | null | undefined): number | null {
  if (a === null || a === undefined || b === null || b === undefined) return null;
  return (a - b) * 100;
}

function baseFields(item: PrimaryAuctionItem, call: PrimaryAuctionCall, prep: PreparedItem, cSec: number) {
  return {
    itemId: item.id,
    label: item.label,
    family: item.family,
    mode: item.mode,
    ticker: prep.inst.bond.ticker,
    maturityDate: prep.inst.bond.maturityDate,
    daysToMaturity: diffCalendarDays(call.settlementDate, prep.maturityAdjusted),
    daysFromSecondarySettlement: diffCalendarDays(prep.secondarySettlement, prep.maturityAdjusted),
    bidPricePer100: prep.bidPrice,
    bidPricePer1000: prep.bidPrice * 10,
    bidRate: prep.bidRate,
    benchmarkSource: prep.benchmark.source,
    quoteStatus: prep.benchmark.quoteStatus,
    benchmarkPricePer100: prep.benchmark.pricePer100,
    secondaryCostPct: cSec * 100,
    primaryCostPct: prep.primaryCost * 100,
    funding: prep.funding,
  };
}

/**
 * Suscripción en efectivo: P_be = P_ref · (1 + c_sec) · F_fondeo / (1 + c_lic).
 * Conviene ofertar por debajo de P_be (por arriba de la tasa de breakeven).
 */
export function evaluateCashAuctionItem(
  item: PrimaryAuctionItem,
  call: PrimaryAuctionCall,
  ctx: PrimaryAuctionContext
): PrimaryAuctionItemResult {
  const prepared = prepareItem(item, call, ctx);
  if (!prepared.ok) return { ok: false, itemId: item.id, label: item.label, error: prepared.error };
  const prep = prepared.prep;
  const cSec = secondaryCostFraction(ctx.executionCosts, prep.inst.bond);

  const breakevenPrice =
    (prep.benchmark.pricePer100 * (1 + cSec) * prep.funding.factor) / (1 + prep.primaryCost);
  const breakevenRate = auctionPriceToRate(
    prep.inst,
    item.family,
    breakevenPrice,
    call.settlementDate,
    ctx
  );
  const premiumTeaBps = diffBps(prep.bidRate?.teaPct, breakevenRate?.teaPct);

  return {
    ok: true,
    evaluation: {
      entryType: "CASH",
      ...baseFields(item, call, prep, cSec),
      breakevenPricePer100: breakevenPrice,
      breakevenPricePer1000: breakevenPrice * 10,
      breakevenRate,
      pickupPricePct: ((breakevenPrice - prep.bidPrice) / prep.bidPrice) * 100,
      premiumNativeBps: diffBps(prep.bidRate?.nativePct, breakevenRate?.nativePct),
      premiumTeaBps,
      premiumTemBps:
        item.family === "FIXED" ? diffBps(prep.bidRate?.temPct, breakevenRate?.temPct) : null,
      signal: classifyCashSignal(premiumTeaBps),
      warnings: [...prep.inst.warnings, ...prep.funding.warnings, ...prep.benchmark.warnings],
    },
  };
}

/**
 * ¿Algún flujo de A tiene registro entre la liquidación T+1 (vendiendo) y la de la
 * licitación (entregando)? Vendiendo en T+1 el cupón lo cobra el comprador; entregando
 * en la licitación lo cobra quien canjea.
 */
export function deliveredBondCutsBetween(
  bond: BondCatalogItem,
  fromSettlement: string,
  toSettlement: string
): boolean {
  if (toSettlement <= fromSettlement) return false;
  return bond.cashflows.some(
    (f) =>
      adjustFollowingBusinessDay(f.date) >= fromSettlement &&
      isFlowPayableForSettlement(f, fromSettlement, bond) &&
      !isFlowPayableForSettlement(f, toSettlement, bond)
  );
}

/**
 * Canje por precio de tabla. Ratio_VN = P_A^canje / P_B^lic;
 * V = P_A^bid · (1 − c_sec) · F_fondeo; Pickup = (Ratio · P_B^ref · (1 − c_lic) − V) / V;
 * P_B,max = P_A^canje · P_B^ref · (1 − c_lic) / V (pickup cero).
 */
export function evaluateSwapAuctionItem(
  item: PrimaryAuctionItem,
  call: PrimaryAuctionCall,
  ctx: PrimaryAuctionContext
): PrimaryAuctionItemResult {
  const fail = (error: string): PrimaryAuctionItemResult => ({
    ok: false,
    itemId: item.id,
    label: item.label,
    error,
  });
  const delivered = findCatalogBond(ctx.catalog, item.deliveredTicker);
  if (!delivered) return fail(`No encuentro ${item.deliveredTicker ?? "el título a entregar"} en el catálogo.`);
  const tablePrice = item.tablePricePer100VN;
  if (tablePrice === undefined || !(tablePrice > 0)) return fail("Falta el precio de tabla del canje.");

  const prepared = prepareItem(item, call, ctx);
  if (!prepared.ok) return fail(prepared.error);
  const prep = prepared.prep;

  const warnings: AuctionWarning[] = [
    ...prep.inst.warnings,
    ...prep.funding.warnings,
    ...prep.benchmark.warnings,
  ];

  // Punta compradora de A (lo que se obtiene vendiéndolo en el secundario).
  const quoteA = ctx.quotes[delivered.ticker] ?? null;
  const statusA = ctx.quoteQualityByTicker?.[delivered.ticker]?.status ?? (quoteA ? "FRESH" : "MISSING");
  let bidA = quoteA?.bid ?? null;
  let deliveredPriceSource: "SECONDARY_BID" | "CURVE_FALLBACK" = "SECONDARY_BID";
  if (bidA === null || !(bidA > 0)) {
    const instA: ResolvedAuctionInstrument = {
      bond: delivered,
      tickerOverride: ctx.overridesByTicker?.[delivered.ticker],
      isSynthetic: false,
      warnings: [],
    };
    const pv = valueInstrument(instA, ctx, prep.secondarySettlement, null).presentValue;
    if (!(pv > 0)) return fail(`Sin Bid ni valor de curva para ${delivered.ticker}.`);
    bidA = pv;
    deliveredPriceSource = "CURVE_FALLBACK";
    warnings.push({
      code: "DELIVERED_QUOTE",
      message: `${delivered.ticker} sin Bid: se usa el valor de la curva para la venta.`,
    });
  } else if (!USABLE_QUOTE_STATUSES.has(statusA) || statusA === "WIDE") {
    warnings.push({
      code: "DELIVERED_QUOTE",
      message: `Bid de ${delivered.ticker} ${quoteStatusLabel(statusA)}: revisá la punta antes de decidir.`,
    });
  }

  const couponCut = deliveredBondCutsBetween(delivered, prep.secondarySettlement, call.settlementDate);
  if (couponCut) {
    warnings.push({
      code: "COUPON_CUT",
      message: `${delivered.ticker} corta cupón entre T+1 y la liquidación del canje: el precio de tabla y el Bid no son comparables sin ajustar.`,
    });
  }

  const cSec = secondaryCostFraction(ctx.executionCosts, delivered);
  const refAtSettlement = prep.benchmark.pricePer100 * prep.funding.factor;
  const saleValue = bidA * (1 - cSec) * prep.funding.factor;
  const ratioVN = tablePrice / prep.bidPrice;
  const pickup = (ratioVN * refAtSettlement * (1 - prep.primaryCost) - saleValue) / saleValue;
  const maxBid = (tablePrice * refAtSettlement * (1 - prep.primaryCost)) / saleValue;
  const pickupPct = pickup * 100;

  return {
    ok: true,
    evaluation: {
      entryType: "SWAP",
      ...baseFields(item, call, prep, cSec),
      deliveredTicker: delivered.ticker,
      deliveredBidPer100: bidA,
      deliveredPriceSource,
      tablePricePer100: tablePrice,
      benchmarkPriceAtSettlementPer100: refAtSettlement,
      ratioVN,
      saleValuePer100: saleValue,
      pickupPct,
      maxBidPricePer100: maxBid,
      maxBidPricePer1000: maxBid * 10,
      minBidRate: auctionPriceToRate(prep.inst, item.family, maxBid, call.settlementDate, ctx),
      couponCutOnDelivered: couponCut,
      signal: classifySwapSignal(pickupPct),
      warnings,
    },
  };
}

export function evaluatePrimaryAuctionItem(
  item: PrimaryAuctionItem,
  call: PrimaryAuctionCall,
  ctx: PrimaryAuctionContext
): PrimaryAuctionItemResult {
  return item.entryType === "SWAP"
    ? evaluateSwapAuctionItem(item, call, ctx)
    : evaluateCashAuctionItem(item, call, ctx);
}

export function evaluatePrimaryAuctionCall(
  call: PrimaryAuctionCall,
  ctx: PrimaryAuctionContext
): PrimaryAuctionItemResult[] {
  return call.items.map((item) => evaluatePrimaryAuctionItem(item, call, ctx));
}

/** Convierte la oferta de un renglón a otra forma de carga (precio c/100, c/1.000 o tasa). */
export function convertBidInput(
  evaluation: PrimaryAuctionEvaluation,
  mode: PrimaryAuctionItem["bidInputMode"]
): number | null {
  if (mode === "PRICE_PER_100") return evaluation.bidPricePer100;
  if (mode === "PRICE_PER_1000") return evaluation.bidPricePer1000;
  return evaluation.bidRate?.nativePct ?? null;
}

// ─── Validación del JSON del llamado ─────────────────────────────────────────

export type ParsePrimaryAuctionResult =
  | { ok: true; call: PrimaryAuctionCall; warnings: string[] }
  | { ok: false; errors: string[] };

function isIsoDate(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function finite(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function optionalString(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

const MODES: ReadonlySet<string> = new Set(["REOPENING", "NEW_ISSUE"]);
const ENTRY_TYPES: ReadonlySet<string> = new Set(["CASH", "SWAP"]);
const FAMILIES: ReadonlySet<string> = new Set(["FIXED", "CER", "TAMAR", "DOLLAR_LINKED"]);
/** CER (TIR real) y DL (TIR en USD) pueden cotizar con tasa negativa. */
const REAL_RATE_FAMILIES: ReadonlySet<string> = new Set(["CER", "DOLLAR_LINKED"]);
const MIN_REAL_RATE_PCT = -50;
const BID_MODES: ReadonlySet<string> = new Set(["PRICE_PER_100", "PRICE_PER_1000", "RATE"]);

function parseItem(
  raw: unknown,
  index: number,
  settlementDate: string,
  catalog: BondCatalogItem[] | undefined,
  errors: string[]
): PrimaryAuctionItem | null {
  const where = `Renglón ${index + 1}`;
  if (!isRecord(raw)) {
    errors.push(`${where}: no es un objeto.`);
    return null;
  }
  const before = errors.length;
  const id = optionalString(raw.id) ?? `item-${index + 1}`;
  const label = optionalString(raw.label) ?? id;
  const mode = typeof raw.mode === "string" && MODES.has(raw.mode) ? raw.mode : null;
  const entryType = typeof raw.entryType === "string" && ENTRY_TYPES.has(raw.entryType) ? raw.entryType : null;
  const family = typeof raw.family === "string" && FAMILIES.has(raw.family) ? raw.family : null;
  const bidInputMode =
    typeof raw.bidInputMode === "string" && BID_MODES.has(raw.bidInputMode) ? raw.bidInputMode : null;
  if (!mode) errors.push(`${where}: mode debe ser REOPENING o NEW_ISSUE.`);
  if (!entryType) errors.push(`${where}: entryType debe ser CASH o SWAP.`);
  if (!family) errors.push(`${where}: family inválida.`);
  if (!bidInputMode) errors.push(`${where}: bidInputMode inválido.`);

  const bidValue = raw.bidValue;
  if (!finite(bidValue)) {
    errors.push(`${where}: bidValue debe ser un número.`);
  } else if (bidInputMode !== "RATE" && bidValue <= 0) {
    errors.push(`${where}: el precio ofertado tiene que ser positivo.`);
  } else if (
    bidInputMode === "RATE" &&
    (family !== null && REAL_RATE_FAMILIES.has(family) ? bidValue <= MIN_REAL_RATE_PCT : bidValue <= 0)
  ) {
    errors.push(
      family !== null && REAL_RATE_FAMILIES.has(family)
        ? `${where}: la tasa real ofertada tiene que ser mayor a ${MIN_REAL_RATE_PCT}%.`
        : `${where}: la tasa ofertada tiene que ser positiva.`
    );
  } else if (bidInputMode === "RATE" && bidValue > 500) {
    errors.push(`${where}: tasa ofertada fuera de rango.`);
  }

  const reopeningTicker = optionalString(raw.reopeningTicker)?.toUpperCase();
  let maturityDate: string | undefined;
  if (mode === "REOPENING") {
    if (!reopeningTicker) {
      errors.push(`${where}: falta reopeningTicker.`);
    } else if (catalog) {
      const bond = findCatalogBond(catalog, reopeningTicker);
      if (!bond) errors.push(`${where}: ${reopeningTicker} no está en el catálogo.`);
      else if (familyOfBond(bond) !== family) errors.push(`${where}: ${reopeningTicker} no es de la familia ${family}.`);
      else if (bond.maturityDate <= settlementDate) errors.push(`${where}: ${reopeningTicker} vence antes de la liquidación.`);
    }
  } else if (mode === "NEW_ISSUE") {
    if (!isIsoDate(raw.maturityDate)) {
      errors.push(`${where}: maturityDate inválida.`);
    } else if (raw.maturityDate <= settlementDate) {
      errors.push(`${where}: el vencimiento tiene que ser posterior a la liquidación.`);
    } else {
      maturityDate = raw.maturityDate;
    }
  }

  const positiveOptional = (key: string, v: unknown): number | undefined => {
    if (v === undefined || v === null) return undefined;
    if (!finite(v) || v <= 0) {
      errors.push(`${where}: ${key} tiene que ser un número positivo.`);
      return undefined;
    }
    return v;
  };
  const finalPaymentPer100VN = positiveOptional("finalPaymentPer100VN", raw.finalPaymentPer100VN);
  const cerBase = positiveOptional("cerBase", raw.cerBase);
  let tamarSpreadTNA: number | undefined;
  if (raw.tamarSpreadTNA !== undefined && raw.tamarSpreadTNA !== null) {
    if (!finite(raw.tamarSpreadTNA) || raw.tamarSpreadTNA < -5 || raw.tamarSpreadTNA > 30) {
      errors.push(`${where}: tamarSpreadTNA fuera de rango (−5% a 30%).`);
    } else {
      tamarSpreadTNA = raw.tamarSpreadTNA;
    }
  }

  let deliveredTicker: string | undefined;
  let tablePricePer100VN: number | undefined;
  if (entryType === "SWAP") {
    deliveredTicker = optionalString(raw.deliveredTicker)?.toUpperCase();
    if (!deliveredTicker) errors.push(`${where}: el canje necesita deliveredTicker.`);
    else if (catalog && !findCatalogBond(catalog, deliveredTicker)) {
      errors.push(`${where}: ${deliveredTicker} no está en el catálogo.`);
    }
    tablePricePer100VN = positiveOptional("tablePricePer100VN", raw.tablePricePer100VN);
    if (tablePricePer100VN === undefined && !errors.slice(before).some((e) => e.includes("tablePricePer100VN"))) {
      errors.push(`${where}: el canje necesita tablePricePer100VN.`);
    }
  }

  if (errors.length > before || !mode || !entryType || !family || !bidInputMode || !finite(bidValue)) {
    return null;
  }
  const item: PrimaryAuctionItem = {
    id,
    label,
    mode: mode as PrimaryAuctionItem["mode"],
    entryType: entryType as PrimaryAuctionItem["entryType"],
    family: family as AuctionFamily,
    bidInputMode: bidInputMode as PrimaryAuctionItem["bidInputMode"],
    bidValue,
  };
  if (mode === "REOPENING") item.reopeningTicker = reopeningTicker;
  if (maturityDate) item.maturityDate = maturityDate;
  if (finalPaymentPer100VN !== undefined) item.finalPaymentPer100VN = finalPaymentPer100VN;
  if (cerBase !== undefined) item.cerBase = cerBase;
  if (tamarSpreadTNA !== undefined) item.tamarSpreadTNA = tamarSpreadTNA;
  if (entryType === "SWAP") {
    item.deliveredTicker = deliveredTicker;
    item.tablePricePer100VN = tablePricePer100VN;
  }
  return item;
}

/**
 * Valida un llamado (texto JSON u objeto ya parseado). Con catálogo, además verifica
 * que los tickers existan, sean de la familia indicada y venzan después de liquidar.
 */
export function parsePrimaryAuctionCall(
  input: unknown,
  options: { catalog?: BondCatalogItem[] } = {}
): ParsePrimaryAuctionResult {
  let raw: unknown = input;
  if (typeof input === "string") {
    try {
      raw = JSON.parse(input);
    } catch {
      return { ok: false, errors: ["El archivo no es un JSON válido."] };
    }
  }
  if (!isRecord(raw)) return { ok: false, errors: ["El llamado tiene que ser un objeto JSON."] };

  const errors: string[] = [];
  const warnings: string[] = [];
  if (raw.schemaVersion !== PRIMARY_AUCTION_SCHEMA_VERSION) {
    errors.push(`schemaVersion tiene que ser ${PRIMARY_AUCTION_SCHEMA_VERSION}.`);
  }
  const title = optionalString(raw.title) ?? "Próxima licitación";
  if (!isIsoDate(raw.auctionDate)) {
    errors.push("auctionDate inválida (formato AAAA-MM-DD).");
    return { ok: false, errors };
  }
  const auctionDate = raw.auctionDate;
  let settlementDate: string;
  if (raw.settlementDate === undefined || raw.settlementDate === null) {
    settlementDate = defaultAuctionSettlementDate(auctionDate);
    warnings.push("Sin fecha de liquidación: se usa T+2 hábiles.");
  } else if (!isIsoDate(raw.settlementDate)) {
    errors.push("settlementDate inválida (formato AAAA-MM-DD).");
    return { ok: false, errors };
  } else {
    settlementDate = raw.settlementDate;
  }
  if (settlementDate < auctionDate) errors.push("La liquidación no puede ser anterior a la licitación.");

  let primaryCommissionPct = 0;
  if (raw.primaryCommissionPct !== undefined && raw.primaryCommissionPct !== null) {
    if (
      !finite(raw.primaryCommissionPct) ||
      raw.primaryCommissionPct < 0 ||
      raw.primaryCommissionPct > MAX_PRIMARY_COMMISSION_PCT
    ) {
      errors.push(`primaryCommissionPct tiene que estar entre 0 y ${MAX_PRIMARY_COMMISSION_PCT}%.`);
    } else {
      primaryCommissionPct = raw.primaryCommissionPct;
    }
  }
  let fundingCaucionTNA: number | undefined;
  if (raw.fundingCaucionTNA !== undefined && raw.fundingCaucionTNA !== null) {
    if (!finite(raw.fundingCaucionTNA) || raw.fundingCaucionTNA <= 0 || raw.fundingCaucionTNA > 500) {
      errors.push("fundingCaucionTNA tiene que ser una TNA positiva.");
    } else {
      fundingCaucionTNA = raw.fundingCaucionTNA;
    }
  }

  if (!Array.isArray(raw.items)) {
    errors.push("items tiene que ser una lista.");
    return { ok: false, errors };
  }
  if (raw.items.length > MAX_AUCTION_ITEMS) {
    errors.push(`Máximo ${MAX_AUCTION_ITEMS} renglones por llamado.`);
    return { ok: false, errors };
  }
  const items: PrimaryAuctionItem[] = [];
  const ids = new Set<string>();
  raw.items.forEach((it, i) => {
    const parsed = parseItem(it, i, settlementDate, options.catalog, errors);
    if (!parsed) return;
    if (ids.has(parsed.id)) {
      errors.push(`Renglón ${i + 1}: id repetido (${parsed.id}).`);
      return;
    }
    ids.add(parsed.id);
    items.push(parsed);
  });

  if (errors.length > 0) return { ok: false, errors };
  const call: PrimaryAuctionCall = {
    schemaVersion: 1,
    title,
    auctionDate,
    settlementDate,
    primaryCommissionPct,
    items,
  };
  if (fundingCaucionTNA !== undefined) call.fundingCaucionTNA = fundingCaucionTNA;
  return { ok: true, call, warnings };
}

export function serializePrimaryAuctionCall(call: PrimaryAuctionCall): string {
  return JSON.stringify(call, null, 2);
}

// ─── Plantilla de ejemplo ────────────────────────────────────────────────────

function roundTo(v: number, decimals: number): number {
  const f = Math.pow(10, decimals);
  return Math.round(v * f) / f;
}

function addMonthsISO(iso: string, months: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate();
  dt.setUTCDate(Math.min(d, lastDay));
  return dt.toISOString().slice(0, 10);
}

/**
 * Plantilla editable de prueba: usa tickers reales del catálogo solo como estructura y
 * siembra las tasas con el secundario actual. No es un llamado oficial.
 */
export function buildPrimaryAuctionTemplate(params: {
  catalog: BondCatalogItem[];
  valuations: readonly BondValuation[];
  valuationDateISO: string;
}): PrimaryAuctionCall {
  const auctionDate = addArgBusinessDays(params.valuationDateISO, 1);
  const settlementDate = defaultAuctionSettlementDate(auctionDate);
  const byTicker = new Map(params.valuations.map((v) => [v.bond.ticker, v]));
  const zeroOf = (type: "FIXED" | "CER", minDays: number) =>
    params.catalog
      .filter(
        (b) =>
          b.type === type &&
          b.cashflows.length === 1 &&
          diffCalendarDays(settlementDate, b.maturityDate) > minDays
      )
      .sort((a, b) => a.maturityDate.localeCompare(b.maturityDate));

  const items: PrimaryAuctionItem[] = [];
  const fixed = zeroOf("FIXED", 90);
  const cer = zeroOf("CER", 120);
  const lecap = fixed[0];
  const longLecap = fixed[Math.min(fixed.length - 1, 3)];
  if (lecap) {
    const tem = byTicker.get(lecap.ticker)?.impliedTEM;
    items.push({
      id: "reap-fija",
      label: `Reapertura ${lecap.ticker}`,
      mode: "REOPENING",
      entryType: "CASH",
      family: "FIXED",
      reopeningTicker: lecap.ticker,
      bidInputMode: "RATE",
      bidValue: roundTo(tem ?? 2.2, 2),
    });
  }
  const boncer = cer[0];
  if (boncer) {
    const tir = byTicker.get(boncer.ticker)?.realTIR;
    items.push({
      id: "reap-cer",
      label: `Reapertura ${boncer.ticker}`,
      mode: "REOPENING",
      entryType: "CASH",
      family: "CER",
      reopeningTicker: boncer.ticker,
      bidInputMode: "RATE",
      bidValue: roundTo(tir ?? 6, 2),
    });
  }
  items.push({
    id: "nueva-fija",
    label: "Nueva LECAP 18 meses",
    mode: "NEW_ISSUE",
    entryType: "CASH",
    family: "FIXED",
    maturityDate: adjustFollowingBusinessDay(addMonthsISO(settlementDate, 18)),
    finalPaymentPer100VN: 140,
    bidInputMode: "RATE",
    bidValue: 2.4,
  });
  items.push({
    id: "nueva-cer",
    label: "Nueva LECER 12 meses",
    mode: "NEW_ISSUE",
    entryType: "CASH",
    family: "CER",
    maturityDate: adjustFollowingBusinessDay(addMonthsISO(settlementDate, 12)),
    bidInputMode: "RATE",
    bidValue: 7,
  });
  const shortest = params.catalog
    .filter((b) => b.type === "FIXED" && b.cashflows.length === 1 && b.maturityDate > settlementDate)
    .sort((a, b) => a.maturityDate.localeCompare(b.maturityDate))[0];
  if (shortest && longLecap && shortest.ticker !== longLecap.ticker) {
    const mid = byTicker.get(shortest.ticker)?.quote?.mid ?? byTicker.get(shortest.ticker)?.presentValue;
    const tem = byTicker.get(longLecap.ticker)?.impliedTEM;
    items.push({
      id: "canje",
      label: `Canje ${shortest.ticker} → ${longLecap.ticker}`,
      mode: "REOPENING",
      entryType: "SWAP",
      family: "FIXED",
      reopeningTicker: longLecap.ticker,
      deliveredTicker: shortest.ticker,
      tablePricePer100VN: roundTo(mid && mid > 0 ? mid : 100, 3),
      bidInputMode: "RATE",
      bidValue: roundTo(tem ?? 2.3, 2),
    });
  }

  return {
    schemaVersion: 1,
    title: TEMPLATE_TITLE,
    auctionDate,
    settlementDate,
    primaryCommissionPct: 0,
    items,
  };
}
