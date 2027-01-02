import { buildBatchReversalEvents, comparePortfolioEvents, planAppendEvents } from "@/engine/portfolio/events";
import type { NormalTurnover } from "@/types/equity";
import type {
  Ccy,
  FeedKey,
  HistoryPayment,
  LastTrade,
  PortfolioHistoryResponse,
  PriceAdjustment,
} from "@/types/portfolio";
import type { Account, ImportBatch, Portfolio, PortfolioEvent, TradeRationale } from "@/types/portfolioV2";

/**
 * Contrato `PortfolioRepository` (RFC Fase 1 §5.1–§5.2) con adaptador nativo IndexedDB
 * (cero dependencias externas) y adaptador en memoria para tests y entornos sin `indexedDB`.
 * Ninguna escritura captura errores en silencio: ante cuota llena o fallo de transacción
 * se lanza `PortfolioStorageError`.
 */

export const PORTFOLIO_DB_NAME = "turbonos_portfolio_v1";
export const PORTFOLIO_DB_VERSION = 1;
export const MACRO_SPINE_CONFIG_KEY = "market_macro_spine";

const STORE_NAMES = [
  "portfolios",
  "accounts",
  "events",
  "importBatches",
  "config",
  "marketCache",
  "outbox",
] as const;

export type PortfolioStorageErrorKind = "quota" | "unavailable" | "tx_failed";

export class PortfolioStorageError extends Error {
  readonly kind: PortfolioStorageErrorKind;
  override readonly name = "PortfolioStorageError";

  constructor(kind: PortfolioStorageErrorKind, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.kind = kind;
  }
}

export function classifyStorageError(err: unknown): PortfolioStorageErrorKind {
  if (err instanceof PortfolioStorageError) return err.kind;
  if (err && typeof err === "object") {
    const { name, code } = err as { name?: unknown; code?: unknown };
    if (
      name === "QuotaExceededError" ||
      name === "NS_ERROR_DOM_QUOTA_REACHED" ||
      code === 22 ||
      code === 1014
    ) {
      return "quota";
    }
    if (name === "SecurityError" || name === "InvalidStateError") {
      return "unavailable";
    }
  }
  return "tx_failed";
}

function wrapStorageError(err: unknown, context: string): PortfolioStorageError {
  if (err instanceof PortfolioStorageError) return err;
  const kind = classifyStorageError(err);
  const detail = err instanceof Error ? err.message : String(err);
  return new PortfolioStorageError(kind, `${context}: ${detail}`, { cause: err });
}

export interface MarketCacheEntry {
  feedKey: FeedKey;
  flowsRevision: number;
  updatedAt: string;
  lastDate: string | null;
  dates: string[];
  prices: Array<number | null>;
  currency: Ccy;
  payments: HistoryPayment[];
  adjustments: PriceAdjustment[];
  lastTrade: LastTrade | null;
  normalTurnover: NormalTurnover | null;
  /** Si todas las fuentes contestaron. Sin este dato, lo guardó una versión que no lo sabía. */
  isComplete?: boolean;
}

export interface MacroSpineCacheEntry {
  flowsRevision: number;
  updatedAt: string;
  lastDate: string | null;
  dates: string[];
  fx: PortfolioHistoryResponse["fx"];
  cer: Array<number | null>;
  rates: PortfolioHistoryResponse["rates"];
  isComplete?: boolean;
}

export interface OutboxEntry {
  eventId: string;
  createdAt: string;
}

export interface PortfolioRepositorySnapshot {
  schemaVersion: 2;
  exportedAt: string;
  portfolios: Portfolio[];
  accounts: Account[];
  events: PortfolioEvent[];
  importBatches: ImportBatch[];
  config: Record<string, unknown>;
}

export interface MigrationWriteBundle {
  portfolio: Portfolio;
  account: Account;
  events: PortfolioEvent[];
  batch: ImportBatch;
  configEntries: Record<string, unknown>;
}

