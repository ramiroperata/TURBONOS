import { describe, expect, it } from "vitest";
import bondsCatalog from "@/data/bonds_catalog.json";
import remData from "@/data/rem_defaults.json";
import { createGlobalFromRem, valuateCatalog } from "@/engine/dcfEngine";
import { conversionRate, planTrial, trialCost, trialEvents, trialSettlement, type TrialLeg, type TrialMarket } from "@/engine/portfolio/tradeTrial";
import { shareOfNormalTurnover, shortfalls, trialImpact, valuationGap, type TrialSide } from "@/engine/portfolio/trialImpact";
import { allocationReference } from "@/lib/portfolio/allocationReference";
import { assembleCopy } from "@/lib/portfolio/assembleBook";
import { catalogMapOf, instantsFrom, makeBondInstrument } from "@/lib/portfolio/eventAdapters";
import { newUuidV7, type PortfolioEvent } from "@/types/portfolioV2";
import type { BondsCatalogFile, ExecutionCostConfig, LiveFxSnapshot, MarketQuote, RemDefaults } from "@/types/turbonos";

const TODAY = "2027-01-05";
const catalog = (bondsCatalog as unknown as BondsCatalogFile).bonds;
const rem = remData as unknown as RemDefaults;
const liveFx = { mep: 1500, ccl: 1550 } as LiveFxSnapshot;
const costs: ExecutionCostConfig = { brokerFeeBps: 10, bymaFeeBps: 1, ivaOnBroker: true, shortBorrowTnaPct: 0, shortHorizonDays: 30 };
const q = (ticker: string, bid: number | null, ask: number | null, last: number, sizes: Partial<MarketQuote> = {}): MarketQuote => ({
  ticker,
  bid,
  ask,
  last,
  mid: bid !== null && ask !== null ? (bid + ask) / 2 : last,
  ...sizes,
});
// El último de cada uno es su punto medio: así el total cambia solo por los costos.
const quotes: Record<string, MarketQuote> = {
  AL30: q("AL30", 89_800, 90_200, 90_000),
  AL30D: q("AL30D", 59.9, 60.1, 60, { bidSize: 5000, askSize: 5000 }),
  AL35D: q("AL35D", 69.8, 70.2, 70),
  GD35D: q("GD35D", 71.8, 72.2, 72),
  TX28: q("TX28", 1795, 1805, 1800),
};
const valuations = valuateCatalog({ catalog, rem, globalScenario: createGlobalFromRem(rem), overridesByTicker: {}, quotes, priceMode: "mid", valuationDateISO: TODAY });
const market: TrialMarket = { valuations, quotes, assetQuotes: { GGAL: { symbol: "GGAL", assetClass: "stock", currency: "ARS", last: 8000, bid: 7990, ask: 8010, pctChange: 0, volume: 1000 } }, funds: {}, liveFx, costs };

const instant = instantsFrom(new Date("2026-12-23T12:00:00.000Z"));
function ev(body: object): PortfolioEvent {
  const now = instant();
  return {
    id: newUuidV7(now), portfolioId: "p", accountId: "a", tradeDate: "2026-12-01", settlementDate: "2026-12-02", settlementTerm: "24H", settlementCurrency: "ARS",
    fxRefs: { mep: 1500, ccl: 1550, a3500: null, source: "user", asOf: "2026-12-01" }, fees: [], taxes: [], source: "manual", importBatchId: null, sourceRowHash: null,
    reversesEventId: null, createdAt: now.toISOString(), ...body,
  } as unknown as PortfolioEvent;
}
const AL35D = makeBondInstrument("AL35", "mep", catalogMapOf(catalog));
const held = (accountId = "a", quantity = 10_000) => [
  ev({ type: "DEPOSIT", accountId, cashCurrency: "USD_MEP", settlementCurrency: "USD_MEP", amount: quantity * 0.7 }),
  ev({ type: "BUY", accountId, instrument: AL35D, settlementCurrency: "USD_MEP", quantity, unitPrice: 70, priceUnit: 100, grossAmount: quantity * 0.7 }),
];

