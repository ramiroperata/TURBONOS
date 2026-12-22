import { describe, expect, it } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import type { BondCatalogItem, MarketQuote, RemDefaults, UstCurvePoint } from "@/types/turbonos";
import { parseTreasuryCurve } from "@/lib/ustCurve";
import { bootstrapUstZeroCurve, computeZSpreads } from "../curveAnalyticsEngine";
import { createGlobalFromRem, valuateCatalog } from "../dcfEngine";
import { computeImpliedDefaultAnalysis } from "../defaultProbabilityEngine";
import { computeSovereignUstSpreads, interpolateUstYield, semiannualToTeaPct, weightedAverageLife } from "../ecosystemEngine";
import { OLD_STATIC_UST, TREASURY_CSV } from "./fixtures/ustCurves";

const OFFICIAL: UstCurvePoint[] = parseTreasuryCurve(TREASURY_CSV)?.points ?? [];

const q = (t: string, px: number): MarketQuote => ({ ticker: t, bid: px * 0.999, ask: px * 1.001, last: px, mid: px, volume: 1e6 });
const rem = remDefaultsData as RemDefaults;
const vals = valuateCatalog({
  catalog: catalogFile.bonds as BondCatalogItem[],
  rem,
  globalScenario: createGlobalFromRem(rem),
  overridesByTicker: {},
  quotes: { GD30C: q("GD30C", 51.46), GD35C: q("GD35C", 67.49), GD38C: q("GD38C", 70), GD41C: q("GD41C", 63) },
  priceMode: "mid",
  valuationDateISO: "2026-12-18",
  usdPriceBasis: "ccl",
});
const TICKERS = ["GD30", "GD35", "GD38", "GD41"];

describe("curva fija vieja vs curva oficial del 21/12/2026", () => {
  it("el spread baja exactamente lo que subió el Treasury a la vida promedio del bono", () => {
    const before = computeSovereignUstSpreads(vals, OLD_STATIC_UST, "sa");
    const after = computeSovereignUstSpreads(vals, OFFICIAL, "sa");
    for (const t of TICKERS) {
      const flows = vals.find((v) => v.bond.ticker === t)!.projectedFlows;
      const life = weightedAverageLife(flows.map((f) => ({ ...f, principal: f.nominalPrincipal })))!;
      const ustMoveBps = (interpolateUstYield(OFFICIAL, life) - interpolateUstYield(OLD_STATIC_UST, life)) * 100;
      expect(ustMoveBps).toBeGreaterThan(50);
      expect(Math.abs(before[t].spreadOverUstBps - after[t].spreadOverUstBps - ustMoveBps)).toBeLessThanOrEqual(1);
    }
  });

  it("en TEA el Treasury semestral también se pasa a TEA", () => {
    const tea = computeSovereignUstSpreads(vals, OFFICIAL, "tea").GD35;
    const sa = computeSovereignUstSpreads(vals, OFFICIAL, "sa").GD35;
    expect(tea.ustYieldPct).toBeCloseTo(semiannualToTeaPct(sa.ustYieldPct), 1);
    expect(tea.ustYieldPct).toBeGreaterThan(sa.ustYieldPct);
  });

  it("el Z-spread baja entre 50 y 80 pb, en línea con la suba de tasas cero", () => {
    const before = computeZSpreads(vals, OLD_STATIC_UST);
    const after = computeZSpreads(vals, OFFICIAL);
    for (const t of TICKERS) {
      expect(before[t] - after[t]).toBeGreaterThan(50);
      expect(before[t] - after[t]).toBeLessThan(80);
    }
  });

  it("la PD implícita baja: más tasa libre de riesgo, menos spread que explicar", () => {
    const pd = (ustCurve: UstCurvePoint[]) =>
      computeImpliedDefaultAnalysis({ valuations: vals, ustCurve, recoveryPct: 35 }).summary.pd5yNyPct ?? NaN;
    const drop = pd(OLD_STATIC_UST) - pd(OFFICIAL);
    expect(drop).toBeGreaterThan(1);
    expect(drop).toBeLessThan(5);
  });
});

describe("bootstrap de la curva par oficial", () => {
  it("cada nodo de 2 a 30 años reprecia a 100 un bono a la par", () => {
    const zero = bootstrapUstZeroCurve(OFFICIAL);
    const df = (years: number) => {
      const z = zero.find((p) => p.years === years);
      return Math.pow(1 + (z?.zeroTeaPct ?? NaN) / 100, -years);
    };
    for (const node of OFFICIAL.filter((p) => p.years >= 2)) {
      let price = 100 * df(node.years);
      for (let n = 1; n <= node.years * 2; n++) price += (node.yieldPct / 2) * df(n / 2);
      expect(price, node.label).toBeCloseTo(100, 8);
    }
  });

  it("agregar u omitir nodos de menos de 6 meses no cambia la curva cero ni la PD", () => {
    const without = OFFICIAL.filter((p) => p.years >= 0.5);
    expect(without.length).toBeLessThan(OFFICIAL.length);
    expect(bootstrapUstZeroCurve(without)).toEqual(bootstrapUstZeroCurve(OFFICIAL));
  });

  it("si falta el nodo de 6 meses interpola entre sus vecinos y sigue siendo finita", () => {
    const zero = bootstrapUstZeroCurve(OFFICIAL.filter((p) => p.years !== 0.5));
    expect(zero).toHaveLength(60);
    expect(zero[0].zeroTeaPct).toBeCloseTo(bootstrapUstZeroCurve(OFFICIAL)[0].zeroTeaPct, 0);
    expect(zero.every((p) => Number.isFinite(p.zeroTeaPct))).toBe(true);
  });
});
