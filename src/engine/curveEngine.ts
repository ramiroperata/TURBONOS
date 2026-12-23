import { DAYS_PER_MONTH } from "@/lib/dayCount";
import { addDays, addMonths, format, parseISO } from "date-fns";
import { adjustFollowingBusinessDay } from "@/lib/calendarAR";
import { fitYieldCurve } from "@/engine/analyticsEngine";
import {
  calibrateArsMarket,
  nominalArsDiscountFactor,
  type LongEndSpread,
} from "@/engine/arsCurveCalibration";
import { curveSamplePrice } from "@/engine/curveNodes";
import { fitArgLawCurve, NEXT_GOVERNMENT_DATE } from "@/engine/argLawCurve";
import { computeGlobalForwards, type GlobalForwards } from "@/engine/globalForwards";
import { fitNelsonSiegelZeroCurve, type ZeroCurveBond } from "@/engine/zeroCurve";
import {
  DEFAULT_LONG_END_SPREAD_BPS,
  DEFAULT_TARGET_REAL_RATE_PCT,
  type ArsIndexation,
  type DiscountCurveResolver,
  computeImpliedTEA,
  diffCalendarDays,
  getMacroForMonth,
  getSettlementDateTPlus1,
  iterateMonthlySegments,
  tnaToTea,
} from "@/engine/dcfEngine";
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
  RemDefaults,
  RofexFutureQuote,
  ScenarioAssumptions,
  StrategyFxBasis,
  UsdPriceBasis,
} from "@/types/turbonos";

export {
  CURVE_OUTLIER_THRESHOLD_PCT,
  curveSamplePrice,
  isZeroCouponFixed,
  MIN_ARS_CURVE_NODES,
  selectCurveNodes,
  type CurveNodeCandidate,
} from "@/engine/curveNodes";