const side = (events: readonly PortfolioEvent[], cashMode: "full" | "invested_only" = "full"): TrialSide => {
  const { book, legacy } = assembleCopy({
    events, adjustments: [], cashMode, panel: null, assetQuotes: market.assetQuotes, funds: {}, officialFx: 1450, bondHistory: {},
    market: { valuations, quotes, liveFx, valuationDateISO: TODAY, todayISO: TODAY, rem },
  });
  return { book, trades: legacy.trades, positions: legacy.positions };
};
const leg = (patch: Partial<TrialLeg> & Pick<TrialLeg, "side" | "symbol">): TrialLeg => ({
  id: `${patch.side}-${patch.symbol}`, assetClass: "bond", species: null, currency: "ARS", quantity: null, usesProceeds: false, price: null, feePct: null, ...patch,
});
function test(stored: PortfolioEvent[], legs: TrialLeg[], { convert = true, cashMode = "full" as "full" | "invested_only" } = {}) {
  const before = side(stored, cashMode);
  const plan = planTrial(legs, before.book.holdings, market, { convert });
  const after = side(trialEvents(plan, { stored, portfolioId: "p", accountId: "a", valuations, liveFx, todayISO: TODAY }), cashMode);
  const impact = trialImpact(before, after, { valuations, reference: allocationReference(catalog, TODAY), normalByKey: {}, todayISO: TODAY, sharePct: 20 });
  return { before, after, plan, impact, cost: trialCost(plan, liveFx)! };
}
const rotation = [leg({ side: "SELL", symbol: "AL35", quantity: 10_000 }), leg({ side: "BUY", symbol: "GD35", usesProceeds: true })];

