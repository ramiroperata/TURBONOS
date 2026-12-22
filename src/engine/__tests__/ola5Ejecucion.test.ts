import { describe, expect, it } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import type {
  BondCatalogItem,
  BondValuation,
  LiveFxSnapshot,
  MarketQuote,
  RemDefaults,
} from "@/types/turbonos";
import {
  computeImpliedTEA,
  createGlobalFromRem,
  diffDays30_360,
  valuateCatalog,
} from "../dcfEngine";
import { simulateBondSwitch } from "../executionEngine";
import { buildPreTradeChecklist, computeCiVs24, computeCiVs24Breakevens } from "../decisionEngine";
import { computeNetYield, DEFAULT_TAX_PROFILE } from "../taxEngine";
import { buildCalculatorContext, computeCalculatorSnapshot } from "../bondCalculator";
import { computeMaturitiesAnalytics } from "../maturityEngine";
import { computePortfolioLedgerAnalytics } from "../portfolioEngine";
import { computePortfolioRiskAnalysis } from "../portfolioRiskEngine";
import { computeSyntheticTradeSizing } from "../syntheticsEngine";
import { computeRollDown } from "../curveAnalyticsEngine";

const catalog = catalogFile.bonds as BondCatalogItem[];
const rem = remDefaultsData as RemDefaults;
const globalScenario = createGlobalFromRem(rem);
const VAL_DATE = "2026-12-18";

const liveFx: LiveFxSnapshot = {
  mep: 1642,
  ccl: 1739,
  canjePct: 5.9,
  brechaMepPct: null,
  brechaCclPct: null,
  mepPctChange: null,
  cclPctChange: null,
  sourceTicker: "AL30",
};

function q(ticker: string, px: number, volume: number | null = 1_000_000): MarketQuote {
  return { ticker, bid: px * 0.999, ask: px * 1.001, last: px, mid: px, volume };
}

// Cotizaciones sintéticas: 2% debajo del VP de cada bono en pesos (y soberanos reales).
const pvVals = valuateCatalog({
  catalog,
  rem,
  globalScenario,
  overridesByTicker: {},
  quotes: {},
  priceMode: "mid",
  valuationDateISO: VAL_DATE,
  usdPriceBasis: "ccl",
});
const quotes: Record<string, MarketQuote> = {
  AL30: q("AL30", 86970),
  AL30D: q("AL30D", 52.95),
  AL30C: q("AL30C", 50.0),
  GD30: q("GD30", 89500),
  GD30D: q("GD30D", 54.3),
  GD30C: q("GD30C", 51.46),
  GD35D: q("GD35D", 71.0),
  GD35C: q("GD35C", 67.49),
};
for (const v of pvVals) {
  if (v.displayCurrency === "ARS" && v.presentValue > 0 && !quotes[v.bond.ticker]) {
    quotes[v.bond.ticker] = q(v.bond.ticker, v.presentValue * 0.98);
  }
}
const vals = valuateCatalog({
  catalog,
  rem,
  globalScenario,
  overridesByTicker: {},
  quotes,
  priceMode: "mid",
  valuationDateISO: VAL_DATE,
  usdPriceBasis: "ccl",
});
const val = (t: string) => vals.find((v) => v.bond.ticker === t)! as BondValuation;
const costs = { brokerFeeBps: 50, bymaFeeBps: 5, shortBorrowTnaPct: 0, shortHorizonDays: 30 };

