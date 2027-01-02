import { describe, expect, it, vi } from "vitest";
import bondsCatalogData from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import { createGlobalFromRem, valuateCatalog } from "@/engine/dcfEngine";
import { buildPortfolioBook } from "@/engine/portfolio/book";
import { buildUnifiedBook, evaluateUnifiedPortfolio } from "@/engine/portfolio/unifiedLedger";
import { computePortfolioLedgerAnalytics } from "@/engine/portfolioEngine";
import { FLOWS_REVISION } from "@/lib/historyFlowFixes";
import {
  fetchBatchedPortfolioHistory,
  type HistoryLoadProgress,
} from "@/lib/portfolio/historyBatcher";
import {
  confirmLegacyCleanup,
  LEGACY_BACKUP_KEY,
  LEGACY_PORTFOLIO_KEYS,
  migrateLegacyPortfolio,
  MIGRATION_DONE_KEY,
  type LegacyStorageAccess,
} from "@/lib/portfolio/migrationV1";
import {
  IndexedDbPortfolioRepository,
  MACRO_SPINE_CONFIG_KEY,
  MemoryPortfolioRepository,
  PORTFOLIO_DB_NAME,
  PortfolioStorageError,
  requestPersistentStorage,
  type PortfolioRepository,
} from "@/lib/portfolio/repository";
import { PortfolioStore } from "@/lib/portfolio/portfolioStore";
import { parseAndValidateBackup } from "@/lib/portfolioBackup";
import type { FeedKey, PortfolioAssets, PortfolioHistoryResponse } from "@/types/portfolio";
import type { BuyEvent, InstrumentRef, MarketPriceInput, PortfolioEvent } from "@/types/portfolioV2";
import type { BondsCatalogFile, LiveFxSnapshot, MarketQuote, PortfolioPosition, PortfolioTrade, RemDefaults } from "@/types/turbonos";

// ---------------------------------------------------------------------------
// Mock fiel en memoria de IndexedDB (cero dependencias npm externas)
// ---------------------------------------------------------------------------

interface FakeStoreDef {
  keyPath: string;
  indexes: Map<string, string>;
  rows: Map<string, unknown>;
}

