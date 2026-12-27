import { describe, expect, it } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import remJson from "@/data/rem_defaults.json";
import { computeCrossCurveAnalytics } from "@/engine/analyticsEngine";
import { computeRollDown } from "@/engine/curveAnalyticsEngine";
import { buildDiscountTermStructure } from "@/engine/curveEngine";
import { buildFamilyCurveRows, repriceBondAtNativeYield } from "@/engine/curveSimulator";
import { createGlobalFromRem, valuateCatalog } from "@/engine/dcfEngine";
import { atPutHorizon, horizonTicker, putHorizonNote } from "@/engine/putHorizon";
import { bondMetricValue } from "@/engine/alertsEngine";
import { buildCalculatorContext, computeCalculatorSnapshot } from "@/engine/bondCalculator";
import { simulateBondSwitch } from "@/engine/executionEngine";
import { getPrimaryYieldForBond } from "@/engine/historyEngine";
import { computePortfolioLedgerAnalytics } from "@/engine/portfolioEngine";
import { computePortfolioRiskAnalysis } from "@/engine/portfolioRiskEngine";
import { computeCarryTradeTable } from "@/engine/strategyEngine";
import { buildValuationsCsv } from "@/lib/exportCsv";
import { FLOWS_REVISION, ty30pPutTem, upgradeStoredSnapshot } from "@/lib/historyFlowFixes";
import type { BondCatalogItem, BondValuation, MarketQuote, DailyMarketSnapshot, LiveFxSnapshot, RemDefaults, ScenarioAssumptions } from "@/types/turbonos";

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
    // Duration efectiva: entre la del PUT y la del vencimiento.
    expect(put.modifiedDuration!).toBeGreaterThan(159 / 365 / (1 + put.impliedTEA! / 100));
    expect(put.modifiedDuration!).toBeLessThan(raw.modifiedDuration!);
    expect(put.dv01!).toBeCloseTo((102.05 * put.modifiedDuration!) / 10_000, 8);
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