describe("switch", () => {
  it("el pickup neto descuenta también la comisión de venta", () => {
    const sellVal = val("T30J7");
    const buyVal = val("T31Y7");
    const r = simulateBondSwitch({
      sellVal,
      buyVal,
      nominalSellVN: 100_000,
      costs,
      liveFx,
      sizingMode: "cash_neutral",
    })!;
    const sellNetYield = computeImpliedTEA(sellVal.projectedFlows, r.sellBidNet)!;
    const buyNetYield = computeImpliedTEA(buyVal.projectedFlows, r.buyAskNet)!;
    expect(r.yieldPickupNetBps!).toBeCloseTo((buyNetYield - sellNetYield) * 100, 6);
    const buyOnlyBps = (buyNetYield - computeImpliedTEA(sellVal.projectedFlows, r.sellBidGross)!) * 100;
    expect(r.yieldPickupNetBps!).toBeLessThan(buyOnlyBps);
  });

  it("entre familias distintas compara TEA nominal con TEA nominal", () => {
    const sellVal = val("TZX27");
    const buyVal = val("T30J7");
    const r = simulateBondSwitch({
      sellVal,
      buyVal,
      nominalSellVN: 100_000,
      costs,
      liveFx,
      sizingMode: "cash_neutral",
    })!;
    expect(r.yieldMetricLabel).toBe("TIR (TEA)");
    const sellTea = computeImpliedTEA(sellVal.projectedFlows, r.sellBidGross)!;
    const buyTea = computeImpliedTEA(buyVal.projectedFlows, r.buyAskGross)!;
    expect(r.yieldPickupGrossBps!).toBeCloseTo((buyTea - sellTea) * 100, 6);
    // Con la TIR real del CER el "pickup" salía inflado en la inflación esperada.
    expect(Math.abs(r.yieldPickupGrossBps! - (buyTea - sellVal.realTIR!) * 100)).toBeGreaterThan(500);
  });
});

describe("CI vs 24 hs", () => {
  it("en vender CI el spread es positivo cuando conviene y usa bid CI / ask 24", () => {
    const r = computeCiVs24({ priceCI: 1000, price24: 1000.1, days: 1, costPerLegPct: 0, caucionTnaPct: 25 })!;
    expect(r.direction).toBe("sell_ci");
    expect(r.spreadVsCaucionBps!).toBeGreaterThan(0);
    expect(r.spreadVsCaucionBps!).toBeCloseTo((25 - r.reverseCostTnaPct) * 100, 6);

    // Con puntas reales el inverso se ejecuta peor (bid CI < ask CI, ask 24 > bid 24).
    const withLegs = computeCiVs24({
      priceCI: 1000,
      price24: 1000.1,
      days: 1,
      costPerLegPct: 0,
      caucionTnaPct: 25,
      priceCIBid: 999.9,
      price24Ask: 1000.2,
    })!;
    expect(withLegs.reverseCostTnaPct).toBeGreaterThan(r.reverseCostTnaPct);
  });

  it("el costo de la caución puede eliminar un arbitraje marginal", () => {
    const base = { priceCI: 1000, price24: 1000.75, days: 1, costPerLegPct: 0, caucionTnaPct: 25 };
    expect(computeCiVs24(base)!.direction).toBe("buy_ci");
    expect(computeCiVs24({ ...base, caucionCostTnaPct: 5 })!.direction).toBe("none");
    const be0 = computeCiVs24Breakevens({ price24: 1000, days: 1, costPerLegPct: 0.1, caucionTnaPct: 25 })!;
    const be1 = computeCiVs24Breakevens({
      price24: 1000,
      days: 1,
      costPerLegPct: 0.1,
      caucionTnaPct: 25,
      caucionCostTnaPct: 1,
    })!;
    expect(be1.maxBuyPriceCI).toBeLessThan(be0.maxBuyPriceCI);
    expect(be1.minSellPriceCI).toBeGreaterThan(be0.minSellPriceCI);
  });

  it("el margen tomador encarece comprar CI fondeado y no toca vender CI colocando", () => {
    const buy = { priceCI: 1000, price24: 1000.75, days: 1, costPerLegPct: 0, caucionTnaPct: 25 };
    const buy0 = computeCiVs24(buy)!;
    const buy1 = computeCiVs24({ ...buy, caucionTakerMarginPct: 1.5 })!;
    expect(buy1.direction).toBe("buy_ci");
    expect(buy0.spreadVsCaucionBps! - buy1.spreadVsCaucionBps!).toBeCloseTo(150, 6);
    expect(computeCiVs24({ ...buy, caucionTakerMarginPct: 5 })!.direction).toBe("none");

    const sell = { ...buy, price24: 1000.1 };
    const sell1 = computeCiVs24({ ...sell, caucionTakerMarginPct: 5 })!;
    expect(sell1.direction).toBe("sell_ci");
    expect(sell1.spreadVsCaucionBps).toBeCloseTo(computeCiVs24(sell)!.spreadVsCaucionBps!, 9);

    const be = { price24: 1000, days: 1, costPerLegPct: 0.1, caucionTnaPct: 25 };
    const be0 = computeCiVs24Breakevens(be)!;
    const be1 = computeCiVs24Breakevens({ ...be, caucionTakerMarginPct: 1.5 })!;
    expect(be1.maxBuyPriceCI).toBeLessThan(be0.maxBuyPriceCI);
    expect(be1.minSellPriceCI).toBe(be0.minSellPriceCI);
    expect(be1.parityPriceCI).toBe(be0.parityPriceCI);
  });
});

