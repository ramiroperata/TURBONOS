import { addDays, addMonths, format, parseISO } from "date-fns";
import {
  adjustFollowingBusinessDay,
  countArgBusinessDays,
  subArgBusinessDays,
} from "@/lib/calendarAR";
import { fitYieldCurve } from "@/engine/analyticsEngine";
import {
  FAILSAFE_NODE_WEIGHT,
  fitNelsonSiegelZeroCurve,
  type ZeroCurveBond,
} from "@/engine/zeroCurve";
import { projectCerIndex } from "@/engine/cerProjection";
import {
  DEFAULT_LONG_END_SPREAD_BPS,
  DEFAULT_TARGET_REAL_RATE_PCT,
  type DiscountCurveResolver,
  computeImpliedTEA,
  diffCalendarDays,
  diffDays30_360,
  getMacroForMonth,
  getSettlementDateTPlus1,
  iterateMonthlySegments,
  resolveTamarHistoricalAverage,
  tamarTnaToTea,
  tnaToTea,
} from "@/engine/dcfEngine";
import { normalizeDollarLinkedPrice } from "@/engine/syntheticsEngine";
import type {
  BondCatalogItem,
  CurveCalibrationReport,
  DiscountCurveNode,
  DiscountTermStructureSummary,
  LiveFxSnapshot,
  LongTermAssumptions,
  MarketDevalSource,
  MarketImpliedCurvesResult,
  MarketQuote,
  MonthlyMacroPoint,
  PriceMode,
  QuoteQuality,
  QuoteQualityStatus,
  RemDefaults,
  RofexFutureQuote,
  ScenarioAssumptions,
  StrategyFxBasis,
  UsdPriceBasis,
} from "@/types/turbonos";

/** LECAP/BONCAP: un único pago (capital capitalizado) al vencimiento. */
export function isZeroCouponFixed(bond: BondCatalogItem): boolean {
  return bond.type === "FIXED" && bond.cashflows.length === 1;
}

function addDaysISO(isoDate: string, days: number): string {
  return format(addDays(parseISO(`${isoDate}T12:00:00`), days), "yyyy-MM-dd");
}

function median(values: number[]): number | null {
  const valid = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (valid.length === 0) return null;
  const mid = Math.floor(valid.length / 2);
  return valid.length % 2 === 0
    ? (valid[mid - 1] + valid[mid]) / 2
    : valid[mid];
}

/**
 * Precio y peso de liquidez de un bono para ajustar curvas de mercado.
 *
 * - Con libro de dos puntas sano (bid ≤ ask) se usa la punta pedida o el mid.
 * - Sin libro, solo se acepta el último si hubo volumen hoy: un `last` sin
 *   operaciones es el cierre de otra rueda y no debe mover la curva.
 * - El peso es el monto operado (VN × precio / 100), crudo: fitYieldCurve ya
 *   le aplica log10 (pasarle un logaritmo lo aplanaba a ~1 para todos).
 */
export function curveSamplePrice(
  quote: MarketQuote | undefined,
  priceMode: PriceMode
): { price: number; weight: number } | null {
  if (!quote) return null;
  const volume = quote.volume !== null && quote.volume !== undefined && quote.volume > 0 ? quote.volume : 0;
  const { bid, ask } = quote;
  const twoSided = bid !== null && ask !== null && bid > 0 && ask > 0 && ask >= bid;
  let price: number | null = null;
  if (twoSided) {
    price = priceMode === "bid" ? bid : priceMode === "ask" ? ask : (bid + ask) / 2;
  } else if (volume > 0 && quote.last !== null && quote.last > 0) {
    price = quote.last;
  }
  if (price === null || !(price > 0)) return null;
  return { price, weight: (volume * price) / 100 };
}

/** Mínimo de LECAP/BONCAP elegibles para no degradar la curva en pesos. */
export const MIN_ARS_CURVE_NODES = 3;
/** Desvío máximo (en puntos de TEA) de un nodo no FRESH contra la interpolación de sus vecinos. */
export const CURVE_OUTLIER_THRESHOLD_PCT = 5;
const RELAXABLE_STATUSES: ReadonlySet<QuoteQualityStatus> = new Set(["WIDE", "CLOSED_REF", "ONE_SIDED"]);

export interface CurveNodeCandidate {
  ticker: string;
  x: number;
  y: number;
  weight?: number;
  quality?: QuoteQuality;
}

const fmtBps = (pp: number) => `${Math.round(Math.abs(pp) * 100)} pb`;

/**
 * Selecciona los nodos de una curva por calidad de cotización:
 * 1. Excluye curveWeight = 0 (sin diagnóstico el nodo pesa 1).
 * 2. Excluye un nodo no FRESH que se desvía más de 500 pb de la interpolación lineal
 *    de sus dos vecinos inmediatos.
 * 3. Failsafe: con menos de minNodes elegibles reingresan los WIDE / CLOSED_REF /
 *    ONE_SIDED excluidos por peso, con peso 0,25, y la curva queda DEGRADED.
 */
export function selectCurveNodes(
  candidates: CurveNodeCandidate[],
  minNodes: number
): {
  nodes: Array<{ ticker: string; x: number; y: number; weight?: number; qualityWeight: number }>;
  report: CurveCalibrationReport;
} {
  const excludedTickers: Array<{ ticker: string; reason: string }> = [];
  const qOf = (c: CurveNodeCandidate) => (c.quality ? c.quality.curveWeight : 1);
  const sorted = [...candidates].sort((a, b) => a.x - b.x);
  const eligible = sorted.filter((c) => qOf(c) > 0);
  const zeroWeight = sorted.filter((c) => qOf(c) <= 0);

  const outliers = new Set<string>();
  for (let i = 1; i < eligible.length - 1; i++) {
    const prev = eligible[i - 1];
    const next = eligible[i + 1];
    const cur = eligible[i];
    if (next.x === prev.x) continue;
    const interp = prev.y + ((next.y - prev.y) * (cur.x - prev.x)) / (next.x - prev.x);
    const dev = cur.y - interp;
    const status = cur.quality?.status ?? "FRESH";
    if (Math.abs(dev) > CURVE_OUTLIER_THRESHOLD_PCT && status !== "FRESH") {
      outliers.add(cur.ticker);
      excludedTickers.push({
        ticker: cur.ticker,
        reason: `Desvío de ${fmtBps(dev)} contra sus vecinos con cotización ${status}`,
      });
    }
  }
  const kept = eligible.filter((c) => !outliers.has(c.ticker));
  let degraded = kept.length < minNodes;
  const nodes = kept.map((c) => ({ ticker: c.ticker, x: c.x, y: c.y, weight: c.weight, qualityWeight: qOf(c) }));
  for (const c of zeroWeight) {
    const status = c.quality?.status;
    if (degraded && status !== undefined && RELAXABLE_STATUSES.has(status)) {
      nodes.push({ ticker: c.ticker, x: c.x, y: c.y, weight: c.weight, qualityWeight: FAILSAFE_NODE_WEIGHT });
    } else {
      excludedTickers.push({
        ticker: c.ticker,
        reason: c.quality?.reason ?? "Peso de calibración 0",
      });
    }
  }
  if (nodes.length < minNodes) degraded = true;
  nodes.sort((a, b) => a.x - b.x);
  return {
    nodes,
    report: {
      calibrationQuality: degraded ? "DEGRADED" : "OK",
      usedTickers: nodes.map((n) => n.ticker),
      excludedTickers,
    },
  };
}

/**
 * Factor acumulado de inflación compuesta entre startISO y endISO usando el escenario macro.
 */
