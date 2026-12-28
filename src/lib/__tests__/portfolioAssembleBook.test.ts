import { describe, expect, it } from "vitest";
import bondsCatalog from "@/data/bonds_catalog.json";
import remData from "@/data/rem_defaults.json";
import { createGlobalFromRem, valuateCatalog } from "@/engine/dcfEngine";
import { buildLedgers, completeEvents, countOpenHoldings, valueBook, wantedFeeds, type PastIndexes } from "@/lib/portfolio/assembleBook";
import { catalogMapOf, instantsFrom, makeAssetInstrument, makeBondInstrument, projectLegacy } from "@/lib/portfolio/eventAdapters";
import type { PriceAdjustment } from "@/types/portfolio";
import { newUuidV7, type PortfolioEvent } from "@/types/portfolioV2";
import type { BondsCatalogFile, LiveFxSnapshot, RemDefaults } from "@/types/turbonos";

const file = bondsCatalog as unknown as BondsCatalogFile;
const rem = remData as unknown as RemDefaults;
const liveFx = { mep: 1500, ccl: 1550 } as LiveFxSnapshot;
const S29E7 = makeBondInstrument("S29E7", "ars", catalogMapOf(file.bonds));
const AL30C = makeBondInstrument("AL30", "ccl", catalogMapOf(file.bonds));
const GGAL = makeAssetInstrument("stock", "GGAL", "ARS");

const instant = instantsFrom(new Date("2026-12-23T12:00:00.000Z"));
function ev(body: object): PortfolioEvent {
  const now = instant();
  return {
    id: newUuidV7(now),
    portfolioId: "p",
    accountId: "a",
    tradeDate: "2026-12-01",
    settlementDate: "2026-12-01",
    settlementTerm: "CI",
    settlementCurrency: "ARS",
    fxRefs: { mep: 1500, ccl: 1550, a3500: null, source: "user", asOf: "2026-12-01" },
    fees: [],
    taxes: [],
    source: "manual",
    importBatchId: null,
    sourceRowHash: null,
    reversesEventId: null,
    createdAt: now.toISOString(),
    ...body,
  } as unknown as PortfolioEvent;
}
const buy = (instrument: object, quantity: number, unitPrice: number, priceUnit: number, more: object = {}) =>
  ev({ type: "BUY", instrument, quantity, unitPrice, priceUnit, grossAmount: (quantity * unitPrice) / priceUnit, ...more });
const sell = (instrument: object, quantity: number, unitPrice: number, priceUnit: number, more: object = {}) =>
  ev({ type: "SELL", instrument, quantity, unitPrice, priceUnit, grossAmount: (quantity * unitPrice) / priceUnit, ...more });

const marketOn = (dateISO: string) => ({
  valuations: valuateCatalog({
    catalog: file.bonds,
    rem,
    globalScenario: createGlobalFromRem(rem),
    overridesByTicker: {},
    quotes: {},
    priceMode: "mid",
    valuationDateISO: dateISO,
  }),
  quotes: {},
  liveFx,
  valuationDateISO: dateISO,
  todayISO: dateISO,
});

describe("el número de activos del menú", () => {
  const count = (events: PortfolioEvent[], dateISO: string, splits: PriceAdjustment[] = []) => countOpenHoldings(events, splits, marketOn(dateISO));

  it("no cuenta una letra que ya venció ni la caja", () => {
    const events = [ev({ type: "DEPOSIT", cashCurrency: "ARS", amount: 5_000_000 }), buy(S29E7, 1_000_000, 108, 100), buy(GGAL, 10, 8000, 1)];
    expect(count(events, "2026-12-28")).toBe(2);
    expect(count(events, "2027-03-01")).toBe(1);
  });

  it("no cuenta lo vendido, tampoco cuando hubo un split en el medio", () => {
    const split: PriceAdjustment[] = [{ key: "stocks:GGAL", date: "2026-12-10", factor: 0.5 }];
    const later = { tradeDate: "2026-12-15", settlementDate: "2026-12-15" };
    expect(count([buy(GGAL, 10, 8000, 1), sell(GGAL, 15, 4000, 1, later)], "2026-12-28", split)).toBe(1);
    expect(count([buy(GGAL, 10, 8000, 1), sell(GGAL, 20, 4000, 1, later)], "2026-12-28", split)).toBe(0);
  });
});

describe("los pasos que comparten Cartera, Macro e Investigación", () => {
  const market = marketOn("2026-12-28");
  const past: PastIndexes = { cerByDate: {}, mepAt: () => 1400, cclAt: () => 1450 };

  it("completan el dólar que falta con el cierre de esa fecha, sin tocar lo guardado", () => {
    const noFx = { fxRefs: { mep: null, ccl: null, a3500: null, source: "user", asOf: "2026-12-01" } };
    const stored = [buy(GGAL, 10, 7000, 1, noFx)];
    const completed = completeEvents(stored, past);
    expect(completed.legacy.assets.trades[0].fxMepAtTrade).toBe(1400);
    expect(stored[0].fxRefs.mep).toBeNull();
  });

  it("valúan con los splits que rigen", () => {
    const adjustments: PriceAdjustment[] = [{ key: "stocks:GGAL", date: "2026-12-10", factor: 0.5 }];
    const completed = completeEvents([buy(GGAL, 10, 8000, 1)], past);
    const shared = { legacy: completed.legacy, adjustments, cashMode: "invested_only" as const, market };
    const book = valueBook({
      ...buildLedgers({ ...completed, ...shared, past }),
      ...shared,
      panel: null,
      assetQuotes: { GGAL: { symbol: "GGAL", last: 4500, pctChange: 0, volume: 1000 } as never },
      funds: {},
      officialFx: null,
      bondHistory: {},
    });
    expect(book.holdings.map((h) => [h.symbol, h.quantity])).toEqual([["GGAL", 20]]);
    expect(book.totalArs).toBeCloseTo(90_000, 6);
  });

  it("piden precios de lo que hay cargado", () => {
    const { symbols, keys } = wantedFeeds(projectLegacy([buy(GGAL, 10, 7000, 1), buy(S29E7, 1000, 108, 100)]), file.bonds);
    expect(symbols).toEqual(["GGAL"]);
    expect(keys).toContain("stocks:GGAL");
    expect(keys).toHaveLength(2);
  });
});

describe("una tenencia en cable sin fecha", () => {
  it("conserva el costo en su dólar aunque falte el CCL", () => {
    const events = [
      ev({
        type: "TRANSFER_IN",
        instrument: AL30C,
        quantity: 1000,
        carryCostArs: null,
        carryCostUsdMep: null,
        carryCostNative: 650,
        counterpartyAccountId: null,
        fxRefs: { mep: null, ccl: null, a3500: null, source: "user", asOf: "2026-12-01" },
      }),
    ];
    const completed = completeEvents(events, null);
    const { unified } = buildLedgers({ ...completed, past: null, adjustments: [], cashMode: "full", market: marketOn("2026-12-28") });
    const [lot] = Object.values(unified.lots).flat();
    expect([lot.openCostNative, lot.hasMissingCost]).toEqual([650, false]);
    expect(lot.tranches.map((t) => t.costNative)).toEqual([650]);
  });
});