describe("checklist", () => {
  it("el umbral de volumen se lleva a USD en especies D/C", () => {
    // 1.000.000 VN de AL30C a 50 = USD 500 mil: líquido (≫ ARS 50 M / MEP ≈ USD 30 mil).
    const sellVal = val("AL30");
    const buyVal = val("GD30");
    const result = simulateBondSwitch({
      sellVal,
      buyVal,
      nominalSellVN: 1000,
      costs,
      liveFx,
      sizingMode: "cash_neutral",
    })!;
    const items = buildPreTradeChecklist({
      result,
      sellVal,
      buyVal,
      canjePct: 5.9,
      isHoliday: false,
      now: new Date("2026-12-18T15:00:00Z"),
      fxMep: 1642,
    });
    expect(sellVal.displayCurrency).toBe("USD");
    expect(items.find((i) => i.id === "liquidez")!.detail).not.toMatch(/Poco volumen/);
  });
});

describe("impuestos", () => {
  it("la caución admite tratamiento exento o por escala (el cedular está derogado)", () => {
    const escala = computeNetYield(30, "caucion", DEFAULT_TAX_PROFILE);
    const exenta = computeNetYield(30, "caucion", { ...DEFAULT_TAX_PROFILE, caucionTreatment: "exenta" });
    expect(escala.netYieldPct).toBeCloseTo(30 * 0.65 - 0.75, 6);
    expect(exenta.netYieldPct).toBeCloseTo(30 - 0.75, 6);
  });
});

describe("calculadora", () => {
  it("sin solución de TIR no muestra 0%: marca yieldSolved = false", () => {
    // Bono con varios flujos (en un bullet la fórmula cerrada siempre tiene solución).
    const v = val("TX28");
    const ctx = buildCalculatorContext({ valuation: v, rem, globalScenario, species: "ars", quotes, liveFx });
    const ok = computeCalculatorSnapshot({
      context: ctx,
      input: { inputMode: "price", pricePer100: ctx.marketPriceForSpecies },
      nominalVN: 1000,
      usdYieldConvention: "tea",
    });
    expect(ok.yieldSolved).toBe(true);
    const absurd = computeCalculatorSnapshot({
      context: ctx,
      input: { inputMode: "price", pricePer100: ctx.marketPriceForSpecies * 1000 },
      nominalVN: 1000,
      usdYieldConvention: "tea",
    });
    expect(absurd.yieldSolved).toBe(false);
    expect(absurd.modifiedDuration).toBeNull();
  });

  it("la especie ARS de un bono USD usa el tipo de cambio del propio par", () => {
    const v = val("GD30");
    const ctx = buildCalculatorContext({ valuation: v, rem, globalScenario, species: "ars", quotes, liveFx });
    expect(ctx.fxApplied!).toBeCloseTo(89500 / 54.3, 4);
    expect(ctx.fxApplied!).not.toBeCloseTo(liveFx.mep!, 0);
  });

  it("usa la misma punta que la tabla (mid), no el último operado", () => {
    const v = val("T30J7");
    const ctx = buildCalculatorContext({
      valuation: v,
      rem,
      globalScenario,
      species: "ars",
      quotes: { ...quotes, T30J7: { ...quotes.T30J7, last: quotes.T30J7.mid! * 0.9 } },
      liveFx,
    });
    expect(ctx.marketPriceForSpecies).toBeCloseTo(quotes.T30J7.mid!, 6);
  });
});