export function projectCumulativeInflationFactor(
  startISO: string,
  endISO: string,
  scenario: ScenarioAssumptions
): number {
  if (endISO <= startISO) return 1;
  const segments = iterateMonthlySegments(startISO, endISO);
  let factor = 1;
  for (const seg of segments) {
    const macro = getMacroForMonth(seg.month, scenario);
    const monthlyRate = Math.max(-0.5, macro.inflationMonthlyPct / 100);
    factor *= Math.pow(1 + monthlyRate, seg.days / seg.daysInMonth);
  }
  return factor;
}

/**
 * Factor acumulado de devaluación del TC oficial A3500 entre startISO y endISO.
 */
export function projectA3500Factor(
  startISO: string,
  endISO: string,
  scenario: ScenarioAssumptions
): number {
  if (endISO <= startISO) return 1;
  const segments = iterateMonthlySegments(startISO, endISO);
  let factor = 1;
  for (const seg of segments) {
    const macro = getMacroForMonth(seg.month, scenario);
    const monthlyRate = Math.max(-0.5, macro.devalMonthlyPct / 100);
    factor *= Math.pow(1 + monthlyRate, seg.days / seg.daysInMonth);
  }
  return factor;
}

/**
 * Proyecta el tipo de cambio según la base elegida (A3500 / MEP / CCL)
 * y el sendero de brecha MEP/A3500 objetivo a 12 meses.
 */
export function projectFxPath(params: {
  settlementDate: string;
  targetDateISO: string;
  daysFromSettlement: number;
  scenario: ScenarioAssumptions;
  liveFx: LiveFxSnapshot;
  fxBasis: StrategyFxBasis;
  customTargetFx12m?: number | null;
}): {
  spotFx: number;
  projectedFx: number;
  currentBrechaPct: number;
  targetBrecha12mPct: number;
  projectedBrechaPct: number;
} {
  const {
    settlementDate,
    targetDateISO,
    daysFromSettlement,
    scenario,
    liveFx,
    fxBasis,
    customTargetFx12m,
  } = params;

  const spotA3500 = scenario.fxA3500Current;
  const spotMep = liveFx.mep ?? spotA3500 * 1.05;
  const spotCcl = liveFx.ccl ?? spotMep * 1.015;
  const canjeRatio = spotMep > 0 ? spotCcl / spotMep : 1.015;

  const currentBrechaPct = spotA3500 > 0 ? (spotMep / spotA3500 - 1) * 100 : 0;
  const targetBrecha12mPct =
    scenario.mepBrechaTarget12mPct !== undefined &&
    Number.isFinite(scenario.mepBrechaTarget12mPct)
      ? scenario.mepBrechaTarget12mPct
      : currentBrechaPct;

  const spotFx =
    fxBasis === "a3500" ? spotA3500 : fxBasis === "mep" ? spotMep : spotCcl;

  if (
    customTargetFx12m !== undefined &&
    customTargetFx12m !== null &&
    Number.isFinite(customTargetFx12m) &&
    customTargetFx12m > 0 &&
    spotFx > 0
  ) {
    const projectedFx =
      spotFx *
      Math.pow(customTargetFx12m / spotFx, Math.max(0, daysFromSettlement) / 365);
    return {
      spotFx,
      projectedFx,
      currentBrechaPct,
      targetBrecha12mPct,
      projectedBrechaPct:
        fxBasis === "a3500"
          ? 0
          : currentBrechaPct +
            (targetBrecha12mPct - currentBrechaPct) *
              Math.min(1, Math.max(0, daysFromSettlement) / 365),
    };
  }

  const a3500Factor = projectA3500Factor(settlementDate, targetDateISO, scenario);
  const projectedA3500 = spotA3500 * a3500Factor;
  const tFrac = Math.min(1, Math.max(0, daysFromSettlement) / 365);
  const projectedBrechaPct =
    currentBrechaPct + (targetBrecha12mPct - currentBrechaPct) * tFrac;
  const projectedMep = projectedA3500 * (1 + projectedBrechaPct / 100);
  const projectedCcl = projectedMep * canjeRatio;

  const projectedFx =
    fxBasis === "a3500"
      ? projectedA3500
      : fxBasis === "mep"
        ? projectedMep
        : projectedCcl;

  return {
    spotFx,
    projectedFx,
    currentBrechaPct,
    targetBrecha12mPct,
    projectedBrechaPct,
  };
}

/**
 * Construye el resolver de estructura temporal de tasas de descuento (`flat`, `market_curve`, `fisher_real`).
 * - `market_curve`: curva ajustada de LECAP/BONCAP + empalme forward con TAMAR + prima; USD Ley NY + Spread Ley ARG.
 * - `fisher_real`: tasa nominal spot consistente con la Ecuación de Fisher `(1 + r_nom)^(t/365) = CPI(t) * (1 + r_real)^(t/365)`.
 */
