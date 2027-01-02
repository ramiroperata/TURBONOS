import { describe, expect, it } from "vitest";
import bondsCatalog from "@/data/bonds_catalog.json";
import { buildRadarEvents } from "@/engine/portfolio/radar";
import { draftOf, pendingReviews, rationaleCoverage, readRationaleDraft, RATIONALE_MAX_LENGTH } from "@/engine/portfolio/rationale";
import { buildUnifiedBook } from "@/engine/portfolio/unifiedLedger";
import { catalogMapOf } from "@/lib/portfolio/eventAdapters";
import { prefillFromEvent } from "@/lib/portfolio/eventForms";
import { PortfolioStore } from "@/lib/portfolio/portfolioStore";
import { MemoryPortfolioRepository } from "@/lib/portfolio/repository";
import { createBackupPayload, parseAndValidateBackup, serializeBackup } from "@/lib/portfolioBackup";
import type { BookHolding, PortfolioBook } from "@/types/portfolio";
import type { TradeRationale } from "@/types/portfolioV2";
import type { BondsCatalogFile, PortfolioTrade } from "@/types/turbonos";

const catalog = (bondsCatalog as unknown as BondsCatalogFile).bonds;
const TODAY = "2026-12-23";
const WHY: TradeRationale = { reason: "Rinde más que GD30", invalidation: "El spread baja de 50 pb", reviewDate: "2027-01-10" };

const trade = (over: Partial<PortfolioTrade> = {}): PortfolioTrade => ({
  id: "t1",
  date: "2026-12-01",
  side: "BUY",
  ticker: "AL30",
  species: "mep",
  nominalVN: 1000,
  pricePer100: 60,
  feePct: 0,
  fxMepAtTrade: 1500,
  settlementTerm: "24H",
  ...over,
});

function setup() {
  let ms = Date.parse("2026-12-23T18:00:00Z");
  return new PortfolioStore({ repo: new MemoryPortfolioRepository(), catalog, storage: null, now: () => new Date((ms += 1000)) });
}
const addTrade = (store: PortfolioStore, over: Partial<PortfolioTrade> = {}, rationale: TradeRationale | null = WHY) =>
  store.updateLegacy((c) => ({ ...c, trades: [...c.trades, trade(over)] }), "manual", { id: over.id ?? "t1", rationale });
const backupOf = async (store: PortfolioStore) => serializeBackup(createBackupPayload({ portfolioTrades: [], portfolioV2: await store.exportSnapshot() }));
const read = (text: string) => {
  const parsed = parseAndValidateBackup(text);
  if (!parsed.ok) throw new Error(parsed.errors.join());
  return parsed;
};

describe("el motivo de una operación", () => {
  it("se guarda solo en la operación que entra, y no cambia ninguna cuenta", async () => {
    const plain = setup();
    await addTrade(plain, {}, null);
    await addTrade(plain, { id: "t2" }, null);
    const store = setup();
    await addTrade(store, {}, null);
    await addTrade(store, { id: "t2" });
    expect(store.getState().events.map((ev) => ev.rationale)).toEqual([undefined, WHY]);
    const lotsOf = (s: PortfolioStore) => buildUnifiedBook(s.getState().events, TODAY).lots.map(({ quantity, openCostNative, realizedPnlNative }) => ({ quantity, openCostNative, realizedPnlNative }));
    expect(lotsOf(store)).toEqual(lotsOf(plain));
  });

  it("se cambia y se borra sin anular la operación", async () => {
    const store = setup();
    await addTrade(store, {}, null);
    const [before] = store.getState().events;
    await store.setRationale(before.id, WHY);
    expect(store.getState().events).toEqual([{ ...before, rationale: WHY }]);
    await store.setRationale(before.id, null);
    expect(store.getState().events).toEqual([before]);
    expect(await store.setRationale("no-existe", WHY)).toBe(false);
  });

  it("corregir la operación lo conserva; el registro inverso no lo repite", async () => {
    const store = setup();
    await addTrade(store);
    await store.updateLegacy((c) => ({ ...c, trades: c.trades.map((t) => ({ ...t, pricePer100: 61 })) }));
    const { events } = store.getState();
    expect(events).toHaveLength(3);
    expect(events.find((ev) => ev.reversesEventId !== null)?.rationale).toBeUndefined();
    expect(events.find((ev) => ev.type === "BUY" && ev.unitPrice === 61)?.rationale).toEqual(WHY);
  });

  it("anular y editar lo trae al formulario", async () => {
    const store = setup();
    await addTrade(store);
    expect(prefillFromEvent(store.getState().events[0], catalogMapOf(catalog))).toMatchObject({ target: "trade", draft: { rationale: WHY } });
  });

  it("una fecha pasada solo se acepta si ya estaba guardada", () => {
    const late = { ...WHY, reviewDate: "2026-12-01" };
    expect(readRationaleDraft(draftOf(late), TODAY)).toMatchObject({ ok: false });
    expect(readRationaleDraft(draftOf(late), TODAY, late)).toEqual({ ok: true, rationale: late });
    expect(readRationaleDraft({ reason: "  ", invalidation: "", reviewDate: TODAY }, TODAY)).toEqual({ ok: true, rationale: { reviewDate: TODAY } });
    expect(readRationaleDraft({ reason: " ", invalidation: "", reviewDate: "" }, TODAY)).toEqual({ ok: true, rationale: null });
  });
});