describe("corrido 30/360", () => {
  it("AL30 (30/360) devenga con días 30/360", () => {
    const v = val("AL30");
    const next = v.bond.cashflows[0];
    const prev = "2026-07-09";
    const frac = diffDays30_360(prev, v.settlementDate) / diffDays30_360(prev, next.date);
    // accruedInterest está en la moneda de la especie (USD por 100 VN).
    expect(v.accruedInterest!).toBeCloseTo((next.interest ?? 0) * frac, 6);
  });
});

describe("vencimientos", () => {
  it("el residual de CER y DL no queda clavado en 100%", () => {
    const m = computeMaturitiesAnalytics({
      catalog,
      valuations: vals,
      outstandingVnoUsdM: {},
      valuationDateISO: VAL_DATE,
      lawFilter: "ALL",
    });
    const tx28 = m.scheduleRows.filter((r) => r.ticker === "TX28");
    expect(tx28.length).toBeGreaterThan(1);
    const last = tx28[tx28.length - 1];
    expect(last.residualPct).toBeLessThan(tx28[0].residualPct);
  });
});

describe("cartera", () => {
  it("el retorno total se mide sobre el capital aportado y avisa ventas en exceso", () => {
    const px = val("T30J7").marketPrice!;
    const ledger = computePortfolioLedgerAnalytics({
      trades: [
        { id: "1", date: "2026-11-02", side: "BUY", ticker: "T30J7", species: "ars", nominalVN: 1_000_000, pricePer100: px * 0.97, feePct: 0, fxMepAtTrade: 1600 },
        { id: "2", date: "2026-12-01", side: "SELL", ticker: "T30J7", species: "ars", nominalVN: 950_000, pricePer100: px, feePct: 0, fxMepAtTrade: 1640 },
        { id: "3", date: "2026-12-10", side: "SELL", ticker: "T30J7", species: "ars", nominalVN: 100_000, pricePer100: px, feePct: 0, fxMepAtTrade: 1640 },
      ],
      legacyPositions: [],
      valuations: vals,
      quotes,
      liveFx,
      valuationDateISO: VAL_DATE,
    });
    // Ganó ~3% sobre lo invertido: antes dividía por el costo de lo que quedó abierto (0).
    expect(ledger.totalReturnArsPct!).toBeGreaterThan(2);
    expect(ledger.totalReturnArsPct!).toBeLessThan(4);
    expect(ledger.oversoldTrades).toEqual([{ date: "2026-12-10", ticker: "T30J7", excessVN: 50_000 }]);
  });
});