/** Lo que hay guardado cuando se escribe, que puede no ser lo que esta pestaña tenía a la vista. */
export interface SavedLedger {
  events: readonly PortfolioEvent[];
  batches: readonly ImportBatch[];
}

export type RevertExtra = (saved: SavedLedger) => readonly PortfolioEvent[];

export type SnapshotMerge = Pick<PortfolioRepositorySnapshot, "portfolios" | "accounts" | "events" | "importBatches" | "config"> & {
  /** La cartera que queda abierta. A diferencia del resto, pisa la que había. */
  active?: { key: string; id: string };
};

export interface EventFilter {
  portfolioId?: string;
  accountId?: string;
  sinceDate?: string;
}

export interface PortfolioRepository {
  listPortfolios(): Promise<Portfolio[]>;
  savePortfolio(p: Portfolio): Promise<void>;
  listAccounts(portfolioId?: string): Promise<Account[]>;
  saveAccount(a: Account): Promise<void>;
  listEvents(filter?: EventFilter): Promise<PortfolioEvent[]>;
  appendEvents(
    events: readonly PortfolioEvent[],
    batch?: ImportBatch
  ): Promise<{ written: number; skippedDuplicates: number }>;
  /** Cambia el motivo de un evento, sin tocar nada más. null: lo borra. */
  setRationale(eventId: string, rationale: TradeRationale | null): Promise<void>;
  /**
   * Si otra pestaña ya deshizo el lote, no escribe nada. `extra` arma lo que vuelve a contar con lo que hay
   * guardado en ese momento, en la misma transacción; si tira un error, tampoco se escribe nada.
   */
  revertImportBatch(batchId: string, nowISO: string, reason?: string, extra?: RevertExtra): Promise<PortfolioEvent[]>;
  /** Suma de un respaldo lo que falta, sin tocar lo que ya está. Entra todo o no entra nada. */
  mergeSnapshot(snapshot: SnapshotMerge): Promise<void>;
  listImportBatches(portfolioId?: string): Promise<ImportBatch[]>;
  getMeta<T>(key: string): Promise<T | null>;
  setMeta<T>(key: string, value: T): Promise<void>;
  getMarketCache(feedKeys: readonly FeedKey[]): Promise<Record<string, MarketCacheEntry>>;
  putMarketCache(entries: readonly MarketCacheEntry[]): Promise<void>;
  clearMarketCache(): Promise<void>;
  writeMigrationBundle(bundle: MigrationWriteBundle): Promise<void>;
  exportSnapshot(): Promise<PortfolioRepositorySnapshot>;
  clearAll(): Promise<void>;
}

interface ConfigRow {
  key: string;
  value: unknown;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function filterEvents(events: readonly PortfolioEvent[], filter?: EventFilter): PortfolioEvent[] {
  return events
    .filter((ev) => {
      if (filter?.portfolioId !== undefined && ev.portfolioId !== filter.portfolioId) return false;
      if (filter?.accountId !== undefined && ev.accountId !== filter.accountId) return false;
      if (filter?.sinceDate !== undefined && ev.tradeDate < filter.sinceDate) return false;
      return true;
    })
    .sort(comparePortfolioEvents);
}

function idbRequest<T>(req: IDBRequest<T>, context: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(wrapStorageError(req.error ?? new Error("Error de IndexedDB"), context));
  });
}

function idbTxDone(tx: IDBTransaction, context: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(wrapStorageError(tx.error ?? new Error("Transacción abortada"), context));
    tx.onabort = () => reject(wrapStorageError(tx.error ?? new Error("Transacción abortada"), context));
  });
}

/** Si algo falla a mitad de camino, la transacción se cancela: sin esto quedaría guardado lo que ya se había escrito. */
async function orAbort<T>(tx: IDBTransaction, done: Promise<void>, run: () => T): Promise<T> {
  try {
    return run();
  } catch (err) {
    tx.abort();
    await done.catch(() => undefined);
    throw err;
  }
}