describe("TY30P al PUT en el resto de la app", () => {
  const m = model();
  const raw = m.by("TY30P");
  const put = atPutHorizon(raw);
  const liveFx = {
    mep: 1664, ccl: 1753, canjePct: 5.3, brechaMepPct: null, brechaCclPct: null,
    mepPctChange: null, cclPctChange: null, sourceTicker: "AL30",
  } as LiveFxSnapshot;

  it("Cartera: tasa al PUT y DV01 con la duration efectiva", () => {
    const { holdings } = computePortfolioLedgerAnalytics({
      trades: [],
      legacyPositions: [{ id: "1", ticker: "TY30P", nominalVN: 1_000_000, species: "ars" }],
      valuations: m.valuations, quotes, liveFx, valuationDateISO: DATE,
    });
    expect(holdings[0].nativeYieldPct).toBe(put.impliedTEM);
    expect(holdings[0].modifiedDuration).toBe(put.modifiedDuration);
    expect(holdings[0].dv01Ars).toBeCloseTo(10_000 * put.dv01!, 6);
  });

  it("estrés +500 pb: cae más que una letra al PUT y menos que un bono a 2030", () => {
    const { stressScenarios } = computePortfolioRiskAnalysis({
      holdings: [{ position: { ticker: "TY30P" }, marketValueArs: 1e6, dv01Ars: 1, dv01Usd: 0, modifiedDuration: 1 } as never],
      valuations: m.valuations, liveFx, rem: REM, globalScenario: m.scenario, valuationDateISO: DATE,
    });
    const pct = stressScenarios.find((x) => x.id === "ars_rates_plus_500")!.pnlPct;
    const y = put.impliedTEA! / 100;
    const letter = (Math.pow((1 + y) / (1 + y + 0.05), 159 / 365) - 1) * 100;
    const at = (tea: number) =>
      raw.projectedFlows.reduce((a, f) => a + f.nominalAmount * Math.pow(1 + tea / 100, -f.daysFromSettlement / 365), 0);
    const toMaturity = (at(raw.impliedTEA! + 5) / at(raw.impliedTEA!) - 1) * 100;
    expect(pct).toBeLessThan(letter);
    expect(pct).toBeGreaterThan(toMaturity);
  });

  it("alertas, histórico y CSV usan la misma tasa", () => {
    expect(getPrimaryYieldForBond(raw)).toBe(put.impliedTEM);
    expect(bondMetricValue(raw, "TEM")).toBe(put.impliedTEM);
    expect(bondMetricValue(raw, "TIR")).toBe(put.impliedTEA);
    const [head, row, t31] = buildValuationsCsv([put, m.by("T31Y7")]).split("\r\n").map((l) => l.split(","));
    const col = head.indexOf("Tasa_Hasta");
    expect([row[col], t31[col]]).toEqual(["put 2027-05-30", "vencimiento"]);
  });

  it("switch: compara a mismo plazo y con la duration efectiva", () => {
    const res = simulateBondSwitch({
      sellVal: m.by("T31Y7"), buyVal: raw, nominalSellVN: 100_000, liveFx, sizingMode: "cash_neutral",
      costs: { brokerFeeBps: 0, bymaFeeBps: 0, shortBorrowTnaPct: 0, shortHorizonDays: 30 },
    })!;
    expect(res.yieldPickupGrossBps!).toBeGreaterThan(80);
    expect(res.yieldPickupGrossBps!).toBeLessThan(160);
    expect(res.deltaModDuration!).toBeCloseTo(put.modifiedDuration! - m.by("T31Y7").modifiedDuration!, 8);
  });

  it("calculadora: al PUT por defecto, y a 2030 si se elige", () => {
    const snap = (toPut?: boolean) => {
      const context = buildCalculatorContext({
        valuation: raw, rem: REM, globalScenario: m.scenario, species: "ars", quotes, liveFx, toPut,
      });
      return {
        context,
        snapshot: computeCalculatorSnapshot({
          context, input: { inputMode: "price", pricePer100: 102.05 }, nominalVN: 100, usdYieldConvention: "tea",
        }),
      };
    };
    const def = snap();
    expect(def.snapshot.yieldTeaPct).toBeCloseTo(put.impliedTEA!, 6);
    expect(def.snapshot.yieldLabel).toMatch(/al put$/);
    expect(def.context.nominalFlows).toHaveLength(1);
    expect(def.context.nominalFlows[0]).toMatchObject({ amount: 114.75, principal: 100, coupon: 14.75, paymentDate: "2027-05-31" });
    const mat = snap(false);
    expect(mat.snapshot.yieldTeaPct).toBeCloseTo(raw.impliedTEA!, 6);
    expect(mat.snapshot.yieldLabel).not.toContain("put");
    expect(mat.context.nominalFlows).toHaveLength(raw.projectedFlows.length);
  });

  it("cierres guardados: la tasa a 2030 pasa al PUT desde el precio, una sola vez", () => {
    expect(ty30pPutTem(DATE, 102.05)!).toBeCloseTo(put.impliedTEM!, 3);
    // Antes del cupón de noviembre faltan dos cobros.
    const tea = Math.pow(1 + ty30pPutTem("2026-10-14", 112)! / 100, 12);
    const pv = 14.75 * Math.pow(tea, -46 / 365) + 114.75 * Math.pow(tea, -228 / 365);
    expect(pv).toBeCloseTo(112, 1);

    const snap = {
      date: DATE, capturedAt: `${DATE}T20:00:00.000Z`, flowsRevision: 4,
      bonds: {
        TY30P: { price: 102.05, yieldPct: 2.31, spreadVsCurveBps: 4, volumeArsM: 1 },
        DICP: { price: 49700, yieldPct: 12, spreadVsCurveBps: 9, volumeArsM: 1 },
      },
    } as unknown as DailyMarketSnapshot;
    const up = upgradeStoredSnapshot(snap) as DailyMarketSnapshot;
    expect(up.bonds.TY30P).toMatchObject({ yieldPct: ty30pPutTem(DATE, 102.05), spreadVsCurveBps: 4 });
    // Lo ya corregido en la revisión 4 no se vuelve a tocar.
    expect(up.bonds.DICP).toEqual(snap.bonds.DICP);
    const current = { ...snap, flowsRevision: FLOWS_REVISION };
    expect(upgradeStoredSnapshot(current)).toBe(current);
  });
});
