import { describe, expect, it, vi } from "vitest";
import bondsCatalog from "@/data/bonds_catalog.json";
import { buildUnifiedBook } from "@/engine/portfolio/unifiedLedger";
import { cashLinesOf, deriveSystemEvents } from "@/engine/portfolio/portfolioState";
import { catalogMapOf, makeBondInstrument, projectLegacy } from "@/lib/portfolio/eventAdapters";
import { draftsFrom, viewOf, withLinked, type EventForm } from "@/lib/portfolio/eventForms";
import { compareMigration } from "@/lib/portfolio/migrationReview";
import { LEGACY_PORTFOLIO_KEYS } from "@/lib/portfolio/migrationV1";
import { PortfolioStore, type PortfolioStoreDeps } from "@/lib/portfolio/portfolioStore";
import { MemoryPortfolioRepository, PortfolioStorageError, type PortfolioRepository } from "@/lib/portfolio/repository";
import { createBackupPayload, parseAndValidateBackup, serializeBackup } from "@/lib/portfolioBackup";
import type { PortfolioEvent } from "@/types/portfolioV2";
import type { PortfolioTrade } from "@/types/turbonos";
import type { BondsCatalogFile } from "@/types/turbonos";

const catalog = (bondsCatalog as unknown as BondsCatalogFile).bonds;
const NOW = new Date("2026-12-23T18:00:00Z");
const TODAY = "2026-12-23";
const FX = { mep: 1500, ccl: 1550, isLive: false };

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

const form = (over: Partial<EventForm>): EventForm => ({
  kind: "DEPOSIT",
  date: "2026-12-01",
  accountId: "",
  currency: "ARS",
  toCurrency: "USD_MEP",
  instrument: null,
  toAccountId: null,
  lot: null,
  caucion: null,
  taxKind: "iigg",
  description: "",
  ...over,
});

function setup(raw: Record<string, string> = {}, over: Partial<PortfolioStoreDeps> = {}) {
  const saved = new Map(Object.entries(raw));
  let ms = NOW.getTime();
  const requestPersistence = vi.fn(async () => "persisted" as const);
  const keepPrefs = vi.fn(() => true);
  const store = new PortfolioStore({
    repo: new MemoryPortfolioRepository(),
    catalog,
    storage: { getItem: (k) => saved.get(k) ?? null, removeItem: (k) => void saved.delete(k) },
    now: () => new Date((ms += 1000)),
    requestPersistence,
    keepPrefs,
    ...over,
  });
  return { store, saved, requestPersistence, keepPrefs };
}

async function add(store: PortfolioStore, over: Partial<EventForm>) {
  const result = draftsFrom(form({ accountId: store.getState().accounts[0]?.id ?? "", ...over }), FX, TODAY);
  if (!result.ok) throw new Error(result.error);
  expect(await store.addEvents(result.drafts.map((d) => ({ ...d, accountId: d.accountId || undefined })))).toBe(true);
}
/** Lo que tiene que traer un evento cargado a mano; el resto lo pone el guardado. */
const eventBody = ({ accountId, settlementCurrency, fxRefs }: PortfolioEvent) => ({
  accountId,
  tradeDate: TODAY,
  settlementDate: TODAY,
  settlementTerm: "CI" as const,
  settlementCurrency,
  fxRefs,
});
const cashOf = (store: PortfolioStore) => cashLinesOf(buildUnifiedBook(store.getState().events, TODAY).cash).map((l) => [l.key, l.amount]);