describe("estrés de cartera", () => {
  const holding = (t: string, valueArs: number) => {
    const v = val(t);
    return {
      position: { id: t, ticker: t, species: "ars" as const, nominalVN: 1 },
      bondName: v.bond.name,
      familyLabel: v.bond.type,
      currency: "ARS" as const,
      pricePer100: v.marketPrice,
      marketValueArs: valueArs,
      marketValueUsd: valueArs / 1642,
      costValueArs: null,
      costValueUsd: null,
      unrealizedPnlArs: null,
      unrealizedPnlPct: null,
      unrealizedPnlUsd: null,
      unrealizedPnlUsdPct: null,
      avgCostPriceNative: null,
      avgFxMep: null,
      firstBuyDate: null,
      isFromTrades: true,
      weightPct: 0,
      modifiedDuration: v.modifiedDuration,
      dv01Ars: 1,
      dv01Usd: 0,
      nativeYieldPct: null,
      nativeYieldLabel: "",
    } as unknown as Parameters<typeof computePortfolioRiskAnalysis>[0]["holdings"][number];
  };

  const stressPnl = (ticker: string, id: string) =>
    computePortfolioRiskAnalysis({
      holdings: [holding(ticker, 1_000_000)],
      valuations: vals,
      liveFx,
      globalScenario,
    }).stressScenarios.find((x) => x.id === id)!.pnlArs;

  it("inflación +2 pp con tasa real constante: CER neutro, tasa fija pierde", () => {
    expect(stressPnl("TZX27", "infl_plus_2pp")).toBe(0);
    expect(stressPnl("T30J7", "infl_plus_2pp")).toBeLessThan(-50_000);
  });

  it("tasa +500 pb: un TAMAR pierde mucho menos que una tasa fija de igual plazo", () => {
    const tamar = vals.find((v) => v.bond.type === "TAMAR" && v.marketPrice !== null)!;
    expect(Math.abs(stressPnl(tamar.bond.ticker, "ars_rates_plus_500"))).toBeLessThan(
      Math.abs(stressPnl("T30J7", "ars_rates_plus_500"))
    );
    const risk = computePortfolioRiskAnalysis({
      holdings: [holding("T30J7", 1_000_000)],
      valuations: vals,
      liveFx,
      globalScenario,
    });
    expect(risk.hedges.cerDv01RefNominalVN).toBeNull(); // sin CER en cartera no hay cobertura CER
    expect(risk.hedges.arsDv01RefNominalVN!).toBeGreaterThan(0);
  });
});

describe("sintéticos", () => {
  it("la garantía tiene costo de oportunidad y el Modo B informa el resultado en USD", () => {
    const base = {
      bondTicker: "T30J7",
      bondName: "",
      maturityDate: "2027-06-30",
      days: 194,
      futureLabel: "",
      futureSymbol: "DLR/JUN27",
      futureMaturityDate: "2027-06-30",
      mismatchDays: 0,
      isInterpolated: false,
      bondPriceRaw: 100,
      bondPriceUnit: 100,
      bondPriceWasNormalized: false,
      bondPriceField: "ask" as const,
      bondFinalPayoffPer100VN: 115,
      futurePrice: 1800,
      futurePriceField: "ask" as const,
      teaGrossPct: 0,
      temGrossPct: 0,
      tnaGrossPct: 0,
      teaNetPct: 0,
      temNetPct: 0,
      tnaNetPct: 0,
      benchmarkLabel: "",
      benchmarkTicker: null,
      benchmarkTeaPct: null,
      benchmarkTemPct: null,
      benchmarkDaysDiff: null,
      spreadBps: null,
      hedgeNotionalUsdPer100VN: 115 / 1800,
      spotA3500: 1600,
    };
    const noCost = computeSyntheticTradeSizing({
      row: { ...base, mode: "SYNTHETIC_DL" },
      investmentArs: 10_000_000,
      marginPct: 18,
      commissionBps: 0,
    });
    const withCost = computeSyntheticTradeSizing({
      row: { ...base, mode: "SYNTHETIC_DL" },
      investmentArs: 10_000_000,
      marginPct: 18,
      commissionBps: 0,
      collateralTnaPct: 30,
    });
    expect(noCost.collateralCostArs).toBe(0);
    expect(withCost.collateralCostArs).toBeGreaterThan(0);
    expect(withCost.projectedProfitArs).toBeLessThan(noCost.projectedProfitArs);
    // USD: 10 M ARS a 1600 = USD 6.250; cobra 11,5 M ARS / 1800 = USD 6.389.
    expect(noCost.projectedProfitUsd!).toBeCloseTo(11_500_000 / 1800 - 10_000_000 / 1600, 0);
  });
});

describe("roll-down", () => {
  it("ajusta la curva con los bonos cortos aunque no entren en la tabla", () => {
    const rows = computeRollDown(vals, 90);
    const fixedTickers = rows.map((r) => r.ticker);
    // Ningún bono que vence antes del horizonte aparece, pero los demás sí.
    expect(fixedTickers).not.toContain("S29E7");
    expect(rows.every((r) => Number.isFinite(r.horizonYieldPct))).toBe(true);
  });
});
