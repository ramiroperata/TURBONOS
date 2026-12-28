import { describe, expect, it } from "vitest";
import rofexFixture from "./fixtures/rofex_curve.json";
import rofexDefaults from "@/data/rofex_defaults.json";
import {
  ROFEX_CONTRACT_SIZE_USD,
  applyRofexOverrides,
  buildDollarLinkedBenchmarkCurve,
  buildFixedBenchmarkCurve,
  computeSyntheticDollarLinkedOpportunities,
  computeSyntheticFixedOpportunities,
  computeSyntheticTradeSizing,
  normalizeDollarLinkedPrice,
  parsePastedRofexCurve,
} from "@/engine/syntheticsEngine";
import { buildFuturesCurve } from "@/engine/futures/curve";
import type { BondCatalogItem, MarketQuote } from "@/types/turbonos";

/** Rueda de los precios: desde ahí se cuentan los días de los futuros. */
const PRICE_DATE = "2026-12-18";
const SETTLEMENT = "2026-12-21";
const SPOT = 1622.943;

const SAMPLE_CATALOG: BondCatalogItem[] = [
  {
    ticker: "D31M7",
    name: "LELINK 31/03/2027",
    type: "DOLLAR_LINKED",
    currency: "USD_LINKED_ARS",
    maturityDate: "2027-03-31",
    priceUnit: 100,
    cashflows: [{ date: "2027-03-31", usdAmount: 100 }],
  },
  {
    ticker: "D12M7",
    name: "LELINK 12/03/2027",
    type: "DOLLAR_LINKED",
    currency: "USD_LINKED_ARS",
    maturityDate: "2027-03-12",
    priceUnit: 100,
    cashflows: [{ date: "2027-03-12", usdAmount: 100 }],
  },
  {
    ticker: "T31Y7",
    name: "BONCAP 31/05/2027",
    type: "FIXED",
    currency: "ARS",
    maturityDate: "2027-05-31",
    priceUnit: 100,
    cashflows: [{ date: "2027-05-31", interest: 51.56, amortization: 100, amount: 151.56 }],
  },
  {
    ticker: "S29E7",
    name: "LECAP 29/01/2027",
    type: "FIXED",
    currency: "ARS",
    maturityDate: "2027-01-29",
    priceUnit: 100,
    cashflows: [{ date: "2027-01-29", interest: 11.68, amortization: 100, amount: 111.68 }],
  },
];

const SAMPLE_QUOTES: Record<string, MarketQuote> = {
  D31M7: { ticker: "D31M7", bid: 159800, ask: 159900, last: 159850, mid: 159850 },
  D12M7: { ticker: "D12M7", bid: 1598.2, ask: 1604.9, last: 1601.5, mid: 1601.55 },
  T31Y7: { ticker: "T31Y7", bid: 135.12, ask: 135.27, last: 135.2, mid: 135.195 },
  S29E7: { ticker: "S29E7", bid: 108.817, ask: 108.82, last: 108.82, mid: 108.8185 },
};