describe("PortfolioStore", () => {
  it("la primera carga crea la cartera, pide almacenamiento persistente una vez y no inventa el depósito", async () => {
    const { store, requestPersistence } = setup();
    await store.start();
    expect(store.getState()).toMatchObject({ status: "ready", portfolios: [], events: [] });
    await store.updateLegacy((c) => ({ ...c, trades: [trade()] }));
    await store.createPortfolio("Largo plazo", "ARS");
    const { portfolios, persistence } = store.getState();
    expect(portfolios.map((p) => p.name)).toEqual(["Principal", "Largo plazo"]);
    expect(requestPersistence).toHaveBeenCalledTimes(1);
    expect(persistence).toBe("persisted");

    await store.selectPortfolio(portfolios[0].id);
    expect(store.getState().events.map((ev) => ev.type)).toEqual(["BUY"]);
    expect(cashOf(store)).toEqual([["cash:USD", -600]]);
  });

  it("anular no borra: agrega el inverso y la tenencia vuelve a cero", async () => {
    const { store } = setup();
    await store.updateLegacy((c) => ({ ...c, trades: [trade()] }));
    await store.reverse([store.getState().events[0].id], "Error de carga");
    const { events } = store.getState();
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ reversesEventId: events[0].id, note: "Error de carga" });
    expect(projectLegacy(events).trades).toEqual([]);
    // Anular dos veces lo mismo no agrega nada.
    await store.reverse([events[0].id], "Otra vez");
    expect(store.getState().events).toHaveLength(2);
  });

  it("archivar saca la cartera de la vista sin perder sus eventos", async () => {
    const { store } = setup();
    await store.updateLegacy((c) => ({ ...c, trades: [trade()] }));
    const id = store.getState().activeId!;
    await store.setArchived(id, true);
    expect(store.getState()).toMatchObject({ activeId: null, events: [] });
    await store.setArchived(id, false);
    expect(store.getState().activeId).toBe(id);
    expect(store.getState().events).toHaveLength(1);
  });

  it("filtra por cuenta y carga en la cuenta elegida", async () => {
    const { store } = setup();
    await add(store, { amount: 100 });
    await store.createAccount("iol", "IOL");
    const iol = store.getState().accounts.find((a) => a.broker === "iol")!;
    store.selectAccount(iol.id);
    await store.updateLegacy((c) => ({ ...c, trades: [trade()] }));
    expect(PortfolioStore.scopeOf(store.getState()).map((ev) => ev.type)).toEqual(["BUY"]);
    store.selectAccount(null);
    expect(PortfolioStore.scopeOf(store.getState())).toHaveLength(2);
  });

  it("si IndexedDB no abre, avisa y sigue en memoria sin poder limpiar lo de antes", async () => {
    const broken = new Proxy({} as PortfolioRepository, {
      get: () => async () => {
        throw new PortfolioStorageError("unavailable", "IndexedDB bloqueado");
      },
    });
    const { store, saved } = setup({ [LEGACY_PORTFOLIO_KEYS[0]]: "[]" }, { repo: broken });
    await store.start();
    expect(store.getState()).toMatchObject({ status: "ready", isSessionOnly: true, persistence: "unsupported", error: { kind: "unavailable" } });
    await store.confirmMigration();
    expect(saved.size).toBe(1);
  });

  it("una escritura que falla se informa y no cambia lo que se ve", async () => {
    const repo = new MemoryPortfolioRepository();
    const { store } = setup({}, { repo });
    await add(store, { amount: 100 });
    vi.spyOn(repo, "appendEvents").mockRejectedValue(new PortfolioStorageError("quota", "Sin lugar"));
    const result = draftsFrom(form({ accountId: store.getState().accounts[0].id, amount: 5 }), FX, TODAY);
    expect(await store.addEvents(result.ok ? result.drafts : [])).toBe(false);
    expect(store.getState().error).toEqual({ kind: "quota", message: "Sin lugar" });
    expect(store.getState().events).toHaveLength(1);
  });
});