function ensureStore(
  db: IDBDatabase,
  name: (typeof STORE_NAMES)[number],
  keyPath: string,
  indexes: readonly string[] = []
): void {
  const store = db.objectStoreNames.contains(name)
    ? null
    : db.createObjectStore(name, { keyPath });
  if (!store) return;
  for (const idx of indexes) {
    store.createIndex(idx, idx, { unique: false });
  }
}

function withRationale(ev: PortfolioEvent, rationale: TradeRationale | null): PortfolioEvent {
  const next = { ...ev };
  if (rationale) next.rationale = rationale;
  else delete next.rationale;
  return next;
}

/** De un respaldo, lo que no está guardado. */
function missingFrom(
  snapshot: SnapshotMerge,
  saved: { portfolios: readonly Portfolio[]; accounts: readonly Account[]; events: readonly PortfolioEvent[]; batches: readonly ImportBatch[]; configKeys: readonly string[] }
) {
  const without = <T extends { id: string }>(incoming: readonly T[], current: readonly T[]) => {
    const known = new Set(current.map((row) => row.id));
    return incoming.filter((row) => !known.has(row.id));
  };
  const { active } = snapshot;
  // El motivo se puede escribir después de la operación: si acá falta y el respaldo lo trae, se suma.
  const rationaleOf = new Map(snapshot.events.flatMap((ev) => (ev.rationale ? [[ev.id, ev.rationale] as const] : [])));
  const annotated = saved.events.flatMap((ev) => (!ev.rationale && rationaleOf.has(ev.id) ? [withRationale(ev, rationaleOf.get(ev.id)!)] : []));
  const config: ConfigRow[] = Object.entries(snapshot.config).flatMap(([key, value]) => (saved.configKeys.includes(key) ? [] : [{ key, value }]));
  return {
    portfolios: without(snapshot.portfolios, saved.portfolios),
    accounts: without(snapshot.accounts, saved.accounts),
    events: [...planAppendEvents(saved.events, snapshot.events).toWrite, ...annotated],
    batches: without(snapshot.importBatches, saved.batches),
    config: active ? [...config.filter((row) => row.key !== active.key), { key: active.key, value: active.id }] : config,
  };
}

export class IndexedDbPortfolioRepository implements PortfolioRepository {
  private readonly factory: IDBFactory | null;
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(idbFactory?: IDBFactory | null) {
    this.factory =
      idbFactory !== undefined
        ? idbFactory
        : typeof globalThis !== "undefined" && "indexedDB" in globalThis
          ? globalThis.indexedDB
          : null;
  }

