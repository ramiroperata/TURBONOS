import { addDays, format, parseISO } from "date-fns";
import { adjustFollowingBusinessDay } from "@/lib/calendarAR";
import { fitYieldCurve } from "@/engine/analyticsEngine";
import {
  DEFAULT_LONG_TERM_TAMAR_SPREAD_BPS,
  DEFAULT_TARGET_REAL_RATE_PCT,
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
  DiscountCurveNode,
  DiscountTermStructureSummary,
  LiveFxSnapshot,
  MarketQuote,
  PriceMode,
  RemDefaults,
  ScenarioAssumptions,
  StrategyFxBasis,
  UsdPriceBasis,
} from "@/types/turbonos";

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

function pickMarketPrice(
  quote: MarketQuote | undefined,
  priceMode: PriceMode
): number | null {
  if (!quote) return null;
  if (priceMode === "bid" && quote.bid !== null && quote.bid > 0) return quote.bid;
  if (priceMode === "ask" && quote.ask !== null && quote.ask > 0) return quote.ask;
  if (quote.mid !== null && quote.mid > 0) return quote.mid;
  if (quote.last !== null && quote.last > 0) return quote.last;
  if (quote.ask !== null && quote.ask > 0) return quote.ask;
  if (quote.bid !== null && quote.bid > 0) return quote.bid;
  return null;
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
}): DiscountCurveResolver & { summary: DiscountTermStructureSummary } {
  const {
    catalog,
    quotes,
    scenario,
    valuationDateISO,
    usdPriceBasis = "mep",
    priceMode = "mid",
    overrideMode,
  } = params;

  const mode = overrideMode ?? scenario.discountCurveMode ?? "flat";
  const settlementDate = getSettlementDateTPlus1(valuationDateISO);
  const flatArsTea = tnaToTea(scenario.discountRateTNA);
  const flatUsdTea = scenario.discountRateUSD;
  const targetRealRatePct =
    scenario.targetRealRatePct ?? DEFAULT_TARGET_REAL_RATE_PCT;
  const longTermTamarSpreadBps =
    scenario.longTermTamarSpreadBps ?? DEFAULT_LONG_TERM_TAMAR_SPREAD_BPS;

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
        arsPoints,
        usdNyPoints,
        usdArgPoints,
        summaryLabel: `Fisher Real ${targetRealRatePct.toFixed(1)}% → Nominal 12m ${implied12m.toFixed(1)}% TEA`,
      },
    };
  }

  // Modo `market_curve` (Relative Value): LECAP/BONCAP + empalme forward TAMAR; USD Ley NY + Spread Ley ARG
  const fixedSamples: Array<{ ticker: string; x: number; y: number; weight?: number }> = [];
  let maxLecapDays = 0;

  const usdNySamples: Array<{ ticker: string; x: number; y: number; weight?: number }> = [];
  const usdTirByTicker = new Map<string, number>();

  for (const bond of catalog) {
    if (bond.type === "FIXED") {
      const q = quotes[bond.ticker];
      const px = pickMarketPrice(q, priceMode);
      if (px === null || px <= 0) continue;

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

      fixedSamples.push({
        ticker: bond.ticker,
        x: matDays,
        y: tea,
        weight: Math.max(1, Math.log10((q?.volume ?? 100) + 10)),
      });
      if (matDays > maxLecapDays) {
        maxLecapDays = matDays;
      }
    } else if (bond.type === "HARD_DOLLAR") {
      const tk =
        usdPriceBasis === "ccl"
          ? (bond.tickerCCL ?? bond.tickerMEP ?? bond.ticker)
          : (bond.tickerMEP ?? bond.ticker);
      const q = quotes[tk];
      const px = pickMarketPrice(q, priceMode);
      if (px === null || px <= 0) continue;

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

      if (bond.law === "NY") {
        // Duration aproximada weighted average life / maturity proxy para ordenar la curva USD
        const pvWeightedDays = futureFlows.reduce((acc, f) => {
          const pv = f.nominalAmount / Math.pow(1 + Math.max(-0.5, tea / 100), f.daysFromSettlement / 365);
          return { num: acc.num + pv * (f.daysFromSettlement / 365), den: acc.den + pv };
        }, { num: 0, den: 0 });
        const macYears = pvWeightedDays.den > 0 ? pvWeightedDays.num / pvWeightedDays.den : 1;
        const modYears = macYears / (1 + Math.max(-0.5, tea / 100));
        if (modYears > 0.05) {
          usdNySamples.push({
            ticker: bond.ticker,
            x: modYears,
            y: tea,
            weight: Math.max(1, Math.log10((q?.volume ?? 100) + 10)),
          });
        }
      }
    }
  }

  const hasFixedCurve = fixedSamples.length >= 2;
  const fixedCurve = hasFixedCurve ? fitYieldCurve(fixedSamples) : null;
  const effectiveMaxLecap = hasFixedCurve ? maxLecapDays : 0;
  const spliceDateISO =
    effectiveMaxLecap > 0 ? addDaysISO(settlementDate, effectiveMaxLecap) : settlementDate;

  const getArsDiscountFactor = (days: number, paymentDateISO: string) => {
    if (days <= 0) return { discountFactor: 1, spotTeaPct: flatArsTea };

    if (hasFixedCurve && fixedCurve && days <= effectiveMaxLecap) {
      const clampedX = Math.max(15, days);
      const predTea = fixedCurve.predict(clampedX);
      const spotTeaPct =
        predTea !== null && Number.isFinite(predTea)
          ? Math.max(-5, Math.min(180, predTea))
          : flatArsTea;
      const discountFactor = 1 / Math.pow(1 + spotTeaPct / 100, days / 365);
      return { discountFactor, spotTeaPct };
    }

    // Tramo largo: empalme continuo desde effectiveMaxLecap con forward TAMAR + prima
    let anchorDf = 1;
    if (hasFixedCurve && fixedCurve && effectiveMaxLecap > 0) {
      const spliceTeaRaw = fixedCurve.predict(effectiveMaxLecap);
      const spliceTea =
        spliceTeaRaw !== null && Number.isFinite(spliceTeaRaw)
          ? Math.max(-5, Math.min(180, spliceTeaRaw))
          : flatArsTea;
      anchorDf = 1 / Math.pow(1 + spliceTea / 100, effectiveMaxLecap / 365);
    }

    const segments = iterateMonthlySegments(spliceDateISO, paymentDateISO);
    let forwardAccum = 1;
    for (const seg of segments) {
      const macro = getMacroForMonth(seg.month, scenario);
      const rFwd = Math.max(
        -0.5,
        tnaToTea(macro.tamarTNA) / 100 + longTermTamarSpreadBps / 10_000
      );
      forwardAccum *= Math.pow(1 + rFwd, seg.days / seg.daysInMonth);
    }
    const discountFactor = anchorDf / forwardAccum;
    const spotTeaPct =
      discountFactor > 0
        ? (Math.pow(1 / discountFactor, 365 / days) - 1) * 100
        : flatArsTea;
    return { discountFactor, spotTeaPct };
  };

  // Curva USD Ley NY + Spread Ley ARG
  const hasUsdNyCurve = usdNySamples.length >= 2;
  const usdNyCurve = hasUsdNyCurve ? fitYieldCurve(usdNySamples) : null;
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
    if (a !== undefined && n !== undefined) {
      legSpreadsBps.push((a - n) * 100);
    }
  }
  const rawMedianSpread = median(legSpreadsBps);
  const argLawSpreadBps =
    rawMedianSpread !== null
      ? Math.max(-200, Math.min(600, rawMedianSpread))
      : 120;

  const getUsdDiscountFactor = (
    days: number,
    law?: string,
    isBopreal?: boolean
  ) => {
    if (days <= 0) return { discountFactor: 1, spotTeaPct: flatUsdTea };
    const years = Math.max(0.25, days / 365);
    let nyTea = flatUsdTea;
    if (hasUsdNyCurve && usdNyCurve) {
      const pred = usdNyCurve.predict(years * 0.78); // aproxima duration promedio de curva cupón
      if (pred !== null && Number.isFinite(pred)) {
        nyTea = Math.max(1, Math.min(45, pred));
      }
    }
    const addSpread = law === "ARG" || isBopreal === true;
    const spotTeaPct = addSpread
      ? Math.max(2, Math.min(45, nyTea + argLawSpreadBps / 100))
      : nyTea;
    const discountFactor = 1 / Math.pow(1 + spotTeaPct / 100, days / 365);
    return { discountFactor, spotTeaPct };
  };

  const arsPoints: DiscountCurveNode[] = sampleDays.map((d) => {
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
    ? `LECAPs hasta ${effectiveMaxLecap}d + empalme TAMAR (+${longTermTamarSpreadBps} pb) · Ley ARG ${spreadSign}${Math.round(argLawSpreadBps)} pb`
    : `Empalme TAMAR (+${longTermTamarSpreadBps} pb) · Ley ARG ${spreadSign}${Math.round(argLawSpreadBps)} pb`;

  return {
    mode: "market_curve",
    getArsDiscountFactor,
    getUsdDiscountFactor,
    summary: {
      mode: "market_curve",
      argLawSpreadBps,
      maxLecapDays: effectiveMaxLecap,
      arsPoints,
      usdNyPoints,
      usdArgPoints,
      summaryLabel,
    },
  };
}
