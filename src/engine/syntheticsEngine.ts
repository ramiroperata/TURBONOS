import { DAYS_PER_MONTH } from "@/lib/dayCount";
import { differenceInCalendarDays, parseISO } from "date-fns";
import { dollarLinkedFixingISO } from "@/engine/dcfEngine";
import { futureAt, resolveFuture, type FuturesCurve } from "@/engine/futures/curve";
import { addArgBusinessDays, getLastArgBusinessDayOfMonth } from "@/lib/calendarAR";
import type {
  BondCatalogItem,
  FutureMatchMode,
  MarketQuote,
  RofexFutureQuote,
  SyntheticOpportunityRow,
  SyntheticsCurveBenchmarkPoint,
  SyntheticsPriceBasis,
  SyntheticsRofexOverrides,
  SyntheticTradeSizing,
} from "@/types/turbonos";

export const ROFEX_CONTRACT_SIZE_USD = 1000;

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

/** El dólar del día en que se liquida el bono, llevado con los futuros desde el A3500 de su rueda. */
const settlementFx = (curve: FuturesCurve, settlementDateISO: string) => futureAt(curve, settlementDateISO)?.price ?? null;

/**
 * Tasa en dólares de los dólar linked, para comparar contra el sintético del Modo B. No es la TIR A3500:
 * acá los dos lados entran con el dólar de la liquidación y salen con el del vencimiento, y el bono paga
 * el que se fijó tres hábiles antes. Sin eso, la diferencia muestra como ganancia lo que sube el dólar
 * en esos días. Los que vencen después del último futuro no tienen contra qué medirse.
 */
