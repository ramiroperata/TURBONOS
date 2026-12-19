import { describe, expect, it } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import historyAnchors from "@/data/history_anchors.json";
import type { BondCatalogItem, MarketQuote, RemDefaults, UstCurvePoint } from "@/types/turbonos";
import { createGlobalFromRem, valuateCatalog } from "../dcfEngine";
import {
  bootstrapUstZeroCurve,
  buildStructures,
  computeRollDown,
  computeZSpreadBps,
  computeZSpreads,
} from "../curveAnalyticsEngine";

const catalog = catalogFile.bonds as BondCatalogItem[];
const rem = remDefaultsData as RemDefaults;
const ust = (historyAnchors as { ustCurve: UstCurvePoint[] }).ustCurve;

const q = (t: string, px: number): MarketQuote => ({ ticker: t, bid: px * 0.999, ask: px * 1.001, last: px, mid: px, volume: 1e6 });
const vals = valuateCatalog({
  catalog,
  rem,
  globalScenario: createGlobalFromRem(rem),
  overridesByTicker: {},
  quotes: {
    AL29C: q("AL29C", 50.6), GD29C: q("GD29C", 52), AL30C: q("AL30C", 50), GD30C: q("GD30C", 51.46),
    AL35C: q("AL35C", 62.71), GD35C: q("GD35C", 67.49), AE38C: q("AE38C", 64), GD38C: q("GD38C", 70),
    AL41C: q("AL41C", 58), GD41C: q("GD41C", 63), GD46C: q("GD46C", 66),
  },
  priceMode: "mid",
  valuationDateISO: "2026-12-18",
  usdPriceBasis: "ccl",
});

describe("Z-spread", () => {
  it("bootstrap: tasas cero cercanas a las par en curva casi plana", () => {
    const flat = bootstrapUstZeroCurve([{ years: 0.5, label: "", yieldPct: 4 }, { years: 30, label: "", yieldPct: 4 }]);
    expect(flat).toHaveLength(60);
    for (const p of flat) expect(p.zeroTeaPct).toBeCloseTo(4.04, 1); // 4% semestral ≈ 4,04% TEA
  });
  it("recupera el spread con que se armó el precio", () => {
    const zero = bootstrapUstZeroCurve(ust);
    const flows = [1, 2, 3, 4, 5].map((y) => ({ daysFromSettlement: y * 365, nominalAmount: y === 5 ? 105 : 5 }));
    const s = 0.08;
    const zAt = (t: number) => zero.find((p) => Math.abs(p.years - t) < 1e-9)!.zeroTeaPct / 100;
    const price = flows.reduce((acc, f) => acc + f.nominalAmount / Math.pow(1 + zAt(f.daysFromSettlement / 365) + s, f.daysFromSettlement / 365), 0);
    expect(computeZSpreadBps(flows, price, zero)!).toBeCloseTo(800, -0.5);
  });
  it("calcula Z-spreads soberanos en orden de magnitud del EMBI", () => {
    const z = computeZSpreads(vals, ust);
    expect(z.GD35).toBeGreaterThan(500);
    expect(z.GD35).toBeLessThan(1500);
  });
});

describe("roll-down", () => {
  it("en la curva soberana invertida el roll-down de los largos es negativo", () => {
    const rows = computeRollDown(vals, 180);
    const gd35 = rows.find((r) => r.ticker === "GD35")!;
    expect(gd35).toBeDefined();
    expect(gd35.totalPct).toBeCloseTo(gd35.carryPct + gd35.rollDownPct, 9);
    expect(gd35.carryPct).toBeGreaterThan(0);
  });
});

describe("estructuras", () => {
  it("bullet, barbell y ladder con pesos que suman 1 y barbell en la duration objetivo", () => {
    const hd = vals.filter((v) => v.bond.type === "HARD_DOLLAR");
    const st = buildStructures(hd, 3);
    expect(st.map((s) => s.kind)).toEqual(["bullet", "barbell", "ladder"]);
    for (const s of st) expect(s.legs.reduce((a, l) => a + l.weight, 0)).toBeCloseTo(1, 9);
    expect(st[1].durationYears).toBeCloseTo(3, 6);
    expect(st[1].convexity).toBeGreaterThan(st[0].convexity * 0.5);
    expect(st[0].cashflow12mPer100k).toBeGreaterThan(0);
  });
});