export function buildDiscountTermStructure(params: {
  catalog: BondCatalogItem[];
  quotes: Record<string, MarketQuote>;
  rem: RemDefaults;
  scenario: ScenarioAssumptions;
  valuationDateISO: string;
  usdPriceBasis?: UsdPriceBasis;
  priceMode?: PriceMode;
  overrideMode?: "flat" | "market_curve" | "fisher_real";
  /** Calidad por ticker de cotización: pondera y filtra nodos (sin mapa todos pesan 1). */
  quoteQuality?: Record<string, QuoteQuality>;
}): DiscountCurveResolver & { summary: DiscountTermStructureSummary } {
  const {
    catalog,
    quotes,
    scenario,
    valuationDateISO,
    usdPriceBasis = "mep",
    priceMode = "mid",
    overrideMode,
    quoteQuality,
  } = params;

  const mode = overrideMode ?? scenario.discountCurveMode ?? "flat";
  const settlementDate = getSettlementDateTPlus1(valuationDateISO);
  const flatArsTea = tnaToTea(scenario.discountRateTNA);
  const flatUsdTea = scenario.discountRateUSD;
  const targetRealRatePct =
    scenario.targetRealRatePct ?? DEFAULT_TARGET_REAL_RATE_PCT;
  const longEndSpreadBps =
    scenario.longEndSpreadBps ?? DEFAULT_LONG_END_SPREAD_BPS;

  const sampleDays = [30, 90, 180, 365, 540, 730, 1095, 1825];

  if (mode === "flat") {
    const getArsDiscountFactor = (days: number) => ({
      discountFactor:
        days <= 0 ? 1 : 1 / Math.pow(1 + Math.max(-0.95, flatArsTea / 100), days / 365),
      spotTeaPct: flatArsTea,
    });
    const getUsdDiscountFactor = (days: number) => ({
      discountFactor:
        days <= 0 ? 1 : 1 / Math.pow(1 + Math.max(-0.95, flatUsdTea / 100), days / 365),
      spotTeaPct: flatUsdTea,
    });
    const arsPoints: DiscountCurveNode[] = sampleDays.map((d) => ({
      days: d,
      years: d / 365,
      spotTeaPct: flatArsTea,
      source: "flat",
    }));
    const usdNyPoints: DiscountCurveNode[] = sampleDays.map((d) => ({
      days: d,
      years: d / 365,
      spotTeaPct: flatUsdTea,
      source: "flat",
    }));
    const usdArgPoints: DiscountCurveNode[] = sampleDays.map((d) => ({
      days: d,
      years: d / 365,
      spotTeaPct: flatUsdTea,
      source: "flat",
    }));
    return {
      mode: "flat",
      getArsDiscountFactor,
      getUsdDiscountFactor,
      summary: {
        mode: "flat",
        argLawSpreadBps: 0,
        maxLecapDays: 0,
        extrapolationStartDays: null,
        extrapolationStartDate: null,
        lastLiquidMarketTicker: null,
        longEndSpreadBps,
        arsPoints,
        usdNyPoints,
        usdArgPoints,
        summaryLabel: `Tasa flat ARS ${scenario.discountRateTNA.toFixed(1)}% TNA · USD ${flatUsdTea.toFixed(1)}% TEA`,
      },
    };
  }

  if (mode === "fisher_real") {
    const rReal = Math.max(-0.5, targetRealRatePct / 100);
    const getArsDiscountFactor = (days: number, paymentDateISO: string) => {
      if (days <= 0) return { discountFactor: 1, spotTeaPct: targetRealRatePct };
      const cpiFactor = projectCumulativeInflationFactor(
        settlementDate,
        paymentDateISO,
        scenario
      );
      const discountFactor = 1 / (cpiFactor * Math.pow(1 + rReal, days / 365));
      const spotTeaPct =
        discountFactor > 0
          ? (Math.pow(1 / discountFactor, 365 / days) - 1) * 100
          : flatArsTea;
      return { discountFactor, spotTeaPct };
    };
    const getUsdDiscountFactor = (days: number) => ({
      discountFactor:
        days <= 0 ? 1 : 1 / Math.pow(1 + Math.max(-0.95, flatUsdTea / 100), days / 365),
      spotTeaPct: flatUsdTea,
    });
    const arsPoints: DiscountCurveNode[] = sampleDays.map((d) => {
      const res = getArsDiscountFactor(d, addDaysISO(settlementDate, d));
      return { days: d, years: d / 365, spotTeaPct: res.spotTeaPct, source: "fisher" };
    });
    const usdNyPoints: DiscountCurveNode[] = sampleDays.map((d) => ({
      days: d,
      years: d / 365,
      spotTeaPct: flatUsdTea,
      source: "flat",
    }));
    const usdArgPoints: DiscountCurveNode[] = sampleDays.map((d) => ({
      days: d,
      years: d / 365,
      spotTeaPct: flatUsdTea,
      source: "flat",
    }));
    const implied12m = arsPoints.find((p) => p.days === 365)?.spotTeaPct ?? flatArsTea;
    return {
      mode: "fisher_real",
      getArsDiscountFactor,
      getUsdDiscountFactor,
      summary: {
        mode: "fisher_real",
        argLawSpreadBps: 0,
        maxLecapDays: 0,
        extrapolationStartDays: null,
        extrapolationStartDate: null,
        lastLiquidMarketTicker: null,
        longEndSpreadBps,
        arsPoints,
        usdNyPoints,
        usdArgPoints,
        summaryLabel: `Fisher Real ${targetRealRatePct.toFixed(1)}% → Nominal 12m ${implied12m.toFixed(1)}% TEA`,
      },
    };
  }

  // Modo `market_curve` (Relative Value): LECAP/BONCAP + empalme forward TAMAR; USD Ley NY + Spread Ley ARG
  const fixedCandidates: CurveNodeCandidate[] = [];

  const usdNySamples: Array<{ ticker: string; x: number; y: number; weight?: number }> = [];
  const usdTirByTicker = new Map<string, number>();
  type UsdCurveBond = ZeroCurveBond & { law: "NY" | "ARG"; isBopreal: boolean };
  const usdBonds: UsdCurveBond[] = [];

  for (const bond of catalog) {
    if (bond.type === "FIXED") {
      // Solo cero cupón (LECAP/BONCAP): un BONTE con cupones (TY30P) no es un punto
      // de la curva spot y estiraría el tramo "LECAP" hasta 2030 por extrapolación.
      if (!isZeroCouponFixed(bond)) continue;
      const sample = curveSamplePrice(quotes[bond.ticker], priceMode);
      if (!sample) continue;
      const px = sample.price;

      const futureFlows = bond.cashflows
        .map((cf) => {
          const payDate = adjustFollowingBusinessDay(cf.date);
          const days = diffCalendarDays(settlementDate, payDate);
          const nominalAmount =
            cf.amount ?? (cf.amortization ?? 0) + (cf.interest ?? 0);
          return { daysFromSettlement: days, nominalAmount };
        })
        .filter((f) => f.daysFromSettlement > 0 && f.nominalAmount > 0);

      if (futureFlows.length === 0) continue;
      const matDays = futureFlows[futureFlows.length - 1].daysFromSettlement;
      const tea = computeImpliedTEA(futureFlows, px);
      if (tea === null || tea < -5 || tea > 150) continue;

      fixedCandidates.push({
        ticker: bond.ticker,
        x: matDays,
        y: tea,
        weight: sample.weight,
        quality: quoteQuality?.[bond.ticker],
      });
    } else if (bond.type === "HARD_DOLLAR" || bond.type === "BOPREAL") {
      const tk =
        usdPriceBasis === "ccl"
          ? (bond.tickerCCL ?? bond.tickerMEP ?? bond.ticker)
          : (bond.tickerMEP ?? bond.ticker);
      const sample = curveSamplePrice(quotes[tk], priceMode);
      if (!sample) continue;
      const px = sample.price;

      const futureFlows = bond.cashflows
        .map((cf) => {
          const payDate = adjustFollowingBusinessDay(cf.date);
          const days = diffCalendarDays(settlementDate, payDate);
          const nominalAmount =
            cf.amount ?? (cf.amortization ?? 0) + (cf.interest ?? 0);
          return { daysFromSettlement: days, nominalAmount };
        })
        .filter((f) => f.daysFromSettlement > 0 && f.nominalAmount > 0);

      if (futureFlows.length === 0) continue;
      const tea = computeImpliedTEA(futureFlows, px);
      if (tea === null || tea < -5 || tea > 80) continue;
      usdTirByTicker.set(bond.ticker, tea);

      const pvWeightedDays = futureFlows.reduce((acc, f) => {
        const pv = f.nominalAmount / Math.pow(1 + Math.max(-0.5, tea / 100), f.daysFromSettlement / 365);
        return { num: acc.num + pv * (f.daysFromSettlement / 365), den: acc.den + pv };
      }, { num: 0, den: 0 });
      const macYears = pvWeightedDays.den > 0 ? pvWeightedDays.num / pvWeightedDays.den : 1;
      const modYears = macYears / (1 + Math.max(-0.5, tea / 100));
      if (modYears <= 0.05) continue;

      const isBopreal = bond.type === "BOPREAL";
      const law = !isBopreal && bond.law === "NY" ? "NY" : "ARG";
      const q = quoteQuality?.[tk];
      usdBonds.push({
        ticker: bond.ticker,
        price: px,
        flows: futureFlows.map((f) => ({ t: f.daysFromSettlement / 365, cf: f.nominalAmount })),
        duration: modYears,
        weight: Math.max(0.25, Math.log10(10 + sample.weight)),
        curveWeight: q?.curveWeight,
        qualityStatus: q?.status,
        qualityReason: q?.reason,
        law,
        isBopreal,
      });
      if (law === "NY" && (q === undefined || q.curveWeight > 0)) {
        usdNySamples.push({ ticker: bond.ticker, x: modYears, y: tea, weight: sample.weight });
      }
    }
  }

  const arsSelection = selectCurveNodes(fixedCandidates, MIN_ARS_CURVE_NODES);
  const fixedSamples = arsSelection.nodes;
  const maxLecapDays = fixedSamples.reduce((m, n) => Math.max(m, n.x), 0);
  const lastLiquidNode = fixedSamples.reduce<CurveNodeCandidate | null>(
    (best, n) => (best === null || n.x > best.x ? n : best),
    null
  );
  const hasFixedCurve = fixedSamples.length >= 2;
  const fixedCurve = hasFixedCurve ? fitYieldCurve(fixedSamples) : null;
  const effectiveMaxLecap = hasFixedCurve ? maxLecapDays : 0;
  const spliceDateISO =
    effectiveMaxLecap > 0 ? addDaysISO(settlementDate, effectiveMaxLecap) : settlementDate;

  /** Factor del tramo líquido LECAP/BONCAP (t <= T_cut). */
  const liquidArsDiscountFactor = (days: number) => {
    const predTea = fixedCurve ? fixedCurve.predict(Math.max(15, days)) : null;
    const spotTeaPct =
      predTea !== null && Number.isFinite(predTea)
        ? Math.max(-5, Math.min(180, predTea))
        : flatArsTea;
    const discountFactor = 1 / Math.pow(1 + spotTeaPct / 100, days / 365);
    return { discountFactor, spotTeaPct };
  };

  const getArsDiscountFactor = (days: number, paymentDateISO: string) => {
    if (days <= 0) return { discountFactor: 1, spotTeaPct: flatArsTea };

    if (hasFixedCurve && fixedCurve && days <= effectiveMaxLecap) {
      return liquidArsDiscountFactor(days);
    }

    // Tramo largo (t > T_cut): D(t) = D_mkt(T_cut) · Π (1 + TEA(TAMAR_fwd,k + prima))^(−Δt_k/365).
    // El ancla es exactamente el factor del tramo líquido en T_cut, así D(t) es continuo en la
    // costura; la TAMAR se pasa a TEA con su capitalización oficial 365/32.
    const anchorDf =
      hasFixedCurve && fixedCurve && effectiveMaxLecap > 0
        ? liquidArsDiscountFactor(effectiveMaxLecap).discountFactor
        : 1;

    const segments = iterateMonthlySegments(spliceDateISO, paymentDateISO);
    let forwardAccum = 1;
    for (const seg of segments) {
      const macro = getMacroForMonth(seg.month, scenario);
      // La prima suma sobre la TNA TAMAR y recién ahí se convierte a TEA (convención TAMAR + margen).
      const rFwd = Math.max(
        -0.5,
        tamarTnaToTea(macro.tamarTNA + longEndSpreadBps / 100) / 100
      );
      forwardAccum *= Math.pow(1 + rFwd, seg.days / 365);
    }
    const discountFactor = anchorDf / forwardAccum;
    const spotTeaPct =
      discountFactor > 0
        ? (Math.pow(1 / discountFactor, 365 / days) - 1) * 100
        : flatArsTea;
    return { discountFactor, spotTeaPct };
  };

  // Curva USD: cero cupón Nelson-Siegel ajustada a precios de los Globales (Ley NY) con
  // todos sus flujos (sin aproximar TIR por duration), más z-spreads por grupo:
  // Bonares (Ley ARG) y BOPREAL (riesgo BCRA, no soberano Ley ARG) sobre esa curva.
  const nyBonds = usdBonds.filter((b) => b.law === "NY");
  const nyZero = fitNelsonSiegelZeroCurve(nyBonds);
  const usdCalibration: CurveCalibrationReport = nyZero
    ? {
        calibrationQuality: nyZero.calibrationQuality,
        usedTickers: nyZero.usedTickers,
        excludedTickers: nyZero.excludedTickers,
      }
    : {
        calibrationQuality: "DEGRADED",
        usedTickers: usdNySamples.map((x) => x.ticker),
        excludedTickers: nyBonds
          .filter((b) => (b.curveWeight ?? 1) <= 0)
          .map((b) => ({ ticker: b.ticker, reason: b.qualityReason ?? "Peso de calibración 0" })),
      };
  const nyRegression =
    !nyZero && usdNySamples.length >= 2 ? fitYieldCurve(usdNySamples) : null;
  const hasUsdNyCurve = nyZero !== null || nyRegression !== null;

  const nyTeaAt = (years: number): number => {
    if (nyZero) return clampNum(nyZero.spotTeaPct(years), 1, 45);
    if (nyRegression) {
      // Respaldo con pocos Globales: TIR vs duration modificada evaluada en la de un cupón cero
      const pred = nyRegression.predict(years / (1 + flatUsdTea / 100));
      if (pred !== null && Number.isFinite(pred)) return clampNum(pred, 1, 45);
    }
    return flatUsdTea;
  };

  /** z-spread continuo (pb) que reprecia el bono sobre la curva NY. */
  const zSpreadBps = (b: ZeroCurveBond): number | null => {
    const pv = (z: number) =>
      b.flows.reduce(
        (acc, f) =>
          acc + f.cf * Math.pow(1 + nyTeaAt(Math.max(0.25, f.t)) / 100, -f.t) * Math.exp(-z * f.t),
        0
      );
    let lo = -0.2;
    let hi = 0.5;
    if (pv(lo) < b.price || pv(hi) > b.price) return null;
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      if (pv(mid) > b.price) lo = mid;
      else hi = mid;
    }
    return ((lo + hi) / 2) * 10_000;
  };
  const groupSpread = (pred: (b: UsdCurveBond) => boolean): number | null =>
    hasUsdNyCurve
      ? median(
          usdBonds
            .filter((b) => pred(b) && (b.curveWeight === undefined || b.curveWeight > 0))
            .map(zSpreadBps)
            .filter((z): z is number => z !== null)
        )
      : null;

  // Respaldo sin curva NY: diferencia de TIR de pares AL/GD
  const pairs: Array<[string, string]> = [
    ["AL29", "GD29"],
    ["AL30", "GD30"],
    ["AL35", "GD35"],
    ["AE38", "GD38"],
    ["AL41", "GD41"],
  ];
  const legSpreadsBps: number[] = [];
  for (const [argTk, nyTk] of pairs) {
    const a = usdTirByTicker.get(argTk);
    const n = usdTirByTicker.get(nyTk);
    if (a !== undefined && n !== undefined) legSpreadsBps.push((a - n) * 100);
  }
  const rawArgSpread =
    groupSpread((b) => b.law === "ARG" && !b.isBopreal) ?? median(legSpreadsBps);
  const argLawSpreadBps =
    rawArgSpread !== null ? Math.max(-200, Math.min(600, rawArgSpread)) : 120;
  const rawBoprealSpread = groupSpread((b) => b.isBopreal);
  // BOPREAL es riesgo BCRA, no soberano Ley ARG. Su precio incluye el rescate anticipado
  // en pesos para impuestos (Serie 1), que puede llevar la TIR a negativa: un z-spread
  // por debajo de −100 pb refleja esa opción, no crédito, y entonces se usa la curva NY.
  const boprealSpreadBps =
    rawBoprealSpread !== null && rawBoprealSpread >= -100 && rawBoprealSpread <= 600
      ? rawBoprealSpread
      : 0;

  const getUsdDiscountFactor = (
    days: number,
    law?: string,
    isBopreal?: boolean
  ) => {
    if (days <= 0) return { discountFactor: 1, spotTeaPct: flatUsdTea };
    const years = days / 365;
    const nyTea = nyTeaAt(Math.max(0.25, years));
    const spreadBps =
      isBopreal === true ? boprealSpreadBps : law === "ARG" ? argLawSpreadBps : 0;
    const spotTeaPct =
      spreadBps !== 0
        ? clampNum((Math.exp(Math.log(1 + nyTea / 100) + spreadBps / 10_000) - 1) * 100, 2, 45)
        : nyTea;
    const discountFactor = 1 / Math.pow(1 + spotTeaPct / 100, years);
    return { discountFactor, spotTeaPct };
  };

  // Grilla de la curva en pesos: cada 15 días hasta 2 años, los plazos de referencia y
  // T_cut exacto, para graficar la costura sin cortes.
  const arsGrid = new Set<number>(sampleDays);
  for (let d = 15; d <= 730; d += 15) arsGrid.add(d);
  if (effectiveMaxLecap > 0) arsGrid.add(effectiveMaxLecap);
  const arsPoints: DiscountCurveNode[] = [...arsGrid]
    .sort((a, b) => a - b)
    .map((d) => {
      const res = getArsDiscountFactor(d, addDaysISO(settlementDate, d));
      return {
        days: d,
        years: d / 365,
        spotTeaPct: res.spotTeaPct,
        source: hasFixedCurve && d <= effectiveMaxLecap ? "lecap" : "tamar_splice",
      };
    });
  const usdNyPoints: DiscountCurveNode[] = sampleDays.map((d) => {
    const res = getUsdDiscountFactor(d, "NY", false);
    return { days: d, years: d / 365, spotTeaPct: res.spotTeaPct, source: "usd_ny" };
  });
  const usdArgPoints: DiscountCurveNode[] = sampleDays.map((d) => {
    const res = getUsdDiscountFactor(d, "ARG", false);
    return { days: d, years: d / 365, spotTeaPct: res.spotTeaPct, source: "usd_arg" };
  });

  const spreadSign = argLawSpreadBps >= 0 ? "+" : "";
  const summaryLabel = hasFixedCurve
    ? `LECAPs hasta ${effectiveMaxLecap}d + empalme TAMAR (+${longEndSpreadBps} pb) · Ley ARG ${spreadSign}${Math.round(argLawSpreadBps)} pb`
    : `Empalme TAMAR (+${longEndSpreadBps} pb) · Ley ARG ${spreadSign}${Math.round(argLawSpreadBps)} pb`;

  return {
    mode: "market_curve",
    getArsDiscountFactor,
    getUsdDiscountFactor,
    summary: {
      mode: "market_curve",
      argLawSpreadBps,
      boprealSpreadBps,
      usdNyCurveMethod: nyZero ? "nelson_siegel" : nyRegression ? "regression" : "flat",
      maxLecapDays: effectiveMaxLecap,
      extrapolationStartDays: effectiveMaxLecap > 0 ? effectiveMaxLecap : null,
      extrapolationStartDate: effectiveMaxLecap > 0 ? spliceDateISO : null,
      lastLiquidMarketTicker: effectiveMaxLecap > 0 ? (lastLiquidNode?.ticker ?? null) : null,
      longEndSpreadBps,
      arsPoints,
      usdNyPoints,
      usdArgPoints,
      summaryLabel,
      arsCalibration: arsSelection.report,
      usdCalibration,
      usdFitMetrics: nyZero?.fitMetrics ?? null,
      usdFitResidualBpsByTicker: nyZero?.residualBpsByTicker,
    },
  };
}