describe("el motivo en el respaldo", () => {
  it("va y vuelve entero", async () => {
    const store = setup();
    await addTrade(store);
    const other = setup();
    await other.restoreSnapshot(read(await backupOf(store)).data.portfolioV2!);
    expect(other.getState().events).toEqual(store.getState().events);
  });

  it("un respaldo de antes, sin motivos, abre igual y no borra los que hay", async () => {
    const store = setup();
    await addTrade(store, {}, null);
    const old = await backupOf(store);
    expect(old).not.toContain("rationale");
    const other = setup();
    const parsed = read(old);
    expect(parsed.warnings).toEqual([]);
    await other.restoreSnapshot(parsed.data.portfolioV2!);
    expect(other.getState().events).toEqual(store.getState().events);

    await store.setRationale(store.getState().events[0].id, WHY);
    await store.restoreSnapshot(parsed.data.portfolioV2!);
    expect(store.getState().events[0].rationale).toEqual(WHY);
  });

  it("suma el que falta a una operación que ya estaba, sin pisar el escrito acá", async () => {
    const store = setup();
    await addTrade(store);
    await addTrade(store, { id: "t2" });
    const full = await backupOf(store);
    const [first, second] = store.getState().events;
    await store.setRationale(first.id, null);
    await store.setRationale(second.id, { reason: "Otro" });
    await store.restoreSnapshot(read(full).data.portfolioV2!);
    expect(store.getState().events.map((ev) => ev.rationale)).toEqual([WHY, { reason: "Otro" }]);
  });

  it("uno ilegible se descarta sin perder la operación", async () => {
    const store = setup();
    await addTrade(store);
    const raw = JSON.parse(await backupOf(store));
    raw.portfolioV2.events[0].rationale = { reason: "x".repeat(900), invalidation: 7, reviewDate: "2027-02-30" };
    expect(read(JSON.stringify(raw)).data.portfolioV2?.events[0].rationale).toEqual({ reason: "x".repeat(RATIONALE_MAX_LENGTH) });
    raw.portfolioV2.events[0].rationale = "roto";
    const [event] = read(JSON.stringify(raw)).data.portfolioV2!.events;
    expect(event).toMatchObject({ type: "BUY", quantity: 1000 });
    expect(event).not.toHaveProperty("rationale");
  });
});

describe("lo que se dejó para revisar", () => {
  const held = (symbol: string) => ({ holdingClass: "bond", symbol, species: "mep", quantity: 1000, valueArs: 100, weightPct: 100, feedKey: null }) as unknown as BookHolding;
  const reviewsOf = (store: PortfolioStore, holdings: BookHolding[], days: number) =>
    buildRadarEvents({
      book: { holdings, ledger: { upcomingCashflows: [] } } as unknown as PortfolioBook,
      catalog,
      events: [],
      actionsOf: () => [],
      ledgerEvents: store.getState().events,
      todayISO: TODAY,
      days,
    }).map((e) => [e.title, e.date, e.weightPct]);

  it("entra en «Lo que viene» dentro del plazo, y lo atrasado queda primero", async () => {
    const store = setup();
    await addTrade(store);
    await addTrade(store, { id: "t2" }, { reviewDate: "2026-12-20" });
    await addTrade(store, { id: "t3" }, { reviewDate: "2027-03-01" });
    await addTrade(store, { id: "t4" }, { reason: "Sin fecha" });
    expect(reviewsOf(store, [held("AL30")], 30)).toEqual([
      ["Revisar la compra de AL30", "2026-12-20", 100],
      ["Revisar la compra de AL30", "2027-01-10", 100],
    ]);
    expect(reviewsOf(store, [held("AL30")], 90)).toHaveLength(3);
  });

  it("no avisa por una compra anulada ni por algo que ya no se tiene; una venta se revisa igual", async () => {
    const store = setup();
    await addTrade(store);
    await addTrade(store, { id: "t2", side: "SELL" });
    expect(reviewsOf(store, [], 30)).toEqual([["Revisar la venta de AL30", "2027-01-10", null]]);
    await store.reverse([store.getState().events.find((ev) => ev.type === "SELL")!.id], "Error");
    expect(reviewsOf(store, [], 30)).toEqual([]);
    expect(pendingReviews(store.getState().events, new Set(["AL30"]), "2027-01-10")).toHaveLength(1);
  });

  it("cuenta cuántas compras y ventas vigentes tienen motivo", async () => {
    const store = setup();
    await addTrade(store);
    await addTrade(store, { id: "t2" }, { reviewDate: "2027-01-10" });
    await addTrade(store, { id: "t3" }, null);
    expect(rationaleCoverage(store.getState().events)).toEqual({ withReason: 1, total: 3 });
    await store.reverse([store.getState().events[0].id], "Error");
    expect(rationaleCoverage(store.getState().events)).toEqual({ withReason: 0, total: 2 });
  });
});