export function buildDollarLinkedBenchmarkCurve(params: {
  catalog: BondCatalogItem[];
  quotes: Record<string, MarketQuote>;
  curve: FuturesCurve | null;
  spotA3500: number;
  settlementDateISO: string;
  priceBasis: SyntheticsPriceBasis;
}): SyntheticsCurveBenchmarkPoint[] {
  const { catalog, quotes, curve, spotA3500, settlementDateISO, priceBasis } = params;
  const spotAtSettlement = curve && settlementFx(curve, settlementDateISO);
  if (!curve || !spotAtSettlement || spotA3500 <= 0) return [];
  const pts: SyntheticsCurveBenchmarkPoint[] = [];

  for (const bond of catalog) {
    if (bond.type !== "DOLLAR_LINKED") continue;
    const flow = getDollarLinkedBulletFlow(bond, settlementDateISO);
    if (!flow) continue;
    const q = selectBondQuotePrice(quotes[bond.ticker], priceBasis);
    if (!q) continue;

    const { pricePerUsdVN } = normalizeDollarLinkedPrice(q.price, spotA3500);
    const fixed = futureAt(curve, dollarLinkedFixingISO(flow.maturityDate));
    const atMaturity = futureAt(curve, flow.maturityDate);
    if (!fixed || !atMaturity) continue;
    const ratio = ((spotAtSettlement * (flow.usdAmount / 100)) / pricePerUsdVN) * (fixed.price / atMaturity.price);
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

/** Más lejos que esto, un bono solo no sirve de vara: la tasa que falta entre los dos plazos aparecería como ventaja. */
export const MAX_BENCHMARK_GAP_DAYS = 31;

const isComparable = (point: SyntheticsCurveBenchmarkPoint, days: number) => Math.abs(point.days - days) <= MAX_BENCHMARK_GAP_DAYS;

/**
 * Interpola linealmente una curva benchmark (TEA / TEM) al plazo `targetDays`. Fuera de la curva usa el
 * bono de la punta, si vence a `MAX_BENCHMARK_GAP_DAYS` o menos; si no, null.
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
  if (!isComparable(edge, targetDays)) return null;
  return {
    teaPct: edge.teaPct,
    temPct: edge.temPct,
    label: edge.ticker,
    refTicker: edge.ticker,
  };
}

type DirectComparison = Pick<
  SyntheticOpportunityRow,
  "benchmarkLabel" | "benchmarkTicker" | "benchmarkTeaPct" | "benchmarkTemPct" | "benchmarkDaysDiff" | "spreadBps" | "reinvestment"
>;

/**
 * El sintético contra comprar directo. Con una tasa a su plazo, la diferencia en pb. Si el último bono
 * directo vence mucho antes, restar las dos tasas mezclaría plazos: va la tasa que ese bono tendría que
 * conseguir en el tramo que falta para empatar al sintético, que sale de los dos precios.
 */
function compareWithDirect(
  curve: SyntheticsCurveBenchmarkPoint[],
  bench: ReturnType<typeof interpolateCurveRate>,
  days: number,
  teaNetPct: number
): DirectComparison {
  if (bench) {
    const point = curve.find((p) => p.ticker === bench.label);
    return {
      benchmarkLabel: bench.label,
      benchmarkTicker: bench.refTicker,
      benchmarkTeaPct: bench.teaPct,
      benchmarkTemPct: bench.temPct,
      benchmarkDaysDiff: point ? point.days - days : null,
      spreadBps: Math.round((teaNetPct - bench.teaPct) * 100),
      reinvestment: null,
    };
  }
  const last = curve.filter((p) => p.days < days).at(-1);
  if (!last) {
    return {
      benchmarkLabel: "Sin bono directo a ese plazo",
      benchmarkTicker: null,
      benchmarkTeaPct: null,
      benchmarkTemPct: null,
      benchmarkDaysDiff: null,
      spreadBps: null,
      reinvestment: null,
    };
  }
  const gap = days - last.days;
  const ratio = Math.pow(1 + teaNetPct / 100, days / 365) / Math.pow(1 + last.teaPct / 100, last.days / 365);
  return {
    benchmarkLabel: last.ticker,
    benchmarkTicker: last.ticker,
    benchmarkTeaPct: last.teaPct,
    benchmarkTemPct: last.temPct,
    benchmarkDaysDiff: -gap,
    spreadBps: null,
    reinvestment: {
      fromISO: last.maturityDate,
      temPct: (Math.pow(ratio, DAYS_PER_MONTH / gap) - 1) * 100,
      teaPct: (Math.pow(ratio, 365 / gap) - 1) * 100,
    },
  };
}

/**
 * Modo A — Sintético Tasa Fija ARS (Long Dollar-Linked + Short DLR).
 *
 * El futuro se busca para el día en que se fija el A3500 del bono, tres hábiles antes del pago: ahí
 * termina la exposición al dólar.
 */
export function computeSyntheticFixedOpportunities(params: {
  catalog: BondCatalogItem[];
  quotes: Record<string, MarketQuote>;
  curve: FuturesCurve | null;
  fixedBenchmark: SyntheticsCurveBenchmarkPoint[];
  spotA3500: number;
  settlementDateISO: string;
  matchMode: FutureMatchMode;
  priceBasis: SyntheticsPriceBasis;
  /** Con qué precio entra el futuro. Por defecto, el mismo criterio que el bono. */
  futurePriceBasis?: SyntheticsPriceBasis;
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
    futurePriceBasis = priceBasis,
    commissionBps,
  } = params;
  const spotAtSettlement = curve && settlementFx(curve, settlementDateISO);
  if (!curve || !spotAtSettlement) return [];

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

    const fxFixDate = dollarLinkedFixingISO(flow.maturityDate);
    const future = resolveFuture({ curve, targetDateISO: fxFixDate, matchMode, side: "sell", priceBasis: futurePriceBasis });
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

    const direct = compareWithDirect(fixedBenchmark, interpolateCurveRate(fixedBenchmark, flow.days), flow.days, teaNetPct);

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
      ...direct,
      fxFixDate,
      spotAtSettlement,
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
  curve: FuturesCurve | null;
  dlBenchmark: SyntheticsCurveBenchmarkPoint[];
  spotA3500: number;
  settlementDateISO: string;
  matchMode: FutureMatchMode;
  priceBasis: SyntheticsPriceBasis;
  /** Con qué precio entra el futuro. Por defecto, el mismo criterio que el bono. */
  futurePriceBasis?: SyntheticsPriceBasis;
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
    futurePriceBasis = priceBasis,
    commissionBps,
  } = params;
  const spotAtSettlement = curve && settlementFx(curve, settlementDateISO);
  if (!curve || !spotAtSettlement) return [];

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

    const future = resolveFuture({ curve, targetDateISO: flow.maturityDate, matchMode, side: "buy", priceBasis: futurePriceBasis });
    if (!future) continue;

    const hedgeNotionalUsdPer100VN = flow.finalPayoff / future.price;
    const ratioGross = flow.finalPayoff / q.price / (future.price / spotAtSettlement);
    // Neto en USD: salida = (precio + comisión del bono + comisión del futuro sobre su
    // nocional, ambas en T=0) / dólar de la liquidación; llegada = USD del futuro menos el costo de
    // oportunidad de la garantía.
    const futNotionalArs = flow.finalPayoff; // N_usd × F, con N_usd = V_f / F
    const collateralCostArs =
      futNotionalArs * marginFrac * collateralRate * (flow.days / 365);
    const usdOut = (futNotionalArs - collateralCostArs) / future.price;
    const usdIn = (q.price * (1 + comm) + futNotionalArs * comm) / spotAtSettlement;
    const ratioNet = usdOut / usdIn;
    if (ratioGross <= 0 || ratioNet <= 0) continue;

    const teaGrossPct = (Math.pow(ratioGross, 365 / flow.days) - 1) * 100;
    const temGrossPct = (Math.pow(ratioGross, DAYS_PER_MONTH / flow.days) - 1) * 100;
    const tnaGrossPct = (ratioGross - 1) * (365 / flow.days) * 100;

    const teaNetPct = (Math.pow(ratioNet, 365 / flow.days) - 1) * 100;
    const temNetPct = (Math.pow(ratioNet, DAYS_PER_MONTH / flow.days) - 1) * 100;
    const tnaNetPct = (ratioNet - 1) * (365 / flow.days) * 100;

    const closestDl =
      dlBenchmark.length > 0
        ? dlBenchmark.reduce((best, cur) =>
            Math.abs(cur.days - flow.days) < Math.abs(best.days - flow.days)
              ? cur
              : best
          )
        : null;
    // Con uno cerca, ese; si no, lo que da la curva entre los dos que encierran el plazo.
    const bench =
      closestDl && isComparable(closestDl, flow.days)
        ? { ...closestDl, label: closestDl.ticker, refTicker: closestDl.ticker }
        : interpolateCurveRate(dlBenchmark, flow.days);
    const direct = compareWithDirect(dlBenchmark, bench, flow.days, teaNetPct);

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
      ...direct,
      fxFixDate: null,
      spotAtSettlement,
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
  const spot = row.spotAtSettlement > 0 ? row.spotAtSettlement : null;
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
      // Un solo precio no trae puntas: quedan vacías y el contrato no cuenta como ejecutable.
      bySymbol.set(contract.symbol, {
        symbol: contract.symbol,
        maturityDate: contract.maturityDate,
        bid: null,
        ask: null,
        last: price,
        settlement: price,
      });
    }
  }

  return Array.from(bySymbol.values()).sort((a, b) =>
    a.maturityDate.localeCompare(b.maturityDate)
  );
}
