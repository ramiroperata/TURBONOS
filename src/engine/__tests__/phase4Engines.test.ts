import { describe, expect, it } from "vitest";
import { addDays, format, parseISO } from "date-fns";
import bondsCatalogData from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import {
  buildDiscountTermStructure,
  projectCumulativeInflationFactor,
} from "@/engine/curveEngine";
import {
  createGlobalFromRem,
  getSettlementDateTPlus1,
  valuateBond,
  valuateCatalog,
} from "@/engine/dcfEngine";
import { SCENARIO_PRESETS, applyScenarioPreset } from "@/engine/scenarioPresets";
import {
  computeBreakevenInflationCurve,
  computeCarryTradeTable,
  computeImpliedDevaluationCurve,
} from "@/engine/strategyEngine";
import {
  decodeScenarioFromUrlParam,
  encodeScenarioToUrlParam,
  exportScenarioJson,
  importScenarioJson,
} from "@/lib/scenarioShare";
import type {
  BondCatalogItem,
  BondsCatalogFile,
  LiveFxSnapshot,
  MarketQuote,
  OverridesByTicker,
  RemDefaults,
} from "@/types/turbonos";

const catalog = (bondsCatalogData as BondsCatalogFile).bonds;
const baseRem = remDefaultsData as RemDefaults;
const VAL_DATE = "2026-12-18";
const SETTLE_DATE = getSettlementDateTPlus1(VAL_DATE);