describe("probar una operación", () => {
  it("vende a la punta compradora, compra a la vendedora y usa lo que entra", () => {
    const { plan } = test(held(), rotation);
    const [sale, purchase] = plan.legs;
    expect(plan.problems).toEqual([]);
    expect([sale.price, sale.basis, purchase.price, purchase.species]).toEqual([69.8, "book", 72.2, "mep"]);
    expect(sale.net).toBeCloseTo(6980 * (1 - 0.00131), 6);
    expect(purchase.quantity).toBe(Math.floor(sale.net / (0.722 * 1.00131)));
    expect(plan.net.USD_MEP).toBeGreaterThanOrEqual(0);
    expect(plan.net.USD_MEP).toBeLessThan(0.73);
  });

  it("el total cambia exactamente lo que cuesta la operación", () => {
    const { impact, cost } = test(held(), rotation);
    expect(cost.totalArs).toBeGreaterThan(0);
    expect(impact.totalArs.before - impact.totalArs.after).toBeCloseTo(cost.totalArs, 2);
    expect(valuationGap(impact, cost, true)).toBeCloseTo(0, 2);
  });

  it("cambia de moneda por AL30 a las puntas y con sus gastos", () => {
    const { plan, impact, cost } = test(held(), [rotation[0], leg({ side: "BUY", symbol: "TX28", usesProceeds: true })]);
    const fee = 0.00131;
    expect(conversionRate("USD_MEP", "ARS", market)!.rate).toBeCloseTo((898 * (1 - fee)) / (0.601 * (1 + fee)), 6);
    expect(plan.conversions).toMatchObject([{ from: "USD_MEP", to: "ARS", via: "AL30" }]);
    expect(cost.conversionArs).toBeGreaterThan(0);
    const closed = { AL30: q("AL30", null, null, 90_000), AL30D: q("AL30D", null, null, 60) };
    expect(conversionRate("USD_MEP", "ARS", { quotes: closed, costs })).toMatchObject({ rate: expect.closeTo((1500 * (1 - fee)) / (1 + fee), 6), isAtBook: false });
    expect(impact.totalArs.before - impact.totalArs.after).toBeCloseTo(cost.totalArs, 2);
    expect(shortfalls(impact)).toEqual([]);
    const weight = (label: string) => impact.currencies.find((c) => c.label === label)?.weightPct;
    expect(weight("Dólares")!.before).toBeCloseTo(100, 6);
    expect(weight("Ajustado por inflación")!.after).toBeGreaterThan(99);
  });

  it("sin el cambio de moneda, avisa que faltan pesos", () => {
    const { plan, impact } = test(held(), [rotation[0], leg({ side: "BUY", symbol: "TX28", quantity: 1000 })], { convert: false });
    expect(plan.conversions).toEqual([]);
    expect(shortfalls(impact).map((c) => c.label)).toEqual(["Pesos"]);
  });

  it("los cobros pasan del bono que se vende al que se compra", () => {
    const { impact, after } = test(held(), rotation);
    expect(impact.income.usd.before).toBeGreaterThan(0);
    expect(impact.incomeMonths.reduce((s, m) => s + m.usd.after, 0)).toBeCloseTo(impact.income.usd.after, 6);
    expect(after.book.holdings.filter((h) => h.holdingClass === "bond").map((h) => h.symbol)).toEqual(["GD35"]);
  });

  it("no toca los eventos guardados", () => {
    const stored = held();
    const copy = structuredClone(stored);
    test(stored, rotation);
    expect(stored).toEqual(copy);
  });

  it("una tenencia sin fecha se puede vender en parte y el resto queda", () => {
    const stored = [ev({ type: "TRANSFER_IN", snapshot: true, instrument: AL35D, quantity: 10_000, carryCostArs: null, carryCostUsdMep: null, legacyId: "x" })];
    const { after, impact, cost } = test(stored, [leg({ side: "SELL", symbol: "AL35", quantity: 4000 })]);
    expect(after.book.holdings.find((h) => h.symbol === "AL35")?.quantity).toBe(6000);
    expect(impact.totalArs.before - impact.totalArs.after).toBeCloseTo(cost.totalArs, 2);
  });

  it("suma la misma tenencia de dos cuentas", () => {
    const { after, impact, cost } = test([...held("a", 3000), ...held("b", 7000)], rotation);
    expect(after.book.holdings.some((h) => h.symbol === "AL35")).toBe(false);
    expect(impact.totalArs.before - impact.totalArs.after).toBeCloseTo(cost.totalArs, 2);
  });

  it("sin caja en la cartera, la diferencia entre el total y el costo no se informa", () => {
    const { impact, cost } = test(held(), [leg({ side: "BUY", symbol: "GGAL", assetClass: "stock", quantity: 100 })], { cashMode: "invested_only" });
    expect(impact.totalArs.after - impact.totalArs.before).toBeCloseTo(800_000, 6);
    expect(valuationGap(impact, cost, false)).toBeNull();
    expect(impact.cash).toEqual([]);
  });

  it("dice qué falta: cantidad, tenencia, precio o plata", () => {
    const { holdings } = side(held()).book;
    const problemOf = (l: TrialLeg, others: TrialLeg[] = []) => planTrial([...others, l], holdings, market, { convert: true }).problems;
    expect(problemOf(leg({ side: "SELL", symbol: "AL35" }))[0].problem).toBe("quantity");
    expect(problemOf(leg({ side: "SELL", symbol: "GD30", quantity: 1 }))[0].problem).toBe("notHeld");
    expect(problemOf(leg({ side: "SELL", symbol: "AL35", quantity: 10_001 }))[0]).toMatchObject({ problem: "oversold", held: 10_000 });
    expect(problemOf(leg({ side: "SELL", symbol: "AL35", quantity: 6000, id: "2" }), [leg({ side: "SELL", symbol: "AL35", quantity: 6000 })])[0]).toMatchObject({ problem: "oversold", held: 4000 });
    expect(problemOf(leg({ side: "BUY", symbol: "GGAL", assetClass: "cedear", quantity: 1, currency: "ARS" }))).toEqual([]);
    expect(problemOf(leg({ side: "BUY", symbol: "NADA", assetClass: "stock", quantity: 1 }))[0].problem).toBe("price");
    expect(problemOf(leg({ side: "BUY", symbol: "GD35", usesProceeds: true }))[0].problem).toBe("noProceeds");
  });

  it("sin la punta usa el último y no informa el cruce; un cable calculado no es una punta", () => {
    const { holdings } = side(held()).book;
    const other = (extra: Record<string, MarketQuote>) => planTrial([leg({ side: "BUY", symbol: "GD35", quantity: 100, species: "ccl" })], holdings, { ...market, quotes: { ...quotes, ...extra } }, { convert: true });
    const oneSided = other({ GD35C: q("GD35C", 70, null, 71) });
    expect(oneSided.legs[0]).toMatchObject({ price: 71, basis: "last", crossing: null, currency: "USD_CCL" });
    expect(trialCost(oneSided, liveFx)!.withoutCrossing).toEqual(["GD35"]);
    expect(other({ GD35C: { ...q("GD35C", 70, 71, 70.5), isDerived: true } }).problems[0].problem).toBe("price");
    expect(other({}).problems[0].problem).toBe("price");
  });

  it("liquida a 24 hs de la próxima rueda y mide la punta contra lo que se opera", () => {
    expect(trialSettlement("2027-01-02")).toEqual({ sessionISO: "2027-01-04", settlementISO: "2027-01-05" });
    const { plan, before, after } = test(held(), rotation);
    const normal = { "bonds:GD35D": { medianArs: plan.legs[1].gross * 1500 * 10, sessions: 20, traded: 20 } };
    expect(shareOfNormalTurnover(plan.legs[1], [before, after], normal as never)).toBeCloseTo(10, 6);
    expect(shareOfNormalTurnover(plan.legs[0], [before, after], {})).toBeNull();
  });
});
