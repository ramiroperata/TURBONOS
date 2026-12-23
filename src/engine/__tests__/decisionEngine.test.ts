import { describe, expect, it } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import type {
  BondCatalogItem,
  MarketQuote,
  RemDefaults,
  StrategiesAnalytics,
} from "@/types/turbonos";
import { createGlobalFromRem, valuateCatalog } from "../dcfEngine";
import { simulateBondSwitch } from "../executionEngine";
import {
  buenosAiresClock,
  buildPreTradeChecklist,
  calendarDaysToNextBusinessDay,
  computeCiVs24,
  computeCiVs24Breakevens,
  computeStrategySignals,
  tnaToTea,
} from "../decisionEngine";
import { withCableFallbackQuotes } from "../marketSignalsEngine";
import { isArgBusinessDay } from "@/lib/calendarAR";

const catalog = catalogFile.bonds as BondCatalogItem[];
const rem = remDefaultsData as RemDefaults;
const globalScenario = createGlobalFromRem(rem);

function q(ticker: string, px: number, volume: number | null = 1_000_000): MarketQuote {
  return { ticker, bid: px * 0.999, ask: px * 1.001, last: px, mid: px, volume };
}

const emptyStrategies: StrategiesAnalytics = {
  benchmark: "scenario",
      beiRows: [],
  devalRows: [],
  carryRows: [],
  fxBasis: "mep",
  spotFxUsed: 1650,
  currentBrechaPct: 0,
  targetBrecha12mPct: 0,
  headlineBei: "",
  headlineDeval: "",
  headlineCarry: "",
};

describe("computeCiVs24", () => {
  it("reproduce el ejemplo del AL30 (viernes, 3 días, caución 19,5%)", () => {
    const inst = computeCiVs24({ priceCI: 86970, price24: 87200, days: 3, costPerLegPct: 0.02, caucionTnaPct: 19.5 })!;
    expect(inst.grossTnaPct).toBeCloseTo(32.18, 1);
    expect(inst.netTnaPct).toBeCloseTo(27.3, 0);
    expect(inst.direction).toBe("buy_ci");
    const retail = computeCiVs24({ priceCI: 86970, price24: 87200, days: 3, costPerLegPct: 0.2, caucionTnaPct: 19.5 })!;
    expect(retail.netTnaPct).toBeCloseTo(-16.5, 0);
    expect(retail.direction).toBe("none");
  });

  it("sugiere vender CI cuando la tasa implícita queda muy por debajo de la caución", () => {
    const r = computeCiVs24({ priceCI: 1000, price24: 1000.1, days: 1, costPerLegPct: 0, caucionTnaPct: 25 })!;
    expect(r.direction).toBe("sell_ci");
  });

  it("cuenta días corridos hasta T+1", () => {
    expect(calendarDaysToNextBusinessDay("2026-12-18", isArgBusinessDay)).toBe(3); // viernes
    expect(calendarDaysToNextBusinessDay("2026-12-16", isArgBusinessDay)).toBe(1); // miércoles
  });

  it("calcula puntas de equilibrio CI consistentes con computeCiVs24", () => {
    const be = computeCiVs24Breakevens({
      price24: 87200,
      days: 3,
      costPerLegPct: 0.05,
      caucionTnaPct: 22,
    })!;
    expect(be.maxBuyPriceCI).toBeLessThan(be.parityPriceCI);
    expect(be.parityPriceCI).toBeLessThan(be.minSellPriceCI);

    const atMaxBuy = computeCiVs24({
      priceCI: be.maxBuyPriceCI,
      price24: 87200,
      days: 3,
      costPerLegPct: 0.05,
      caucionTnaPct: 22,
    })!;
    expect(atMaxBuy.netTnaPct).toBeCloseTo(22, 6);

    const belowBuy = computeCiVs24({
      priceCI: be.maxBuyPriceCI - 5,
      price24: 87200,
      days: 3,
      costPerLegPct: 0.05,
      caucionTnaPct: 22,
    })!;
    expect(belowBuy.direction).toBe("buy_ci");

    const aboveSell = computeCiVs24({
      priceCI: be.minSellPriceCI + 5,
      price24: 87200,
      days: 3,
      costPerLegPct: 0.05,
      caucionTnaPct: 22,
    })!;
    expect(aboveSell.direction).toBe("sell_ci");

    expect(
      computeCiVs24Breakevens({
        price24: 0,
        days: 3,
        costPerLegPct: 0.05,
        caucionTnaPct: 22,
      })
    ).toBeNull();
  });
});

