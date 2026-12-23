import { DAYS_PER_MONTH } from "@/lib/dayCount";
import { differenceInCalendarDays, parseISO } from "date-fns";
import { addArgBusinessDays, isArgBusinessDay } from "@/lib/calendarAR";
import type {
  BondCatalogItem,
  FutureMatchMode,
  MarketQuote,
  RofexCurvePoint,
  RofexFutureQuote,
  SyntheticOpportunityRow,
  SyntheticsCurveBenchmarkPoint,
  SyntheticsPriceBasis,
  SyntheticsRofexOverrides,
  SyntheticTradeSizing,
} from "@/types/turbonos";

export const ROFEX_CONTRACT_SIZE_USD = 1000;
const MAX_DAYS_BEYOND_CURVE = 45;

const MONTH_ABBR_ES: Record<number, string> = {
  1: "ENE",
  2: "FEB",
  3: "MAR",
  4: "ABR",
  5: "MAY",
  6: "JUN",
  7: "JUL",
  8: "AGO",
  9: "SEP",
  10: "OCT",
  11: "NOV",
  12: "DIC",
};

const MONTH_LABEL_ES: Record<number, string> = {
  1: "Ene",
  2: "Feb",
  3: "Mar",
  4: "Abr",
  5: "May",
  6: "Jun",
  7: "Jul",
  8: "Ago",
  9: "Sep",
  10: "Oct",
  11: "Nov",
  12: "Dic",
};

const MONTH_PARSE_MAP: Record<string, number> = {
  ENE: 1,
  ENERO: 1,
  JAN: 1,
  FEB: 2,
  FEBRERO: 2,
  MAR: 3,
  MARZO: 3,
  ABR: 4,
  ABRIL: 4,
  APR: 4,
  MAY: 5,
  MAYO: 5,
  JUN: 6,
  JUNIO: 6,
  JUL: 7,
  JULIO: 7,
  AGO: 8,
  AGOSTO: 8,
  AUG: 8,
  SEP: 9,
  SEPT: 9,
  SEPTIEMBRE: 9,
  SET: 9,
  OCT: 10,
  OCTUBRE: 10,
  NOV: 11,
  NOVIEMBRE: 11,
  DIC: 12,
  DICIEMBRE: 12,
  DEC: 12,
};

function daysAct365(startISO: string, endISO: string): number {
  return differenceInCalendarDays(
    parseISO(`${endISO}T12:00:00`),
    parseISO(`${startISO}T12:00:00`)
  );
}

/**
 * Próximo día hábil bursátil argentino (liquidación T+1).
 */
export function getSyntheticsSettlementDate(valuationDateISO: string): string {
  return addArgBusinessDays(valuationDateISO, 1);
}

/**
 * Último día hábil argentino de un mes calendario dado.
 */
