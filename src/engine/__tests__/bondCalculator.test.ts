import { describe, expect, it } from "vitest";
import bondsCatalogData from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import {
  buildCalculatorContext,
  computeCalculatorSnapshot,
  computeHorizonReturn,
  computeReinvestmentScenarios,
  computeSensitivityGrid,
  getAvailableSpecies,
} from "@/engine/bondCalculator";
import {
  applyLiveMacroAnchor,
  createGlobalFromRem,
  valuateBond,
} from "@/engine/dcfEngine";
import type {
  BondCatalogItem,
  BondsCatalogFile,
  LiveFxSnapshot,
  MacroApiResponse,
  MarketQuote,
  RemDefaults,
} from "@/types/turbonos";

const catalog = (bondsCatalogData as BondsCatalogFile).bonds;
const baseRem = remDefaultsData as RemDefaults;

function getBond(ticker: string): BondCatalogItem {
  const bond = catalog.find((b) => b.ticker === ticker);
  if (!bond) {
    throw new Error(`Bond ${ticker} not found in catalog`);
  }
  return bond;
}

function makeQuote(ticker: string, price: number): MarketQuote {
  return {
    ticker,
    bid: price,
    ask: price,
    last: price,
    mid: price,
    bidSize: 10000,
    askSize: 10000,
    volume: 1_000_000,
  };
}

const emptyFx: LiveFxSnapshot = {
  mep: null,
  ccl: null,
  canjePct: null,
  brechaMepPct: null,
  brechaCclPct: null,
  mepPctChange: null,
  cclPctChange: null,
  sourceTicker: null,
};

