import { describe, expect, it } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import corporateFile from "@/data/corporate_bonds_catalog.json";
import remJson from "@/data/rem_defaults.json";
import { buildCalculatorContext, computeCalculatorSnapshot, computeSensitivityGrid } from "@/engine/bondCalculator";
import { fixedRateRisePct } from "@/engine/bondShocks";
import { createGlobalFromRem, valuateCatalog } from "@/engine/dcfEngine";
import { computeCorporateBondsRows } from "@/engine/ecosystemEngine";
import { atPutHorizon } from "@/engine/putHorizon";
import { corporateBondsWithSchedule } from "@/lib/corporateBonds";
import type {
  ArsYieldMetric, BondCatalogItem, BondValuation, CorporateBondItem, LiveFxSnapshot, MarketQuote, RemDefaults, UsdYieldConvention,
} from "@/types/turbonos";

const DATE = "2026-12-22";
const rem = remJson as RemDefaults;
const globalScenario = createGlobalFromRem(rem);
const liveFx = { mep: 1500, ccl: 1590 } as LiveFxSnapshot;
const corporates = (corporateFile as { bonds: unknown[] }).bonds as CorporateBondItem[];

const quotesOf = (prices: Record<string, number>): Record<string, MarketQuote> =>
  Object.fromEntries(Object.entries(prices).map(([ticker, p]) => [ticker, { ticker, bid: p, ask: p, last: p, mid: p, volume: 1e6 } as MarketQuote]));
const valuate = (catalog: BondCatalogItem[], quotes: Record<string, MarketQuote>) =>
  valuateCatalog({ catalog, rem, globalScenario, overridesByTicker: {}, quotes, priceMode: "mid", valuationDateISO: DATE, usdPriceBasis: "mep" });

/** Fila de +100 pb de la calculadora, que es contra lo que se compara la columna de las tablas. */
function calculatorUp100(
  valuation: BondValuation, quotes: Record<string, MarketQuote>, species: "ars" | "mep",
  usdYieldConvention: UsdYieldConvention, arsYieldMetric: ArsYieldMetric = "tea"
) {
  const context = buildCalculatorContext({ valuation, rem, globalScenario, species, quotes, liveFx });
  const snapshot = computeCalculatorSnapshot({
    context, input: { inputMode: "price", pricePer100: valuation.marketPrice! }, nominalVN: 100, usdYieldConvention, arsYieldMetric,
  });
  const row = computeSensitivityGrid({ snapshot, pricingFlows: context.pricingFlows, mode: "yield", stepBps: 100, stepPricePct: 5 })[5];
  return { snapshot, row };
}

describe("cambio de precio si la tasa sube 100 pb", () => {
  // Precios medios del 22/12/2026 (Data912).
  const quotes = quotesOf({ T15E7: 158.6345, S29E7: 108.9545, S16A7: 101.31, T30J7: 135.83, S16L7: 103.185, S31G7: 102.415, TY30P: 102.05 });
  const valuations = valuate((catalogFile as unknown as { bonds: BondCatalogItem[] }).bonds, quotes);
  const by = (ticker: string) => valuations.find((v) => v.bond.ticker === ticker)!;

  it.each(["T15E7", "S29E7", "S16A7", "T30J7", "S16L7", "S31G7"])("%s: la tabla da lo mismo que la calculadora, en TNA y en TEA", (ticker) => {
    for (const metric of ["tna", "tea"] as const) {
      const { row } = calculatorUp100(by(ticker), quotes, "ars", "tea", metric);
      expect(fixedRateRisePct(by(ticker), metric)).toBeCloseTo(row.deltaPricePct, 6);
    }
  });

  it("100 pb de TNA mueven más que 100 pb de TEA, y con TEM en pantalla la suba se mide en TNA", () => {
    const v = by("S31G7");
    expect(fixedRateRisePct(v, "tna")!).toBeLessThan(fixedRateRisePct(v, "tea")!);
    expect(fixedRateRisePct(v, "tem")).toBe(fixedRateRisePct(v, "tna"));
  });

  it("un bono con put cae según su duration efectiva, no según la de 2030", () => {
    const put = atPutHorizon(by("TY30P"));
    // La opción suma convexidad: con 100 pb cae algo menos que la duration, que se mide con 10 pb.
    expect(fixedRateRisePct(put, "tea")!).toBeGreaterThan(-put.modifiedDuration!);
    expect(fixedRateRisePct(put, "tea")!).toBeLessThan(-put.modifiedDuration! * 0.9);
    expect(fixedRateRisePct(put, "tea")!).toBeGreaterThan(-by("TY30P").modifiedDuration!);
  });

  it("sin precio no hay cambio de precio", () => {
    expect(fixedRateRisePct(by("S16F7"), "tna")).toBeNull();
  });

  it.each(["tea", "sa"] as const)("ONs: la tabla da lo mismo que la calculadora (%s)", (convention) => {
    const priced = quotesOf(Object.fromEntries(corporates.flatMap((c) => (c.tickerMEP ? [[c.tickerMEP, 101]] : []))));
    const rows = computeCorporateBondsRows({
      catalog: corporates, corpQuotes: priced, ustCurve: [{ years: 5, label: "5Y", yieldPct: 4 }],
      usdPriceBasis: "mep", usdYieldConvention: convention, valuationDateISO: DATE, fxMep: 1500,
    });
    const items = valuate(corporateBondsWithSchedule(corporates), priced);
    const compared = rows.filter((r) => r.rateRisePct !== null);
    expect(compared.length).toBeGreaterThan(40);
    for (const r of compared) {
      const { row } = calculatorUp100(items.find((v) => v.bond.ticker === r.item.ticker)!, priced, "mep", convention);
      expect(r.rateRisePct, r.item.ticker).toBeCloseTo(row.deltaPricePct, 6);
    }
  });

  it("la calculadora da el % de la fórmula: −duration modificada × cambio de TEA", () => {
    const { snapshot, row } = calculatorUp100(by("S31G7"), quotes, "ars", "tea", "tna");
    expect(row.approxPricePct).toBeCloseTo(-snapshot.modifiedDuration! * (row.yieldTeaPct - snapshot.yieldTeaPct), 8);
    expect(row.approxPricePct).toBeLessThan(row.deltaPricePct);
  });
});