describe("syntheticsEngine", () => {
  it("normalizes Dollar-Linked quotes expressed per 100 VN vs 1 VN", () => {
    const norm100 = normalizeDollarLinkedPrice(159900, SPOT);
    expect(norm100.wasNormalized).toBe(true);
    expect(norm100.pricePerUsdVN).toBeCloseTo(1599, 4);

    const norm1 = normalizeDollarLinkedPrice(1604.9, SPOT);
    expect(norm1.wasNormalized).toBe(false);
    expect(norm1.pricePerUsdVN).toBeCloseTo(1604.9, 4);
  });

  it("computes DLR curve implied deval, TNA, TEA, TEM, and forward pass", () => {
    const curve = buildFuturesCurve({ futures: rofexFixture.futures, spot: SPOT, priceDateISO: PRICE_DATE })!.points;
    expect(curve.length).toBe(12);
    expect(curve[0].symbol).toBe("DLR/ENE27");
    expect(curve[0].directDevalPct).toBeCloseTo((1662 / SPOT - 1) * 100, 3);
    expect(curve[0].impliedTnaPct).toBeGreaterThan(20);
    expect(curve[0].days).toBe(42);
    expect(curve[0].impliedTeaPct).toBeGreaterThan(curve[0].impliedTnaPct!);
    expect(curve[0].monthlyForwardPassPct).toBeCloseTo(curve[0].impliedTemPct!, 6);
    expect(curve[1].monthlyForwardPassPct).toBeGreaterThan(1);
    expect(curve[1].monthlyForwardPassPct!).toBeLessThan(5);
  });

  it("el respaldo son cierres sin puntas: se usa el ajuste y la curva sube con el plazo", () => {
    const curve = buildFuturesCurve({ futures: rofexDefaults.futures, spot: SPOT, priceDateISO: PRICE_DATE })!.points;
    expect(curve.length).toBeGreaterThanOrEqual(6);
    for (const f of rofexDefaults.futures) expect([f.bid, f.ask]).toEqual([null, null]);
    for (let i = 1; i < curve.length; i++) expect(curve[i].settlement).toBeGreaterThan(curve[i - 1].settlement);
  });

  it("computes Mode A (Synthetic Fixed ARS) with exact match vs interpolated and commission drag", () => {
    const curve = buildFuturesCurve({ futures: rofexFixture.futures, spot: SPOT, priceDateISO: PRICE_DATE })!;
    const fixedBench = buildFixedBenchmarkCurve({
      catalog: SAMPLE_CATALOG,
      quotes: SAMPLE_QUOTES,
      settlementDateISO: SETTLEMENT,
      priceBasis: "executable",
    });

    const nearestGross = computeSyntheticFixedOpportunities({
      catalog: SAMPLE_CATALOG,
      quotes: SAMPLE_QUOTES,
      curve,
      fixedBenchmark: fixedBench,
      spotA3500: SPOT,
      settlementDateISO: SETTLEMENT,
      matchMode: "nearest",
      priceBasis: "executable",
      commissionBps: 0,
    });

    const d31m7 = nearestGross.find((r) => r.bondTicker === "D31M7")!;
    expect(d31m7.bondPriceWasNormalized).toBe(true);
    // El 24 de marzo y el feriado puente corren la fijación al 23: el contrato vence 8 días después.
    expect(d31m7.fxFixDate).toBe("2027-03-23");
    expect(d31m7.mismatchDays).toBe(8);
    expect(d31m7.futurePriceField).toBe("bid");
    expect(d31m7.futurePrice).toBe(1732);
    expect(d31m7.teaGrossPct).toBeCloseTo((Math.pow(1732 / 1599, 365 / 100) - 1) * 100, 4);

    const d12m7 = nearestGross.find((r) => r.bondTicker === "D12M7")!;
    expect(d12m7.bondPriceWasNormalized).toBe(false);
    expect(d12m7.fxFixDate).toBe("2027-03-09");
    expect(d12m7.mismatchDays).toBe(22);

    const interpNet = computeSyntheticFixedOpportunities({
      catalog: SAMPLE_CATALOG,
      quotes: SAMPLE_QUOTES,
      curve,
      fixedBenchmark: fixedBench,
      spotA3500: SPOT,
      settlementDateISO: SETTLEMENT,
      matchMode: "interpolated",
      priceBasis: "executable",
      commissionBps: 20,
    });

    const d12m7Interp = interpNet.find((r) => r.bondTicker === "D12M7")!;
    expect(d12m7Interp.isInterpolated).toBe(true);
    expect(d12m7Interp.futureMaturityDate).toBe("2027-03-31");
    expect(d12m7Interp.teaNetPct).toBeLessThan(d12m7Interp.teaGrossPct);
    expect(d12m7Interp.futurePrice).toBeGreaterThan(1694);
    expect(d12m7Interp.futurePrice).toBeLessThan(1732);
  });

  it("computes Mode B (Synthetic Dollar-Linked) and trade sizing with USD 1,000 contracts", () => {
    const curve = buildFuturesCurve({ futures: rofexFixture.futures, spot: SPOT, priceDateISO: PRICE_DATE })!;
    const dlBench = buildDollarLinkedBenchmarkCurve({
      catalog: SAMPLE_CATALOG,
      quotes: SAMPLE_QUOTES,
      curve,
      spotA3500: SPOT,
      settlementDateISO: SETTLEMENT,
      priceBasis: "executable",
    });

    const rows = computeSyntheticDollarLinkedOpportunities({
      catalog: SAMPLE_CATALOG,
      quotes: SAMPLE_QUOTES,
      curve,
      dlBenchmark: dlBench,
      spotA3500: SPOT,
      settlementDateISO: SETTLEMENT,
      matchMode: "nearest",
      priceBasis: "executable",
      commissionBps: 20,
    });

    const t31y7 = rows.find((r) => r.bondTicker === "T31Y7")!;
    expect(t31y7.futurePriceField).toBe("ask");
    expect(t31y7.futurePrice).toBe(1812);
    expect(t31y7.hedgeNotionalUsdPer100VN).toBeCloseTo(151.56 / 1812, 6);
    expect(t31y7.teaNetPct).toBeLessThan(t31y7.teaGrossPct);

    const sizing = computeSyntheticTradeSizing({
      row: t31y7,
      investmentArs: 10_000_000,
      marginPct: 18,
      commissionBps: 20,
    });
    expect(sizing.contractSizeUsd).toBe(ROFEX_CONTRACT_SIZE_USD);
    expect(sizing.futureDirection).toBe("BUY");
    expect(sizing.roundedContracts).toBe(Math.round(sizing.exactContracts));
    expect(sizing.estimatedMarginArs).toBeCloseTo(
      sizing.futuresNotionalArs * 0.18,
      2
    );
  });

  it("un bono directo que vence más de 31 días antes se compara por la reinversión que empata", () => {
    const curve = buildFuturesCurve({ futures: rofexFixture.futures, spot: SPOT, priceDateISO: PRICE_DATE })!;
    const point = (ticker: string, days: number) => ({ ticker, days, maturityDate: "", teaPct: 30, temPct: 2.2, priceUnit: 100 });
    const common = {
      catalog: SAMPLE_CATALOG,
      quotes: SAMPLE_QUOTES,
      curve,
      spotA3500: SPOT,
      settlementDateISO: SETTLEMENT,
      matchMode: "nearest",
      priceBasis: "mid",
      commissionBps: 0,
    } as const;
    const linked = (...fixedBenchmark: ReturnType<typeof point>[]) =>
      computeSyntheticFixedOpportunities({ ...common, fixedBenchmark }).find((r) => r.bondTicker === "D31M7")!;
    const letter = (...dlBenchmark: ReturnType<typeof point>[]) =>
      computeSyntheticDollarLinkedOpportunities({ ...common, dlBenchmark }).find((r) => r.bondTicker === "T31Y7")!;

    for (const [build, days] of [[linked, 100], [letter, 161]] as const) {
      expect(build(point("X", days)).days).toBe(days);
      for (const gap of [-31, 31]) expect(build(point("X", days + gap)).spreadBps, `${gap}`).not.toBeNull();
      // Vence antes: comprarlo y reinvertir a esa tasa termina con lo mismo que el sintético.
      const row = build(point("X", days - 32));
      expect([row.spreadBps, row.benchmarkTicker, row.benchmarkDaysDiff]).toEqual([null, "X", -32]);
      const grow = (teaPct: number, d: number) => Math.pow(1 + teaPct / 100, d / 365);
      expect(grow(30, days - 32) * grow(row.reinvestment!.teaPct, 32)).toBeCloseTo(grow(row.teaNetPct, days), 10);
      expect(Math.pow(1 + row.reinvestment!.temPct / 100, 12)).toBeCloseTo(1 + row.reinvestment!.teaPct / 100, 10);
      // Vence después: no hay nada que reinvertir.
      const later = build(point("X", days + 32));
      expect([later.spreadBps, later.benchmarkTeaPct, later.reinvestment]).toEqual([null, null, null]);
      // Entre dos, la tasa del plazo sale de la curva, aunque las dos estén lejos.
      const between = build(point("X", days - 50), point("Y", days + 60));
      expect([between.benchmarkLabel, between.reinvestment]).toEqual(["X–Y", null]);
      expect(between.spreadBps).not.toBeNull();
    }
  });

  it("applies overrides preserving spreads and parses Excel/Matriz pasted curves", () => {
    const pasted = parsePastedRofexCurve(
      "DLR/ENE27\t1.670,50\nFEB27;1705,25\nMar 27  1745.00\n2027-04\t1780"
    );
    expect(pasted.length).toBe(4);
    expect(pasted[0].symbol).toBe("DLR/ENE27");
    expect(pasted[0].settlement).toBeCloseTo(1670.5, 2);
    expect(pasted[1].symbol).toBe("DLR/FEB27");
    expect(pasted[1].settlement).toBeCloseTo(1705.25, 2);
    expect(pasted[2].symbol).toBe("DLR/MAR27");
    expect(pasted[2].settlement).toBeCloseTo(1745, 2);
    expect(pasted[3].symbol).toBe("DLR/ABR27");
    expect(pasted[3].settlement).toBeCloseTo(1780, 2);
    // Un solo precio no trae puntas, y no se inventan.
    for (const f of pasted) expect([f.bid, f.ask]).toEqual([null, null]);

    const applied = applyRofexOverrides(rofexFixture.futures, SPOT, {
      spotA3500: 1650,
      pricesBySymbol: { "DLR/ENE27": 1680 },
    });
    expect(applied.spotA3500).toBe(1650);
    expect(applied.isSpotOverridden).toBe(true);
    const ene = applied.futures.find((f) => f.symbol === "DLR/ENE27")!;
    expect(ene.settlement).toBe(1680);
    expect(ene.ask! - ene.bid!).toBeCloseTo(4, 4);
    expect(ene.isOverridden).toBe(true);
  });
});