describe("bondCalculator — AL30D institutional benchmark (val 2026-12-18)", () => {
  const al30 = getBond("AL30");
  const global = createGlobalFromRem(baseRem);
  const quotes: Record<string, MarketQuote> = {
    AL30: makeQuote("AL30", 78450),
    AL30D: makeQuote("AL30D", 52.3),
    AL30C: makeQuote("AL30C", 50.0),
  };
  const liveFx: LiveFxSnapshot = {
    mep: 1500,
    ccl: 1569,
    canjePct: (1569 / 1500 - 1) * 100,
    brechaMepPct: 25,
    brechaCclPct: 30.75,
    mepPctChange: null,
    cclPctChange: null,
    sourceTicker: "AL30",
  };
  const valuation = valuateBond({
    bond: al30,
    rem: baseRem,
    globalScenario: global,
    quote: quotes.AL30D,
    priceMode: "mid",
    valuationDateISO: "2026-12-18",
  });
  const ctx = buildCalculatorContext({
    valuation,
    rem: baseRem,
    globalScenario: global,
    species: "mep",
    quotes,
    liveFx,
  });
  const snap = computeCalculatorSnapshot({
    context: ctx,
    input: { inputMode: "price", pricePer100: 52.3 },
    nominalVN: 10_000,
    usdYieldConvention: "tea",
  });

  it("matches payback summary, next payment, and profit split", () => {
    expect(snap.payback.nextPaymentDays).toBe(21);
    expect(snap.payback.nextPaymentRecoveryPer100).not.toBeNull();
    expect(snap.payback.nextPaymentRecoveryPer100!).toBeCloseTo(15.76, 1);
    expect(snap.payback.nextPaymentForPosition).toBeCloseTo(824, 2);
    expect(snap.payback.totalReturnPer100Invested!).toBeCloseTo(126.04, 1);

    const paybackBar = snap.payback.bars.find((b) => b.isPaybackFlow);
    expect(paybackBar).toBeDefined();
    expect(paybackBar!.date).toBe("2030-01-09");

    const lastBar = snap.payback.bars[snap.payback.bars.length - 1];
    expect(lastBar.recoveryAmount).toBe(0);
    expect(lastBar.profitAmount).toBeCloseTo(8.07, 4);
  });

  it("roundtrips bidirectional Precio <-> TIR in both TEA and Bloomberg S.A.", () => {
    expect(Math.abs(snap.yieldTeaPct - 14.54)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(snap.yieldSaPct - 14.05)).toBeLessThanOrEqual(0.05);

    const fromTea = computeCalculatorSnapshot({
      context: ctx,
      input: { inputMode: "yield", displayYieldPct: snap.yieldTeaPct },
      nominalVN: 10_000,
      usdYieldConvention: "tea",
    });
    expect(Math.abs(fromTea.pricePer100 - 52.3)).toBeLessThan(0.005);

    const fromSa = computeCalculatorSnapshot({
      context: ctx,
      input: { inputMode: "yield", displayYieldPct: snap.yieldSaPct },
      nominalVN: 10_000,
      usdYieldConvention: "sa",
    });
    expect(Math.abs(fromSa.pricePer100 - 52.3)).toBeLessThan(0.005);
  });

  it("computes sensitivity grid & convexity in yield mode and inverse price mode", () => {
    const yieldGrid = computeSensitivityGrid({
      snapshot: snap,
      pricingFlows: ctx.pricingFlows,
      mode: "yield",
      stepBps: 100,
      stepPricePct: 5,
    });
    expect(yieldGrid).toHaveLength(9);

    const minus400 = yieldGrid[0];
    const base = yieldGrid[4];
    const plus400 = yieldGrid[8];

    expect(base.isBase).toBe(true);
    expect(base.pnlPosition).toBe(0);

    expect(Math.abs(minus400.exactPrice - 55.44)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(minus400.approxPrice - 55.25)).toBeLessThanOrEqual(0.06);
    expect(minus400.convexityDiff).toBeLessThan(0);
    expect(Math.abs(minus400.pnlPosition - 314)).toBeLessThanOrEqual(5);

    expect(Math.abs(plus400.exactPrice - 49.51)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(plus400.approxPrice - 49.35)).toBeLessThanOrEqual(0.06);
    expect(plus400.convexityDiff).toBeLessThan(0);
    expect(Math.abs(plus400.pnlPosition - -279)).toBeLessThanOrEqual(5);

    const priceGrid = computeSensitivityGrid({
      snapshot: snap,
      pricingFlows: ctx.pricingFlows,
      mode: "price",
      stepBps: 100,
      stepPricePct: 5,
    });
    expect(priceGrid).toHaveLength(9);
    const up20 = priceGrid[8];
    expect(up20.deltaPricePct).toBeCloseTo(20, 4);
    expect(up20.deltaBps).toBeLessThan(0);
    expect(up20.pnlPosition).toBeGreaterThan(0);
  });

  it("matches Realized Compound Yield reinvestment table", () => {
    const { rows, isBullet } = computeReinvestmentScenarios({
      snapshot: snap,
      pricingFlows: ctx.pricingFlows,
    });
    expect(isBullet).toBe(false);

    const r0 = rows.find((r) => r.reinvestRatePct === 0)!;
    const r2 = rows.find((r) => r.reinvestRatePct === 2)!;
    const r4 = rows.find((r) => r.reinvestRatePct === 4)!;
    const r6 = rows.find((r) => r.reinvestRatePct === 6)!;
    const rBase = rows.find((r) => r.isBaseTir)!;

    expect(Math.abs(r0.terminalValuePer100 - 126.04)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(r0.realizedYieldPct - 6.73)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(r2.terminalValuePer100 - 130.54)).toBeLessThanOrEqual(0.1);
    expect(Math.abs(r2.realizedYieldPct - 7.79)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(r4.terminalValuePer100 - 135.17)).toBeLessThanOrEqual(0.1);
    expect(Math.abs(r4.realizedYieldPct - 8.85)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(r6.terminalValuePer100 - 139.94)).toBeLessThanOrEqual(0.1);
    expect(Math.abs(r6.realizedYieldPct - 9.92)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(rBase.terminalValuePer100 - 161.93)).toBeLessThanOrEqual(0.2);
    expect(
      Math.abs(rBase.realizedYieldPct - snap.yieldTeaPct)
    ).toBeLessThanOrEqual(0.02);
  });

  it("matches Horizon Return simulator at US$45.62 in 90 days", () => {
    const horizon = computeHorizonReturn({
      snapshot: snap,
      nominalFlows: ctx.nominalFlows,
      pricingFlows: ctx.pricingFlows,
      settlementDate: ctx.settlementDate,
      horizonDays: 90,
      targetPrice: 45.62,
    });

    expect(Math.abs(horizon.pricePnl - -668)).toBeLessThanOrEqual(1);
    expect(horizon.couponsCollected).toBeCloseTo(824, 2);
    expect(horizon.couponsCount).toBe(1);
    expect(Math.abs(horizon.totalPnl - 156)).toBeLessThanOrEqual(1);
    expect(Math.abs(horizon.simpleReturnPct - 2.98)).toBeLessThanOrEqual(0.03);
    expect(
      Math.abs(horizon.defaultConstantYieldPrice - 45.6)
    ).toBeLessThanOrEqual(0.1);
  });

  it("preserves yield, parity, duration, and payback invariance when switching AL30 MEP -> ARS", () => {
    expect(getAvailableSpecies(al30)).toEqual(["mep", "ccl", "ars"]);

    const arsCtx = buildCalculatorContext({
      valuation,
      rem: baseRem,
      globalScenario: global,
      species: "ars",
      quotes,
      liveFx,
    });
    const arsSnap = computeCalculatorSnapshot({
      context: arsCtx,
      input: { inputMode: "price", pricePer100: 78450 },
      nominalVN: 10_000,
      usdYieldConvention: "tea",
    });

    expect(arsSnap.currency).toBe("ARS");
    expect(arsSnap.fxApplied).toBe(1500);
    expect(arsSnap.investmentAmount).toBeCloseTo(7_845_000, 0);
    expect(Math.abs(arsSnap.yieldTeaPct - snap.yieldTeaPct)).toBeLessThan(0.01);
    expect(Math.abs(arsSnap.parityPct! - snap.parityPct!)).toBeLessThan(0.01);
    expect(
      Math.abs(arsSnap.modifiedDuration! - snap.modifiedDuration!)
    ).toBeLessThan(0.01);
    expect(
      Math.abs(
        arsSnap.payback.totalReturnPer100Invested! -
          snap.payback.totalReturnPer100Invested!
      )
    ).toBeLessThan(0.01);
  });
});

