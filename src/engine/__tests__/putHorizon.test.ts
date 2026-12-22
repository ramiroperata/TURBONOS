import { describe, expect, it } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import remJson from "@/data/rem_defaults.json";
import { computeCrossCurveAnalytics } from "@/engine/analyticsEngine";
import { computeRollDown } from "@/engine/curveAnalyticsEngine";
import { buildDiscountTermStructure } from "@/engine/curveEngine";
import { buildFamilyCurveRows, repriceBondAtNativeYield } from "@/engine/curveSimulator";
import { createGlobalFromRem, valuateCatalog } from "@/engine/dcfEngine";
import { atPutHorizon, horizonTicker, putHorizonNote } from "@/engine/putHorizon";
import { computeCarryTradeTable } from "@/engine/strategyEngine";
import type { BondCatalogItem, BondValuation, MarketQuote, RemDefaults, ScenarioAssumptions } from "@/types/turbonos";

const CATALOG = (catalogFile as { bonds: BondCatalogItem[] }).bonds;
const REM = remJson as RemDefaults;
const DATE = "2026-12-22";

/** Precios medios del 22/12/2026 (Data912). */
const MIDS: Record<string, number> = {
  T15E7: 158.6345, S29E7: 108.9545, S16F7: 101.795, S26F7: 103.642, S16A7: 101.31, T30A7: 143.6,
  T31Y7: 135.398, T30J7: 135.83, S16L7: 103.185, S31G7: 102.415, TY30P: 102.05,
};
const quotes: Record<string, MarketQuote> = Object.fromEntries(
  Object.entries(MIDS).map(([ticker, px]) => [
    ticker,
    { ticker, bid: px - 0.03, ask: px + 0.03, last: px, mid: px, volume: 1_000_000 } as MarketQuote,
  ])
);

function model(extra: Partial<ScenarioAssumptions> = {}) {
  const scenario = {
    ...createGlobalFromRem(REM),
    discountCurveMode: "market_curve",
    ...extra,
  } as ScenarioAssumptions;
  const discountCurve = buildDiscountTermStructure({
    catalog: CATALOG, quotes, rem: REM, scenario, valuationDateISO: DATE,
  });
  const valuations = valuateCatalog({
    catalog: CATALOG, rem: REM, globalScenario: scenario, overridesByTicker: {}, quotes,
    priceMode: "mid", valuationDateISO: DATE, discountCurve,
  });
  const by = (t: string) => valuations.find((v) => v.bond.ticker === t) as BondValuation;
  return { scenario, valuations, by };
}

describe("TY30P medido al PUT del tenedor", () => {
  const m = model();
  const raw = m.by("TY30P");
  const put = atPutHorizon(raw);

  it("plazo y tasa salen de cobrar la par más el cuarto cupón el 31/05/2027", () => {
    expect(raw.daysToMaturity).toBe(1254);
    expect(put.daysToMaturity).toBe(159);
    expect(put.impliedTEA!).toBeCloseTo((Math.pow(114.75 / 102.05, 365 / 159) - 1) * 100, 3);
    expect(put.modifiedDuration!).toBeCloseTo(159 / 365 / (1 + put.impliedTEA! / 100), 4);
    expect(put.putHorizon!.maturityTeaPct).toBe(raw.impliedTEA);
    expect(horizonTicker(put)).toBe("TY30P\u00a0(put)");
    expect(putHorizonNote(put, "tea")).toContain("30/05/2030");
    // Contra el modelo: la tasa del modelo al PUT reproduce su valor presente.
    expect(Math.sign(put.edgeBps!)).toBe(Math.sign(raw.longEdge!));
    const modelTea = put.impliedTeaAsk! - put.edgeBps! / 100;
    expect(114.75 / Math.pow(1 + modelTea / 100, 159 / 365)).toBeCloseTo(raw.presentValue, 4);
    // El calendario de cobros del bono no cambia.
    expect(put.projectedFlows).toBe(raw.projectedFlows);
  });

  it("no toca bonos sin PUT ni repite la conversión", () => {
    expect(atPutHorizon(m.by("T31Y7"))).toBe(m.by("T31Y7"));
    expect(atPutHorizon(raw)).toBe(put);
    expect(atPutHorizon(put)).toBe(put);
  });

  it("el escenario cambia si conviene ejercer, no el plazo ni la tasa", () => {
    const at = (discountRateTNA: number) =>
      atPutHorizon(model({ discountCurveMode: "flat", discountRateTNA }).by("TY30P"));
    const [low, high] = [at(15), at(60)];
    expect(low.putHorizon!.exerciseExpected).toBe(false);
    expect(high.putHorizon!.exerciseExpected).toBe(true);
    expect(low.daysToMaturity).toBe(159);
    expect(low.impliedTEA).toBe(high.impliedTEA);
    expect(putHorizonNote(low, "tea")).toContain("seguir hasta el vencimiento");
    expect(repriceBondAtNativeYield(low, "FIXED", low.impliedTEA!, "tea")!).toBeCloseTo(102.05, 4);
  });

  it("en la curva de tasa fija queda entre las letras, con su spread contra la curva", () => {
    const analytics = computeCrossCurveAnalytics(m.valuations, REM, m.scenario, DATE);
    const rows = buildFamilyCurveRows(m.valuations, analytics, "FIXED", "tem");
    const row = rows.find((r) => r.ticker === "TY30P")!;
    expect(row.x).toBe(159);
    expect(Math.max(...rows.map((r) => r.x))).toBeLessThan(300);
    expect(row.spreadBps!).toBeGreaterThan(0);
    expect(row.spreadBps!).toBeLessThan(15);
    // Sigue sin ser un punto del ajuste.
    expect(analytics.fixedTemCurve.spreadBpsByTicker.TY30P).toBeUndefined();
  });

  it("el simulador parte del precio y, si las tasas caen mucho, vale seguir a 2030", () => {
    const px = (shiftPp: number) => repriceBondAtNativeYield(put, "FIXED", put.impliedTEA! + shiftPp, "tea")!;
    expect(px(0)).toBeCloseTo(102.05, 4);
    const shortMove = (pp: number) => 114.75 / Math.pow(1 + (put.impliedTEA! + pp) / 100, 159 / 365);
    expect(px(5)).toBeCloseTo(shortMove(5), 6);
    expect(px(-20)).toBeGreaterThan(shortMove(-20));
  });

  it("el carry y el roll-down usan la fecha del PUT", () => {
    const carry = computeCarryTradeTable({
      valuations: m.valuations, globalScenario: m.scenario, valuationDateISO: DATE, fxBasis: "mep",
      liveFx: { mep: 1664, ccl: 1753, a3500: 1628 } as never,
    }).rows;
    const row = carry.find((r) => r.ticker === "TY30P")!;
    expect(row).toMatchObject({ daysToMaturity: 159, maturityDate: "2027-05-30", toPut: true });
    expect(row.breakevenFx).toBeCloseTo((row.spotFx * 114.75) / 102.05, 3);
    const t31 = carry.find((r) => r.ticker === "T31Y7")!;
    expect(Math.abs(row.cushionVsSpotPct - t31.cushionVsSpotPct)).toBeLessThan(2);

    const roll = computeRollDown(m.valuations, 90).find((r) => r.ticker === "TY30P")!;
    expect(roll.yearsToMaturity).toBeCloseTo(159 / 365, 6);
    expect(computeRollDown(m.valuations, 180).some((r) => r.ticker === "TY30P")).toBe(false);
  });
});