  private open(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    if (!this.factory) {
      return Promise.reject(
        new PortfolioStorageError("unavailable", "IndexedDB no está disponible en este entorno")
      );
    }
    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      let req: IDBOpenDBRequest;
      try {
        req = this.factory!.open(PORTFOLIO_DB_NAME, PORTFOLIO_DB_VERSION);
      } catch (err) {
        this.dbPromise = null;
        reject(wrapStorageError(err, "No se pudo abrir IndexedDB"));
        return;
      }
      req.onupgradeneeded = () => {
        const db = req.result;
        ensureStore(db, "portfolios", "id", ["archivedAt"]);
        ensureStore(db, "accounts", "id", ["portfolioId", "broker"]);
        ensureStore(db, "events", "id", [
          "portfolioId",
          "accountId",
          "tradeDate",
          "importBatchId",
          "sourceRowHash",
        ]);
        ensureStore(db, "importBatches", "id", ["accountId", "fileHash"]);
        ensureStore(db, "config", "key");
        ensureStore(db, "marketCache", "feedKey", ["flowsRevision", "updatedAt"]);
        ensureStore(db, "outbox", "eventId", ["createdAt"]);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        this.dbPromise = null;
        reject(wrapStorageError(req.error ?? new Error("Error al abrir IndexedDB"), "Error al abrir IndexedDB"));
      };
      req.onblocked = () => {
        this.dbPromise = null;
        reject(new PortfolioStorageError("unavailable", "La base local está bloqueada por otra pestaña"));
      };
    });
    return this.dbPromise;
  }

  async listPortfolios(): Promise<Portfolio[]> {
    const db = await this.open();
    const tx = db.transaction(["portfolios"], "readonly");
    const done = idbTxDone(tx, "listPortfolios");
    const [rows] = await Promise.all([
      idbRequest(tx.objectStore("portfolios").getAll() as IDBRequest<Portfolio[]>, "listPortfolios"),
      done,
    ]);
    return rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }

  async savePortfolio(p: Portfolio): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(["portfolios"], "readwrite");
    const done = idbTxDone(tx, "savePortfolio");
    await Promise.all([idbRequest(tx.objectStore("portfolios").put(clone(p)), "savePortfolio"), done]);
  }

  async listAccounts(portfolioId?: string): Promise<Account[]> {
    const db = await this.open();
    const tx = db.transaction(["accounts"], "readonly");
    const done = idbTxDone(tx, "listAccounts");
    const store = tx.objectStore("accounts");
    const [rows] = await Promise.all([
      idbRequest(
        (portfolioId !== undefined ? store.index("portfolioId").getAll(portfolioId) : store.getAll()) as IDBRequest<
          Account[]
        >,
        "listAccounts"
      ),
      done,
    ]);
    return rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }

  async saveAccount(a: Account): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(["accounts"], "readwrite");
    const done = idbTxDone(tx, "saveAccount");
    await Promise.all([idbRequest(tx.objectStore("accounts").put(clone(a)), "saveAccount"), done]);
  }

  async listEvents(filter?: EventFilter): Promise<PortfolioEvent[]> {
    const db = await this.open();
    const tx = db.transaction(["events"], "readonly");
    const done = idbTxDone(tx, "listEvents");
    const store = tx.objectStore("events");
    const req =
      filter?.accountId !== undefined
        ? (store.index("accountId").getAll(filter.accountId) as IDBRequest<PortfolioEvent[]>)
        : filter?.portfolioId !== undefined
          ? (store.index("portfolioId").getAll(filter.portfolioId) as IDBRequest<PortfolioEvent[]>)
          : (store.getAll() as IDBRequest<PortfolioEvent[]>);
    const [rows] = await Promise.all([idbRequest(req, "listEvents"), done]);
    return filterEvents(rows, filter);
  }

  async appendEvents(
    events: readonly PortfolioEvent[],
    batch?: ImportBatch
  ): Promise<{ written: number; skippedDuplicates: number }> {
    const db = await this.open();
    const storeNames = batch ? ["events", "importBatches"] : ["events"];
    const tx = db.transaction(storeNames, "readwrite");
    const done = idbTxDone(tx, "appendEvents");
    const eventStore = tx.objectStore("events");
    const existing = await idbRequest(eventStore.getAll() as IDBRequest<PortfolioEvent[]>, "appendEvents:read").catch(
      async (err) => {
        await done.catch(() => undefined);
        throw err;
      }
    );
    const plan = planAppendEvents(existing, events);
    for (const ev of plan.toWrite) {
      eventStore.put(clone(ev));
    }
    if (batch && plan.toWrite.length > 0) {
      const savedBatch: ImportBatch = {
        ...clone(batch),
        eventIds: plan.toWrite.map((e) => e.id),
      };
      tx.objectStore("importBatches").put(savedBatch);
    }
    await done;
    return { written: plan.toWrite.length, skippedDuplicates: plan.skippedDuplicates };
  }

  async setRationale(eventId: string, rationale: TradeRationale | null): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(["events"], "readwrite");
    const done = idbTxDone(tx, "setRationale");
    const store = tx.objectStore("events");
    const saved = await idbRequest(store.get(eventId) as IDBRequest<PortfolioEvent | undefined>, "setRationale:read").catch(async (err) => {
      await done.catch(() => undefined);
      throw err;
    });
    await orAbort(tx, done, () => {
      if (!saved) throw new Error("La operación ya no está en el libro");
      store.put(clone(withRationale(saved, rationale)));
    });
    await done;
  }

  async revertImportBatch(batchId: string, nowISO: string, reason?: string, extra?: RevertExtra): Promise<PortfolioEvent[]> {
    const db = await this.open();
    const tx = db.transaction(["events", "importBatches"], "readwrite");
    const done = idbTxDone(tx, "revertImportBatch");
    const eventStore = tx.objectStore("events");
    const batchStore = tx.objectStore("importBatches");
    const [events, batches] = await Promise.all([
      idbRequest(eventStore.getAll() as IDBRequest<PortfolioEvent[]>, "revertImportBatch:events"),
      idbRequest(batchStore.getAll() as IDBRequest<ImportBatch[]>, "revertImportBatch:batches"),
    ]).catch(async (err) => {
      await done.catch(() => undefined);
      throw err;
    });
    const batch = batches.find((b) => b.id === batchId);
    if (batch && batch.revertedAt !== null) {
      await done;
      return [];
    }
    const reversals = buildBatchReversalEvents(events, batchId, nowISO, reason);
    await orAbort(tx, done, () => {
      for (const ev of [...reversals, ...(extra?.({ events, batches }) ?? [])]) {
        eventStore.put(clone(ev));
      }
      if (batch) {
        batchStore.put({ ...batch, revertedAt: nowISO });
      }
    });
    await done;
    return reversals;
  }

  async mergeSnapshot(snapshot: SnapshotMerge): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(["portfolios", "accounts", "events", "importBatches", "config"], "readwrite");
    const done = idbTxDone(tx, "mergeSnapshot");
    const read = <T,>(name: string) => idbRequest(tx.objectStore(name).getAll() as IDBRequest<T[]>, `mergeSnapshot:${name}`);
    const [portfolios, accounts, events, batches, config] = await Promise.all([
      read<Portfolio>("portfolios"),
      read<Account>("accounts"),
      read<PortfolioEvent>("events"),
      read<ImportBatch>("importBatches"),
      read<ConfigRow>("config"),
    ]).catch(async (err) => {
      await done.catch(() => undefined);
      throw err;
    });
    await orAbort(tx, done, () => {
      const missing = missingFrom(snapshot, { portfolios, accounts, events, batches, configKeys: config.map((c) => c.key) });
      for (const p of missing.portfolios) tx.objectStore("portfolios").put(clone(p));
      for (const a of missing.accounts) tx.objectStore("accounts").put(clone(a));
      for (const ev of missing.events) tx.objectStore("events").put(clone(ev));
      for (const b of missing.batches) tx.objectStore("importBatches").put(clone(b));
      for (const row of missing.config) tx.objectStore("config").put(clone(row));
    });
    await done;
  }

  async listImportBatches(portfolioId?: string): Promise<ImportBatch[]> {
    const db = await this.open();
    const tx = db.transaction(["importBatches", "accounts"], "readonly");
    const done = idbTxDone(tx, "listImportBatches");
    const batchesReq = idbRequest(
      tx.objectStore("importBatches").getAll() as IDBRequest<ImportBatch[]>,
      "listImportBatches"
    );
    const accountsReq =
      portfolioId !== undefined
        ? idbRequest(
            tx.objectStore("accounts").index("portfolioId").getAll(portfolioId) as IDBRequest<Account[]>,
            "listImportBatches:accounts"
          )
        : Promise.resolve(null);
    const [batches, accounts] = await Promise.all([batchesReq, accountsReq, done]);
    const allowedAccountIds = accounts === null ? null : new Set(accounts.map((a) => a.id));
    return batches
      .filter((b) => allowedAccountIds === null || allowedAccountIds.has(b.accountId))
      .sort((a, b) => b.importedAt.localeCompare(a.importedAt) || a.id.localeCompare(b.id));
  }

  async getMeta<T>(key: string): Promise<T | null> {
    const db = await this.open();
    const tx = db.transaction(["config"], "readonly");
    const done = idbTxDone(tx, "getMeta");
    const [row] = await Promise.all([
      idbRequest(tx.objectStore("config").get(key) as IDBRequest<ConfigRow | undefined>, "getMeta"),
      done,
    ]);
    return row ? clone(row.value as T) : null;
  }

  async setMeta<T>(key: string, value: T): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(["config"], "readwrite");
    const done = idbTxDone(tx, "setMeta");
    const row: ConfigRow = { key, value: clone(value) };
    await Promise.all([idbRequest(tx.objectStore("config").put(row), "setMeta"), done]);
  }

  async getMarketCache(feedKeys: readonly FeedKey[]): Promise<Record<string, MarketCacheEntry>> {
    if (feedKeys.length === 0) return {};
    const db = await this.open();
    const tx = db.transaction(["marketCache"], "readonly");
    const done = idbTxDone(tx, "getMarketCache");
    const store = tx.objectStore("marketCache");
    const out: Record<string, MarketCacheEntry> = {};
    const unique = [...new Set(feedKeys)];
    await Promise.all([
      ...unique.map(async (feedKey) => {
        const entry = await idbRequest(
          store.get(feedKey) as IDBRequest<MarketCacheEntry | undefined>,
          "getMarketCache"
        );
        if (entry) out[feedKey] = entry;
      }),
      done,
    ]);
    return out;
  }

  async putMarketCache(entries: readonly MarketCacheEntry[]): Promise<void> {
    if (entries.length === 0) return;
    const db = await this.open();
    const tx = db.transaction(["marketCache"], "readwrite");
    const done = idbTxDone(tx, "putMarketCache");
    const store = tx.objectStore("marketCache");
    for (const entry of entries) {
      store.put(clone(entry));
    }
    await done;
  }

  async clearMarketCache(): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(["marketCache"], "readwrite");
    const done = idbTxDone(tx, "clearMarketCache");
    tx.objectStore("marketCache").clear();
    await done;
  }

  async writeMigrationBundle(bundle: MigrationWriteBundle): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(["portfolios", "accounts", "events", "importBatches", "config"], "readwrite");
    const done = idbTxDone(tx, "writeMigrationBundle");
    tx.objectStore("portfolios").put(clone(bundle.portfolio));
    tx.objectStore("accounts").put(clone(bundle.account));
    const eventStore = tx.objectStore("events");
    for (const ev of bundle.events) {
      eventStore.put(clone(ev));
    }
    tx.objectStore("importBatches").put(clone(bundle.batch));
    const configStore = tx.objectStore("config");
    for (const [key, value] of Object.entries(bundle.configEntries)) {
      configStore.put({ key, value: clone(value) } satisfies ConfigRow);
    }
    await done;
  }

  async exportSnapshot(): Promise<PortfolioRepositorySnapshot> {
    const db = await this.open();
    const tx = db.transaction(["portfolios", "accounts", "events", "importBatches", "config"], "readonly");
    const done = idbTxDone(tx, "exportSnapshot");
    const [portfolios, accounts, events, importBatches, configRows] = await Promise.all([
      idbRequest(tx.objectStore("portfolios").getAll() as IDBRequest<Portfolio[]>, "exportSnapshot:portfolios"),
      idbRequest(tx.objectStore("accounts").getAll() as IDBRequest<Account[]>, "exportSnapshot:accounts"),
      idbRequest(tx.objectStore("events").getAll() as IDBRequest<PortfolioEvent[]>, "exportSnapshot:events"),
      idbRequest(tx.objectStore("importBatches").getAll() as IDBRequest<ImportBatch[]>, "exportSnapshot:batches"),
      idbRequest(tx.objectStore("config").getAll() as IDBRequest<ConfigRow[]>, "exportSnapshot:config"),
      done,
    ]);
    const config: Record<string, unknown> = {};
    for (const row of configRows) config[row.key] = row.value;
    return {
      schemaVersion: 2,
      exportedAt: new Date().toISOString(),
      portfolios,
      accounts,
      events: events.sort(comparePortfolioEvents),
      importBatches,
      config,
    };
  }

  async clearAll(): Promise<void> {
    const db = await this.open();
    const tx = db.transaction([...STORE_NAMES], "readwrite");
    const done = idbTxDone(tx, "clearAll");
    for (const name of STORE_NAMES) {
      tx.objectStore(name).clear();
    }
    await done;
  }
}