export function addDaysISO(isoDate: string, days: number): string {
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
}): DiscountCurveResolver & {
  summary: DiscountTermStructureSummary;
  /** Forwards de los Globales. Reajusta la curva varias veces: se calcula solo al pedirla. */
  getGlobalForwards?: () => GlobalForwards;
} {
  const {
    catalog,
    quotes,
    rem,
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
  const scenarioLongEndSpreadBps =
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
        longEndSpreadBps: scenarioLongEndSpreadBps,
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
        longEndSpreadBps: scenarioLongEndSpreadBps,
        arsPoints,
        usdNyPoints,
        usdArgPoints,
        summaryLabel: `Fisher Real ${targetRealRatePct.toFixed(1)}% → Nominal 12m ${implied12m.toFixed(1)}% TEA`,
      },
    };
  }

  // Modo `market_curve` (Relative Value): LECAP/BONCAP + empalme forward TAMAR; USD Ley NY + Spread Ley ARG
  const usdNySamples: Array<{ ticker: string; x: number; y: number; weight?: number }> = [];
  const usdTirByTicker = new Map<string, number>();
  type UsdCurveBond = ZeroCurveBond & { law: "NY" | "ARG"; isBopreal: boolean };
  const usdBonds: UsdCurveBond[] = [];

  for (const bond of catalog) {
    if (bond.type === "HARD_DOLLAR" || bond.type === "BOPREAL") {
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

  const arsMarket = calibrateArsMarket({ catalog, quotes, rem, valuationDateISO, priceMode, quoteQuality });
  const { liquid } = arsMarket;
  const hasFixedCurve = liquid.teaAt !== null;
  const effectiveMaxLecap = liquid.cutDays;
  // El escenario guarda la prima como ajuste sobre la de mercado: en su valor por defecto
  // rige la inferida, y subirla 100 pb son 100 pb más que el mercado de hoy.
  const longEndAdjustmentBps = scenarioLongEndSpreadBps - DEFAULT_LONG_END_SPREAD_BPS;
  const marketLongEnd = arsMarket.marketLongEndSpread;
  const longEndSpread: LongEndSpread = {
    nearBps: (marketLongEnd?.nearBps ?? DEFAULT_LONG_END_SPREAD_BPS) + longEndAdjustmentBps,
    farBps: (marketLongEnd?.farBps ?? DEFAULT_LONG_END_SPREAD_BPS) + longEndAdjustmentBps,
    farFrom: marketLongEnd?.farFrom ?? null,
  };
  const longEndSpreadBps = longEndSpread.nearBps;

  const getArsDiscountFactor = (
    days: number,
    paymentDateISO: string,
    indexation?: ArsIndexation
  ) => {
    if (days <= 0) return { discountFactor: 1, spotTeaPct: flatArsTea };
    const nominal = nominalArsDiscountFactor(
      liquid,
      scenario,
      longEndSpread,
      flatArsTea,
      days,
      paymentDateISO
    );
    // Un flujo CER o dólar linked se descuenta con su propia curva, expresada como corrección
    // de la nominal: mover un supuesto del escenario sigue moviendo su valor.
    const discountFactor = indexation
      ? nominal * arsMarket.indexationBasis(indexation, days, paymentDateISO)
      : nominal;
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
  // Ley ARG con curva propia y escalón en el cambio de gobierno (ver argLawCurve).
  const nyDiscount = (t: number) => Math.pow(1 + nyTeaAt(Math.max(0.25, t)) / 100, -t);
  const argLaw = hasUsdNyCurve
    ? fitArgLawCurve(
        usdBonds
          .filter((b) => b.law === "ARG" && !b.isBopreal)
          .map((b) => ({ ticker: b.ticker, price: b.price, flows: b.flows, weight: b.curveWeight })),
        nyDiscount,
        diffCalendarDays(settlementDate, NEXT_GOVERNMENT_DATE) / 365
      )
    : null;

  const groupSpread = (pred: (b: UsdCurveBond) => boolean, minBps = -Infinity): number | null =>
    hasUsdNyCurve
      ? median(
          usdBonds
            .filter((b) => pred(b) && (b.curveWeight === undefined || b.curveWeight > 0))
            .map(zSpreadBps)
            .filter((z): z is number => z !== null && z >= minBps)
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
  // BOPREAL es riesgo BCRA, no soberano Ley ARG. El precio de la Serie 1 incluye el rescate
  // anticipado en pesos para impuestos, que puede llevar la TIR a negativa: un z-spread por
  // debajo de −100 pb refleja esa opción, no crédito, y queda fuera del nivel del grupo.
  const rawBoprealSpread = groupSpread((b) => b.isBopreal, -100);
  const boprealSpreadBps =
    rawBoprealSpread !== null && rawBoprealSpread <= 600 ? rawBoprealSpread : 0;

  const getUsdDiscountFactor = (
    days: number,
    law?: string,
    isBopreal?: boolean
  ) => {
    if (days <= 0) return { discountFactor: 1, spotTeaPct: flatUsdTea };
    const years = days / 365;
    const nyTea = nyTeaAt(Math.max(0.25, years));
    // Spread continuo acumulado sobre la curva NY.
    const cumulative =
      isBopreal === true
        ? (boprealSpreadBps / 10_000) * years
        : law === "ARG"
          ? (argLaw?.cumulativeAt(years) ?? (argLawSpreadBps / 10_000) * years)
          : 0;
    const spotTeaPct =
      cumulative !== 0
        ? clampNum((Math.exp(Math.log(1 + nyTea / 100) + cumulative / years) - 1) * 100, -10, 60)
        : nyTea;
    const discountFactor = 1 / Math.pow(1 + spotTeaPct / 100, years);
    return { discountFactor, spotTeaPct };
  };

  /**
   * Descuento entre el horizonte y un pago si las curvas no se mueven: la de NY se conserva
   * por plazo, y la prima de la Ley ARG por fecha, porque depende de un cambio de gobierno.
   */
  const getUsdHorizonDiscountFactor = (days: number, horizonDays: number, law?: string, isBopreal?: boolean) => {
    if (days <= horizonDays) return 1;
    if (law !== "ARG" || isBopreal === true || !argLaw) {
      return getUsdDiscountFactor(days - horizonDays, law, isBopreal).discountFactor;
    }
    const premium = argLaw.cumulativeAt(days / 365) - argLaw.cumulativeAt(horizonDays / 365);
    return nyDiscount((days - horizonDays) / 365) * Math.exp(-premium);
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

  const longEndLabel = `${longEndSpreadBps >= 0 ? "+" : ""}${longEndSpreadBps} pb`;
  const spreadSign = argLawSpreadBps >= 0 ? "+" : "";
  const summaryLabel = hasFixedCurve
    ? `LECAPs hasta ${effectiveMaxLecap}d + empalme TAMAR (${longEndLabel}) · Ley ARG ${spreadSign}${Math.round(argLawSpreadBps)} pb`
    : `Empalme TAMAR (${longEndLabel}) · Ley ARG ${spreadSign}${Math.round(argLawSpreadBps)} pb`;

  return {
    mode: "market_curve",
    getArsDiscountFactor,
    getUsdDiscountFactor,
    ...(hasUsdNyCurve ? { getUsdHorizonDiscountFactor } : {}),
    ...(nyZero
      ? {
          getGlobalForwards: () =>
            computeGlobalForwards(nyBonds, nyZero, new Map(catalog.map((b) => [b.ticker, b.maturityDate]))),
        }
      : {}),
    extrapolatedTickers: arsMarket.extrapolatedTickers,
    summary: {
      mode: "market_curve",
      argLawSpreadBps,
      argLawStep:
        argLaw?.stepYears != null && argLaw.beforeStep !== null
          ? {
              date: NEXT_GOVERNMENT_DATE,
              beforeBps: argLaw.beforeStep * 10_000,
              // Ritmo del primer año después del cambio.
              afterBps: (argLaw.cumulativeAt(argLaw.stepYears + 1) - argLaw.cumulativeAt(argLaw.stepYears)) * 10_000,
            }
          : null,
      boprealSpreadBps,
      usdNyCurveMethod: nyZero ? "nelson_siegel" : nyRegression ? "regression" : "flat",
      maxLecapDays: effectiveMaxLecap,
      extrapolationStartDays: effectiveMaxLecap > 0 ? effectiveMaxLecap : null,
      extrapolationStartDate: effectiveMaxLecap > 0 ? liquid.cutDate : null,
      lastLiquidMarketTicker: liquid.lastTicker,
      longEndSpreadBps,
      marketLongEndSpreadBps: marketLongEnd?.nearBps ?? null,
      longEndFarSpreadBps: longEndSpread.farFrom ? longEndSpread.farBps : null,
      longEndFarFrom: longEndSpread.farFrom,
      longEndAnchorTickers: arsMarket.longEndAnchorTickers,
      arsPoints,
      usdNyPoints,
      usdArgPoints,
      summaryLabel,
      arsCalibration: liquid.report,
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
 * Deriva en vivo las 3 curvas macro mensuales (12 meses + largo plazo >12m) desde precios de mercado:
 * - Inflación, TAMAR y devaluación de bonos: calibración única del mercado en pesos
 *   (ver calibrateArsMarket), la misma que después descuenta los flujos.
 * - Devaluación alternativa: futuros ROFEX DLR ("rofex").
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
  /** Misma calidad que recibe buildDiscountTermStructure: las dos comparten calibración. */
  quoteQuality?: Record<string, QuoteQuality>;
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
    quoteQuality,
  } = params;

  const settlementDate = getSettlementDateTPlus1(valuationDateISO);
  const fxSpot =
    spotA3500 !== undefined && Number.isFinite(spotA3500) && spotA3500 > 0
      ? spotA3500
      : rem.fxA3500Current;
  const market = calibrateArsMarket({ catalog, quotes, rem, valuationDateISO, priceMode, quoteQuality });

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

  const canUseDl = market.sources.deval === "dl";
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

  if (devalSourceUsed === "dl") {
    market.monthly.forEach((pt) => impliedDevalMonthly.push(pt.devalMonthlyPct));
    impliedLongTermDeval = market.longTerm.devalMonthlyPct;
  } else if (devalSourceUsed === "rofex" && canUseRofex) {
    const nodes = [{ days: 0, price: fxSpot }, ...validRofexNodes];
    const segRates: number[] = [];
    for (let i = 1; i < nodes.length; i++) {
      const prev = nodes[i - 1];
      const curr = nodes[i];
      const dd = curr.days - prev.days;
      if (dd > 0 && prev.price > 0 && curr.price > 0) {
        segRates.push(Math.pow(curr.price / prev.price, DAYS_PER_MONTH / dd) - 1);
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
        return Math.log(last.price) + ((days - last.days) / DAYS_PER_MONTH) * Math.log(1 + Math.max(-0.5, tailMonthlyRate));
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
      const monthlyPct = (Math.exp((logRatio * DAYS_PER_MONTH) / (dEnd - dStart)) - 1) * 100;
      impliedDevalMonthly.push(roundTo(clampNum(monthlyPct, -2, 20), 2));
    });

    impliedLongTermDeval = roundTo(clampNum(tailMonthlyRate * 100, -2, 20), 2);
  } else {
    rem.monthly.forEach((pt) => impliedDevalMonthly.push(pt.devalMonthlyPct));
  }

  const monthly: MonthlyMacroPoint[] = rem.monthly.map((pt, idx) => ({
    month: pt.month,
    inflationMonthlyPct: market.monthly[idx].inflationMonthlyPct,
    tamarTNA: market.monthly[idx].tamarTNA,
    devalMonthlyPct: impliedDevalMonthly[idx] ?? pt.devalMonthlyPct,
  }));

  const longTerm: LongTermAssumptions = {
    inflationMonthlyPct: market.longTerm.inflationMonthlyPct,
    tamarTNA: market.longTerm.tamarTNA,
    devalMonthlyPct: impliedLongTermDeval,
  };

  const hasLiveMarketData =
    market.sources.inflation !== "rem" ||
    market.sources.tamar !== "rem" ||
    devalSourceUsed !== "rem";

  return {
    monthly,
    longTerm,
    meta: {
      fixedCount: market.counts.fixed,
      cerCount: market.counts.cer,
      dlCount: market.counts.dl,
      tamarCount: market.counts.tamar,
      rofexCount: validRofexNodes.length,
      devalSourceRequested: devalSource,
      devalSourceUsed,
      inflationSourceUsed: market.sources.inflation,
      tamarSourceUsed: market.sources.tamar,
      hasLiveMarketData,
    },
  };
}

