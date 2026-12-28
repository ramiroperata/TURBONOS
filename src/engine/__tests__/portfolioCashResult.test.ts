import { describe, expect, it } from "vitest";
import bondsCatalog from "@/data/bonds_catalog.json";
import remData from "@/data/rem_defaults.json";
import { createGlobalFromRem, valuateCatalog } from "@/engine/dcfEngine";
import { buildPortfolioBook } from "@/engine/portfolio/book";
import { cashResultOf, resultGaps } from "@/engine/portfolio/cashResult";
import { evaluatePortfolioHealth } from "@/engine/portfolio/health";
import { cashLinesOf, deriveSystemEvents, valuePortfolio, withoutCash } from "@/engine/portfolio/portfolioState";
import { buildUnifiedBook } from "@/engine/portfolio/unifiedLedger";
import { computePortfolioLedgerAnalytics } from "@/engine/portfolioEngine";
import { catalogMapOf, instantsFrom, makeAssetInstrument, makeBondInstrument, projectLegacy } from "@/lib/portfolio/eventAdapters";
import type { AssetQuote } from "@/types/portfolio";
import { newUuidV7, type PortfolioEvent } from "@/types/portfolioV2";
import type { BondCatalogItem, LiveFxSnapshot, MarketQuote, RemDefaults } from "@/types/turbonos";

const CATALOG = bondsCatalog.bonds as unknown as BondCatalogItem[];
const REM = remData as unknown as RemDefaults;
const TODAY = "2026-12-23";
const [MEP, CCL] = [1_500, 1_560];
const liveFx = { mep: MEP, ccl: CCL } as LiveFxSnapshot;
const GGAL = makeAssetInstrument("stock", "GGAL", "ARS");
const bond = (ticker: string, species: "ars" | "mep" | "ccl") => makeBondInstrument(ticker, species, catalogMapOf(CATALOG));