export class MemoryPortfolioRepository implements PortfolioRepository {
  private readonly portfolios = new Map<string, Portfolio>();
  private readonly accounts = new Map<string, Account>();
  private readonly events = new Map<string, PortfolioEvent>();
  private readonly batches = new Map<string, ImportBatch>();
  private readonly config = new Map<string, unknown>();
  private readonly marketCache = new Map<string, MarketCacheEntry>();

  async listPortfolios(): Promise<Portfolio[]> {
    return Array.from(this.portfolios.values(), clone).sort(
      (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
    );
  }

  async savePortfolio(p: Portfolio): Promise<void> {
    this.portfolios.set(p.id, clone(p));
  }

  async listAccounts(portfolioId?: string): Promise<Account[]> {
    return Array.from(this.accounts.values())
      .filter((a) => portfolioId === undefined || a.portfolioId === portfolioId)
      .map(clone)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }

  async saveAccount(a: Account): Promise<void> {
    this.accounts.set(a.id, clone(a));
  }

  async listEvents(filter?: EventFilter): Promise<PortfolioEvent[]> {
    return filterEvents(Array.from(this.events.values()), filter).map(clone);
  }

  async appendEvents(
    events: readonly PortfolioEvent[],
    batch?: ImportBatch
  ): Promise<{ written: number; skippedDuplicates: number }> {
    const plan = planAppendEvents(Array.from(this.events.values()), events);
    for (const ev of plan.toWrite) {
      this.events.set(ev.id, clone(ev));
    }
    if (batch && plan.toWrite.length > 0) {
      this.batches.set(batch.id, { ...clone(batch), eventIds: plan.toWrite.map((e) => e.id) });
    }
    return { written: plan.toWrite.length, skippedDuplicates: plan.skippedDuplicates };
  }

  async setRationale(eventId: string, rationale: TradeRationale | null): Promise<void> {
    const saved = this.events.get(eventId);
    if (!saved) throw new Error("La operación ya no está en el libro");
    this.events.set(eventId, clone(withRationale(saved, rationale)));
  }

  async revertImportBatch(batchId: string, nowISO: string, reason?: string, extra?: RevertExtra): Promise<PortfolioEvent[]> {
    const batch = this.batches.get(batchId);
    if (batch && batch.revertedAt !== null) return [];
    const events = Array.from(this.events.values(), clone);
    const reversals = buildBatchReversalEvents(events, batchId, nowISO, reason);
    const added = extra?.({ events, batches: Array.from(this.batches.values(), clone) }) ?? [];
    for (const ev of [...reversals, ...added]) {
      this.events.set(ev.id, clone(ev));
    }
    if (batch) {
      this.batches.set(batchId, { ...batch, revertedAt: nowISO });
    }
    return reversals.map(clone);
  }

  async mergeSnapshot(snapshot: SnapshotMerge): Promise<void> {
    const missing = missingFrom(clone(snapshot), {
      portfolios: [...this.portfolios.values()],
      accounts: [...this.accounts.values()],
      events: [...this.events.values()],
      batches: [...this.batches.values()],
      configKeys: [...this.config.keys()],
    });
    for (const p of missing.portfolios) this.portfolios.set(p.id, p);
    for (const a of missing.accounts) this.accounts.set(a.id, a);
    for (const ev of missing.events) this.events.set(ev.id, ev);
    for (const b of missing.batches) this.batches.set(b.id, b);
    for (const { key, value } of missing.config) this.config.set(key, value);
  }

  async listImportBatches(portfolioId?: string): Promise<ImportBatch[]> {
    const allowed =
      portfolioId === undefined
        ? null
        : new Set(
            Array.from(this.accounts.values())
              .filter((a) => a.portfolioId === portfolioId)
              .map((a) => a.id)
          );
    return Array.from(this.batches.values())
      .filter((b) => allowed === null || allowed.has(b.accountId))
      .map(clone)
      .sort((a, b) => b.importedAt.localeCompare(a.importedAt) || a.id.localeCompare(b.id));
  }

  async getMeta<T>(key: string): Promise<T | null> {
    if (!this.config.has(key)) return null;
    return clone(this.config.get(key) as T);
  }

  async setMeta<T>(key: string, value: T): Promise<void> {
    this.config.set(key, clone(value));
  }

  async getMarketCache(feedKeys: readonly FeedKey[]): Promise<Record<string, MarketCacheEntry>> {
    const out: Record<string, MarketCacheEntry> = {};
    for (const key of feedKeys) {
      const entry = this.marketCache.get(key);
      if (entry) out[key] = clone(entry);
    }
    return out;
  }

  async putMarketCache(entries: readonly MarketCacheEntry[]): Promise<void> {
    for (const entry of entries) {
      this.marketCache.set(entry.feedKey, clone(entry));
    }
  }

  async clearMarketCache(): Promise<void> {
    this.marketCache.clear();
  }

  async writeMigrationBundle(bundle: MigrationWriteBundle): Promise<void> {
    this.portfolios.set(bundle.portfolio.id, clone(bundle.portfolio));
    this.accounts.set(bundle.account.id, clone(bundle.account));
    for (const ev of bundle.events) {
      this.events.set(ev.id, clone(ev));
    }
    this.batches.set(bundle.batch.id, clone(bundle.batch));
    for (const [key, value] of Object.entries(bundle.configEntries)) {
      this.config.set(key, clone(value));
    }
  }

  async exportSnapshot(): Promise<PortfolioRepositorySnapshot> {
    const config: Record<string, unknown> = {};
    for (const [k, v] of this.config) config[k] = clone(v);
    return {
      schemaVersion: 2,
      exportedAt: new Date().toISOString(),
      portfolios: await this.listPortfolios(),
      accounts: await this.listAccounts(),
      events: await this.listEvents(),
      importBatches: await this.listImportBatches(),
      config,
    };
  }

  async clearAll(): Promise<void> {
    this.portfolios.clear();
    this.accounts.clear();
    this.events.clear();
    this.batches.clear();
    this.config.clear();
    this.marketCache.clear();
  }
}

export type PersistenceStatus = "persisted" | "temporary" | "unsupported";

/** Solicita persistencia del almacenamiento del navegador (StorageManager API). */
export async function requestPersistentStorage(): Promise<PersistenceStatus> {
  if (typeof navigator === "undefined" || !navigator.storage) return "unsupported";
  try {
    if (typeof navigator.storage.persisted === "function" && (await navigator.storage.persisted())) {
      return "persisted";
    }
    if (typeof navigator.storage.persist === "function") {
      return (await navigator.storage.persist()) ? "persisted" : "temporary";
    }
    return "unsupported";
  } catch {
    return "temporary";
  }
}

let defaultRepoSingleton: PortfolioRepository | null = null;

/** Singleton lazy del repositorio local-first en el navegador. */
export function getDefaultPortfolioRepository(): PortfolioRepository {
  if (defaultRepoSingleton) return defaultRepoSingleton;
  if (typeof window !== "undefined") {
    // Sin IndexedDB falla al abrir, y la app avisa que lo cargado se pierde: en memoria pasaría inadvertido.
    defaultRepoSingleton = new IndexedDbPortfolioRepository(window.indexedDB ?? null);
  } else {
    defaultRepoSingleton = new MemoryPortfolioRepository();
  }
  return defaultRepoSingleton;
}