describe("bondCalculator — FIXED, CER, and DOLLAR_LINKED families", () => {
  it("handles bullet FIXED bond (S16A7) cleanly with zero reinvestment risk", () => {
    const s16a7 = getBond("S16A7");
    const global = createGlobalFromRem(baseRem);
    const val = valuateBond({
      bond: s16a7,
      rem: baseRem,
      globalScenario: global,
      quote: null,
      priceMode: "mid",
      valuationDateISO: "2026-12-18",
    });
    const ctx = buildCalculatorContext({
      valuation: val,
      rem: baseRem,
      globalScenario: global,
      species: "ars",
      quotes: {},
      liveFx: emptyFx,
    });
    const snap = computeCalculatorSnapshot({
      context: ctx,
      input: { inputMode: "price", pricePer100: ctx.marketPriceForSpecies },
      nominalVN: 10_000,
      usdYieldConvention: "tea",
    });
    const roundtrip = computeCalculatorSnapshot({
      context: ctx,
      input: { inputMode: "yield", displayYieldPct: snap.displayYieldPct },
      nominalVN: 10_000,
      usdYieldConvention: "tea",
    });
    const { isBullet } = computeReinvestmentScenarios({
      snapshot: snap,
      pricingFlows: ctx.pricingFlows,
    });

    expect(isBullet).toBe(true);
    expect(snap.payback.bars).toHaveLength(1);
    expect(
      Math.abs(roundtrip.pricePer100 - snap.pricePer100)
    ).toBeLessThan(0.01);
  });

  it("matches TX28 real TIR and Modified Duration in real_cer mode", () => {
    const macroCer: MacroApiResponse = {
      cer: { value: 891.1316, date: "2026-12-18" },
      tamarTNA: { value: 25.375, date: "2026-12-17" },
      fxA3500: { value: 1622.943, date: "2026-12-18" },
      cerByDate: {
        "2026-12-03": 882.1364,
        "2026-12-18": 891.1316,
        "2027-01-15": 903.1963,
      },
      cerLastPublishedDate: "2027-01-15",
      updatedAt: "2026-12-18T18:00:00Z",
      source: "bcra",
    };
    const anchored = applyLiveMacroAnchor(baseRem, macroCer, "2026-12-18");
    const global = createGlobalFromRem(anchored);
    const tx28 = getBond("TX28");
    const quotes = { TX28: makeQuote("TX28", 1433) };
    const val = valuateBond({
      bond: tx28,
      rem: anchored,
      globalScenario: global,
      quote: quotes.TX28,
      priceMode: "mid",
      valuationDateISO: "2026-12-18",
    });
    const ctx = buildCalculatorContext({
      valuation: val,
      rem: anchored,
      globalScenario: global,
      species: "ars",
      quotes,
      liveFx: emptyFx,
    });
    const snap = computeCalculatorSnapshot({
      context: ctx,
      input: { inputMode: "price", pricePer100: 1433 },
      nominalVN: 10_000,
      usdYieldConvention: "tea",
    });

    expect(snap.yieldMode).toBe("real_cer");
    expect(Math.abs(snap.displayYieldPct - 11.0)).toBeLessThanOrEqual(0.1);
    expect(Math.abs(snap.modifiedDuration! - 0.99)).toBeLessThanOrEqual(0.05);
  });

  it("handles DOLLAR_LINKED bond (TZV28) in usd_a3500 mode with valid sensitivity", () => {
    const tzv28 = getBond("TZV28");
    const global = createGlobalFromRem(baseRem);
    const val = valuateBond({
      bond: tzv28,
      rem: baseRem,
      globalScenario: global,
      quote: null,
      priceMode: "mid",
      valuationDateISO: "2026-12-18",
    });
    const ctx = buildCalculatorContext({
      valuation: val,
      rem: baseRem,
      globalScenario: global,
      species: "ars",
      quotes: {},
      liveFx: emptyFx,
    });
    const snap = computeCalculatorSnapshot({
      context: ctx,
      input: { inputMode: "price", pricePer100: ctx.marketPriceForSpecies },
      nominalVN: 10_000,
      usdYieldConvention: "tea",
    });
    const grid = computeSensitivityGrid({
      snapshot: snap,
      pricingFlows: ctx.pricingFlows,
      mode: "yield",
      stepBps: 100,
      stepPricePct: 5,
    });

    expect(snap.yieldMode).toBe("usd_a3500");
    expect(Number.isFinite(snap.displayYieldPct)).toBe(true);
    expect(snap.modifiedDuration).toBeGreaterThan(0);
    expect(grid).toHaveLength(9);
    expect(grid[0].exactPrice).toBeGreaterThan(grid[8].exactPrice);
  });
});
