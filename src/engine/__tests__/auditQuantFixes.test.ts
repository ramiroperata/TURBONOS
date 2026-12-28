import { describe, expect, it } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import remFile from "@/data/rem_defaults.json";
import { createGlobalFromRem, valuateBond } from "@/engine/dcfEngine";
import { simulateBondSwitch } from "@/engine/executionEngine";
import { runBacktest } from "@/engine/research/backtest";
import { expectedReturnsOf } from "@/engine/research/optimizer";
import { DEFAULT_STRATEGY_CONFIG, runStrategyBacktest } from "@/engine/research/strategies";
import { dayNumToIso, isoToDayNum } from "@/lib/calendarAR";
import { CASH_ASSET_ID, type AlignedDataset, type ResearchAssetId } from "@/types/research";
import type { BondCatalogItem, MarketQuote, RemDefaults } from "@/types/turbonos";

const CATALOG = (catalogFile as { bonds: BondCatalogItem[] }).bonds;
const REM = remFile as RemDefaults;
const SCENARIO = createGlobalFromRem(REM);
const VAL_DATE = "2026-12-28";

describe("auditoría quant: regresiones confirmadas", () => {
  it.each(["TY30P", "TXMJ8", "TMVE8"])(
    "%s: edgeBps es ~0 pb cuando marketPrice === presentValue (opción embebida incluida)",
    (ticker) => {
      const bond = CATALOG.find((b) => b.ticker === ticker)!;
      const base = valuateBond({
        bond,
        rem: REM,
        globalScenario: SCENARIO,
        quote: null,
        priceMode: "mid",
        valuationDateISO: VAL_DATE,
      });
      const fv = base.presentValue;
      const quote: MarketQuote = { ticker, bid: fv, ask: fv, last: fv, mid: fv, volume: 10_000_000 };
      const atFv = valuateBond({
        bond,
        rem: REM,
        globalScenario: SCENARIO,
        quote,
        priceMode: "mid",
        valuationDateISO: VAL_DATE,
      });
      expect(atFv.edgeBps).not.toBeNull();
      expect(Math.abs(atFv.edgeBps!)).toBeLessThan(0.5);
    }
  );

  it("AL30 distressed sin TIR resuelta devuelve modifiedDuration === null", () => {
    const al30 = CATALOG.find((b) => b.ticker === "AL30")!;
    const v = valuateBond({
      bond: al30,
      rem: REM,
      globalScenario: SCENARIO,
      quote: { ticker: "AL30D", bid: 5, ask: 5, last: 5, mid: 5, volume: 1_000 },
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
    });
    expect(v.impliedTEA).toBeNull();
    expect(v.modifiedDuration).toBeNull();
    expect(v.convexity).toBeNull();
    expect(v.dv01).toBeNull();
  });

  it("research/backtest cobra el costo de rebalanceo en ambas patas (2 × moved)", () => {
    const a: ResearchAssetId = "yahoo:A";
    const b: ResearchAssetId = "yahoo:B";
    const ds: AlignedDataset = {
      assetIds: [a, b],
      dates: ["2026-01-29", "2026-01-30", "2026-02-02"],
      returns: [
        [1.0, 0.0],
        [0.0, 0.0],
      ],
      effectiveStartDate: "2026-01-29",
      effectiveEndDate: "2026-02-02",
      tradingDays: 3,
      limitingAssetId: a,
      droppedDaysByAsset: { [a]: 0, [b]: 0 },
      warnings: [],
    };
    const bt = runBacktest(
      ds,
      {
        id: "t",
        name: "test",
        weights: { [a]: 0.5, [b]: 0.5 },
        rebalance: "monthly",
        initialCapital: 100,
        periodicContribution: 0,
        contributionFreq: "none",
        transactionCostBps: 100,
        annualFeeBps: 0,
      },
      { riskFreeAnnual: 0 }
    )!;
    // Pre-rebalanceo: A=100, B=50 (total 150). Volver a 75/75 vende 25 y compra 25 = 50 operados.
    // A 100 pb por pata el costo real es 0,50 (no 0,25).
    expect(bt.rebalanceCount).toBe(1);
    expect(bt.totalCostsPaid).toBeCloseTo(0.5, 6);
  });

  it("research/optimizer usa retorno compuesto histórico en vez de media aritmética × 252", () => {
    const rUp = 0.028;
    const rDn = 1 / (1 + rUp) - 1;
    const returns = Array.from({ length: 252 }, (_, i) => (i % 2 === 0 ? rUp : rDn));
    const bondId: ResearchAssetId = "turbonos:bonds:GD30";
    const eqId: ResearchAssetId = "yahoo:GGAL";
    const dates = Array.from({ length: 253 }, (_, i) => `2026-01-${String((i % 28) + 1).padStart(2, "0")}`);
    const dataset: AlignedDataset = {
      assetIds: [bondId, eqId],
      dates,
      returns: [Array(252).fill(0.0003), returns],
      effectiveStartDate: dates[0],
      effectiveEndDate: dates[dates.length - 1],
      tradingDays: dates.length,
      limitingAssetId: eqId,
      droppedDaysByAsset: { [bondId]: 0, [eqId]: 0 },
      warnings: [],
    };
    const out = expectedReturnsOf({
      dataset,
      constraints: {
        minWeight: 0,
        maxWeight: 1,
        maxWeightByAsset: {},
        groupCaps: [],
        covarianceMethod: "sample",
        expectedReturnMode: "hybrid_tir",
      },
      riskFreeAnnual: 0,
      yieldByAsset: { [bondId]: 0.1 },
    });
    expect(out.values[0].value).toBeCloseTo(0.1, 6);
    expect(out.values[1].value).toBeCloseTo(0, 6);
  });

  it("executionEngine refleja el spread real en switch CER con spread >= 8%", () => {
    const cer = CATALOG.find((b) => b.ticker === "TZX27") ?? CATALOG.find((b) => b.type === "CER")!;
    const mid = valuateBond({
      bond: cer,
      rem: REM,
      globalScenario: SCENARIO,
      quote: null,
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
    }).presentValue;
    const v = valuateBond({
      bond: cer,
      rem: REM,
      globalScenario: SCENARIO,
      quote: { ticker: cer.ticker, bid: mid * 0.91, ask: mid * 1.09, last: mid, mid, volume: 1_000_000 },
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
    });
    const sim = simulateBondSwitch({
      sellVal: v,
      buyVal: v,
      nominalSellVN: 100_000,
      costs: { brokerFeeBps: 50, bymaFeeBps: 10, ivaOnBroker: true, shortBorrowTnaPct: 0, shortHorizonDays: 30 },
      liveFx: { mep: 1650, ccl: 1680, canjePct: 1.8, brechaMepPct: 2, brechaCclPct: 3.5, mepPctChange: 0, cclPctChange: 0, sourceTicker: "AL30" },
      sizingMode: "cash_neutral",
    });
    expect(sim).not.toBeNull();
    expect(sim!.sellYieldPct!).toBeGreaterThan(sim!.buyYieldPct!);
    expect(sim!.yieldPickupGrossBps!).toBeLessThan(-100);
    expect(sim!.yieldPickupNetBps!).toBeLessThan(sim!.yieldPickupGrossBps!);
  });

  it("research/strategies cobra 2 × moved en switch riesgoso→riesgoso y 1 × moved hacia efectivo", () => {
    const a: ResearchAssetId = "yahoo:A";
    const b: ResearchAssetId = "yahoo:B";
    const dates: string[] = [];
    let d = isoToDayNum("2026-01-02");
    while (dates.length < 70) {
      const dow = new Date(d * 86_400_000).getUTCDay();
      if (dow !== 0 && dow !== 6) dates.push(dayNumToIso(d));
      d += 1;
    }
    const n = dates.length - 1;
    // Calentamiento de 20 ruedas (startIndex = 20): A sube +1%/día, B queda plano → arranca 100% A.
    // Desde rueda 20 (primer día OOS): A cae -5%/día y sigue levemente negativa para evitar empate 0 vs 0 en marzo.
    const retA = Array.from({ length: n }, (_, t) => (t < 20 ? 0.01 : t < 30 ? -0.05 : -0.001));
    const retB = Array.from({ length: n }, () => 0);

    const dsRisky: AlignedDataset = {
      assetIds: [a, b],
      dates,
      returns: [retA, retB],
      effectiveStartDate: dates[0],
      effectiveEndDate: dates[dates.length - 1],
      tradingDays: dates.length,
      limitingAssetId: null,
      droppedDaysByAsset: { [a]: 0, [b]: 0 },
      warnings: [],
    };
    const capital = {
      initialCapital: 100,
      periodicContribution: 0,
      contributionFreq: "none" as const,
      transactionCostBps: 100,
      annualFeeBps: 0,
    };

    const mom = runStrategyBacktest({
      dataset: dsRisky,
      config: {
        ...DEFAULT_STRATEGY_CONFIG,
        kind: "momentum",
        momentumLookback: 20,
        momentumTopK: 1,
        absoluteFilter: false,
        rebalanceFreq: "monthly",
      },
      capital,
      riskFreeAnnual: 0,
    })!;
    const momSwitch = mom.rebalanceHistory.find((ev) => ev.turnover > 0)!;
    const momPreRebal = mom.points.find((p) => p.date === momSwitch.date)!.value / (1 - 0.02 * momSwitch.turnover);
    expect(mom.rebalanceCount).toBe(1);
    expect(momSwitch.turnover).toBeCloseTo(1, 8);
    expect(mom.totalCostsPaid).toBeCloseTo(momPreRebal * 0.02, 6);

    const dsCash: AlignedDataset = {
      ...dsRisky,
      assetIds: [a],
      returns: [retA],
      droppedDaysByAsset: { [a]: 0 },
    };
    const sma = runStrategyBacktest({
      dataset: dsCash,
      config: {
        ...DEFAULT_STRATEGY_CONFIG,
        kind: "trend_sma",
        smaDays: 20,
        rebalanceFreq: "monthly",
        defensiveAssetId: CASH_ASSET_ID,
      },
      capital,
      riskFreeAnnual: 0,
    })!;
    const smaSwitch = sma.rebalanceHistory.find((ev) => ev.turnover > 0)!;
    const smaPreRebal = sma.points.find((p) => p.date === smaSwitch.date)!.value / (1 - 0.01 * smaSwitch.turnover);
    expect(sma.rebalanceCount).toBe(1);
    expect(smaSwitch.turnover).toBeCloseTo(1, 8);
    expect(sma.totalCostsPaid).toBeCloseTo(smaPreRebal * 0.01, 6);
  });
});