describe("utilidades", () => {
  it("TNA a TEA y reloj de Buenos Aires", () => {
    expect(tnaToTea(36.5, 365)).toBeCloseTo(36.5, 6);
    expect(tnaToTea(24, 30)).toBeGreaterThan(24);
    const c = buenosAiresClock(new Date("2026-12-18T18:30:00Z"));
    expect(c.minutes).toBe(15 * 60 + 30);
    expect(c.weekday).toBe(5);
  });
});

describe("semáforo y checklist", () => {
  const quotes = withCableFallbackQuotes(
    {
      AL30: q("AL30", 86970),
      AL30D: q("AL30D", 52.95),
      AL30C: q("AL30C", 50.0),
      GD30: q("GD30", 89500),
      GD30D: q("GD30D", 54.3),
      GD30C: q("GD30C", 51.46),
      AL35D: q("AL35D", 66.0),
      GD35D: q("GD35D", 71.0),
      GD35C: q("GD35C", 67.49),
    },
    catalog
  );
  const vals = valuateCatalog({
    catalog,
    rem,
    globalScenario,
    overridesByTicker: {},
    quotes,
    priceMode: "mid",
    valuationDateISO: "2026-12-18",
    usdPriceBasis: "ccl",
  });

  it("arma las 10 señales con estados coherentes", () => {
    const signals = computeStrategySignals({
      valuations: vals,
      quotes,
      strategies: emptyStrategies,
      embiBps: 818,
      canjePct: 5.9,
      caucion7dTna: 20,
      caucion30dTna: null,
    });
    expect(signals).toHaveLength(10);
    const byId = Object.fromEntries(signals.map((s) => [s.id, s]));
    expect(byId.compresion.status).toBe("go");
    expect(byId.canje.status).toBe("go");
    expect(byId.legislacion.status).toBe("go");
    expect(byId.carry.status).toBe("nodata");
    const calm = computeStrategySignals({
      valuations: vals,
      quotes,
      strategies: emptyStrategies,
      embiBps: 500,
      canjePct: 2,
      caucion7dTna: null,
      caucion30dTna: null,
    });
    expect(calm.find((s) => s.id === "compresion")!.status).toBe("off");
    expect(calm.find((s) => s.id === "canje")!.status).toBe("off");
  });

  it("el checklist bloquea fuera de horario y marca verificaciones manuales", () => {
    const sellVal = vals.find((v) => v.bond.ticker === "AL30")!;
    const buyVal = vals.find((v) => v.bond.ticker === "GD30")!;
    const result = simulateBondSwitch({
      sellVal,
      buyVal,
      nominalSellVN: 1000,
      costs: { brokerFeeBps: 10, bymaFeeBps: 1, shortBorrowTnaPct: 0, shortHorizonDays: 30 },
      liveFx: { mep: 1642, ccl: 1739, canjePct: 5.9, brechaMepPct: null, brechaCclPct: null, mepPctChange: null, cclPctChange: null, sourceTicker: "AL30" },
      sizingMode: "cash_neutral",
    })!;
    expect(result).not.toBeNull();
    const night = buildPreTradeChecklist({
      result,
      sellVal,
      buyVal,
      canjePct: 5.9,
      now: new Date("2026-12-18T22:00:00Z"),
    });
    expect(night.find((i) => i.id === "horario")!.status).toBe("fail");
    expect(night.find((i) => i.id === "moneda")!.status).toBe("ok"); // ambas en C
    expect(night.filter((i) => i.status === "manual")).toHaveLength(3);

    const afternoon = buildPreTradeChecklist({
      result,
      sellVal,
      buyVal,
      canjePct: 5.9,
      now: new Date("2026-12-18T19:30:00Z"),
    });
    expect(afternoon.find((i) => i.id === "horario")!.status).toBe("warn");

    const schedule = (now: string) =>
      buildPreTradeChecklist({ result, sellVal, buyVal, canjePct: 5.9, now: new Date(now) }).find((i) => i.id === "horario")!;
    // 24/12: solo 24 hs y hasta las 15. 25/12: no hay rueda.
    expect(schedule("2026-12-24T15:00:00Z")).toMatchObject({ status: "warn", detail: expect.stringContaining("hasta las 15 hs") });
    expect(schedule("2026-12-24T18:00:00Z")).toMatchObject({ status: "fail", detail: expect.stringContaining("de 11 a 15 hs") });
    expect(schedule("2026-12-25T15:00:00Z")).toMatchObject({ status: "fail", detail: "Hoy no hay rueda." });
  });
});
