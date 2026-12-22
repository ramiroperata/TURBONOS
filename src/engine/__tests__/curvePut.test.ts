import { describe, expect, it } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import remJson from "@/data/rem_defaults.json";
import { buildFamilyCurveRows, simulateCurve } from "@/engine/curveSimulator";
import { createGlobalFromRem, valuateBond } from "@/engine/dcfEngine";
import type { BondCatalogItem, CrossCurveAnalytics, RemDefaults } from "@/types/turbonos";

const REM = remJson as RemDefaults;
const TY30P = (catalogFile as { bonds: BondCatalogItem[] }).bonds.find((b) => b.ticker === "TY30P")!;
const ANALYTICS = { metricsByTicker: {} } as unknown as CrossCurveAnalytics;

function ty30pRow(opts: { discountRateTNA?: number; valuationDateISO?: string } = {}) {
  const v = valuateBond({
    bond: TY30P,
    rem: REM,
    globalScenario: {
      ...createGlobalFromRem(REM),
      discountRateTNA: opts.discountRateTNA ?? 60,
      discountCurveMode: "flat",
    },
    quote: { ticker: "TY30P", bid: 102, ask: 102.1, last: 102.1, mid: 102.05, volume: 1e9 },
    priceMode: "mid",
    valuationDateISO: opts.valuationDateISO ?? "2026-12-22",
  });
  return buildFamilyCurveRows([v], ANALYTICS, "FIXED", "tna")[0];
}

describe("TY30P en la curva de tasa fija", () => {
  it("va a la fecha del PUT, con su tasa al PUT, cuando conviene ejercer", () => {
    const row = ty30pRow();
    expect(row.put?.plotted).toBe(true);
    expect(row.x).toBe(159); // 23/12/2026 → 31/05/2027 (el 30 es domingo)
    // 114,75 en 159 días contra 102,05
    const tem = (114.75 / 102.05) ** (365 / 159 / 12) - 1;
    expect(row.yieldPct).toBeCloseTo(tem * 1200, 4);
    expect(row.put!.yieldToMaturityPct).toBeCloseTo(27.71, 1);
  });

  it("vuelve al vencimiento si conviene seguir, sin perder el dato del PUT", () => {
    const row = ty30pRow({ discountRateTNA: 15 });
    expect(row.put?.plotted).toBe(false);
    expect(row.x).toBe(row.daysToMaturity);
    expect(row.yieldPct).toBeCloseTo(row.put!.yieldToMaturityPct, 6);
  });

  it("después del último día de aviso es un bono a vencimiento", () => {
    // 26/05 liquida el 27/05 (último día de aviso); 27/05 liquida el 28/05.
    expect(ty30pRow({ valuationDateISO: "2027-05-26" }).put?.plotted).toBe(true);
    const row = ty30pRow({ valuationDateISO: "2027-05-27" });
    expect(row.put).toBeUndefined();
    expect(row.x).toBe(row.daysToMaturity);
  });

  it("el simulador usa el PUT como piso y el vencimiento si bajan las tasas", () => {
    const row = ty30pRow();
    const change = (bps: number) => simulateCurve([row], "FIXED", "parallel", bps, "tna").items[0].priceChangePct!;
    expect(change(1)).toBeCloseTo(0, 1);
    expect(change(200)).toBeGreaterThan(-1); // a 2030 perdería más de 3%
    expect(change(200)).toBeLessThan(0);
    expect(change(-200)).toBeGreaterThan(3); // al PUT ganaría menos de 1%
  });
});