const instant = instantsFrom(new Date("2026-06-01T12:00:00.000Z"));
function ev(date: string, body: object): PortfolioEvent {
  const now = instant();
  return {
    id: newUuidV7(now),
    portfolioId: "p",
    accountId: "a",
    tradeDate: date,
    settlementDate: date,
    settlementTerm: "CI",
    settlementCurrency: "ARS",
    fxRefs: { mep: 1_400, ccl: 1_450, a3500: null, source: "user", asOf: date },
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
const deposit = (amount: number) => ev("2026-06-01", { type: "DEPOSIT", cashCurrency: "ARS", amount });
const caucion = { caucionId: "c", principal: 1_000_000 };
const openCaucion = ev("2026-12-13", { ...caucion, type: "CAUCION_OPEN", tnaPct: 36.5, termDays: 20, maturityDate: "2027-01-02", expectedGrossInterest: 20_000 });

function run(events: PortfolioEvent[], { catalog = CATALOG, quotes = {}, dateISO = TODAY, noCash = false }: { catalog?: BondCatalogItem[]; quotes?: Record<string, number>; dateISO?: string; noCash?: boolean } = {}) {
  const legacy = projectLegacy(events);
  const held = new Set(legacy.trades.map((t) => t.ticker));
  const bondQuotes = Object.fromEntries(Object.entries(quotes).map(([ticker, p]): [string, MarketQuote] => [ticker, { ticker, bid: p, ask: p, last: p, mid: p, volume: 1 }]));
  const valuations = valuateCatalog({
    catalog: catalog.filter((b) => held.has(b.ticker)),
    rem: REM,
    globalScenario: createGlobalFromRem(REM),
    overridesByTicker: {},
    quotes: bondQuotes,
    priceMode: "mid",
    valuationDateISO: dateISO,
    usdPriceBasis: "mep",
  });
  const ledger = computePortfolioLedgerAnalytics({ trades: legacy.trades, legacyPositions: legacy.positions, valuations, quotes: bondQuotes, liveFx, valuationDateISO: dateISO });
  const full = buildUnifiedBook([...events, ...deriveSystemEvents({ events, collected: ledger.collectedCashflows, adjustments: [], todayISO: dateISO })], dateISO);
  const unified = noCash ? withoutCash(full) : full;
  const quote: AssetQuote = { symbol: "GGAL", assetClass: "stock", currency: "ARS", last: 1_200, bid: null, ask: null, pctChange: null, volume: 1 };
  const book = buildPortfolioBook({
    ledger,
    trades: legacy.trades,
    valuations,
    quotes: bondQuotes,
    assets: legacy.assets,
    assetQuotes: { GGAL: quote },
    funds: {},
    cashLines: cashLinesOf(unified.cash),
    cashResult: noCash ? undefined : cashResultOf(unified, liveFx),
    liveFx,
    officialFx: null,
    dateISO,
  });
  const { quality } = valuePortfolio(unified, book, null);
  return { book, unified, quality, indicator: evaluatePortfolioHealth({ quality }).indicators.find((i) => i.id === "nav_reconciliation")! };
}

describe("el resultado total explica el patrimonio menos los aportes", () => {
  it.each([
    ["un gasto", [ev("2026-07-01", { type: "FEE", amount: 50_000, description: "" })], -50_000],
    ["un impuesto", [ev("2026-07-01", { type: "TAX", amount: 20_000, taxKind: "other", description: "" })], -20_000],
    ["una caución abierta, por lo devengado en 10 de 20 días", [openCaucion], 10_000],
    [
      "una caución vencida, con su comisión",
      [
        ev("2026-11-02", { ...caucion, type: "CAUCION_OPEN", tnaPct: 36.5, termDays: 20, maturityDate: "2026-11-22", expectedGrossInterest: 20_000 }),
        ev("2026-11-23", { ...caucion, type: "CAUCION_MATURE", grossInterest: 20_000, realizedDate: "2026-11-23", fees: [{ kind: "broker", amount: 500, currency: "ARS" }] }),
      ],
      19_500,
    ],
    [
      "una renta del efectivo",
      [ev("2026-07-01", { type: "ADJUST", instrument: null, cashCurrency: "ARS", quantityDelta: null, amountDelta: 3_000, reason: "", income: { kind: "INTEREST", assetClass: "cash", symbol: "ARS" } })],
      3_000,
    ],
    [
      "todo junto con una acción que sube de 1.000 a 1.200",
      [
        ev("2026-07-01", { type: "BUY", instrument: GGAL, quantity: 100, unitPrice: 1_000, priceUnit: 1, grossAmount: 100_000, fees: [{ kind: "broker", amount: 600, currency: "ARS" }] }),
        ev("2026-07-02", { type: "FEE", amount: 50_000, description: "" }),
      ],
      20_000 - 600 - 50_000,
    ],
  ])("%s", (_, events, expected) => {
    const { book, quality } = run([deposit(2_000_000), ...events]);
    expect(book.totalPnlArs).toBeCloseTo(expected, 6);
    expect(book.totalArs - 2_000_000).toBeCloseTo(expected, 6);
    expect(quality.reconciliationDiff).toBeLessThan(0.01);
    expect(quality.resultGaps).toEqual([]);
  });

  it("un gasto en dólares va al dólar de su fecha; sin ese dólar, se avisa", () => {
    const fee = (fxRefs: object) => ev("2026-07-01", { type: "FEE", amount: 10, description: "", settlementCurrency: "USD_MEP", fxRefs });
    expect(run([fee({ mep: 1_400, ccl: null })]).book.cashResult).toEqual({ ars: -14_000, usd: -10, missingFx: 0 });
    expect(run([fee({ mep: null, ccl: null })]).book.cashResult).toEqual({ ars: 0, usd: -10, missingFx: 1 });
  });

  it("sin caja, el resultado es solo el de los activos", () => {
    expect(run([deposit(2_000_000), openCaucion], { noCash: true }).book.totalPnlArs).toBe(0);
  });
});

describe("el control del resultado contra la plata", () => {
  const buy = (ticker: string, species: "ars" | "mep" | "ccl", quantity: number, unitPrice: number, settlementCurrency = "ARS") =>
    ev("2026-06-02", { type: "BUY", instrument: bond(ticker, species), quantity, unitPrice, priceUnit: 100, grossAmount: (quantity * unitPrice) / 100, settlementCurrency });

  it("un bono que falta en el catálogo da error, aunque los dos libros valgan lo mismo", () => {
    const events = [deposit(1_080_000), buy("S29E7", "ars", 1_000_000, 108)];
    const missing = run(events, { catalog: CATALOG.filter((b) => b.ticker !== "S29E7"), dateISO: "2027-02-10" });
    expect(missing.quality.reconciliationDiff).toBe(0);
    expect(missing.quality.resultGaps).toEqual([{ symbol: "S29E7", diffArs: -1_080_000 }]);
    expect(missing.indicator).toMatchObject({ severity: "error", affectedIds: ["S29E7"] });
    expect(run(events, { dateISO: "2027-02-10" }).indicator.severity).toBe("ok");
  });

  it.each([
    ["pesos", "ars", "ARS", 90_000],
    ["MEP", "mep", "USD_MEP", 60],
    ["cable", "ccl", "USD_CCL", 58],
  ] as const)("AL30 en %s: compra, cupón, amortización, venta parcial y cobro pendiente cierran", (_, species, currency, price) => {
    const sell = ev("2026-10-01", { type: "SELL", instrument: bond("AL30", species), quantity: 400, unitPrice: price * 1.1, priceUnit: 100, grossAmount: 4 * price * 1.1, settlementCurrency: currency, fees: [{ kind: "broker", amount: price / 100, currency }] });
    const events = [buy("AL30", species, 1_000, price, currency), sell];
    for (const dateISO of ["2026-12-23", "2027-01-08", "2027-01-12"]) {
      for (const noCash of [false, true]) {
        const { book, unified, quality } = run(events, { quotes: { AL30: 90_300, AL30D: 60, AL30C: 58 }, dateISO, noCash });
        expect(quality.resultGaps).toEqual([]);
        // Y no porque el control lo haya salteado: sin su resultado, lo marca. Sin caja, el pago pendiente no se puede ver.
        if (!noCash || dateISO !== "2027-01-08") expect(resultGaps(unified, { ...book, results: [] })).toHaveLength(1);
      }
    }
  });

  it("si falta un dólar, no dice que está bien", () => {
    const { quality } = run([deposit(1_000)]);
    expect(evaluatePortfolioHealth({ quality: { ...quality, reconciliationDiff: null } }).indicators.find((i) => i.id === "nav_reconciliation")!.severity).toBe("warn");
  });
});
