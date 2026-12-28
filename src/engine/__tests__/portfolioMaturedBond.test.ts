import { describe, expect, it } from "vitest";
import bondsCatalog from "@/data/bonds_catalog.json";
import remData from "@/data/rem_defaults.json";
import { createGlobalFromRem, valuateCatalog } from "@/engine/dcfEngine";
import { buildPortfolioBook } from "@/engine/portfolio/book";
import { cashLinesOf, deriveSystemEvents, valuePortfolio } from "@/engine/portfolio/portfolioState";
import { buildUnifiedBook } from "@/engine/portfolio/unifiedLedger";
import { computePortfolioLedgerAnalytics } from "@/engine/portfolioEngine";
import { archiveMatured, pruneExpiredBonds } from "@/lib/catalogBuilder";
import { catalogMapOf, instantsFrom, makeBondInstrument, projectLegacy } from "@/lib/portfolio/eventAdapters";
import { newUuidV7, type PortfolioEvent } from "@/types/portfolioV2";
import type { BondCatalogItem, BondsCatalogFile, LiveFxSnapshot, RemDefaults } from "@/types/turbonos";

const file = bondsCatalog as unknown as BondsCatalogFile;
const rem = remData as unknown as RemDefaults;
const TODAY = "2027-03-01";
const liveFx = { mep: 1500, ccl: 1550 } as LiveFxSnapshot;
const S29E7 = makeBondInstrument("S29E7", "ars", catalogMapOf(file.bonds));

const instant = instantsFrom(new Date("2026-12-23T12:00:00.000Z"));
function ev(body: object): PortfolioEvent {
  const now = instant();
  return {
    id: newUuidV7(now),
    portfolioId: "p",
    accountId: "a",
    tradeDate: "2026-12-23",
    settlementDate: "2026-12-23",
    settlementTerm: "CI",
    settlementCurrency: "ARS",
    fxRefs: { mep: 1500, ccl: 1550, a3500: null, source: "user", asOf: "2026-12-23" },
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
const events = [
  ev({ type: "DEPOSIT", cashCurrency: "ARS", amount: 1_080_000 }),
  ev({ type: "BUY", instrument: S29E7, quantity: 1_000_000, unitPrice: 108, priceUnit: 100, grossAmount: 1_080_000 }),
];

function run(catalog: BondCatalogItem[]) {
  const valuations = valuateCatalog({
    catalog,
    rem,
    globalScenario: createGlobalFromRem(rem),
    overridesByTicker: {},
    quotes: {},
    priceMode: "mid",
    valuationDateISO: TODAY,
  });
  const { trades, positions, assets } = projectLegacy(events);
  const ledger = computePortfolioLedgerAnalytics({ trades, legacyPositions: positions, valuations, quotes: {}, liveFx, valuationDateISO: TODAY });
  const unified = buildUnifiedBook([...events, ...deriveSystemEvents({ events, collected: ledger.collectedCashflows, adjustments: [], todayISO: TODAY })], TODAY);
  const book = buildPortfolioBook({ ledger, trades, valuations, quotes: {}, assets, assetQuotes: {}, funds: {}, cashLines: cashLinesOf(unified.cash), liveFx, officialFx: null, dateISO: TODAY });
  const { nav, quality } = valuePortfolio(unified, book, null);
  return { nav, total: book.totalArs, result: book.totalPnlArs, diff: quality.reconciliationDiff };
}

describe("un bono que ya venció", () => {
  // S29E7 paga $111,68 cada 100 el 29/01/2027.
  const expected = { nav: 1_116_800, total: 1_116_800, result: 36_800, diff: 0 };

  it("deja en la caja lo que pagó mientras sigue en el catálogo", () => {
    const now = run(file.bonds);
    for (const [key, value] of Object.entries(expected)) expect(now[key as keyof typeof now]).toBeCloseTo(value, 2);
  });

  it("vale lo mismo después de que la limpieza lo saca del catálogo", () => {
    const { catalog, pruned } = pruneExpiredBonds(file, TODAY, 30);
    expect(catalog.bonds.some((b) => b.ticker === "S29E7")).toBe(false);
    const archive = archiveMatured({ bonds: [], corporate: [] }, pruned);
    const after = run([...catalog.bonds, ...archive.bonds]);
    for (const [key, value] of Object.entries(expected)) expect(after[key as keyof typeof after]).toBeCloseTo(value, 2);
  });
});
