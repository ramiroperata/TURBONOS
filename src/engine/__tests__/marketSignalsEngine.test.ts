import { describe, expect, it } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import type {
  BondCatalogItem,
  HistoricalPoint,
  MarketQuote,
  RemDefaults,
  ScenarioAssumptions,
} from "@/types/turbonos";
import {
  computeRateShocks,
  createGlobalFromRem,
  priceChangeAtYield,
  valuateCatalog,
} from "../dcfEngine";
import { computeHistoricalBondStats } from "../historyEngine";
import {
  computeImpliedFxDispersion,
  computeLegislationSpreads,
  computeParityRatios,
  computeTargetYieldCompression,
  netNominalSwapGainPct,
  withCableFallbackQuotes,
} from "../marketSignalsEngine";

const catalog = catalogFile.bonds as BondCatalogItem[];
const rem = remDefaultsData as RemDefaults;
const globalScenario: ScenarioAssumptions = createGlobalFromRem(rem);
const VAL_DATE = "2026-12-18";

function q(ticker: string, px: number, volume: number | null = 1_000_000): MarketQuote {
  return { ticker, bid: px * 0.999, ask: px * 1.001, last: px, mid: px, volume };
}

describe("netNominalSwapGainPct", () => {
  it("reproduce el ejemplo GD35C→AL35C del manual (+7,09% en nominales)", () => {
    expect(netNominalSwapGainPct(67.49, 62.71, 0.25)!).toBeCloseTo(7.09, 1);
  });
});

describe("priceChangeAtYield y shocks ±200", () => {
  const flows = [
    { daysFromSettlement: 182, nominalAmount: 5 },
    { daysFromSettlement: 365, nominalAmount: 105 },
  ];
  it("da cero en la propia TIR y es convexo", () => {
    const base = flows[0].nominalAmount / Math.pow(1.1, 182 / 365) + 105 / 1.1;
    expect(priceChangeAtYield(flows, base, 10)!).toBeCloseTo(0, 6);
    const s = computeRateShocks(flows, base, 10)!;
    expect(s.minus200).toBeGreaterThan(s.minus100);
    expect(s.plus200).toBeLessThan(s.plus100);
    expect(s.minus200 + s.plus200).toBeGreaterThan(0); // convexidad
  });
});

describe("historyEngine ignora puntos simulados", () => {
  it("no calcula percentil ni VaR solo con serie de referencia", () => {
    const series: HistoricalPoint[] = Array.from({ length: 100 }, (_, i) => ({
      date: `2026-01-${String((i % 28) + 1).padStart(2, "0")}`,
      price: 100 - i * 0.1,
      yieldPct: i + 1,
      spreadVsCurveBps: 0,
      volumeArsM: 1000,
      isReal: false,
    }));
    const stats = computeHistoricalBondStats({
      ticker: "AL30",
      series,
      currentYield: 50,
      currentVolumeArsM: 2000,
      ggalVar95DailyPct: -4.2,
      source: "reference_seed",
    });
    expect(stats.realPoints).toBe(0);
    expect(stats.percentile1Y).toBeNull();
    expect(stats.var95DailyPct).toBeNull();
    expect(stats.relativeVolume20d).toBeNull();
  });
});

describe("señales de soberanos", () => {
  const baseQuotes: Record<string, MarketQuote> = {
    AL30: q("AL30", 86970),
    AL30D: q("AL30D", 52.95),
    AL30C: q("AL30C", 50.0),
    GD30: q("GD30", 89500),
    GD30D: q("GD30D", 54.3),
    GD30C: q("GD30C", 51.46),
    AL35D: q("AL35D", 66.0),
    GD35D: q("GD35D", 71.0),
    GD35C: q("GD35C", 67.49),
  };

  it("deriva la especie C faltante desde la D por canje y la marca", () => {
    const out = withCableFallbackQuotes(baseQuotes, catalog);
    expect(out.AL30C.isDerived).toBeUndefined();
    expect(out.AL35C.isDerived).toBe(true);
    expect(out.AL35C.last!).toBeCloseTo(66.0 * (50.0 / 52.95), 3);
    expect(withCableFallbackQuotes({}, catalog)).toEqual({});
  });

  it("calcula spread de legislación, paridades, compresión y dólar implícito", () => {
    const quotes = withCableFallbackQuotes(baseQuotes, catalog);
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

    const leg = computeLegislationSpreads({ valuations: vals });
    const p30 = leg.find((r) => r.arg === "AL30")!;
    expect(p30.priceSpreadPct).toBeCloseTo((51.46 / 50.0 - 1) * 100, 6);
    // La señal se mide en TIR: la prima de 2,92% en precio de GD30 (corto) son ~210 pb,
    // más que los ~183 pb de AL35/GD35 aunque ahí la prima en precio sea 8,29%. Con el
    // criterio viejo (% de precio) AL30 daba "a Ley NY" y AL35 "a Ley ARG".
    expect(p30.tirSpreadBps!).toBeGreaterThan(150);
    expect(p30.signal).toBe("to_arg");
    expect(p30.percentile).toBeNull();
    const p35 = leg.find((r) => r.arg === "AL35")!;
    expect(p35.priceSpreadPct).toBeGreaterThan(p30.priceSpreadPct);
    expect(p30.tirSpreadBps!).toBeGreaterThan(p35.tirSpreadBps!);
    expect(p35.signal).toBe("to_arg");
    const tight = computeLegislationSpreads({
      valuations: vals,
      thresholds: { toArgBps: 400, toNyBps: 200 },
    });
    expect(tight.find((r) => r.arg === "AL35")!.signal).toBe("to_ny");
    expect(tight.find((r) => r.arg === "AL30")!.signal).toBe("neutral");

    const ratios = computeParityRatios(vals);
    const r = ratios.find((x) => x.a === "GD30" && x.b === "GD35")!;
    expect(r.priceRatio).toBeCloseTo(51.46 / 67.49, 6);
    // GD30 ya amortizó capital: su ratio de paridad es mayor que el de precios.
    expect(r.parityRatio).toBeGreaterThan(r.priceRatio);

    const comp = computeTargetYieldCompression(vals, [10, 8]);
    const gd35 = comp.find((x) => x.ticker === "GD35")!;
    expect(gd35.returnsPct[1]!).toBeGreaterThan(gd35.returnsPct[0]!);
    const gd30 = comp.find((x) => x.ticker === "GD30")!;
    expect(gd35.returnsPct[1]!).toBeGreaterThan(gd30.returnsPct[1]!);

    const fx = computeImpliedFxDispersion(quotes, catalog);
    const al30 = fx.rows.find((x) => x.ticker === "AL30")!;
    expect(al30.mep!).toBeCloseTo(86970 / 52.95, 4);
    expect(al30.ccl!).toBeCloseTo(86970 / 50.0, 4);
    expect(fx.cheapestMep).toBe("AL30");
  });
});