function createFakeIdbFactory(): { factory: IDBFactory; stores: Map<string, FakeStoreDef>; failWithQuotaAfter: (writes: number) => void } {
  const stores = new Map<string, FakeStoreDef>();
  let writesUntilQuota: number | null = null;
  let openedOnce = false;

  const makeRequest = <T>(): IDBRequest<T> => {
    const req = {
      result: undefined as unknown as T,
      error: null as DOMException | null,
      onsuccess: null as ((ev: Event) => void) | null,
      onerror: null as ((ev: Event) => void) | null,
    };
    return req as unknown as IDBRequest<T>;
  };

  const makeDb = (): IDBDatabase => {
    const db = {
      name: PORTFOLIO_DB_NAME,
      version: 1,
      get objectStoreNames() {
        const names = Array.from(stores.keys());
        return {
          contains: (n: string) => stores.has(n),
          length: names.length,
          item: (i: number) => names[i] ?? null,
          [Symbol.iterator]: () => names[Symbol.iterator](),
        } as unknown as DOMStringList;
      },
      createObjectStore(name: string, opts: { keyPath: string }) {
        const def: FakeStoreDef = { keyPath: opts.keyPath, indexes: new Map(), rows: new Map() };
        stores.set(name, def);
        return {
          createIndex: (idxName: string, keyPath: string) => {
            def.indexes.set(idxName, keyPath);
            return {};
          },
        } as unknown as IDBObjectStore;
      },
      transaction(storeNames: string[] | string, _mode?: IDBTransactionMode) {
        void storeNames;
        let pending = 0;
        let aborted = false;
        // Como en el navegador: si la transacción se cae, vuelve lo que había.
        const before = new Map(Array.from(stores, ([name, def]) => [name, new Map(def.rows)]));
        const rollback = () => {
          aborted = true;
          for (const [name, rows] of before) stores.get(name)!.rows = rows;
        };
        const tx = {
          abort() {
            rollback();
            queueMicrotask(() => tx.onabort?.(new Event("abort")));
          },
          error: null as DOMException | null,
          oncomplete: null as ((ev: Event) => void) | null,
          onerror: null as ((ev: Event) => void) | null,
          onabort: null as ((ev: Event) => void) | null,
          objectStore(name: string) {
            const def = stores.get(name);
            if (!def) throw new Error(`ObjectStore inexistente: ${name}`);
            const schedule = <T>(fn: () => T): IDBRequest<T> => {
              const req = makeRequest<T>();
              pending += 1;
              queueMicrotask(() => {
                if (aborted) return;
                try {
                  const res = fn();
                  (req as unknown as { result: T }).result = res;
                  req.onsuccess?.(new Event("success"));
                } catch (err) {
                  rollback();
                  const domErr = err as DOMException;
                  (req as unknown as { error: DOMException }).error = domErr;
                  tx.error = domErr;
                  req.onerror?.(new Event("error"));
                  tx.onerror?.(new Event("error"));
                  tx.onabort?.(new Event("abort"));
                  return;
                }
                pending -= 1;
                if (pending === 0 && !aborted) {
                  // La transacción sigue abierta mientras lo que se leyó pide escribir algo más.
                  setTimeout(() => {
                    if (pending === 0 && !aborted) {
                      tx.oncomplete?.(new Event("complete"));
                    }
                  }, 0);
                }
              });
              return req;
            };
            const putImpl = (val: unknown) =>
              schedule(() => {
                if (writesUntilQuota !== null && writesUntilQuota-- === 0) {
                  writesUntilQuota = null;
                  throw new DOMException("Quota exceeded", "QuotaExceededError");
                }
                const key = String((val as Record<string, unknown>)[def.keyPath]);
                def.rows.set(key, structuredClone(val));
                return key;
              });
            return {
              put: putImpl,
              get: (key: string) => schedule(() => structuredClone(def.rows.get(String(key)))),
              getAll: () => schedule(() => Array.from(def.rows.values(), (v) => structuredClone(v))),
              clear: () =>
                schedule(() => {
                  def.rows.clear();
                  return undefined;
                }),
              index: (idxName: string) => {
                const kp = def.indexes.get(idxName);
                if (!kp) throw new Error(`Índice inexistente: ${name}.${idxName}`);
                return {
                  getAll: (query: unknown) =>
                    schedule(() =>
                      Array.from(def.rows.values())
                        .filter((row) => (row as Record<string, unknown>)[kp] === query)
                        .map((v) => structuredClone(v))
                    ),
                };
              },
            } as unknown as IDBObjectStore;
          },
        };
        return tx as unknown as IDBTransaction;
      },
    };
    return db as unknown as IDBDatabase;
  };

  const factory = {
    open(_name: string, _version?: number) {
      const db = makeDb();
      const req = makeRequest<IDBDatabase>() as unknown as IDBOpenDBRequest;
      queueMicrotask(() => {
        (req as unknown as { result: IDBDatabase }).result = db;
        if (!openedOnce) {
          openedOnce = true;
          req.onupgradeneeded?.(new Event("upgradeneeded") as IDBVersionChangeEvent);
        }
        req.onsuccess?.(new Event("success"));
      });
      return req;
    },
  } as unknown as IDBFactory;

  return {
    factory,
    stores,
    /** Se llena después de `writes` escrituras. */
    failWithQuotaAfter: (writes: number) => {
      writesUntilQuota = writes;
    },
  };
}