export function getLastArgBusinessDayOfMonth(
  year: number,
  month1To12: number
): string {
  const lastCalDay = new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
  for (let d = lastCalDay; d >= 1; d--) {
    const iso = `${year}-${String(month1To12).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    if (isArgBusinessDay(iso)) return iso;
  }
  return `${year}-${String(month1To12).padStart(2, "0")}-${String(lastCalDay).padStart(2, "0")}`;
}

function formatContractLabel(symbol: string, maturityDate: string): string {
  const m = maturityDate.match(/^(\d{4})-(\d{2})-/);
  if (m) {
    const yy = m[1].slice(2);
    const mo = Number(m[2]);
    if (MONTH_LABEL_ES[mo]) return `${MONTH_LABEL_ES[mo]} ${yy}`;
  }
  return symbol.replace(/^DLR\//i, "");
}

/**
 * Normaliza precios Dollar-Linked recibidos del feed:
 * Si el precio viene expresado cada 100 VN en ARS (ej. ~$150.000 >> spotA3500 * 10),
 * lo divide por 100 para trabajar siempre en ARS por cada USD 1 de Valor Nominal.
 */
export function normalizeDollarLinkedPrice(
  rawPrice: number,
  spotA3500: number
): { pricePerUsdVN: number; wasNormalized: boolean } {
  if (rawPrice > spotA3500 * 10) {
    return {
      pricePerUsdVN: rawPrice / 100,
      wasNormalized: true,
    };
  }
  return {
    pricePerUsdVN: rawPrice,
    wasNormalized: false,
  };
}

/**
 * Aplica overrides del usuario (Spot A3500, precios editados y contratos extra pegados)
 * preservando el spread bid/ask relativo cuando se edita el precio de un contrato existente.
 */
export function applyRofexOverrides(
  baseFutures: RofexFutureQuote[],
  baseSpot: number,
  overrides: SyntheticsRofexOverrides
): {
  spotA3500: number;
  futures: Array<RofexFutureQuote & { isOverridden: boolean }>;
  isSpotOverridden: boolean;
  hasAnyOverride: boolean;
} {
  const isSpotOverridden =
    typeof overrides.spotA3500 === "number" &&
    Number.isFinite(overrides.spotA3500) &&
    overrides.spotA3500 > 0;
  const spotA3500 = isSpotOverridden ? overrides.spotA3500! : baseSpot;

  const bySymbol = new Map<string, RofexFutureQuote & { isOverridden: boolean }>();

  for (const f of baseFutures) {
    const sym = f.symbol.trim().toUpperCase();
    bySymbol.set(sym, { ...f, symbol: sym, isOverridden: false });
  }

  if (Array.isArray(overrides.extraFutures)) {
    for (const f of overrides.extraFutures) {
      const sym = f.symbol.trim().toUpperCase();
      bySymbol.set(sym, { ...f, symbol: sym, isOverridden: true });
    }
  }

  if (overrides.pricesBySymbol) {
    for (const [rawSym, nextPrice] of Object.entries(overrides.pricesBySymbol)) {
      if (!Number.isFinite(nextPrice) || nextPrice <= 0) continue;
      const sym = rawSym.trim().toUpperCase();
      const existing = bySymbol.get(sym);
      if (!existing) continue;

      const refPrice = existing.settlement || existing.last;
      const delta = nextPrice - refPrice;
      bySymbol.set(sym, {
        ...existing,
        bid:
          existing.bid !== null && existing.bid > 0
            ? Math.max(1, Number((existing.bid + delta).toFixed(4)))
            : null,
        ask:
          existing.ask !== null && existing.ask > 0
            ? Math.max(1, Number((existing.ask + delta).toFixed(4)))
            : null,
        last: nextPrice,
        settlement: nextPrice,
        isOverridden: true,
      });
    }
  }

  const futures = Array.from(bySymbol.values()).sort((a, b) =>
    a.maturityDate.localeCompare(b.maturityDate)
  );

  const hasAnyOverride =
    isSpotOverridden ||
    Boolean(
      overrides.pricesBySymbol && Object.keys(overrides.pricesBySymbol).length > 0
    ) ||
    Boolean(overrides.extraFutures && overrides.extraFutures.length > 0);

  return { spotA3500, futures, isSpotOverridden, hasAnyOverride };
}

function getMidFuturePrice(f: RofexFutureQuote): number {
  if (f.bid !== null && f.ask !== null && f.bid > 0 && f.ask > 0) {
    return (f.bid + f.ask) / 2;
  }
  return f.settlement > 0 ? f.settlement : f.last;
}

function selectFuturePriceForSide(
  f: RofexFutureQuote,
  side: "sell" | "buy",
  priceBasis: SyntheticsPriceBasis
): { price: number; field: "bid" | "ask" | "mid" | "settlement" | "last" } {
  if (priceBasis === "executable") {
    if (side === "sell" && f.bid !== null && f.bid > 0) {
      return { price: f.bid, field: "bid" };
    }
    if (side === "buy" && f.ask !== null && f.ask > 0) {
      return { price: f.ask, field: "ask" };
    }
  }
  if (f.bid !== null && f.ask !== null && f.bid > 0 && f.ask > 0) {
    return { price: (f.bid + f.ask) / 2, field: "mid" };
  }
  if (f.settlement > 0) {
    return { price: f.settlement, field: "settlement" };
  }
  return { price: f.last, field: "last" };
}

function selectBondQuotePrice(
  quote: MarketQuote | undefined,
  priceBasis: SyntheticsPriceBasis
): { price: number; field: "ask" | "mid" | "last" | "bid" } | null {
  if (!quote) return null;
  const order: Array<"ask" | "mid" | "last" | "bid"> =
    priceBasis === "executable"
      ? ["ask", "mid", "last", "bid"]
      : ["mid", "last", "ask", "bid"];
  for (const field of order) {
    const val = quote[field];
    if (typeof val === "number" && Number.isFinite(val) && val > 0) {
      return { price: val, field };
    }
  }
  return null;
}

/**
 * Calcula las métricas implícitas de cada contrato DLR y el pase forward mensual.
 */
export function computeRofexCurveMetrics(
  futures: Array<RofexFutureQuote & { isOverridden?: boolean }>,
  spotA3500: number,
  settlementDateISO: string
): RofexCurvePoint[] {
  if (spotA3500 <= 0) return [];

  const sorted = [...futures].sort((a, b) =>
    a.maturityDate.localeCompare(b.maturityDate)
  );
  const points: RofexCurvePoint[] = [];

  for (const f of sorted) {
    const days = daysAct365(settlementDateISO, f.maturityDate);
    if (days <= 0) continue;

    const midPrice = getMidFuturePrice(f);
    if (midPrice <= 0) continue;

    const ratio = midPrice / spotA3500;
    const directDevalPct = (ratio - 1) * 100;
    const impliedTnaPct = (ratio - 1) * (365 / days) * 100;
    const impliedTeaPct = (Math.pow(ratio, 365 / days) - 1) * 100;
    const impliedTemPct = (Math.pow(ratio, DAYS_PER_MONTH / days) - 1) * 100;

    let monthlyForwardPassPct: number | null = null;
    if (points.length === 0) {
      monthlyForwardPassPct = impliedTemPct;
    } else {
      const prev = points[points.length - 1];
      const deltaDays = days - prev.days;
      if (deltaDays > 0 && prev.midPrice > 0) {
        monthlyForwardPassPct =
          (Math.pow(midPrice / prev.midPrice, DAYS_PER_MONTH / deltaDays) - 1) * 100;
      }
    }

    points.push({
      symbol: f.symbol,
      maturityDate: f.maturityDate,
      bid: f.bid,
      ask: f.ask,
      last: f.last,
      settlement: f.settlement,
      label: formatContractLabel(f.symbol, f.maturityDate),
      days,
      midPrice,
      directDevalPct,
      impliedTnaPct,
      impliedTeaPct,
      impliedTemPct,
      monthlyForwardPassPct,
      isOverridden: Boolean(f.isOverridden),
    });
  }

  return points;
}

export interface ResolvedFutureMatch {
  symbol: string;
  label: string;
  maturityDate: string;
  mismatchDays: number;
  isInterpolated: boolean;
  price: number;
  priceField: "bid" | "ask" | "mid" | "settlement" | "last";
}

export function resolveFutureForBond(params: {
  bondMaturityISO: string;
  bondDays: number;
  curve: RofexCurvePoint[];
  spotA3500: number;
  matchMode: FutureMatchMode;
  side: "sell" | "buy";
  priceBasis: SyntheticsPriceBasis;
}): ResolvedFutureMatch | null {
  const {
    bondMaturityISO,
    bondDays,
    curve,
    spotA3500,
    matchMode,
    side,
    priceBasis,
  } = params;
  if (curve.length === 0 || bondDays <= 0 || spotA3500 <= 0) return null;

  const lastContract = curve[curve.length - 1];
  if (bondDays > lastContract.days + MAX_DAYS_BEYOND_CURVE) {
    return null;
  }

  const bondMonth = bondMaturityISO.slice(0, 7);
  const sameMonth = curve.find((c) => c.maturityDate.slice(0, 7) === bondMonth);
  const nearest =
    sameMonth ??
    curve.reduce((best, cur) =>
      Math.abs(cur.days - bondDays) < Math.abs(best.days - bondDays) ? cur : best
    );

  const mismatchDays = daysAct365(bondMaturityISO, nearest.maturityDate);
  const nearestQuote = selectFuturePriceForSide(nearest, side, priceBasis);

  if (matchMode === "nearest" || mismatchDays === 0) {
    return {
      symbol: nearest.symbol,
      label: nearest.symbol,
      maturityDate: nearest.maturityDate,
      mismatchDays,
      isInterpolated: false,
      price: nearestQuote.price,
      priceField: nearestQuote.field,
    };
  }

  // Modo interpolado: interpola linealmente la tasa implícita de devaluación (TEA)
  let lower: RofexCurvePoint | null = null;
  let upper: RofexCurvePoint | null = null;
  for (const pt of curve) {
    if (pt.days <= bondDays) lower = pt;
    if (pt.days >= bondDays && upper === null) upper = pt;
  }

  if (lower && upper && lower.symbol !== upper.symbol && upper.days > lower.days) {
    const qLow = selectFuturePriceForSide(lower, side, priceBasis);
    const qHigh = selectFuturePriceForSide(upper, side, priceBasis);
    const rLow = Math.pow(qLow.price / spotA3500, 365 / lower.days) - 1;
    const rHigh = Math.pow(qHigh.price / spotA3500, 365 / upper.days) - 1;
    const w = (bondDays - lower.days) / (upper.days - lower.days);
    const rInterp = rLow + w * (rHigh - rLow);
    const fInterp = spotA3500 * Math.pow(1 + rInterp, bondDays / 365);
    const lowShort = lower.symbol.replace(/^DLR\//, "");
    const highShort = upper.symbol.replace(/^DLR\//, "");

    return {
      symbol: nearest.symbol,
      label: `Interp. ${lowShort}–${highShort}`,
      maturityDate: nearest.maturityDate,
      mismatchDays,
      isInterpolated: true,
      price: fInterp,
      priceField: qLow.field,
    };
  }

  // Extrapolación plana en tasa implícita usando el contrato extremo más cercano
  const edge = lower ?? upper ?? nearest;
  const qEdge = selectFuturePriceForSide(edge, side, priceBasis);
  const rEdge = Math.pow(qEdge.price / spotA3500, 365 / edge.days) - 1;
  const fExtrap = spotA3500 * Math.pow(1 + rEdge, bondDays / 365);
  return {
    symbol: edge.symbol,
    label: `Extrap. ${edge.symbol.replace(/^DLR\//, "")}`,
    maturityDate: edge.maturityDate,
    mismatchDays,
    isInterpolated: true,
    price: fExtrap,
    priceField: qEdge.field,
  };
}

function getFixedBulletFutureFlow(
  bond: BondCatalogItem,
  settlementDateISO: string
): { maturityDate: string; days: number; finalPayoff: number } | null {
  const futureFlows = bond.cashflows.filter(
    (cf) => daysAct365(settlementDateISO, cf.date) > 0
  );
  if (futureFlows.length !== 1) return null;
  const cf = futureFlows[0];
  const finalPayoff =
    cf.amount ?? (cf.amortization ?? 0) + (cf.interest ?? 0);
  if (!Number.isFinite(finalPayoff) || finalPayoff <= 0) return null;
  return {
    maturityDate: cf.date,
    days: daysAct365(settlementDateISO, cf.date),
    finalPayoff,
  };
}

function getDollarLinkedBulletFlow(
  bond: BondCatalogItem,
  settlementDateISO: string
): { maturityDate: string; days: number; usdAmount: number } | null {
  const futureFlows = bond.cashflows.filter(
    (cf) => daysAct365(settlementDateISO, cf.date) > 0
  );
  if (futureFlows.length !== 1) return null;
  const cf = futureFlows[0];
  const usdAmount = cf.usdAmount ?? 100;
  if (!Number.isFinite(usdAmount) || usdAmount <= 0) return null;
  return {
    maturityDate: cf.date,
    days: daysAct365(settlementDateISO, cf.date),
    usdAmount,
  };
}

/**
 * Construye la curva directa de instrumentos FIXED bullet (LECAPs/BONCAPs)
 * para interpolar TEA y TEM al mismo plazo que los sintéticos en Modo A.
 */
export function buildFixedBenchmarkCurve(params: {
  catalog: BondCatalogItem[];
  quotes: Record<string, MarketQuote>;
  settlementDateISO: string;
  priceBasis: SyntheticsPriceBasis;
}): SyntheticsCurveBenchmarkPoint[] {
  const { catalog, quotes, settlementDateISO, priceBasis } = params;
  const pts: SyntheticsCurveBenchmarkPoint[] = [];

  for (const bond of catalog) {
    if (bond.type !== "FIXED") continue;
    const flow = getFixedBulletFutureFlow(bond, settlementDateISO);
    if (!flow) continue;
    const q = selectBondQuotePrice(quotes[bond.ticker], priceBasis);
    if (!q) continue;

    const ratio = flow.finalPayoff / q.price;
    if (ratio <= 0) continue;

    pts.push({
      ticker: bond.ticker,
      days: flow.days,
      maturityDate: flow.maturityDate,
      teaPct: (Math.pow(ratio, 365 / flow.days) - 1) * 100,
      temPct: (Math.pow(ratio, DAYS_PER_MONTH / flow.days) - 1) * 100,
      priceUnit: q.price,
    });
  }

  return pts.sort((a, b) => a.days - b.days);
}

/**
 * Construye la curva directa de instrumentos DOLLAR_LINKED bullet
 * para graficar y comparar contra el sintético DL en Modo B.
 */
export function buildDollarLinkedBenchmarkCurve(params: {
  catalog: BondCatalogItem[];
  quotes: Record<string, MarketQuote>;
  spotA3500: number;
  settlementDateISO: string;
  priceBasis: SyntheticsPriceBasis;
}): SyntheticsCurveBenchmarkPoint[] {
  const { catalog, quotes, spotA3500, settlementDateISO, priceBasis } = params;
  if (spotA3500 <= 0) return [];
  const pts: SyntheticsCurveBenchmarkPoint[] = [];

  for (const bond of catalog) {
    if (bond.type !== "DOLLAR_LINKED") continue;
    const flow = getDollarLinkedBulletFlow(bond, settlementDateISO);
    if (!flow) continue;
    const q = selectBondQuotePrice(quotes[bond.ticker], priceBasis);
    if (!q) continue;

    const { pricePerUsdVN } = normalizeDollarLinkedPrice(q.price, spotA3500);
    const ratio = (spotA3500 * (flow.usdAmount / 100)) / pricePerUsdVN;
    if (ratio <= 0) continue;

    pts.push({
      ticker: bond.ticker,
      days: flow.days,
      maturityDate: flow.maturityDate,
      teaPct: (Math.pow(ratio, 365 / flow.days) - 1) * 100,
      temPct: (Math.pow(ratio, DAYS_PER_MONTH / flow.days) - 1) * 100,
      priceUnit: pricePerUsdVN,
    });
  }

  return pts.sort((a, b) => a.days - b.days);
}

/**
 * Interpola linealmente una curva benchmark (TEA / TEM) al plazo `targetDays`.
 */
export function interpolateCurveRate(
  curve: SyntheticsCurveBenchmarkPoint[],
  targetDays: number
): { teaPct: number; temPct: number; label: string; refTicker: string | null } | null {
  if (curve.length === 0) return null;

  let lower: SyntheticsCurveBenchmarkPoint | null = null;
  let upper: SyntheticsCurveBenchmarkPoint | null = null;
  for (const pt of curve) {
    if (pt.days === targetDays) {
      return {
        teaPct: pt.teaPct,
        temPct: pt.temPct,
        label: pt.ticker,
        refTicker: pt.ticker,
      };
    }
    if (pt.days < targetDays) lower = pt;
    if (pt.days > targetDays && upper === null) upper = pt;
  }

  if (lower && upper && upper.days > lower.days) {
    const w = (targetDays - lower.days) / (upper.days - lower.days);
    return {
      teaPct: lower.teaPct + w * (upper.teaPct - lower.teaPct),
      temPct: lower.temPct + w * (upper.temPct - lower.temPct),
      label: `${lower.ticker}–${upper.ticker}`,
      refTicker:
        Math.abs(lower.days - targetDays) <= Math.abs(upper.days - targetDays)
          ? lower.ticker
          : upper.ticker,
    };
  }

  const edge = lower ?? upper!;
  return {
    teaPct: edge.teaPct,
    temPct: edge.temPct,
    label: edge.ticker,
    refTicker: edge.ticker,
  };
}

/**
 * Modo A — Sintético Tasa Fija ARS (Long Dollar-Linked + Short DLR).
 */
export function computeSyntheticFixedOpportunities(params: {
  catalog: BondCatalogItem[];
  quotes: Record<string, MarketQuote>;
  curve: RofexCurvePoint[];
  fixedBenchmark: SyntheticsCurveBenchmarkPoint[];
  spotA3500: number;
  settlementDateISO: string;
  matchMode: FutureMatchMode;
  priceBasis: SyntheticsPriceBasis;
  commissionBps: number;
  /** Garantía exigida por ROFEX (% del nocional del futuro). Default 0. */
  marginPct?: number;
  /** Rendimiento que se resigna sobre la garantía (TNA %, p. ej. caución). Default 0. */
  collateralTnaPct?: number;
}): SyntheticOpportunityRow[] {
  const {
    catalog,
    quotes,
    curve,
    fixedBenchmark,
    spotA3500,
    settlementDateISO,
    matchMode,
    priceBasis,
    commissionBps,
  } = params;

  const comm = Math.max(0, commissionBps) / 10_000;
  const marginFrac = Math.max(0, Math.min(100, params.marginPct ?? 0)) / 100;
  const collateralRate = Math.max(0, params.collateralTnaPct ?? 0) / 100;
  const rows: SyntheticOpportunityRow[] = [];

  for (const bond of catalog) {
    if (bond.type !== "DOLLAR_LINKED") continue;
    const flow = getDollarLinkedBulletFlow(bond, settlementDateISO);
    if (!flow) continue;

    const q = selectBondQuotePrice(quotes[bond.ticker], priceBasis);
    if (!q) continue;

    const future = resolveFutureForBond({
      bondMaturityISO: flow.maturityDate,
      bondDays: flow.days,
      curve,
      spotA3500,
      matchMode,
      side: "sell",
      priceBasis,
    });
    if (!future) continue;

    const { pricePerUsdVN, wasNormalized } = normalizeDollarLinkedPrice(
      q.price,
      spotA3500
    );
    const usdScale = flow.usdAmount / 100;
    const ratioGross = (future.price * usdScale) / pricePerUsdVN;
    // Neto: la comisión del futuro se paga al entrar (T=0) sobre su nocional, y la
    // garantía inmovilizada resigna su rendimiento hasta el vencimiento.
    const futNotional = future.price * usdScale;
    const collateralCost = futNotional * marginFrac * collateralRate * (flow.days / 365);
    const ratioNet =
      (futNotional - collateralCost) / (pricePerUsdVN * (1 + comm) + futNotional * comm);
    if (ratioGross <= 0 || ratioNet <= 0) continue;

    const teaGrossPct = (Math.pow(ratioGross, 365 / flow.days) - 1) * 100;
    const temGrossPct = (Math.pow(ratioGross, DAYS_PER_MONTH / flow.days) - 1) * 100;
    const tnaGrossPct = (ratioGross - 1) * (365 / flow.days) * 100;

    const teaNetPct = (Math.pow(ratioNet, 365 / flow.days) - 1) * 100;
    const temNetPct = (Math.pow(ratioNet, DAYS_PER_MONTH / flow.days) - 1) * 100;
    const tnaNetPct = (ratioNet - 1) * (365 / flow.days) * 100;

    const bench = interpolateCurveRate(fixedBenchmark, flow.days);
    const spreadBps = bench ? Math.round((teaNetPct - bench.teaPct) * 100) : null;

    rows.push({
      mode: "SYNTHETIC_FIXED",
      bondTicker: bond.ticker,
      bondName: bond.name,
      maturityDate: flow.maturityDate,
      days: flow.days,
      futureLabel: future.label,
      futureSymbol: future.symbol,
      futureMaturityDate: future.maturityDate,
      mismatchDays: future.mismatchDays,
      isInterpolated: future.isInterpolated,
      bondPriceRaw: q.price,
      bondPriceUnit: pricePerUsdVN,
      bondPriceWasNormalized: wasNormalized,
      bondPriceField: q.field,
      bondFinalPayoffPer100VN: future.price * flow.usdAmount,
      futurePrice: future.price,
      futurePriceField: future.priceField,
      teaGrossPct,
      temGrossPct,
      tnaGrossPct,
      teaNetPct,
      temNetPct,
      tnaNetPct,
      benchmarkLabel: bench ? bench.label : "Sin curva FIXED",
      benchmarkTicker: bench?.refTicker ?? null,
      benchmarkTeaPct: bench?.teaPct ?? null,
      benchmarkTemPct: bench?.temPct ?? null,
      benchmarkDaysDiff: null,
      spreadBps,
      hedgeNotionalUsdPer100VN: flow.usdAmount,
      spotA3500,
    });
  }

  return rows.sort((a, b) => {
    if (a.spreadBps === null && b.spreadBps === null) return a.days - b.days;
    if (a.spreadBps === null) return 1;
    if (b.spreadBps === null) return -1;
    return b.spreadBps - a.spreadBps;
  });
}

/**
 * Modo B — Sintético Dollar-Linked (Long LECAP/BONCAP + Long DLR).
 */
export function computeSyntheticDollarLinkedOpportunities(params: {
  catalog: BondCatalogItem[];
  quotes: Record<string, MarketQuote>;
  curve: RofexCurvePoint[];
  dlBenchmark: SyntheticsCurveBenchmarkPoint[];
  spotA3500: number;
  settlementDateISO: string;
  matchMode: FutureMatchMode;
  priceBasis: SyntheticsPriceBasis;
  commissionBps: number;
  /** Garantía exigida por ROFEX (% del nocional del futuro). Default 0. */
  marginPct?: number;
  /** Rendimiento que se resigna sobre la garantía (TNA %, p. ej. caución). Default 0. */
  collateralTnaPct?: number;
}): SyntheticOpportunityRow[] {
  const {
    catalog,
    quotes,
    curve,
    dlBenchmark,
    spotA3500,
    settlementDateISO,
    matchMode,
    priceBasis,
    commissionBps,
  } = params;

  const comm = Math.max(0, commissionBps) / 10_000;
  const marginFrac = Math.max(0, Math.min(100, params.marginPct ?? 0)) / 100;
  const collateralRate = Math.max(0, params.collateralTnaPct ?? 0) / 100;
  const rows: SyntheticOpportunityRow[] = [];

  for (const bond of catalog) {
    if (bond.type !== "FIXED") continue;
    const flow = getFixedBulletFutureFlow(bond, settlementDateISO);
    if (!flow) continue;

    const q = selectBondQuotePrice(quotes[bond.ticker], priceBasis);
    if (!q) continue;

    const future = resolveFutureForBond({
      bondMaturityISO: flow.maturityDate,
      bondDays: flow.days,
      curve,
      spotA3500,
      matchMode,
      side: "buy",
      priceBasis,
    });
    if (!future) continue;

    const hedgeNotionalUsdPer100VN = flow.finalPayoff / future.price;
    const ratioGross = flow.finalPayoff / q.price / (future.price / spotA3500);
    // Neto en USD: salida = (precio + comisión del bono + comisión del futuro sobre su
    // nocional, ambas en T=0) / spot; llegada = USD del futuro menos el costo de
    // oportunidad de la garantía.
    const futNotionalArs = flow.finalPayoff; // N_usd × F, con N_usd = V_f / F
    const collateralCostArs =
      futNotionalArs * marginFrac * collateralRate * (flow.days / 365);
    const usdOut = (futNotionalArs - collateralCostArs) / future.price;
    const usdIn = (q.price * (1 + comm) + futNotionalArs * comm) / spotA3500;
    const ratioNet = usdOut / usdIn;
    if (ratioGross <= 0 || ratioNet <= 0) continue;

    const teaGrossPct = (Math.pow(ratioGross, 365 / flow.days) - 1) * 100;
    const temGrossPct = (Math.pow(ratioGross, DAYS_PER_MONTH / flow.days) - 1) * 100;
    const tnaGrossPct = (ratioGross - 1) * (365 / flow.days) * 100;

    const teaNetPct = (Math.pow(ratioNet, 365 / flow.days) - 1) * 100;
    const temNetPct = (Math.pow(ratioNet, DAYS_PER_MONTH / flow.days) - 1) * 100;
    const tnaNetPct = (ratioNet - 1) * (365 / flow.days) * 100;

    const nearestDl =
      dlBenchmark.length > 0
        ? dlBenchmark.reduce((best, cur) =>
            Math.abs(cur.days - flow.days) < Math.abs(best.days - flow.days)
              ? cur
              : best
          )
        : null;

    const spreadBps = nearestDl
      ? Math.round((teaNetPct - nearestDl.teaPct) * 100)
      : null;

    rows.push({
      mode: "SYNTHETIC_DL",
      bondTicker: bond.ticker,
      bondName: bond.name,
      maturityDate: flow.maturityDate,
      days: flow.days,
      futureLabel: future.label,
      futureSymbol: future.symbol,
      futureMaturityDate: future.maturityDate,
      mismatchDays: future.mismatchDays,
      isInterpolated: future.isInterpolated,
      bondPriceRaw: q.price,
      bondPriceUnit: q.price,
      bondPriceWasNormalized: false,
      bondPriceField: q.field,
      bondFinalPayoffPer100VN: flow.finalPayoff,
      futurePrice: future.price,
      futurePriceField: future.priceField,
      teaGrossPct,
      temGrossPct,
      tnaGrossPct,
      teaNetPct,
      temNetPct,
      tnaNetPct,
      benchmarkLabel: nearestDl ? nearestDl.ticker : "Sin curva DL",
      benchmarkTicker: nearestDl?.ticker ?? null,
      benchmarkTeaPct: nearestDl?.teaPct ?? null,
      benchmarkTemPct: nearestDl?.temPct ?? null,
      benchmarkDaysDiff: nearestDl ? nearestDl.days - flow.days : null,
      spreadBps,
      hedgeNotionalUsdPer100VN,
      spotA3500,
    });
  }

  return rows.sort((a, b) => {
    if (a.spreadBps === null && b.spreadBps === null) return a.days - b.days;
    if (a.spreadBps === null) return 1;
    if (b.spreadBps === null) return -1;
    return b.spreadBps - a.spreadBps;
  });
}

/**
 * Calculadora de armado real para el Drawer lateral:
 * - Modo A (`Long DL + Short DLR`): VN del bono DL + contratos DLR de USD 1.000 a vender.
 * - Modo B (`Long LECAP/BONCAP + Long DLR`): VN de la letra/bono + contratos DLR a comprar.
 */
export function computeSyntheticTradeSizing(params: {
  row: SyntheticOpportunityRow;
  investmentArs: number;
  marginPct: number;
  commissionBps: number;
  /** Rendimiento resignado sobre la garantía (TNA %). Default 0. */
  collateralTnaPct?: number;
}): SyntheticTradeSizing {
  const { row, investmentArs, marginPct, commissionBps } = params;
  const collateralRate = Math.max(0, params.collateralTnaPct ?? 0) / 100;
  const safeInv = Math.max(0, investmentArs);
  const safeMargin = Math.max(0, Math.min(100, marginPct));
  const comm = Math.max(0, commissionBps) / 10_000;

  if (row.mode === "SYNTHETIC_FIXED") {
    const bondInvestmentArs = safeInv / (1 + comm);
    const bondNominalVN =
      row.bondPriceUnit > 0 ? bondInvestmentArs / row.bondPriceUnit : 0;
    const exactUsdNeeded = bondNominalVN * (row.hedgeNotionalUsdPer100VN / 100);
    const exactContracts = exactUsdNeeded / ROFEX_CONTRACT_SIZE_USD;
    const roundedContracts = Math.round(exactContracts);
    const coveredUsd = roundedContracts * ROFEX_CONTRACT_SIZE_USD;
    const residualUsd = exactUsdNeeded - coveredUsd;
    const coveragePct =
      exactUsdNeeded > 0 ? (coveredUsd / exactUsdNeeded) * 100 : 0;
    const futuresNotionalArs = coveredUsd * row.futurePrice;
    const estimatedMarginArs = futuresNotionalArs * (safeMargin / 100);
    const estimatedFeesArs =
      bondInvestmentArs * comm + futuresNotionalArs * comm;
    const collateralCostArs = estimatedMarginArs * collateralRate * (row.days / 365);
    // Los USD sin cubrir (contratos redondeados) se valúan al futuro como esperanza,
    // pero quedan expuestos al dólar: se informa su sensibilidad aparte.
    const projectedFinalPayoffArs = exactUsdNeeded * row.futurePrice;
    const projectedProfitArs =
      projectedFinalPayoffArs - safeInv - futuresNotionalArs * comm - collateralCostArs;
    const residualFxRiskArsPer10Pct = Math.abs(residualUsd) * row.futurePrice * 0.1;

    return {
      investmentArs: safeInv,
      bondTicker: row.bondTicker,
      bondDirection: "BUY",
      bondNominalVN,
      bondInvestmentArs,
      bondPriceDisplay: row.bondPriceUnit,
      bondPriceUnitLabel: "ARS / USD 1 VN",
      futureSymbol: row.futureSymbol,
      futureDirection: "SELL",
      futurePrice: row.futurePrice,
      contractSizeUsd: ROFEX_CONTRACT_SIZE_USD,
      exactContracts,
      roundedContracts,
      coveredUsd,
      residualUsd,
      coveragePct,
      futuresNotionalArs,
      marginPct: safeMargin,
      estimatedMarginArs,
      estimatedFeesArs,
      projectedFinalPayoffArs,
      projectedProfitArs,
      collateralCostArs,
      residualFxRiskArsPer10Pct,
      projectedFinalPayoffUsd: null,
      projectedProfitUsd: null,
    };
  }

  // Modo B: Long LECAP/BONCAP + Long DLR
  const bondInvestmentArs = safeInv / (1 + comm);
  const bondNominalVN =
    row.bondPriceUnit > 0 ? (bondInvestmentArs / row.bondPriceUnit) * 100 : 0;
  const projectedFinalPayoffArs =
    (bondNominalVN / 100) * row.bondFinalPayoffPer100VN;
  const exactUsdNeeded =
    row.futurePrice > 0 ? projectedFinalPayoffArs / row.futurePrice : 0;
  const exactContracts = exactUsdNeeded / ROFEX_CONTRACT_SIZE_USD;
  const roundedContracts = Math.round(exactContracts);
  const coveredUsd = roundedContracts * ROFEX_CONTRACT_SIZE_USD;
  const residualUsd = exactUsdNeeded - coveredUsd;
  const coveragePct =
    exactUsdNeeded > 0 ? (coveredUsd / exactUsdNeeded) * 100 : 0;
  const futuresNotionalArs = coveredUsd * row.futurePrice;
  const estimatedMarginArs = futuresNotionalArs * (safeMargin / 100);
  const estimatedFeesArs = bondInvestmentArs * comm + futuresNotionalArs * comm;
  const collateralCostArs = estimatedMarginArs * collateralRate * (row.days / 365);
  // En ARS el pago final es N·S_T (LECAP + P&L del long DLR): con S_T = futuro el P&L
  // del futuro es 0 y queda el valor de la LECAP. El resultado relevante es en USD.
  const projectedProfitArs =
    projectedFinalPayoffArs - safeInv - futuresNotionalArs * comm - collateralCostArs;
  const spot = row.spotA3500 > 0 ? row.spotA3500 : null;
  const projectedFinalPayoffUsd =
    row.futurePrice > 0 ? (projectedFinalPayoffArs - collateralCostArs) / row.futurePrice : null;
  const projectedProfitUsd =
    projectedFinalPayoffUsd !== null && spot !== null
      ? projectedFinalPayoffUsd - (safeInv + futuresNotionalArs * comm) / spot
      : null;

  return {
    investmentArs: safeInv,
    bondTicker: row.bondTicker,
    bondDirection: "BUY",
    bondNominalVN,
    bondInvestmentArs,
    bondPriceDisplay: row.bondPriceUnit,
    bondPriceUnitLabel: "ARS c/ 100 VN",
    futureSymbol: row.futureSymbol,
    futureDirection: "BUY",
    futurePrice: row.futurePrice,
    contractSizeUsd: ROFEX_CONTRACT_SIZE_USD,
    exactContracts,
    roundedContracts,
    coveredUsd,
    residualUsd,
    coveragePct,
    futuresNotionalArs,
    marginPct: safeMargin,
    estimatedMarginArs,
    estimatedFeesArs,
    projectedFinalPayoffArs,
    projectedProfitArs,
    collateralCostArs,
    residualFxRiskArsPer10Pct: 0,
    projectedFinalPayoffUsd,
    projectedProfitUsd,
  };
}

function parseLocalePrice(rawToken: string): number | null {
  const cleaned = rawToken.replace(/[$ARS\s]/gi, "").trim();
  if (!cleaned) return null;

  const hasComma = cleaned.includes(",");
  const hasDot = cleaned.includes(".");
  let normalized = cleaned;

  if (hasComma && hasDot) {
    // El último separador indica el decimal: "1.740,50" (AR) vs "1,740.50" (US)
    if (cleaned.lastIndexOf(",") > cleaned.lastIndexOf(".")) {
      normalized = cleaned.replace(/\./g, "").replace(",", ".");
    } else {
      normalized = cleaned.replace(/,/g, "");
    }
  } else if (hasComma) {
    // "1740,50" -> decimal
    const parts = cleaned.split(",");
    if (parts.length === 2 && parts[1].length <= 4) {
      normalized = cleaned.replace(",", ".");
    } else {
      normalized = cleaned.replace(/,/g, "");
    }
  } else if (hasDot) {
    // "1.740" con exactamente 3 dígitos después -> separador de miles
    const parts = cleaned.split(".");
    if (parts.length === 2 && parts[1].length === 3 && parts[0].length <= 2) {
      normalized = cleaned.replace(".", "");
    }
  }

  const num = Number(normalized);
  return Number.isFinite(num) && num > 100 && num < 1_000_000 ? num : null;
}

function parseContractToken(
  token: string,
  referenceYear: number
): { symbol: string; maturityDate: string } | null {
  const up = token.trim().toUpperCase();

  // Formato ISO "2027-01" o "2027-01-29"
  const isoMatch = up.match(/^(\d{4})-(\d{1,2})(?:-\d{1,2})?$/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    if (month >= 1 && month <= 12) {
      return {
        symbol: `DLR/${MONTH_ABBR_ES[month]}${String(year).slice(2)}`,
        maturityDate: getLastArgBusinessDayOfMonth(year, month),
      };
    }
  }

  // Formato "DLR/ENE27", "ENE27", "ENE-27", "ENE 2027", "MAR2027"
  const cleaned = up.replace(/^DLR\/?/, "").replace(/[-_/\s]+/g, "");
  const m = cleaned.match(/^([A-Z]{3,10})(\d{2,4})?$/);
  if (!m) return null;
  const month = MONTH_PARSE_MAP[m[1]];
  if (!month) return null;
  const year = m[2]
    ? Number(m[2]) < 100
      ? 2000 + Number(m[2])
      : Number(m[2])
    : referenceYear;

  return {
    symbol: `DLR/${MONTH_ABBR_ES[month]}${String(year).slice(2)}`,
    maturityDate: getLastArgBusinessDayOfMonth(year, month),
  };
}

/**
 * Parsea texto pegado desde Excel o Matriz (contrato/mes + precio).
 * Tolera tabulaciones, punto y coma, espacios, comas y puntos decimales.
 */
export function parsePastedRofexCurve(
  rawText: string,
  referenceYear = 2027
): RofexFutureQuote[] {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const bySymbol = new Map<string, RofexFutureQuote>();

  for (const line of lines) {
    // Separar por tab, punto y coma, o 2+ espacios; si no hay, probar coma seguida de espacio o último espacio
    let parts = line
      .split(/\t|;|\s{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);

    if (parts.length < 2) {
      const m = line.match(/^([A-Za-z0-9/\- ]+?)\s+([$ARS\d.,]+)$/i);
      if (m) {
        parts = [m[1].trim(), m[2].trim()];
      } else {
        const commaSplit = line.split(",").map((p) => p.trim());
        if (commaSplit.length === 2) {
          parts = commaSplit;
        }
      }
    }

    if (parts.length < 2) continue;

    // Acepta "DLR/ENE27 1662" o "ENE 27 1.662,50" o incluso con columnas extra (toma el primer precio válido)
    let contract: { symbol: string; maturityDate: string } | null = null;
    let price: number | null = null;

    for (const part of parts) {
      if (!contract) {
        const c = parseContractToken(part, referenceYear);
        if (c) {
          contract = c;
          continue;
        }
      }
      if (contract && price === null) {
        const p = parseLocalePrice(part);
        if (p !== null) {
          price = p;
          break;
        }
      }
    }

    if (contract && price !== null) {
      const halfSpread = Math.max(1, Math.round(price * 0.0015));
      bySymbol.set(contract.symbol, {
        symbol: contract.symbol,
        maturityDate: contract.maturityDate,
        bid: Math.round((price - halfSpread) * 100) / 100,
        ask: Math.round((price + halfSpread) * 100) / 100,
        last: price,
        settlement: price,
      });
    }
  }

  return Array.from(bySymbol.values()).sort((a, b) =>
    a.maturityDate.localeCompare(b.maturityDate)
  );
}