function getBond(ticker: string): BondCatalogItem {
  const b = catalog.find((x) => x.ticker === ticker);
  if (!b) throw new Error(`Bond ${ticker} not found`);
  return b;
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

const sampleFx: LiveFxSnapshot = {
  mep: 1700,
  ccl: 1734,
  canjePct: 2.0,
  brechaMepPct: (1700 / baseRem.fxA3500Current - 1) * 100,
  brechaCclPct: (1734 / baseRem.fxA3500Current - 1) * 100,
  mepPctChange: null,
  cclPctChange: null,
  sourceTicker: "AL30",
};

function buildSeededQuotes(): Record<string, MarketQuote> {
  const global = createGlobalFromRem(baseRem);
  const quotes: Record<string, MarketQuote> = {};
  for (const b of catalog) {
    const baseVal = valuateBond({
      bond: b,
      rem: baseRem,
      globalScenario: global,
      quote: null,
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
    });
    const factor = ["AL29", "AL30", "AL35", "AE38", "AL41"].includes(b.ticker)
      ? 0.96
      : 1.0;
    quotes[baseVal.quoteTicker] = makeQuote(
      baseVal.quoteTicker,
      baseVal.presentValue * factor
    );
  }
  quotes["AL30"] = makeQuote("AL30", quotes["AL30D"].mid! * 1700);
  quotes["AL30C"] = makeQuote("AL30C", quotes["AL30D"].mid! * (1700 / 1734));
  return quotes;
}

describe("curveEngine — Fisher real consistency", () => {
  it("keeps Fisher spot discount factor exact and CER PV nearly invariant under inflation shock", () => {
    const baseScenario = {
      ...createGlobalFromRem(baseRem),
      discountCurveMode: "fisher_real" as const,
      targetRealRatePct: 6.0,
    };
    const highInfScenario = {
      ...baseScenario,
      monthly: baseScenario.monthly.map((m) => ({
        ...m,
        inflationMonthlyPct: m.inflationMonthlyPct + 1.5,
      })),
      longTerm: {
        ...baseScenario.longTerm,
        inflationMonthlyPct: baseScenario.longTerm.inflationMonthlyPct + 1.5,
      },
    };

    const tsBase = buildDiscountTermStructure({
      catalog,
      quotes: {},
      rem: baseRem,
      scenario: baseScenario,
      valuationDateISO: VAL_DATE,
    });
    const tsHigh = buildDiscountTermStructure({
      catalog,
      quotes: {},
      rem: baseRem,
      scenario: highInfScenario,
      valuationDateISO: VAL_DATE,
    });

    // Exact Fisher identity at 180d
    const targetISO = "2027-06-19";
    const days = 180;
    const cpiFactor = projectCumulativeInflationFactor(
      SETTLE_DATE,
      targetISO,
      baseScenario
    );
    const { discountFactor, spotTeaPct } = tsBase.getArsDiscountFactor(
      days,
      targetISO
    );
    const expectedNomFactor = cpiFactor * Math.pow(1.06, days / 365);
    expect(Math.abs(1 / discountFactor - expectedNomFactor)).toBeLessThan(1e-6);
    expect(
      Math.abs(Math.pow(1 + spotTeaPct / 100, days / 365) - expectedNomFactor)
    ).toBeLessThan(1e-6);

    // Pure CER bond (TX28) PV stays nearly unchanged (< 2% drift due to 45d CER lag),
    // while FIXED bond (longest maturity in catalog) drops noticeably.
    const tx28 = getBond("TX28");
    const cerBase = valuateBond({
      bond: tx28,
      rem: baseRem,
      globalScenario: baseScenario,
      quote: null,
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
      discountCurve: tsBase,
    });
    const cerHigh = valuateBond({
      bond: tx28,
      rem: baseRem,
      globalScenario: highInfScenario,
      quote: null,
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
      discountCurve: tsHigh,
    });
    const cerPctChange = Math.abs(cerHigh.presentValue / cerBase.presentValue - 1) * 100;
    expect(cerPctChange).toBeLessThan(2.0);
    expect(cerBase.discountCurveModeUsed).toBe("fisher_real");

    const longestFixed = catalog
      .filter((b) => b.type === "FIXED")
      .sort((a, b) => b.maturityDate.localeCompare(a.maturityDate))[0];
    const fixedBase = valuateBond({
      bond: longestFixed,
      rem: baseRem,
      globalScenario: baseScenario,
      quote: null,
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
      discountCurve: tsBase,
    });
    const fixedHigh = valuateBond({
      bond: longestFixed,
      rem: baseRem,
      globalScenario: highInfScenario,
      quote: null,
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
      discountCurve: tsHigh,
    });
    expect(fixedHigh.presentValue).toBeLessThan(fixedBase.presentValue * 0.98);
  });
});

describe("curveEngine — market_curve splice, USD law spread & Capa 3 override", () => {
  it("produces continuous DF across maxLecapDays splice, applies ARG spread, and respects ticker override", () => {
    const quotes = buildSeededQuotes();
    const scenario = {
      ...createGlobalFromRem(baseRem),
      discountCurveMode: "market_curve" as const,
      longTermTamarSpreadBps: 200,
    };

    const ts = buildDiscountTermStructure({
      catalog,
      quotes,
      rem: baseRem,
      scenario,
      valuationDateISO: VAL_DATE,
    });

    const maxD = ts.summary.maxLecapDays;
    expect(maxD).toBeGreaterThan(60);

    const beforeDate = format(
      addDays(parseISO(`${SETTLE_DATE}T12:00:00`), maxD),
      "yyyy-MM-dd"
    );
    const afterDate = format(
      addDays(parseISO(`${SETTLE_DATE}T12:00:00`), maxD + 1),
      "yyyy-MM-dd"
    );
    const before = ts.getArsDiscountFactor(maxD, beforeDate);
    const after = ts.getArsDiscountFactor(maxD + 1, afterDate);
    expect(after.discountFactor).toBeLessThan(before.discountFactor);
    expect(Math.abs(after.spotTeaPct - before.spotTeaPct)).toBeLessThan(0.5);

    // USD spread ARG > NY
    const nyPt = ts.getUsdDiscountFactor(1095, "NY", false);
    const argPt = ts.getUsdDiscountFactor(1095, "ARG", false);
    expect(ts.summary.argLawSpreadBps).toBeGreaterThan(50);
    expect(argPt.spotTeaPct).toBeGreaterThan(nyPt.spotTeaPct);

    // Capa 3 override must supersede non-flat market_curve
    const al30 = getBond("AL30");
    const withMarketCurve = valuateBond({
      bond: al30,
      rem: baseRem,
      globalScenario: scenario,
      quote: quotes.AL30D,
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
      discountCurve: ts,
    });
    const withOverride = valuateBond({
      bond: al30,
      rem: baseRem,
      globalScenario: scenario,
      tickerOverride: { discountRateUSD: 18.0 },
      quote: quotes.AL30D,
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
      discountCurve: ts,
    });
    expect(withMarketCurve.discountCurveModeUsed).toBe("market_curve");
    expect(withOverride.discountCurveModeUsed).toBe("flat");
    expect(withOverride.effectiveDiscountRateTEA).toBe(18.0);
  });
});

describe("scenarioPresets & scenarioShare roundtrip", () => {
  it("builds valid finite scenarios for all 5 presets", () => {
    expect(SCENARIO_PRESETS).toHaveLength(5);
    for (const p of SCENARIO_PRESETS) {
      const sc = applyScenarioPreset(p.id, baseRem, sampleFx);
      expect(sc.monthly).toHaveLength(baseRem.monthly.length);
      expect(Number.isFinite(sc.discountRateTNA)).toBe(true);
      expect(Number.isFinite(sc.discountRateUSD)).toBe(true);
      for (const m of sc.monthly) {
        expect(Number.isFinite(m.inflationMonthlyPct)).toBe(true);
        expect(Number.isFinite(m.tamarTNA)).toBe(true);
        expect(Number.isFinite(m.devalMonthlyPct)).toBe(true);
      }
    }
  });

  it("roundtrips JSON export/import and URL encoding accurately including Phase 4 fields", () => {
    const edited = {
      ...applyScenarioPreset("salto_cambiario", baseRem, sampleFx),
      discountCurveMode: "fisher_real" as const,
      targetRealRatePct: 7.25,
      longTermTamarSpreadBps: 350,
      mepBrechaTarget12mPct: 8.5,
    };
    const overrides: OverridesByTicker = {
      AL30: { discountRateUSD: 13.5 },
      TX28: { longTerm: { inflationMonthlyPct: 2.4 } },
    };

    const json = exportScenarioJson(edited, baseRem, overrides);
    const jsonRes = importScenarioJson(json, baseRem);
    expect(jsonRes.ok).toBe(true);
    if (jsonRes.ok) {
      expect(jsonRes.globalScenario.discountCurveMode).toBe("fisher_real");
      expect(jsonRes.globalScenario.targetRealRatePct).toBeCloseTo(7.25, 4);
      expect(jsonRes.globalScenario.longTermTamarSpreadBps).toBe(350);
      expect(jsonRes.globalScenario.mepBrechaTarget12mPct).toBeCloseTo(8.5, 4);
      expect(jsonRes.overridesByTicker.AL30?.discountRateUSD).toBe(13.5);
    }

    const encoded = encodeScenarioToUrlParam(edited, baseRem, overrides);
    const urlRes = decodeScenarioFromUrlParam(encoded, baseRem);
    expect(urlRes.ok).toBe(true);
    if (urlRes.ok) {
      expect(urlRes.globalScenario.discountCurveMode).toBe("fisher_real");
      expect(urlRes.globalScenario.targetRealRatePct).toBeCloseTo(7.25, 4);
      expect(urlRes.overridesByTicker.TX28?.longTerm?.inflationMonthlyPct).toBe(
        2.4
      );
    }

    expect(decodeScenarioFromUrlParam("!!!invalid!!!", baseRem).ok).toBe(false);
  });
});

describe("strategyEngine — BEI, Implied Deval & Carry Trade", () => {
  it("satisfies exact algebraic identities and reacts to FX basis & brecha", () => {
    const quotes = buildSeededQuotes();
    const global = createGlobalFromRem(baseRem);
    const valuations = valuateCatalog({
      catalog,
      rem: baseRem,
      globalScenario: global,
      overridesByTicker: {},
      quotes,
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
    });

    const beiRows = computeBreakevenInflationCurve({
      valuations,
      catalog,
      quotes,
      rem: baseRem,
      globalScenario: global,
      valuationDateISO: VAL_DATE,
    });
    expect(beiRows.length).toBeGreaterThan(5);
    for (const r of beiRows) {
      const expectedBeiTea =
        ((1 + r.fixedRefTeaPct / 100) / (1 + r.realTirPct / 100) - 1) * 100;
      expect(r.beiTeaPct).toBeCloseTo(expectedBeiTea, 4);
    }

    const devalRows = computeImpliedDevaluationCurve({
      valuations,
      catalog,
      quotes,
      rem: baseRem,
      globalScenario: global,
      valuationDateISO: VAL_DATE,
    });
    expect(devalRows.length).toBeGreaterThan(0);
    for (const r of devalRows) {
      const expectedDevalTea =
        ((1 + r.arsRefTeaPct / 100) / (1 + r.usdOfficialTirPct / 100) - 1) * 100;
      expect(r.impliedDevalTeaPct).toBeCloseTo(expectedDevalTea, 4);
    }

    const carryA3500 = computeCarryTradeTable({
      valuations,
      globalScenario: global,
      liveFx: sampleFx,
      valuationDateISO: VAL_DATE,
      fxBasis: "a3500",
    });
    const carryMepLowBrecha = computeCarryTradeTable({
      valuations,
      globalScenario: { ...global, mepBrechaTarget12mPct: 0 },
      liveFx: sampleFx,
      valuationDateISO: VAL_DATE,
      fxBasis: "mep",
    });
    const carryMepHighBrecha = computeCarryTradeTable({
      valuations,
      globalScenario: { ...global, mepBrechaTarget12mPct: 20 },
      liveFx: sampleFx,
      valuationDateISO: VAL_DATE,
      fxBasis: "mep",
    });
    const carryCcl = computeCarryTradeTable({
      valuations,
      globalScenario: global,
      liveFx: sampleFx,
      valuationDateISO: VAL_DATE,
      fxBasis: "ccl",
    });

    expect(carryA3500.rows.length).toBeGreaterThan(3);
    const sample = carryA3500.rows[0];
    expect(sample.breakevenFx).toBeCloseTo(
      sample.spotFx *
        Math.pow(1 + sample.impliedArsTeaPct / 100, sample.daysToMaturity / 365),
      4
    );
    expect(sample.projectedUsdTeaPct).toBeCloseTo(
      (Math.pow(
        sample.breakevenFx / sample.projectedFxAtMaturity,
        365 / sample.daysToMaturity
      ) -
        1) *
        100,
      4
    );

    expect(carryCcl.spotFxUsed).toBeGreaterThan(carryMepLowBrecha.spotFxUsed);
    expect(carryMepLowBrecha.spotFxUsed).toBeGreaterThan(carryA3500.spotFxUsed);

    // Higher future MEP brecha lowers projected carry return in USD MEP
    expect(carryMepHighBrecha.rows[0].projectedUsdTeaPct).toBeLessThan(
      carryMepLowBrecha.rows[0].projectedUsdTeaPct
    );
  });
});