describe("migración asistida", () => {
  const legacy = {
    "turbonos:v2:portfolio_trades": JSON.stringify([trade(), trade({ id: "t2", side: "SELL", nominalVN: 400, date: "2026-12-10" })]),
    "turbonos:v1:portfolio": JSON.stringify([{ id: "p1", ticker: "GD30", species: "mep", nominalVN: 500 }]),
  };

  it("migra sola, muestra cantidades iguales y limpia recién cuando se confirma", async () => {
    expect(LEGACY_PORTFOLIO_KEYS).toEqual(expect.arrayContaining(Object.keys(legacy)));
    const { store, saved, keepPrefs } = setup(legacy);
    await store.start();
    const { migration, events } = store.getState();
    expect(migration).toMatchObject({ eventCount: 3 });
    expect(migration?.backup?.portfolioTrades).toHaveLength(2);
    const before = { trades: JSON.parse(legacy["turbonos:v2:portfolio_trades"]), positions: JSON.parse(legacy["turbonos:v1:portfolio"]), assets: { positions: [], trades: [], incomes: [] } };
    expect(compareMigration(before, events).map((r) => [r.label, r.before, r.after, r.matches])).toEqual([
      ["AL30 (D)", 600, 600, true],
      ["GD30 (D)", 500, 500, true],
    ]);
    // Una tenencia que se perdiera aparece primero.
    expect(compareMigration(before, events.filter((ev) => ev.type !== "TRANSFER_IN"))[0]).toMatchObject({ label: "GD30 (D)", after: 0, matches: false });

    expect(saved.has("turbonos:v1:portfolio")).toBe(true);
    await store.confirmMigration();
    expect(keepPrefs).toHaveBeenCalled();
    expect(saved.has("turbonos:v1:portfolio")).toBe(false);
    expect(store.getState().migration).toBeNull();
    expect(store.getState().events).toHaveLength(3);
  });

  it("si no se pueden conservar los benchmarks, no limpia nada", async () => {
    const { store, saved } = setup(legacy, { keepPrefs: () => false });
    await store.start();
    expect(await store.confirmMigration()).toBe(false);
    expect(saved.has("turbonos:v1:portfolio")).toBe(true);
    expect(store.getState().error).not.toBeNull();
  });
});

describe("formularios de eventos", () => {
  it("una caución vence en día hábil, cobra interés simple y vuelve a la caja", async () => {
    const { store } = setup();
    await add(store, { amount: 1_000_000 });
    // 7 días desde el jueves 17/12 cae el 24, sin liquidación, y el 25 es feriado: vence el lunes 28.
    await add(store, { kind: "CAUCION_OPEN", date: "2026-12-17", amount: 1_000_000, tnaPct: 36.5, termDays: 7 });
    const open = store.getState().events.find((ev) => ev.type === "CAUCION_OPEN")!;
    expect(open).toMatchObject({ termDays: 11, maturityDate: "2026-12-28", expectedGrossInterest: 11_000 });
    const [caucion] = buildUnifiedBook(store.getState().events, TODAY).cash.openCauciones;
    await add(store, { kind: "CAUCION_MATURE", date: TODAY, caucion, amount: 6_000 });
    expect(cashOf(store)).toEqual([["cash:ARS", 1_006_000]]);
    // Anular la colocación arrastra el vencimiento: si no, el interés quedaría suelto.
    expect(withLinked(open, store.getState().events).map((ev) => ev.type)).toEqual(["CAUCION_OPEN", "CAUCION_MATURE"]);
  });

  it("pasar papeles entre cuentas propias lleva el costo y no cambia el total", async () => {
    const { store } = setup();
    await store.updateLegacy((c) => ({ ...c, trades: [trade()] }));
    await store.createAccount("iol", "IOL");
    const [from, to] = store.getState().accounts;
    const [lot] = buildUnifiedBook(store.getState().events, TODAY).lots;
    const out = { kind: "TRANSFER_OUT" as const, accountId: from.id, instrument: lot.instrument, lot, toAccountId: to.id };
    expect(draftsFrom(form({ ...out, quantity: 2000 }), FX, TODAY)).toMatchObject({ ok: false });
    await add(store, { ...out, quantity: 250 });
    const lots = buildUnifiedBook(store.getState().events, TODAY).lots.map((l) => [l.accountId, l.quantity, l.openCostNative]);
    expect(lots).toEqual(expect.arrayContaining([[from.id, 750, 450], [to.id, 250, 150]]));
    const sent = store.getState().events.find((ev) => ev.type === "TRANSFER_OUT")!;
    expect(withLinked(sent, store.getState().events)).toHaveLength(2);
  });

  it("rechaza lo que no se puede guardar bien", () => {
    const error = (over: Partial<EventForm>) => {
      const result = draftsFrom(form(over), FX, TODAY);
      return result.ok ? null : result.error;
    };
    expect(error({ amount: 1, date: "2026-12-24" })).toMatch(/fecha/);
    expect(error({ amount: 0 })).toMatch(/importe/);
    expect(error({ kind: "FX_CONVERSION", amount: 1, toAmount: 1, toCurrency: "ARS" })).toMatch(/distintas/);
    expect(error({ kind: "ADJUST", delta: -5 })).toMatch(/motivo/);
    // Sin papeles en la cuenta no se convierte en un ajuste de caja.
    expect(error({ kind: "ADJUST", delta: -5, description: "Sobra", adjustsAsset: true })).toMatch(/ningún papel/);
    expect(error({ kind: "SPLIT", ratio: 3 })).toMatch(/acción/);
  });

  it("sin tipo de cambio de la fecha lo deja en null, sin aproximarlo", () => {
    const result = draftsFrom(form({ amount: 10 }), { mep: null, ccl: null, isLive: false }, TODAY);
    expect(result.ok && result.drafts[0].fxRefs).toMatchObject({ mep: null, ccl: null, source: "legacy_missing" });
  });

  it("el importe que se lee es el que movió la caja", async () => {
    const { store } = setup();
    await add(store, { kind: "FX_CONVERSION", amount: 1_500_000, toAmount: 1000 });
    const [ev] = store.getState().events;
    expect(ev).toMatchObject({ impliedRate: 1500 });
    expect(viewOf(ev)).toMatchObject({ amount: 1000, currency: "USD" });
  });
});