function createMemoryStorage(initial: Record<string, string> = {}): LegacyStorageAccess & { map: Map<string, string> } {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

const SAMPLE_INSTRUMENT: InstrumentRef = {
  instrumentId: "BONO:AL30",
  underlyingId: "BONO:AL30",
  assetKind: "bond",
  symbol: "AL30",
  species: "ars",
  quoteCurrency: "ARS",
  paymentCurrency: "USD_MEP",
  economicExposure: "USD_HD",
  catalogSource: "bonds_catalog",
};

function makeBuyEvent(id: string, hash: string | null, batchId: string | null = null): BuyEvent {
  return {
    id,
    portfolioId: "p-1",
    accountId: "a-1",
    tradeDate: "2026-10-05",
    settlementDate: "2026-10-05",
    settlementTerm: "CI",
    settlementCurrency: "ARS",
    fxRefs: { mep: 1400, ccl: 1470, a3500: 1200, source: "al30_close", asOf: "2026-10-05" },
    fees: [],
    taxes: [],
    source: "import",
    importBatchId: batchId,
    sourceRowHash: hash,
    reversesEventId: null,
    createdAt: "2026-10-05T15:00:00.000Z",
    type: "BUY",
    instrument: SAMPLE_INSTRUMENT,
    quantity: 100,
    unitPrice: 100,
    priceUnit: 100,
    grossAmount: 100,
  };
}

async function runRepoContractSuite(repo: PortfolioRepository): Promise<void> {
  await repo.savePortfolio({
    id: "p-1",
    name: "Principal",
    baseCurrency: "MEP",
    createdAt: "2026-10-01T00:00:00.000Z",
    archivedAt: null,
    tags: [],
  });
  await repo.saveAccount({
    id: "a-1",
    portfolioId: "p-1",
    broker: "cocos",
    label: "Cocos",
    currencyScope: ["ARS", "USD_MEP"],
    createdAt: "2026-10-01T00:00:00.000Z",
  });
  expect(await repo.listPortfolios()).toHaveLength(1);
  expect(await repo.listAccounts("p-1")).toHaveLength(1);

  const batch = {
    id: "batch-1",
    accountId: "a-1",
    adapterId: "cocos_csv" as const,
    fileName: "op.csv",
    fileHash: "h1",
    importedAt: "2026-10-05T16:00:00.000Z",
    rowCount: 2,
    eventIds: [] as string[],
    warnings: [],
    revertedAt: null,
  };
  const first = await repo.appendEvents([makeBuyEvent("e-1", "rh-1", "batch-1"), makeBuyEvent("e-2", "rh-2", "batch-1")], batch);
  expect(first).toEqual({ written: 2, skippedDuplicates: 0 });
  const dup = await repo.appendEvents([makeBuyEvent("e-3", "rh-1", "batch-2")]);
  expect(dup).toEqual({ written: 0, skippedDuplicates: 1 });

  const original = (await repo.listEvents()).find((ev) => ev.id === "e-1")!;
  await repo.setRationale("e-1", { reason: "Comprime contra la curva", reviewDate: "2027-03-01" });
  expect((await repo.listEvents()).find((ev) => ev.id === "e-1")).toEqual({ ...original, rationale: { reason: "Comprime contra la curva", reviewDate: "2027-03-01" } });
  await repo.setRationale("e-1", null);
  expect((await repo.listEvents()).find((ev) => ev.id === "e-1")).toStrictEqual(original);
  await expect(repo.setRationale("no-existe", { reason: "x" })).rejects.toThrow("ya no está en el libro");

  const revs = await repo.revertImportBatch("batch-1", "2026-10-06T12:00:00.000Z");
  expect(revs).toHaveLength(2);
  const batches = await repo.listImportBatches("p-1");
  expect(batches[0].revertedAt).toBe("2026-10-06T12:00:00.000Z");

  const snap = await repo.exportSnapshot();
  expect(snap.events).toHaveLength(4);
  await repo.clearAll();
  expect(await repo.listEvents()).toHaveLength(0);
}

describe("PortfolioRepository (IndexedDB v1 y memoria)", () => {
  it("cumple el contrato en MemoryPortfolioRepository", async () => {
    await runRepoContractSuite(new MemoryPortfolioRepository());
  });

  it("crea los 7 object stores e índices en IndexedDB, cumple contrato y propaga QuotaExceededError", async () => {
    const fake = createFakeIdbFactory();
    const repo = new IndexedDbPortfolioRepository(fake.factory);
    await runRepoContractSuite(repo);

    expect(Array.from(fake.stores.keys()).sort()).toEqual([
      "accounts",
      "config",
      "events",
      "importBatches",
      "marketCache",
      "outbox",
      "portfolios",
    ]);
    expect(Array.from(fake.stores.get("events")!.indexes.keys()).sort()).toEqual([
      "accountId",
      "importBatchId",
      "portfolioId",
      "sourceRowHash",
      "tradeDate",
    ]);

    fake.failWithQuotaAfter(0);
    await expect(
      repo.savePortfolio({
        id: "p-q",
        name: "Cuota",
        baseCurrency: "ARS",
        createdAt: "2026-10-01T00:00:00.000Z",
        archivedAt: null,
        tags: [],
      })
    ).rejects.toSatisfy((err: unknown) => err instanceof PortfolioStorageError && err.kind === "quota");
  });

  describe("restaurar un respaldo entra todo o no entra nada", () => {
    const batch = { id: "batch-1", accountId: "a-1", adapterId: "cocos_csv" as const, fileName: "op.csv", fileHash: "h1", importedAt: "2026-10-05T16:00:00.000Z", rowCount: 2, eventIds: ["e-1", "e-2"], warnings: [], revertedAt: null };
    const snapshot = {
      schemaVersion: 2 as const,
      exportedAt: "2026-10-06T00:00:00.000Z",
      portfolios: [{ id: "p-1", name: "Respaldo", baseCurrency: "ARS" as const, createdAt: "2026-10-01T00:00:00.000Z", archivedAt: null, tags: [] }],
      accounts: [{ id: "a-1", portfolioId: "p-1", broker: "cocos" as const, label: "Cocos", currencyScope: ["ARS" as const], createdAt: "2026-10-01T00:00:00.000Z" }],
      events: [makeBuyEvent("e-1", "a-1:rh-1", "batch-1"), makeBuyEvent("e-2", "a-1:rh-2", "batch-1")],
      importBatches: [batch],
      config: { "cash_mode:p-1": "invested_only" },
    };
    const open = async () => {
      const fake = createFakeIdbFactory();
      const repo = new IndexedDbPortfolioRepository(fake.factory);
      const store = new PortfolioStore({ repo, catalog: [], storage: null });
      await store.start();
      return { fake, repo, store };
    };

    // Cartera, cuenta, dos eventos, lote, modo de caja y cartera abierta.
    it.each([0, 1, 2, 3, 4, 5, 6])("si el navegador se queda sin espacio después de %i escrituras, queda como estaba", async (writes) => {
      const { fake, repo, store } = await open();
      const before = await repo.exportSnapshot();
      fake.failWithQuotaAfter(writes);
      expect(await store.restoreSnapshot(snapshot)).toBe(false);
      expect(store.getState().error?.kind).toBe("quota");
      expect({ ...(await repo.exportSnapshot()), exportedAt: "" }).toEqual({ ...before, exportedAt: "" });

      expect(await store.restoreSnapshot(snapshot)).toBe(true);
      expect(store.getState()).toMatchObject({ activeId: "p-1", cashMode: "invested_only", batches: [batch] });
      expect(store.getState().events.map((ev) => ev.id)).toEqual(["e-1", "e-2"]);
    });

    it("no toca lo que ya estaba", async () => {
      const { repo, store } = await open();
      await store.restoreSnapshot(snapshot);
      await store.updatePortfolio("p-1", { name: "Otro nombre" });
      await store.setCashMode("full");
      expect(await store.restoreSnapshot(snapshot)).toBe(true);
      expect(store.getState()).toMatchObject({ portfolios: [{ name: "Otro nombre" }], cashMode: "full" });
      expect(await repo.listEvents()).toHaveLength(2);
    });

    it("deshacer la misma importación en dos pestañas la deshace una sola vez", async () => {
      const { repo, store } = await open();
      await store.restoreSnapshot(snapshot);
      const other = new PortfolioStore({ repo, catalog: [], storage: null });
      await other.start();
      expect(await store.revertBatch("batch-1")).toBe(true);
      const events = await repo.listEvents();
      expect(events).toHaveLength(4);
      const { revertedAt } = store.getState().batches[0];
      // La otra pestaña todavía la ve vigente.
      expect(other.getState().batches[0].revertedAt).toBeNull();
      expect(await other.revertBatch("batch-1")).toBe(true);
      expect(await repo.listEvents()).toEqual(events);
      expect(other.getState().batches[0].revertedAt).toBe(revertedAt);
    });
  });

  it("consulta persistencia del navegador con StorageManager API", async () => {
    const persist = vi.fn().mockResolvedValue(true);
    const persisted = vi.fn().mockResolvedValue(false);
    vi.stubGlobal("navigator", { storage: { persist, persisted } });
    try {
      expect(await requestPersistentStorage()).toBe("persisted");
      expect(persist).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("G-19: batching > 60 claves y caché IndexedDB", () => {
  const DATES = ["2026-12-21", "2026-12-22", "2026-12-23"];
  const makeBatchResponse = (keys: readonly FeedKey[], missing: string[] = []): PortfolioHistoryResponse => {
    const prices: Record<string, Array<number | null>> = {};
    const currency: Record<string, "ARS" | "USD"> = {};
    const payments: PortfolioHistoryResponse["payments"] = {};
    const lastTrades: PortfolioHistoryResponse["lastTrades"] = {};
    for (const k of keys) {
      if (missing.includes(k)) continue;
      prices[k] = [100, 102, 105];
      currency[k] = k.startsWith("bonds:") ? "USD" : "ARS";
      payments[k] = [];
      lastTrades[k] = { date: "2026-12-23", volume: 1000 };
    }
    return {
      updatedAt: "2026-12-23T21:00:00.000Z",
      dates: DATES,
      prices,
      currency,
      payments,
      adjustments: [],
      lastTrades,
      missing,
      fx: { mep: [1400, 1410, 1420], ccl: [1470, 1480, 1490], official: [1200, 1205, 1210] },
      cer: [800, 801, 802],
      rates: { plazoFijo: [25, 25, 25], tamar: [26, 26, 26] },
    };
  };

  it("divide 120 claves en 5 lotes (<=25) con concurrencia <=2, cachea por FLOWS_REVISION y no trunca", async () => {
    const keys: FeedKey[] = Array.from({ length: 120 }, (_, i) =>
      i < 40 ? (`bonds:B${i}` as FeedKey) : i < 80 ? (`stocks:S${i}` as FeedKey) : (`cedears:C${i}` as FeedKey)
    );
    const repo = new MemoryPortfolioRepository();
    const batchSizes: number[] = [];
    const progressEvents: HistoryLoadProgress[] = [];
    let inFlight = 0;
    let maxInFlight = 0;

    const fetcher = async (url: string): Promise<PortfolioHistoryResponse> => {
      const parsed = new URL(url, "https://turbonos.local");
      const raw = parsed.searchParams.get("keys") ?? "";
      const batchKeys = raw ? (raw.split(",").map(decodeURIComponent) as FeedKey[]) : [];
      batchSizes.push(batchKeys.length);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return makeBatchResponse(batchKeys);
    };

    const first = await fetchBatchedPortfolioHistory({
      keys,
      repo,
      latestSessionISO: "2026-12-23",
      fetcher,
      onProgress: (p) => progressEvents.push(p),
    });
    expect(batchSizes).toEqual([25, 25, 25, 25, 20]);
    expect(maxInFlight).toBeLessThanOrEqual(2);
    expect(Object.keys(first.response.prices)).toHaveLength(120);
    expect(first.response.missing).toHaveLength(0);
    expect(first.failedBatches).toHaveLength(0);
    expect(progressEvents.at(-1)).toMatchObject({ loadedKeys: 120, totalKeys: 120, completedBatches: 5, totalBatches: 5 });

    // Segunda consulta con caché fresca: 0 llamadas de red.
    batchSizes.length = 0;
    const second = await fetchBatchedPortfolioHistory({
      keys,
      repo,
      latestSessionISO: "2026-12-23",
      fetcher,
    });
    expect(batchSizes).toHaveLength(0);
    expect(second.fromCacheKeys).toHaveLength(120);
    expect(Object.keys(second.response.prices)).toHaveLength(120);

    // Cambio en FLOWS_REVISION invalida todo el caché automáticamente.
    const third = await fetchBatchedPortfolioHistory({
      keys,
      repo,
      latestSessionISO: "2026-12-23",
      flowsRevision: FLOWS_REVISION + 1,
      fetcher,
    });
    expect(batchSizes).toEqual([25, 25, 25, 25, 20]);
    expect(third.fetchedKeys).toHaveLength(120);
    expect(await repo.getMeta(MACRO_SPINE_CONFIG_KEY)).not.toBeNull();
  });

  it("una respuesta incompleta se muestra, se vuelve a pedir y no borra lo que ya se tenía", async () => {
    const repo = new MemoryPortfolioRepository();
    const keys: FeedKey[] = ["stocks:GGAL"];
    const [t0, minute] = [Date.parse("2026-12-23T21:00:00.000Z"), 60_000];
    const complete = makeBatchResponse(keys);
    const partial = { ...complete, isPartial: true, cer: [null, null, null], fx: { ...complete.fx, mep: [null, null, null] } };
    let calls = 0;
    const load = (response: PortfolioHistoryResponse, nowMs: number, latestSessionISO = "2026-12-23") =>
      fetchBatchedPortfolioHistory({ keys, repo, latestSessionISO, nowMs, fetcher: async () => ((calls += 1), response) }).then((r) => r.response);

    const first = await load(partial, t0);
    expect(first).toMatchObject({ isPartial: true, cer: [null, null, null], prices: { "stocks:GGAL": [100, 102, 105] } });
    // Dentro del minuto no insiste, y sigue diciendo que está incompleta.
    expect((await load(complete, t0 + minute / 2)).isPartial).toBe(true);
    expect(calls).toBe(1);
    // Al recargar después, con la fuente recuperada, llega entera y queda guardada.
    const recovered = await load(complete, t0 + 2 * minute);
    expect(calls).toBe(2);
    expect(recovered.isPartial).toBeUndefined();
    expect(recovered.cer).toEqual([800, 801, 802]);
    await load(partial, t0 + 60 * minute);
    expect(calls).toBe(2);

    // Dos ruedas después hay que pedir de nuevo: si la fuente vuelve a caer, el CER y el MEP que había siguen.
    const later = await load({ ...partial, updatedAt: "2026-12-28T21:00:00.000Z" }, Date.parse("2026-12-28T21:00:00.000Z"), "2026-12-28");
    expect(calls).toBe(3);
    expect(later).toMatchObject({ isPartial: true, cer: [800, 801, 802], fx: { mep: [1400, 1410, 1420] } });
  });

  it("lo que guardó una versión anterior, sin decir si estaba completo, se pide una vez más", async () => {
    const repo = new MemoryPortfolioRepository();
    const keys: FeedKey[] = ["stocks:GGAL"];
    let calls = 0;
    const load = (nowMs: number) => fetchBatchedPortfolioHistory({ keys, repo, latestSessionISO: "2026-12-23", nowMs, fetcher: async () => ((calls += 1), makeBatchResponse(keys)) });
    await load(0);
    const saved = await repo.getMarketCache(keys);
    await repo.putMarketCache(Object.values(saved).map((entry) => ({ ...entry, isComplete: undefined })));
    const tomorrow = Date.parse("2026-12-24T12:00:00.000Z");
    await load(tomorrow);
    await load(tomorrow);
    expect(calls).toBe(2);
  });

  it("reporta lotes fallidos en missing/failedBatches sin perder los lotes sanos y soporta keys vacías", async () => {
    const repo = new MemoryPortfolioRepository();
    const keys: FeedKey[] = Array.from({ length: 30 }, (_, i) => `stocks:T${i}` as FeedKey);
    const res = await fetchBatchedPortfolioHistory({
      keys,
      repo,
      latestSessionISO: "2026-12-23",
      fetcher: async (url) => {
        if (url.includes("T1") && url.includes("T24")) throw new Error("HTTP 503");
        const parsed = new URL(url, "https://turbonos.local");
        const batchKeys = (parsed.searchParams.get("keys") ?? "").split(",").map(decodeURIComponent) as FeedKey[];
        return makeBatchResponse(batchKeys);
      },
    });
    expect(res.failedBatches).toHaveLength(1);
    expect(res.response.missing.length).toBe(25);
    expect(Object.keys(res.response.prices)).toHaveLength(5);

    const emptyRepo = new MemoryPortfolioRepository();
    let calls = 0;
    const emptyFetcher = async () => {
      calls += 1;
      return makeBatchResponse([]);
    };
    const e1 = await fetchBatchedPortfolioHistory({ keys: [], repo: emptyRepo, latestSessionISO: "2026-12-23", fetcher: emptyFetcher });
    const e2 = await fetchBatchedPortfolioHistory({ keys: [], repo: emptyRepo, latestSessionISO: "2026-12-23", fetcher: emptyFetcher });
    expect(calls).toBe(1);
    expect(e1.response.dates).toEqual(DATES);
    expect(e2.response.dates).toEqual(DATES);
  });
});

describe("G-20: migración legacy localStorage (7 claves) → IndexedDB v2", () => {
  const catalog = (bondsCatalogData as BondsCatalogFile).bonds;
  const rem = remDefaultsData as RemDefaults;
  const al30 = catalog.find((b) => b.ticker === "AL30")!;
  const fixedBond = catalog.find((b) => b.type === "FIXED")!;

  it("migra las 7 claves en una transacción, guarda Backup v3, preserva localStorage y reconcilia con Fase 0", async () => {
    const legacyPositions: PortfolioPosition[] = [
      { id: "pos-al30", ticker: "AL30", nominalVN: 10_000, avgCostPrice: 60, species: "mep" },
    ];
    const legacyTrades: PortfolioTrade[] = [
      {
        id: "tr-al30c",
        date: "2026-10-05",
        side: "BUY",
        ticker: "AL30",
        species: "ccl",
        nominalVN: 5_000,
        pricePer100: 62,
        feePct: 0.1,
        fxMepAtTrade: 1400,
        fxCclAtTrade: 1470,
      },
      {
        id: "tr-sin-fx",
        date: "2026-10-06",
        side: "BUY",
        ticker: fixedBond.ticker,
        species: "ars",
        nominalVN: 100_000,
        pricePer100: 105,
        feePct: 0,
        fxMepAtTrade: null,
      },
    ];
    const legacyAssets: PortfolioAssets = {
      positions: [
        { id: "ap-ars", assetClass: "cash", symbol: "ARS", currency: "ARS", quantity: 1_500_000, source: "manual" },
        { id: "ap-usd", assetClass: "cash", symbol: "USD", currency: "USD", quantity: 2_000, source: "manual" },
        { id: "ap-aapl", assetClass: "cedear", symbol: "AAPL", currency: "ARS", quantity: 10, avgCost: 15_000, costFxMep: 1400, source: "manual" },
      ],
      trades: [
        {
          id: "at-ggal",
          date: "2026-10-07",
          side: "BUY",
          assetClass: "stock",
          symbol: "GGAL",
          currency: "ARS",
          quantity: 100,
          price: 5_000,
          feeAmount: 5_000,
          fxMepAtTrade: 1400,
          source: "manual",
        },
      ],
      incomes: [
        {
          id: "ai-div",
          date: "2026-10-08",
          kind: "DIVIDEND",
          assetClass: "stock",
          symbol: "GGAL",
          currency: "ARS",
          amount: 10_000,
          fxMepAtDate: 1400,
        },
      ],
    };

    const storage = createMemoryStorage({
      [LEGACY_PORTFOLIO_KEYS[0]]: JSON.stringify(legacyPositions),
      [LEGACY_PORTFOLIO_KEYS[1]]: JSON.stringify(legacyTrades),
      [LEGACY_PORTFOLIO_KEYS[2]]: JSON.stringify(legacyAssets),
      [LEGACY_PORTFOLIO_KEYS[3]]: JSON.stringify({
        selectedId: "mi-bench",
        custom: [{ id: "mi-bench", name: "Mi Bench", components: [{ ref: { kind: "fx", route: "mep" }, weightPct: 100 }], custom: true }],
      }),
      [LEGACY_PORTFOLIO_KEYS[4]]: JSON.stringify([{ id: "sc-1", name: "Estrés", equityPct: -20, arsPct: -10, usdBondPct: -15, fxPct: 25 }]),
      [LEGACY_PORTFOLIO_KEYS[5]]: JSON.stringify({ AAPLX: "cedears:AAPL" }),
      [LEGACY_PORTFOLIO_KEYS[6]]: JSON.stringify({ "cedears:AAPL": [{ key: "cedears:AAPL", date: "2025-01-10", factor: 0.5 }] }),
    });

    const repo = new MemoryPortfolioRepository();
    const res = await migrateLegacyPortfolio({
      repo,
      catalog,
      storage,
      now: new Date("2026-10-15T18:00:00.000Z"),
    });
    expect(res.status).toBe("migrated");
    if (res.status !== "migrated") return;

    // Respaldo JSON v3 válido guardado antes de migrar.
    const parsedBackup = parseAndValidateBackup(JSON.stringify(res.backup));
    expect(parsedBackup.ok).toBe(true);
    expect(await repo.getMeta(LEGACY_BACKUP_KEY)).not.toBeNull();
    expect(await repo.getMeta(MIGRATION_DONE_KEY)).toBe(true);

    // Las 7 claves legacy permanecen intactas hasta confirmación.
    for (const key of LEGACY_PORTFOLIO_KEYS) {
      expect(storage.getItem(key)).not.toBeNull();
    }

    // Segunda corrida es idempotente.
    expect(await migrateLegacyPortfolio({ repo, catalog, storage })).toEqual({ status: "already_done" });

    // Verificar FX histórico honesto: tr-sin-fx no tiene MEP ni CCL; at-ggal y ai-div conservan MEP 1400 pero v1 no guardaba CCL; tr-al30c tiene ambos.
    const events = await repo.listEvents();
    const bookV2 = buildUnifiedBook(events, "2026-10-15");
    const byHash = new Map(events.map((e) => [e.sourceRowHash, e]));
    const evSinFx = byHash.get("mig:trade:tr-sin-fx")!;
    const evAl30c = byHash.get("mig:trade:tr-al30c")!;
    const evGgal = byHash.get("mig:at:at-ggal")!;
    const evDiv = byHash.get("mig:ai:ai-div")!;
    expect(evSinFx.fxRefs.mep).toBeNull();
    expect(evSinFx.fxRefs.ccl).toBeNull();
    expect(evGgal.fxRefs.mep).toBe(1400);
    expect(evGgal.fxRefs.ccl).toBeNull();
    expect(evDiv.fxRefs.mep).toBe(1400);
    expect(evDiv.fxRefs.ccl).toBeNull();
    expect(bookV2.missingFxEventIds).toEqual(expect.arrayContaining([evSinFx.id, evGgal.id, evDiv.id]));
    expect(bookV2.missingFxEventIds).not.toContain(evAl30c.id);
    // No se crearon depósitos fantasma más allá de las 2 tenencias explícitas de efectivo.
    const deposits = events.filter((e: PortfolioEvent) => e.type === "DEPOSIT");
    expect(deposits).toHaveLength(2);

    // Reconciliación patrimonial < $0,01 de tenencias + efectivo explícito contra Fase 0.
    const liveFx: LiveFxSnapshot = {
      mep: 1400,
      ccl: 1470,
      canjePct: 5,
      brechaMepPct: null,
      brechaCclPct: null,
      mepPctChange: null,
      cclPctChange: null,
      sourceTicker: "AL30",
    };
    const quotes: Record<string, MarketQuote> = {
      [al30.tickerMEP!]: { ticker: al30.tickerMEP!, bid: 65, ask: 65, last: 65, mid: 65, bidSize: 1, askSize: 1, volume: 100, pctChange: 0, operationsCount: 1 },
      [al30.tickerCCL!]: { ticker: al30.tickerCCL!, bid: 64, ask: 64, last: 64, mid: 64, bidSize: 1, askSize: 1, volume: 100, pctChange: 0, operationsCount: 1 },
      [fixedBond.ticker]: { ticker: fixedBond.ticker, bid: 108, ask: 108, last: 108, mid: 108, bidSize: 1, askSize: 1, volume: 100, pctChange: 0, operationsCount: 1 },
    };
    const valuations = valuateCatalog({
      catalog,
      rem,
      globalScenario: createGlobalFromRem(rem),
      overridesByTicker: {},
      quotes,
      priceMode: "mid",
      valuationDateISO: "2026-10-15",
      usdPriceBasis: "mep",
    });
    const ledgerV0 = computePortfolioLedgerAnalytics({
      trades: legacyTrades,
      legacyPositions,
      valuations,
      quotes,
      liveFx,
      valuationDateISO: "2026-10-15",
    });
    const bookV0 = buildPortfolioBook({
      ledger: ledgerV0,
      trades: legacyTrades,
      valuations,
      quotes,
      assets: legacyAssets,
      assetQuotes: {
        AAPL: { symbol: "AAPL", assetClass: "cedear", currency: "ARS", last: 16_000, bid: 16_000, ask: 16_000, pctChange: 0, volume: 100 },
        GGAL: { symbol: "GGAL", assetClass: "stock", currency: "ARS", last: 5_200, bid: 5_200, ask: 5_200, pctChange: 0, volume: 100 },
      },
      funds: {},
      liveFx,
      officialFx: 1200,
      dateISO: "2026-10-15",
    });

    const pricesV2: Record<string, MarketPriceInput> = {
      [`BONO:${al30.tickerMEP!}`]: { price: 65, priceUnit: 100, currency: "USD_MEP", marketStatus: "close", priceDate: "2026-10-15", source: "data912" },
      [`BONO:${al30.tickerCCL!}`]: { price: 64, priceUnit: 100, currency: "USD_CCL", marketStatus: "close", priceDate: "2026-10-15", source: "data912" },
      [`BONO:${fixedBond.ticker}`]: { price: 108, priceUnit: 100, currency: "ARS", marketStatus: "close", priceDate: "2026-10-15", source: "data912" },
      "CEDEAR:AAPL": { price: 16_000, priceUnit: 1, currency: "ARS", marketStatus: "close", priceDate: "2026-10-15", source: "data912" },
      "EQ:GGAL": { price: 5_200, priceUnit: 1, currency: "ARS", marketStatus: "close", priceDate: "2026-10-15", source: "data912" },
    };
    const snapV2 = evaluateUnifiedPortfolio(bookV2, {
      asOfISO: "2026-10-15",
      reportCurrency: "ARS",
      pricesByInstrumentId: pricesV2,
      liveFx: { mep: 1400, ccl: 1470 },
    });
    const explicitCashArs = 1_500_000 + 2_000 * 1400;
    expect(Math.abs(snapV2.positionsTotal + explicitCashArs - bookV0.totalArs)).toBeLessThan(0.01);

    // Recién al confirmar se borran las 7 claves legacy.
    const removed = confirmLegacyCleanup(storage);
    expect(removed).toHaveLength(7);
    expect(storage.map.size).toBe(0);
  });
});