function clampNum(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundTo(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

function firstDayNextMonthISO(monthYYYYMM: string): string {
  const dt = parseISO(`${monthYYYYMM}-01T12:00:00`);
  return format(addMonths(dt, 1), "yyyy-MM-dd");
}

/**
 * CER de la fecha de referencia (liquidación − lag) con la regla oficial: dato BCRA
 * publicado si existe; si la fecha es posterior al último dato, escalón 16→15 con el
 * sendero REM (la derivación de mercado no depende del escenario del usuario).
 * Sin serie diaria cae al CER spot.
 */
function pickCerAtDate(rem: RemDefaults, isoDate: string, fallback: number): number {
  const remInflation = (ipcMonth: string): number =>
    rem.monthly.find((m) => m.month === ipcMonth)?.inflationMonthlyPct ??
    (rem.monthly.length > 0 && ipcMonth < rem.monthly[0].month
      ? rem.monthly[0].inflationMonthlyPct
      : rem.longTerm.inflationMonthlyPct);
  const res = projectCerIndex(isoDate, rem, remInflation);
  return Number.isFinite(res.value) && res.value > 0 ? res.value : fallback;
}

function teaPctToApproxTnaPct(teaPct: number): number {
  const annual = Math.max(-0.95, teaPct / 100);
  const k = 365 / 32;
  return (Math.pow(1 + annual, 1 / k) - 1) * k * 100;
}

function getMonthWindowDays(
  settlementDate: string,
  monthYYYYMM: string,
  monthIndex: number
): { dStart: number; dEnd: number } {
  const rawStart = diffCalendarDays(settlementDate, `${monthYYYYMM}-01`);
  const rawEnd = diffCalendarDays(settlementDate, firstDayNextMonthISO(monthYYYYMM));
  const dStart = Math.max(0, rawStart);
  let dEnd = rawEnd;
  if (monthIndex === 0 && dEnd - dStart <= 5) {
    dEnd = dStart + 30;
  } else if (dEnd <= dStart) {
    dEnd = dStart + 30;
  }
  return { dStart, dEnd };
}

/**
 * Deriva en vivo las 3 curvas macro mensuales (12 meses + largo plazo >12m) desde precios de mercado:
 * - Inflación implícita: curva CER vs curva Tasa Fija (LECAP/BONCAP)
 * - TAMAR implícita: inversión de bonos TAMAR contra curva Tasa Fija (anclada al spot BCRA en mes 0)
 * - Devaluación implícita: curva Dollar-Linked vs Tasa Fija ("dl") o futuros ROFEX DLR ("rofex")
 *
 * No depende de `globalScenario` para evitar ciclos y permitir recálculo en 0 ms.
 */
export function deriveMarketImpliedMacroCurves(params: {
  catalog: BondCatalogItem[];
  quotes: Record<string, MarketQuote>;
  rem: RemDefaults;
  rofexFutures?: RofexFutureQuote[];
  spotA3500?: number;
  valuationDateISO: string;
  priceMode?: PriceMode;
  devalSource?: MarketDevalSource;
}): MarketImpliedCurvesResult {
  const {
    catalog,
    quotes,
    rem,
    rofexFutures = [],
    spotA3500,
    valuationDateISO,
    priceMode = "mid",
    devalSource = "dl",
  } = params;

  const settlementDate = getSettlementDateTPlus1(valuationDateISO);
  const cerSpot = rem.cerCurrent;
  const fxSpot =
    spotA3500 !== undefined && Number.isFinite(spotA3500) && spotA3500 > 0
      ? spotA3500
      : rem.fxA3500Current;
  const tamarSpot =
    rem.monthly[0]?.tamarTNA ?? rem.longTerm.tamarTNA;

  const fixedSamples: Array<{ ticker: string; x: number; y: number; weight?: number }> = [];
  const cerSamples: Array<{ ticker: string; x: number; y: number; weight?: number }> = [];
  const dlSamples: Array<{ ticker: string; x: number; y: number; weight?: number }> = [];

  for (const bond of catalog) {
    const sample = curveSamplePrice(quotes[bond.ticker], priceMode);
    if (!sample) continue;
    const { price: px, weight } = sample;

    if (bond.type === "FIXED") {
      if (!isZeroCouponFixed(bond)) continue;
      const futureFlows = bond.cashflows
        .map((cf) => {
          const payDate = adjustFollowingBusinessDay(cf.date);
          const days = diffCalendarDays(settlementDate, payDate);
          const nominalAmount =
            cf.amount ?? (cf.amortization ?? 0) + (cf.interest ?? 0);
          return { daysFromSettlement: days, nominalAmount };
        })
        .filter((f) => f.daysFromSettlement > 0 && f.nominalAmount > 0);

      if (futureFlows.length === 0) continue;
      const matDays = futureFlows[futureFlows.length - 1].daysFromSettlement;
      if (matDays < 15) continue;
      const tea = computeImpliedTEA(futureFlows, px);
      if (tea === null || !Number.isFinite(tea) || tea < -5 || tea > 150) continue;
      fixedSamples.push({ ticker: bond.ticker, x: matDays, y: tea, weight });
    } else if (bond.type === "CER" && bond.cerBase && bond.cerBase > 0) {
      const lagDays = bond.cerLagBusinessDays ?? 10;
      const cerRefDate = subArgBusinessDays(settlementDate, lagDays);
      const cerAtSettle = pickCerAtDate(rem, cerRefDate, cerSpot);
      const cerRatio = cerAtSettle / bond.cerBase;
      if (!Number.isFinite(cerRatio) || cerRatio <= 0) continue;

      const realFlows = bond.cashflows
        .map((cf) => {
          const payDate = adjustFollowingBusinessDay(cf.date);
          const days = diffCalendarDays(settlementDate, payDate);
          const realParts = (cf.realAmortization ?? 0) + (cf.realInterest ?? 0);
          const realAmt =
            cf.realAmount !== undefined && cf.realAmount > 0
              ? cf.realAmount
              : realParts > 0
                ? realParts
                : (cf.amount ?? 0);
          return { daysFromSettlement: days, nominalAmount: realAmt };
        })
        .filter((f) => f.daysFromSettlement > 0 && f.nominalAmount > 0);

      if (realFlows.length === 0) continue;
      const matDays = realFlows[realFlows.length - 1].daysFromSettlement;
      if (matDays < 20) continue;
      const realTea = computeImpliedTEA(realFlows, px / cerRatio);
      if (realTea === null || !Number.isFinite(realTea) || realTea < -20 || realTea > 60) {
        continue;
      }
      cerSamples.push({ ticker: bond.ticker, x: matDays, y: realTea, weight });
    } else if (bond.type === "DOLLAR_LINKED" && fxSpot > 0) {
      const { pricePerUsdVN } = normalizeDollarLinkedPrice(px, fxSpot);
      const usdFlows = bond.cashflows
        .map((cf) => {
          const payDate = adjustFollowingBusinessDay(cf.date);
          const days = diffCalendarDays(settlementDate, payDate);
          const usdParts = (cf.usdAmortization ?? 0) + (cf.usdInterest ?? 0);
          const nominalParts = (cf.amortization ?? 0) + (cf.interest ?? 0);
          const amt =
            cf.usdAmount !== undefined && cf.usdAmount > 0
              ? cf.usdAmount
              : usdParts > 0
                ? usdParts
                : cf.amount !== undefined && cf.amount > 0
                  ? cf.amount
                  : nominalParts;
          return { daysFromSettlement: days, nominalAmount: amt };
        })
        .filter((f) => f.daysFromSettlement > 0 && f.nominalAmount > 0);

      if (usdFlows.length === 0) continue;
      const matDays = usdFlows[usdFlows.length - 1].daysFromSettlement;
      if (matDays < 20) continue;
      const dlPricePct = (pricePerUsdVN / fxSpot) * 100;
      const dlTea = computeImpliedTEA(usdFlows, dlPricePct);
      if (dlTea === null || !Number.isFinite(dlTea) || dlTea < -20 || dlTea > 60) {
        continue;
      }
      dlSamples.push({ ticker: bond.ticker, x: matDays, y: dlTea, weight });
    }
  }

  const fixedCurve = fixedSamples.length >= 2 ? fitYieldCurve(fixedSamples) : null;
  const maxFixedDays =
    fixedSamples.length > 0 ? Math.max(...fixedSamples.map((s) => s.x)) : 0;

  const evalFixedTea = (days: number): number | null => {
    if (!fixedCurve || maxFixedDays <= 0) return null;
    const clamped = clampNum(days, 15, maxFixedDays);
    const pred = fixedCurve.predict(clamped);
    if (pred === null || !Number.isFinite(pred)) return null;
    return clampNum(pred, 0, 150);
  };

  // --- TAMAR implícita desde bonos TAMAR invertidos contra curva Fija ---
  const tamarRawSamples: Array<{ ticker: string; x: number; y: number; weight?: number }> = [];
  if (fixedCurve && maxFixedDays > 0) {
    for (const bond of catalog) {
      if (bond.type !== "TAMAR" || !bond.issueDate) continue;
      const sample = curveSamplePrice(quotes[bond.ticker], priceMode);
      if (!sample) continue;
      const px = sample.price;
      const matPayDate = adjustFollowingBusinessDay(bond.maturityDate);
      const daysToMat = diffCalendarDays(settlementDate, matPayDate);
      if (daysToMat < 20) continue;

      const fixedTea = evalFixedTea(daysToMat);
      if (fixedTea === null) continue;

      const vImplied = px * Math.pow(1 + fixedTea / 100, daysToMat / 365);
      const days30_360 = diffDays30_360(bond.issueDate, bond.maturityDate);
      if (days30_360 <= 0 || vImplied <= 0) continue;

      const tem = Math.pow(vImplied / 100, 30 / days30_360) - 1;
      const k = 365 / 32;
      const annual = k * (Math.pow(1 + Math.max(-0.5, tem), 12 / k) - 1);
      const avgAllPct = annual * 100 - (bond.spreadTNA ?? 0) * 100;

      const lag = bond.tamarLagBusinessDays ?? 10;
      const totalObsDays = countArgBusinessDays(
        subArgBusinessDays(bond.issueDate, lag),
        subArgBusinessDays(bond.maturityDate, lag)
      );
      // Promedio ya observado (catálogo + serie BCRA en vivo) hasta hoy − rezago
      const hist = resolveTamarHistoricalAverage(
        bond,
        rem.tamarHistory,
        subArgBusinessDays(settlementDate, lag)
      );
      const histAvg = hist?.avgTna;
      const histDays = hist?.obsDays ?? 0;

      let futureAvgPct = avgAllPct;
      if (
        typeof histAvg === "number" &&
        Number.isFinite(histAvg) &&
        histDays > 0 &&
        totalObsDays > histDays
      ) {
        futureAvgPct =
          (avgAllPct * totalObsDays - histAvg * histDays) /
          (totalObsDays - histDays);
      }

      if (!Number.isFinite(futureAvgPct) || futureAvgPct < 5 || futureAvgPct > 120) {
        continue;
      }

      const weight = sample.weight;
      tamarRawSamples.push({ ticker: bond.ticker, x: daysToMat, y: futureAvgPct, weight });
    }
  }

  const tamarCount = tamarRawSamples.length;
  const maxTamarDays =
    tamarRawSamples.length > 0 ? Math.max(...tamarRawSamples.map((s) => s.x)) : 0;
  const tamarAvgCurve =
    tamarRawSamples.length >= 2
      ? fitYieldCurve([
          {
            ticker: "__SPOT__",
            x: 1,
            y: clampNum(tamarSpot, 5, 120),
            // Ancla al spot BCRA con el peso del bono más líquido de la muestra
            weight: Math.max(1e6, ...tamarRawSamples.map((t) => t.weight ?? 0)),
          },
          ...tamarRawSamples,
        ])
      : null;

  const evalTamarAvg = (days: number): number | null => {
    if (!tamarAvgCurve || maxTamarDays <= 0) return null;
    if (days <= 0) return clampNum(tamarSpot, 5, 120);
    const pred = tamarAvgCurve.predict(clampNum(days, 1, maxTamarDays));
    if (pred === null || !Number.isFinite(pred)) return null;
    return clampNum(pred, 5, 120);
  };

  let tamarSourceUsed: "tamar_bonds" | "fixed_proxy" | "rem" = "rem";
  const impliedTamarMonthly: number[] = [];
  let impliedLongTermTamar = rem.longTerm.tamarTNA;

  if (tamarAvgCurve) {
    tamarSourceUsed = "tamar_bonds";
    rem.monthly.forEach((pt, idx) => {
      if (idx === 0) {
        impliedTamarMonthly.push(roundTo(clampNum(tamarSpot, 5, 120), 1));
        return;
      }
      const { dStart, dEnd } = getMonthWindowDays(settlementDate, pt.month, idx);
      const aStart = evalTamarAvg(dStart) ?? tamarSpot;
      const aEnd = evalTamarAvg(dEnd) ?? aStart;
      const fwd =
        dEnd > dStart ? (aEnd * dEnd - aStart * dStart) / (dEnd - dStart) : aEnd;
      impliedTamarMonthly.push(roundTo(clampNum(fwd, 5, 120), 1));
    });
    const a365 = evalTamarAvg(365) ?? tamarSpot;
    const a730 = evalTamarAvg(Math.min(730, Math.max(366, maxTamarDays))) ?? a365;
    const dLongSpan = Math.min(730, Math.max(366, maxTamarDays)) - 365;
    const ltFwd =
      dLongSpan > 0 ? (a730 * (365 + dLongSpan) - a365 * 365) / dLongSpan : a730;
    impliedLongTermTamar = roundTo(clampNum(ltFwd, 5, 120), 1);
  } else if (fixedCurve && maxFixedDays > 0) {
    tamarSourceUsed = "fixed_proxy";
    rem.monthly.forEach((pt, idx) => {
      if (idx === 0) {
        impliedTamarMonthly.push(roundTo(clampNum(tamarSpot, 5, 120), 1));
        return;
      }
      const { dStart, dEnd } = getMonthWindowDays(settlementDate, pt.month, idx);
      const tStart = evalFixedTea(Math.max(15, dStart)) ?? teaPctToApproxTnaPct(tamarSpot);
      const tEnd = evalFixedTea(dEnd) ?? tStart;
      const nomFwdFactor =
        Math.pow(1 + tEnd / 100, dEnd / 365) /
        Math.pow(1 + tStart / 100, Math.max(0, dStart) / 365);
      const fwdTea =
        dEnd > dStart ? (Math.pow(nomFwdFactor, 365 / (dEnd - dStart)) - 1) * 100 : tEnd;
      const proxyTna = Math.max(5, teaPctToApproxTnaPct(fwdTea) - 2.0);
      impliedTamarMonthly.push(roundTo(clampNum(proxyTna, 5, 120), 1));
    });
    const longFixedTea = evalFixedTea(maxFixedDays);
    if (longFixedTea !== null) {
      impliedLongTermTamar = roundTo(
        clampNum(teaPctToApproxTnaPct(longFixedTea) - 2.0, 5, 120),
        1
      );
    }
  } else {
    rem.monthly.forEach((pt) => impliedTamarMonthly.push(pt.tamarTNA));
  }

  // Curva nominal efectiva para breakevens (usa curva fija hasta maxFixedDays y empalma
  // conservando el spread forward observado LECAP–TAMAR en maxFixedDays para evitar saltos
  // artificiales al cruzar el último vencimiento de LECAP/BONCAP).
  let spliceSpreadTea = 0;
  if (fixedCurve && maxFixedDays > 0 && tamarAvgCurve) {
    let lecapFwdAtSplice: number | null = null;
    let tamarFwdTeaAtSplice: number | null = null;
    if (maxFixedDays > 45) {
      const dPrev = maxFixedDays - 30;
      const teaEnd = evalFixedTea(maxFixedDays);
      const teaPrev = evalFixedTea(dPrev);
      if (teaEnd !== null && teaPrev !== null) {
        const ratio =
          Math.pow(1 + teaEnd / 100, maxFixedDays / 365) /
          Math.pow(1 + teaPrev / 100, dPrev / 365);
        lecapFwdAtSplice = Math.pow(ratio, 365 / (maxFixedDays - dPrev)) - 1;
      }
      const aPrev = evalTamarAvg(dPrev) ?? tamarSpot;
      const aEnd = evalTamarAvg(maxFixedDays) ?? aPrev;
      const tamarFwdTnaAtSplice = clampNum(
        (aEnd * maxFixedDays - aPrev * dPrev) / (maxFixedDays - dPrev),
        5,
        120
      );
      tamarFwdTeaAtSplice = tnaToTea(tamarFwdTnaAtSplice) / 100;
    } else {
      const teaEnd = evalFixedTea(maxFixedDays);
      lecapFwdAtSplice = teaEnd !== null ? teaEnd / 100 : null;
      tamarFwdTeaAtSplice = tnaToTea(evalTamarAvg(maxFixedDays) ?? tamarSpot) / 100;
    }
    if (
      lecapFwdAtSplice !== null &&
      tamarFwdTeaAtSplice !== null &&
      Number.isFinite(lecapFwdAtSplice) &&
      Number.isFinite(tamarFwdTeaAtSplice)
    ) {
      spliceSpreadTea = clampNum(lecapFwdAtSplice - tamarFwdTeaAtSplice, -0.05, 0.25);
    }
  }

  const evalNominalTea = (days: number): number | null => {
    if (!fixedCurve || maxFixedDays <= 0) return null;
    if (days <= maxFixedDays) {
      return evalFixedTea(days);
    }
    const anchorTea = evalFixedTea(maxFixedDays);
    if (anchorTea === null) return null;
    if (!tamarAvgCurve) return anchorTea;
    const extraDays = days - maxFixedDays;
    const aStart = evalTamarAvg(maxFixedDays) ?? tamarSpot;
    const aEnd = evalTamarAvg(days) ?? aStart;
    const fwdTamarPct =
      extraDays > 0
        ? clampNum((aEnd * days - aStart * maxFixedDays) / extraDays, 5, 120)
        : aEnd;
    const fwdTea = Math.max(-0.5, tnaToTea(fwdTamarPct) / 100 + spliceSpreadTea);
    const dfAnchor = Math.pow(1 + anchorTea / 100, maxFixedDays / 365);
    const totalFactor = dfAnchor * Math.pow(1 + fwdTea, extraDays / 365);
    return clampNum((Math.pow(totalFactor, 365 / days) - 1) * 100, 0, 150);
  };

  // --- Inflación mensual implícita (CER vs Tasa Fija) ---
  const cerCurve = cerSamples.length >= 2 ? fitYieldCurve(cerSamples) : null;
  const maxCerDays =
    cerSamples.length > 0 ? Math.max(...cerSamples.map((s) => s.x)) : 0;
  const evalCerRealTea = (days: number): number | null => {
    if (!cerCurve || maxCerDays <= 0) return null;
    const pred = cerCurve.predict(clampNum(days, 20, maxCerDays));
    if (pred === null || !Number.isFinite(pred)) return null;
    return clampNum(pred, -20, 60);
  };

  let inflationSourceUsed: "cer_vs_fixed" | "rem" = "rem";
  const impliedInflationMonthly: number[] = [];
  let impliedLongTermInflation = rem.longTerm.inflationMonthlyPct;

  if (fixedCurve && cerCurve) {
    inflationSourceUsed = "cer_vs_fixed";
    const cpiFactor = (days: number): number => {
      if (days <= 0) return 1;
      const nom = evalNominalTea(days);
      const real = evalCerRealTea(days);
      if (nom === null || real === null) return 1;
      const ratio = (1 + nom / 100) / (1 + real / 100);
      return Math.pow(Math.max(0.1, ratio), days / 365);
    };

    // El CER que cobra un bono es el de la fecha de pago menos 10 hábiles: el ratio
    // nominal/real a d días mide el CER entre (liquidación − rezago) y (liquidación − rezago + d).
    // Para que el mes m del escenario (fechas índice) quede bien alineado, cada borde se
    // corre en el rezago calendario.
    const cerLagCalendarDays = diffCalendarDays(
      subArgBusinessDays(settlementDate, 10),
      settlementDate
    );
    rem.monthly.forEach((pt, idx) => {
      const { dStart, dEnd } = getMonthWindowDays(settlementDate, pt.month, idx);
      const fStart = cpiFactor(Math.max(0, dStart + cerLagCalendarDays));
      const fEnd = cpiFactor(dEnd + cerLagCalendarDays);
      const ratio = fStart > 0 ? fEnd / fStart : 1;
      const monthlyPct =
        dEnd > dStart ? (Math.pow(Math.max(0.1, ratio), 30 / (dEnd - dStart)) - 1) * 100 : 0;
      impliedInflationMonthly.push(roundTo(clampNum(monthlyPct, -1, 15), 2));
    });

    const f365 = cpiFactor(365 + cerLagCalendarDays);
    const f730 = cpiFactor(730 + cerLagCalendarDays);
    const ltRatio = f365 > 0 ? f730 / f365 : 1;
    const ltMonthly = (Math.pow(Math.max(0.1, ltRatio), 30 / 365) - 1) * 100;
    impliedLongTermInflation = roundTo(clampNum(ltMonthly, -1, 15), 2);
  } else {
    rem.monthly.forEach((pt) => impliedInflationMonthly.push(pt.inflationMonthlyPct));
  }

  // --- Devaluación mensual implícita (Bonos DL vs Fija o Futuros ROFEX) ---
  const dlCurve = dlSamples.length >= 2 ? fitYieldCurve(dlSamples) : null;
  const maxDlDays =
    dlSamples.length > 0 ? Math.max(...dlSamples.map((s) => s.x)) : 0;
  const evalDlTea = (days: number): number | null => {
    if (!dlCurve || maxDlDays <= 0) return null;
    const pred = dlCurve.predict(clampNum(days, 20, maxDlDays));
    if (pred === null || !Number.isFinite(pred)) return null;
    return clampNum(pred, -20, 60);
  };

  const validRofexNodes = rofexFutures
    .map((f) => {
      const days = diffCalendarDays(settlementDate, f.maturityDate);
      const mid =
        f.bid !== null && f.ask !== null && f.bid > 0 && f.ask > 0
          ? (f.bid + f.ask) / 2
          : null;
      const price =
        mid !== null && mid > 0
          ? mid
          : f.settlement > 0
            ? f.settlement
            : f.last > 0
              ? f.last
              : 0;
      return { days, price };
    })
    .filter((n) => n.days > 0 && n.price > 0)
    .sort((a, b) => a.days - b.days);

  const canUseDl = Boolean(fixedCurve && dlCurve);
  const canUseRofex = validRofexNodes.length >= 1 && fxSpot > 0;

  let devalSourceUsed: "dl" | "rofex" | "rem" = "rem";
  if (devalSource === "rofex") {
    if (canUseRofex) devalSourceUsed = "rofex";
    else if (canUseDl) devalSourceUsed = "dl";
  } else {
    if (canUseDl) devalSourceUsed = "dl";
    else if (canUseRofex) devalSourceUsed = "rofex";
  }

  const impliedDevalMonthly: number[] = [];
  let impliedLongTermDeval = rem.longTerm.devalMonthlyPct;

  if (devalSourceUsed === "dl" && fixedCurve && dlCurve) {
    const fxFactor = (days: number): number => {
      if (days <= 0) return 1;
      const nom = evalNominalTea(days);
      const dl = evalDlTea(days);
      if (nom === null || dl === null) return 1;
      const ratio = (1 + nom / 100) / (1 + dl / 100);
      return Math.pow(Math.max(0.1, ratio), days / 365);
    };

    rem.monthly.forEach((pt, idx) => {
      const { dStart, dEnd } = getMonthWindowDays(settlementDate, pt.month, idx);
      const fStart = fxFactor(dStart);
      const fEnd = fxFactor(dEnd);
      const ratio = fStart > 0 ? fEnd / fStart : 1;
      const monthlyPct =
        dEnd > dStart ? (Math.pow(Math.max(0.1, ratio), 30 / (dEnd - dStart)) - 1) * 100 : 0;
      impliedDevalMonthly.push(roundTo(clampNum(monthlyPct, -2, 20), 2));
    });

    const f365 = fxFactor(365);
    const f730 = fxFactor(730);
    const ltRatio = f365 > 0 ? f730 / f365 : 1;
    const ltMonthly = (Math.pow(Math.max(0.1, ltRatio), 30 / 365) - 1) * 100;
    impliedLongTermDeval = roundTo(clampNum(ltMonthly, -2, 20), 2);
  } else if (devalSourceUsed === "rofex" && canUseRofex) {
    const nodes = [{ days: 0, price: fxSpot }, ...validRofexNodes];
    const segRates: number[] = [];
    for (let i = 1; i < nodes.length; i++) {
      const prev = nodes[i - 1];
      const curr = nodes[i];
      const dd = curr.days - prev.days;
      if (dd > 0 && prev.price > 0 && curr.price > 0) {
        segRates.push(Math.pow(curr.price / prev.price, 30 / dd) - 1);
      }
    }
    const tailSlice = segRates.slice(-3);
    const tailMonthlyRate =
      tailSlice.length > 0
        ? tailSlice.reduce((sum, r) => sum + r, 0) / tailSlice.length
        : 0.015;

    const evalLogFx = (days: number): number => {
      if (days <= 0) return Math.log(fxSpot);
      const last = nodes[nodes.length - 1];
      if (days >= last.days) {
        return Math.log(last.price) + ((days - last.days) / 30) * Math.log(1 + Math.max(-0.5, tailMonthlyRate));
      }
      for (let i = 1; i < nodes.length; i++) {
        const p0 = nodes[i - 1];
        const p1 = nodes[i];
        if (days <= p1.days) {
          const t = p1.days > p0.days ? (days - p0.days) / (p1.days - p0.days) : 0;
          return Math.log(p0.price) * (1 - t) + Math.log(p1.price) * t;
        }
      }
      return Math.log(last.price);
    };

    rem.monthly.forEach((pt, idx) => {
      const rawStart = diffCalendarDays(settlementDate, `${pt.month}-01`);
      const rawEnd = diffCalendarDays(settlementDate, firstDayNextMonthISO(pt.month));
      let dStart = Math.max(0, rawStart);
      let dEnd = rawEnd;
      if (idx === 0 && dEnd - dStart <= 5) {
        dStart = 0;
        dEnd = Math.max(30, validRofexNodes[0].days);
      } else if (dEnd <= dStart) {
        dEnd = dStart + 30;
      }
      const logRatio = evalLogFx(dEnd) - evalLogFx(dStart);
      const monthlyPct = (Math.exp((logRatio * 30) / (dEnd - dStart)) - 1) * 100;
      impliedDevalMonthly.push(roundTo(clampNum(monthlyPct, -2, 20), 2));
    });

    impliedLongTermDeval = roundTo(clampNum(tailMonthlyRate * 100, -2, 20), 2);
  } else {
    rem.monthly.forEach((pt) => impliedDevalMonthly.push(pt.devalMonthlyPct));
  }

  const monthly: MonthlyMacroPoint[] = rem.monthly.map((pt, idx) => ({
    month: pt.month,
    inflationMonthlyPct: impliedInflationMonthly[idx] ?? pt.inflationMonthlyPct,
    tamarTNA: impliedTamarMonthly[idx] ?? pt.tamarTNA,
    devalMonthlyPct: impliedDevalMonthly[idx] ?? pt.devalMonthlyPct,
  }));

  const longTerm: LongTermAssumptions = {
    inflationMonthlyPct: impliedLongTermInflation,
    tamarTNA: impliedLongTermTamar,
    devalMonthlyPct: impliedLongTermDeval,
  };

  const hasLiveMarketData =
    inflationSourceUsed !== "rem" ||
    tamarSourceUsed !== "rem" ||
    devalSourceUsed !== "rem";

  return {
    monthly,
    longTerm,
    meta: {
      fixedCount: fixedSamples.length,
      cerCount: cerSamples.length,
      dlCount: dlSamples.length,
      tamarCount,
      rofexCount: validRofexNodes.length,
      devalSourceRequested: devalSource,
      devalSourceUsed,
      inflationSourceUsed,
      tamarSourceUsed,
      hasLiveMarketData,
    },
  };
}