describe("respaldo con el libro completo", () => {
  const AL30 = makeBondInstrument("AL30", "mep", catalogMapOf(catalog));
  /** Lo que baja la pantalla: el libro y, además, las listas de operaciones que deduce de él. */
  const download = async (store: PortfolioStore) => {
    const lists = projectLegacy(store.getState().events);
    return serializeBackup(
      createBackupPayload({ portfolioTrades: lists.trades, portfolioPositions: lists.positions, portfolioAssets: lists.assets, portfolioV2: await store.exportSnapshot() })
    );
  };
  const restore = async (text: string) => {
    const parsed = parseAndValidateBackup(text);
    if (!parsed.ok) throw new Error(parsed.errors.join());
    const { store } = setup();
    await store.start();
    expect(await store.restoreSnapshot(parsed.data.portfolioV2!)).toBe(true);
    return { store, warnings: parsed.warnings };
  };

  it("restaura todos los eventos que se pueden cargar, también los que no tienen precio", async () => {
    const { store } = setup();
    await store.updateLegacy((c) => ({ ...c, trades: [trade()] }));
    await store.createAccount("iol", "Otra");
    const [accountId, toAccountId] = store.getState().accounts.map((a) => a.id);
    const lot = buildUnifiedBook(store.getState().events, TODAY).lots[0];
    await add(store, { accountId, amount: 1_000_000 });
    await add(store, { accountId, kind: "WITHDRAWAL", amount: 1000 });
    await add(store, { accountId, kind: "FX_CONVERSION", amount: 150_000, toAmount: 100 });
    await add(store, { accountId, kind: "FEE", amount: 500 });
    await add(store, { accountId, kind: "TAX", amount: 500 });
    await add(store, { accountId, kind: "CAUCION_OPEN", amount: 100_000, tnaPct: 25, termDays: 7 });
    // Los tres que en la lista de operaciones van con precio 0.
    await add(store, { accountId, kind: "TRANSFER_IN", instrument: AL30, quantity: 500 });
    await add(store, { accountId, kind: "TRANSFER_OUT", instrument: AL30, quantity: 100, lot });
    await add(store, { accountId, kind: "TRANSFER_OUT", instrument: AL30, quantity: 100, lot, toAccountId });
    const [buy] = store.getState().events;
    await store.addEvents([
      { ...eventBody(buy), type: "ADJUST", instrument: AL30, cashCurrency: null, quantityDelta: 50, amountDelta: null, reason: "Conciliación" },
    ]);
    const { events } = store.getState();
    expect(events.map((ev) => ev.type)).toContain("ADJUST");

    const text = await download(store);
    expect(JSON.parse(text).portfolioTrades.some((t: PortfolioTrade) => t.pricePer100 === 0)).toBe(true);
    const back = await restore(text);
    expect(back.warnings).toEqual([]);
    expect(back.store.getState().events).toEqual(events);
  });

  it("sin el libro, una operación con precio 0 se sigue rechazando", () => {
    const text = serializeBackup(createBackupPayload({ portfolioTrades: [trade({ pricePer100: 0 })] }));
    expect(parseAndValidateBackup(text)).toMatchObject({ ok: false });
  });

  it("conserva el modo de caja de cada cartera y no pisa el que ya se eligió", async () => {
    const { store } = setup();
    await store.updateLegacy((c) => ({ ...c, trades: [trade()] }));
    await store.setCashMode("invested_only");
    const [first] = store.getState().portfolios;
    await store.createPortfolio("Con caja", "ARS");
    const text = await download(store);

    const { store: other } = await restore(text);
    expect(other.getState()).toMatchObject({ activeId: first.id, cashMode: "invested_only" });
    await other.selectPortfolio(other.getState().portfolios.find((p) => p.name === "Con caja")!.id);
    expect(other.getState().cashMode).toBe("full");

    await other.selectPortfolio(first.id);
    await other.setCashMode("full");
    const parsed = parseAndValidateBackup(text);
    if (!parsed.ok) throw new Error(parsed.errors.join());
    await other.restoreSnapshot(parsed.data.portfolioV2!);
    expect(other.getState().cashMode).toBe("full");
  });

  it("de la configuración solo viaja el modo de caja", async () => {
    const { store } = setup();
    await store.createPortfolio("P", "ARS");
    const snapshot = await store.exportSnapshot();
    const [{ id }] = snapshot.portfolios;
    const payload = createBackupPayload({
      portfolioTrades: [],
      portfolioV2: { ...snapshot, config: { [`cash_mode:${id}`]: "invested_only", "cash_mode:otra": "full", macro_spine: [1], legacy_backup_v1: {} } },
    });
    expect(payload.portfolioV2?.config).toEqual({ [`cash_mode:${id}`]: "invested_only" });
  });

  it("un libro de 10.000 operaciones se puede restaurar", async () => {
    const { store } = setup();
    await store.updateLegacy((c) => ({ ...c, trades: Array.from({ length: 10_000 }, (_, i) => trade({ id: `t${i}` })) }));
    const { store: other } = await restore(await download(store));
    expect(other.getState().events).toHaveLength(10_000);
  });

  it("va y vuelve sin duplicar, y descarta lo ilegible con aviso", async () => {
    const { store } = setup();
    await store.updateLegacy((c) => ({ ...c, trades: [trade()] }));
    await store.reverse([store.getState().events[0].id], "Error");
    const text = serializeBackup(createBackupPayload({ portfolioTrades: [], portfolioV2: await store.exportSnapshot() }));
    const parsed = parseAndValidateBackup(text);
    if (!parsed.ok) throw new Error(parsed.errors.join());
    expect(parsed.warnings).toEqual([]);

    const other = setup().store;
    await other.start();
    await other.restoreSnapshot(parsed.data.portfolioV2!);
    await other.restoreSnapshot(parsed.data.portfolioV2!);
    expect(other.getState().events).toEqual(store.getState().events);

    const raw = JSON.parse(text);
    raw.portfolioV2.events[0].quantity = "mil";
    const damaged = parseAndValidateBackup(JSON.stringify(raw));
    expect(damaged.ok && damaged.data.portfolioV2?.events).toHaveLength(1);
    expect(damaged.ok && damaged.warnings.join()).toMatch(/1 registro/);
  });
});

it("los eventos que deduce la app no se guardan", async () => {
  const { store } = setup();
  await store.updateLegacy((c) => ({ ...c, trades: [trade({ date: "2026-01-05" })] }));
  const { events } = store.getState();
  const derived = deriveSystemEvents({
    events,
    collected: [{ date: "2026-07-13", ticker: "AL30", species: "mep", nominalHeld: 1000, couponAmount: 4, principalAmount: 0, totalAmount: 4, amountArs: 6000, amountUsd: 4, currency: "USD", recordDate: "2026-07-08" } as never],
    adjustments: [],
    todayISO: TODAY,
  });
  expect(derived.map((ev) => [ev.type, ev.source])).toEqual([["COUPON", "system_flow"]]);
  expect(store.getState().events).toHaveLength(1);
});
