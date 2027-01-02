import { buildBatchReversalEvents, buildReversalEvents, comparePortfolioEvents, resolveActiveEvents } from "@/engine/portfolio/events";
import type { CashMode } from "@/engine/portfolio/returnSeries";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { catalogMapOf, instantsFrom, planLegacyChange, projectLegacy, settleSnapshots, type LegacyPortfolio } from "@/lib/portfolio/eventAdapters";
import {
  confirmLegacyCleanup,
  LEGACY_BACKUP_KEY,
  LEGACY_PORTFOLIO_KEYS,
  migrateLegacyPortfolio,
  type LegacyStorageAccess,
} from "@/lib/portfolio/migrationV1";
import {
  classifyStorageError,
  MemoryPortfolioRepository,
  requestPersistentStorage,
  type PersistenceStatus,
  type PortfolioRepository,
  type PortfolioRepositorySnapshot,
  type PortfolioStorageErrorKind,
} from "@/lib/portfolio/repository";
import { backupConfig, cashModeKey } from "@/lib/portfolio/snapshotValidation";
import type { TurbonosBackupV3 } from "@/lib/portfolioBackup";
import { newUuidV7, type Account, type BaseCurrency, type BrokerId, type EventEnvelope, type EventSource, type ImportAdapterId, type ImportBatch, type Portfolio, type PortfolioEvent, type TradeRationale } from "@/types/portfolioV2";
import type { PortfolioAssets } from "@/types/portfolio";
import type { BondCatalogItem } from "@/types/turbonos";

/**
 * Estado de Cartera, sin React: lo guardado en IndexedDB y las únicas formas de cambiarlo. Cada cambio se
 * escribe primero y se muestra después, así que lo que se ve es siempre lo que quedó guardado.
 */

const ACTIVE_KEY = "active_portfolio";
const BACKUP_AT_KEY = "last_backup_at";

export interface StoreError {
  kind: PortfolioStorageErrorKind;
  message: string;
}

export interface MigrationReview {
  eventCount: number;
  warnings: string[];
  backup: TurbonosBackupV3 | null;
  /** Lo que había en v1, para comparar con lo que quedó. */
  portfolioId: string;
}

export interface PortfolioStoreState {
  status: "loading" | "ready";
  /** IndexedDB no respondió: lo que se cargue dura hasta cerrar la pestaña. */
  isSessionOnly: boolean;
  portfolios: Portfolio[];
  /** Las cuentas de la cartera activa. */
  accounts: Account[];
  activeId: string | null;
  /** null: todas las cuentas. */
  accountId: string | null;
  /** Todos los eventos de la cartera activa, con los anulados. */
  events: PortfolioEvent[];
  cashMode: CashMode;
  persistence: PersistenceStatus | null;
  lastBackupAt: string | null;
  error: StoreError | null;
  /** Las importaciones de la cartera activa, de la última a la primera. */
  batches: ImportBatch[];
  /** Hasta que el usuario confirme que los totales coinciden. */
  migration: MigrationReview | null;
}

export const INITIAL_STORE_STATE: PortfolioStoreState = {
  status: "loading",
  isSessionOnly: false,
  portfolios: [],
  accounts: [],
  activeId: null,
  accountId: null,
  events: [],
  cashMode: "full",
  persistence: null,
  lastBackupAt: null,
  error: null,
  batches: [],
  migration: null,
};

/** Lo que completa un formulario. El resto del sobre lo pone el libro. */
type BodyOf<T> = T extends PortfolioEvent ? Omit<T, keyof EventEnvelope> : never;
export type EventDraft = BodyOf<PortfolioEvent> & Pick<EventEnvelope, "tradeDate" | "settlementDate" | "settlementTerm" | "settlementCurrency" | "fxRefs"> & Partial<Pick<EventEnvelope, "accountId" | "fees" | "taxes" | "note">>;

/** Un evento que sale de una fila de un archivo, con la huella que lo reconoce si el archivo se vuelve a importar. */
export type ImportDraft = EventDraft & { rowHash: string };

export interface ImportRequest {
  /** La cuenta donde entra. null: la elegida arriba, o la primera. */
  accountId: string | null;
  adapterId: ImportAdapterId;
  fileName: string;
  fileHash: string;
  rowCount: number;
  warnings: string[];
  /** Operaciones y tenencias, como las arma el lector de brokers. */
  change?: (current: LegacyPortfolio) => LegacyPortfolio;
  /** Lo que entra directo como evento. */
  drafts: readonly ImportDraft[];
}

export interface PortfolioStoreDeps {
  repo: PortfolioRepository;
  catalog: readonly BondCatalogItem[];
  storage: LegacyStorageAccess | null;
  now?: () => Date;
  requestPersistence?: () => Promise<PersistenceStatus>;
  /** Solo pregunta, sin pedir el permiso. */
  readPersistence?: () => Promise<PersistenceStatus>;
  /** Guarda las preferencias de v1 en sus claves nuevas antes de limpiar. */
  keepPrefs?: () => boolean;
  /** Una sola pestaña migra a la vez. */
  withLock?: <T>(run: () => Promise<T>) => Promise<T>;
  /** Avisa a las otras pestañas. */
  onWrite?: () => void;
}

export class PortfolioStore {
  private state = INITIAL_STORE_STATE;
  private readonly listeners = new Set<() => void>();
  private queue: Promise<unknown> = Promise.resolve();
  private repo: PortfolioRepository;
  private started: Promise<void> | null = null;

  constructor(private readonly deps: PortfolioStoreDeps) {
    this.repo = deps.repo;
  }

  getState = (): PortfolioStoreState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Los eventos de la cuenta elegida, o de todas. */
  static scopeOf(state: PortfolioStoreState): PortfolioEvent[] {
    return state.accountId === null ? state.events : state.events.filter((ev) => ev.accountId === state.accountId);
  }

  start(): Promise<void> {
    this.started ??= this.init();
    return this.started;
  }

  private now = () => this.deps.now?.() ?? new Date();

  private set(patch: Partial<PortfolioStoreState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  private async init(): Promise<void> {
    const { catalog, storage, withLock = (run) => run() } = this.deps;
    const migrate = () => withLock(() => migrateLegacyPortfolio({ repo: this.repo, catalog, storage, now: this.now() }));
    let hadPortfolios = true;
    try {
      hadPortfolios = (await this.repo.listPortfolios()).length > 0;
      await migrate();
      await this.load();
    } catch (err) {
      // Lo de v1 sigue en su lugar: se lee en memoria para que la cartera se vea igual.
      this.repo = new MemoryPortfolioRepository();
      this.set({ isSessionOnly: true, error: toError(err) });
      await migrate();
      await this.load();
    }
    // Lo que se acaba de migrar es la primera cartera: se pide que el navegador la conserve.
    if (!hadPortfolios && this.state.portfolios.length > 0 && !this.state.isSessionOnly) await (this.deps.requestPersistence ?? requestPersistentStorage)();
    const persistence = this.state.isSessionOnly ? "unsupported" : ((await this.deps.readPersistence?.()) ?? null);
    this.set({ status: "ready", persistence });
  }

  /** Vuelve a leer lo guardado: al abrir y cuando otra pestaña escribió. */
  async load(wanted: string | null = null): Promise<void> {
    const portfolios = await this.repo.listPortfolios();
    const saved = wanted ?? this.state.activeId ?? (await this.repo.getMeta<string>(ACTIVE_KEY));
    const open = portfolios.filter((p) => p.archivedAt === null);
    const activeId = (portfolios.find((p) => p.id === saved && p.archivedAt === null) ?? open[0])?.id ?? null;
    const [accounts, events, cashMode, lastBackupAt, batches, migration] = await Promise.all([
      activeId ? this.repo.listAccounts(activeId) : [],
      activeId ? this.repo.listEvents({ portfolioId: activeId }) : [],
      activeId ? this.repo.getMeta<CashMode>(cashModeKey(activeId)) : null,
      this.repo.getMeta<string>(BACKUP_AT_KEY),
      activeId ? this.repo.listImportBatches(activeId) : [],
      this.readMigration(),
    ]);
    const accountId = accounts.some((a) => a.id === this.state.accountId) ? this.state.accountId : null;
    this.set({ portfolios, accounts, activeId, accountId, events, cashMode: cashMode ?? "full", lastBackupAt, batches, migration });
  }

  private async readMigration(): Promise<MigrationReview | null> {
    const { storage } = this.deps;
    if (this.repo !== this.deps.repo || !storage || !LEGACY_PORTFOLIO_KEYS.some((key) => storage.getItem(key) !== null)) return null;
    const batch = (await this.repo.listImportBatches()).find((b: ImportBatch) => b.adapterId === "legacy_migration" && b.rowCount > 0);
    if (!batch) return null;
    const account = (await this.repo.listAccounts()).find((a) => a.id === batch.accountId);
    return {
      eventCount: batch.rowCount,
      warnings: batch.warnings,
      backup: await this.repo.getMeta<TurbonosBackupV3>(LEGACY_BACKUP_KEY),
      portfolioId: account?.portfolioId ?? "",
    };
  }

  /** De a una escritura por vez: la segunda parte de lo que dejó la primera. */
  private write(run: () => Promise<void>): Promise<boolean> {
    const result = this.queue.then(async () => {
      await this.start();
      try {
        await run();
        this.set({ error: this.state.isSessionOnly ? this.state.error : null });
        if (!this.state.isSessionOnly) this.deps.onWrite?.();
        return true;
      } catch (err) {
        this.set({ error: toError(err) });
        return false;
      }
    });
    this.queue = result;
    return result;
  }

  private async open(name: string, baseCurrency: BaseCurrency, broker: BrokerId = "manual", label = "General"): Promise<{ portfolio: Portfolio; account: Account }> {
    const isFirst = this.state.portfolios.length === 0;
    const now = this.now();
    const portfolio: Portfolio = { id: newUuidV7(now), name, baseCurrency, createdAt: now.toISOString(), archivedAt: null, tags: [] };
    const account = this.newAccount(portfolio.id, broker, label);
    await this.repo.savePortfolio(portfolio);
    await this.repo.saveAccount(account);
    if (isFirst && !this.state.isSessionOnly) this.set({ persistence: await (this.deps.requestPersistence ?? requestPersistentStorage)() });
    return { portfolio, account };
  }

  private newAccount(portfolioId: string, broker: BrokerId, label: string): Account {
    const now = this.now();
    return { id: newUuidV7(now), portfolioId, broker, label, currencyScope: ["ARS", "USD_MEP", "USD_CCL", "USD_EXT"], createdAt: now.toISOString() };
  }

  /** La cartera y la cuenta donde entra lo nuevo. Sin ninguna, crea la primera. */
  private async target(): Promise<{ portfolioId: string; accountId: string }> {
    const { activeId, accounts, accountId } = this.state;
    if (activeId === null) {
      const { portfolio, account } = await this.open("Principal", "MEP");
      await this.load(portfolio.id);
      return { portfolioId: portfolio.id, accountId: account.id };
    }
    if (accounts.length === 0) {
      const account = this.newAccount(activeId, "manual", "General");
      await this.repo.saveAccount(account);
      await this.load();
      return { portfolioId: activeId, accountId: account.id };
    }
    return { portfolioId: activeId, accountId: accountId ?? accounts[0].id };
  }

  private async append(events: PortfolioEvent[]): Promise<void> {
    if (events.length === 0) return;
    await this.repo.appendEvents(events);
    await this.load();
  }

  // Carteras y cuentas ---------------------------------------------------------

  createPortfolio = (name: string, baseCurrency: BaseCurrency) =>
    this.write(async () => {
      const { portfolio } = await this.open(name, baseCurrency);
      await this.repo.setMeta(ACTIVE_KEY, portfolio.id);
      await this.load(portfolio.id);
    });

  updatePortfolio = (id: string, patch: Partial<Pick<Portfolio, "name" | "baseCurrency">>) =>
    this.write(async () => {
      const current = this.state.portfolios.find((p) => p.id === id);
      if (!current) return;
      await this.repo.savePortfolio({ ...current, ...patch });
      await this.load();
    });

  /** Deja de mostrarse. No borra nada: se puede volver a abrir. */
  setArchived = (id: string, isArchived: boolean) =>
    this.write(async () => {
      const current = this.state.portfolios.find((p) => p.id === id);
      if (!current) return;
      await this.repo.savePortfolio({ ...current, archivedAt: isArchived ? this.now().toISOString() : null });
      await this.load(isArchived ? null : id);
      await this.repo.setMeta(ACTIVE_KEY, this.state.activeId);
    });

  selectPortfolio = (id: string) =>
    this.write(async () => {
      await this.repo.setMeta(ACTIVE_KEY, id);
      this.set({ accountId: null });
      await this.load(id);
    });

  createAccount = (broker: BrokerId, label: string) =>
    this.write(async () => {
      const { portfolioId } = await this.target();
      await this.repo.saveAccount(this.newAccount(portfolioId, broker, label));
      await this.load();
    });

  selectAccount = (accountId: string | null) => this.set({ accountId });

  setCashMode = (mode: CashMode) =>
    this.write(async () => {
      const { portfolioId } = await this.target();
      await this.repo.setMeta(cashModeKey(portfolioId), mode);
      await this.load();
    });

  // Eventos --------------------------------------------------------------------

  /**
   * Para los formularios y el importador, que trabajan con listas de operaciones y tenencias. `annotated` es el
   * motivo de una que entra ahora: las listas no lo llevan.
   */
  updateLegacy = (change: (current: LegacyPortfolio) => LegacyPortfolio, source: EventSource = "manual", annotated?: { id: string; rationale: TradeRationale | null }) =>
    this.write(async () => {
      const target = await this.target();
      const scope = PortfolioStore.scopeOf(this.state);
      const now = this.now();
      await this.append(
        planLegacyChange(scope, change(projectLegacy(scope)), {
          ...target,
          catalog: catalogMapOf(this.deps.catalog),
          source,
          batchId: null,
          todayISO: getTodayBuenosAiresISO(now),
          nextInstant: instantsFrom(now),
        }).map((ev) => (annotated?.rationale && ev.legacyId === annotated.id && ev.reversesEventId === null ? { ...ev, rationale: annotated.rationale } : ev))
      );
    });

  updateAssets = (change: (current: PortfolioAssets) => PortfolioAssets, annotated?: { id: string; rationale: TradeRationale | null }) =>
    this.updateLegacy((c) => ({ ...c, assets: change(c.assets) }), "manual", annotated);

  /** Lo único que se cambia sin anular: no mueve ninguna cuenta. */
  setRationale = (eventId: string, rationale: TradeRationale | null) =>
    this.write(async () => {
      await this.repo.setRationale(eventId, rationale);
      await this.load();
    });

  addEvents = (drafts: readonly EventDraft[]) =>
    this.write(async () => {
      const target = await this.target();
      const nextInstant = instantsFrom(this.now());
      const events = drafts.map((draft): PortfolioEvent => {
        const now = nextInstant();
        return {
          fees: [],
          taxes: [],
          ...draft,
          id: newUuidV7(now),
          portfolioId: target.portfolioId,
          accountId: draft.accountId ?? target.accountId,
          source: "manual",
          importBatchId: null,
          sourceRowHash: null,
          reversesEventId: null,
          userProvided: true,
          createdAt: now.toISOString(),
        } as PortfolioEvent;
      });
      await this.append([...events, ...settleSnapshots([...this.state.events, ...events], nextInstant)]);
    });

  /** Todo lo que trae un archivo, en una sola escritura y con su lote: entra entero o no entra. */
  importBatch = (request: ImportRequest) =>
    this.write(async () => {
      const current = await this.target();
      const target = { ...current, accountId: this.state.accounts.find((a) => a.id === request.accountId)?.id ?? current.accountId };
      const now = this.now();
      const nextInstant = instantsFrom(now);
      const batchId = newUuidV7(nextInstant());
      const scope = this.state.events.filter((ev) => ev.accountId === target.accountId);
      const planned = request.change
        ? planLegacyChange(scope, request.change(projectLegacy(scope)), {
            ...target,
            catalog: catalogMapOf(this.deps.catalog),
            source: "import",
            batchId,
            todayISO: getTodayBuenosAiresISO(now),
            nextInstant,
            // Una tenencia repite su id en cada archivo y reemplaza a la anterior: no lleva huella.
            hashOf: (kind, id) => (kind === "pos" || kind === "ap" ? null : importHash(target.accountId, id)),
          })
        : [];
      const direct = request.drafts.map(({ rowHash, ...draft }): PortfolioEvent => {
        const at = nextInstant();
        return {
          fees: [],
          taxes: [],
          ...draft,
          id: newUuidV7(at),
          portfolioId: target.portfolioId,
          accountId: target.accountId,
          source: "import",
          importBatchId: batchId,
          sourceRowHash: importHash(target.accountId, rowHash),
          reversesEventId: null,
          userProvided: true,
          createdAt: at.toISOString(),
        } as PortfolioEvent;
      });
      const added = [...planned, ...direct];
      // También las reversiones son del lote: al deshacerlo se sabe qué había antes.
      const events = [...added, ...settleSnapshots([...scope, ...added], nextInstant)].map((ev) => ({ ...ev, importBatchId: batchId }));
      if (events.length === 0) return;
      await this.repo.appendEvents(events, {
        id: batchId,
        accountId: target.accountId,
        adapterId: request.adapterId,
        fileName: request.fileName,
        fileHash: request.fileHash,
        importedAt: now.toISOString(),
        rowCount: request.rowCount,
        eventIds: [],
        warnings: request.warnings,
        revertedAt: null,
      });
      await this.load();
    });

  /** Deshace una importación: anula lo que trajo y vuelve a contar lo que había reemplazado. */
  revertBatch = (batchId: string) =>
    this.write(async () => {
      const batch = this.state.batches.find((b) => b.id === batchId);
      if (!batch || batch.revertedAt !== null) return;
      const { activeId } = this.state;
      const nextInstant = instantsFrom(this.now());
      const nowISO = nextInstant().toISOString();
      const reason = `Importación deshecha: ${batch.fileName}`;
      // Con lo que hay guardado en ese momento: otra pestaña pudo escribir después de que esta leyó.
      await this.repo.revertImportBatch(batchId, nowISO, reason, (saved) => {
        const events = saved.events.filter((ev) => ev.portfolioId === activeId).sort(comparePortfolioEvents);
        const blocker = laterBatchOver(batchId, saved.batches, events);
        if (blocker) throw new Error(`Primero deshacé la importación de ${blocker.fileName}, que se hizo encima de esta.`);
        const byId = new Map(events.map((ev) => [ev.id, ev]));
        const restored = events.flatMap((ev): PortfolioEvent[] => {
          const before = ev.importBatchId === batchId && ev.reversesEventId !== null ? byId.get(ev.reversesEventId) : undefined;
          if (!before || before.importBatchId === batchId) return [];
          const at = nextInstant();
          return [{ ...before, id: newUuidV7(at), createdAt: at.toISOString() }];
        });
        const after = [...events, ...buildBatchReversalEvents(events, batchId, nowISO, reason), ...restored];
        return [...restored, ...settleSnapshots(after, nextInstant)];
      });
      await this.load();
    });

  /** Anula con un evento inverso. El original queda en el libro. */
  reverse = (ids: readonly string[], reason: string) =>
    this.write(async () => {
      const wanted = new Set(ids);
      const targets = resolveActiveEvents(this.state.events).active.filter((ev) => wanted.has(ev.id));
      const nextInstant = instantsFrom(this.now());
      const reversals = targets.flatMap((ev) => buildReversalEvents([ev], nextInstant().toISOString(), reason));
      await this.append([...reversals, ...settleSnapshots([...this.state.events, ...reversals], nextInstant)]);
    });

  // Respaldo y migración -------------------------------------------------------

  exportSnapshot = (): Promise<PortfolioRepositorySnapshot> => this.repo.exportSnapshot();

  markBackup = () =>
    this.write(async () => {
      await this.repo.setMeta(BACKUP_AT_KEY, this.now().toISOString());
      await this.load();
    });

  /** Suma lo que falta por id, todo junto o nada. No borra ni reactiva nada de lo que ya está. */
  restoreSnapshot = (snapshot: PortfolioRepositorySnapshot) =>
    this.write(async () => {
      const wasEmpty = this.state.events.length === 0;
      const first = snapshot.portfolios.find((p) => p.archivedAt === null && snapshot.events.some((ev) => ev.portfolioId === p.id));
      const open = wasEmpty && first ? first.id : this.state.activeId;
      await this.repo.mergeSnapshot({
        portfolios: snapshot.portfolios,
        accounts: snapshot.accounts,
        events: snapshot.events,
        importBatches: snapshot.importBatches.filter((b) => b.adapterId !== "legacy_migration"),
        config: backupConfig(snapshot.config, snapshot.portfolios),
        ...(open === null ? {} : { active: { key: ACTIVE_KEY, id: open } }),
      });
      await this.load(open);
    });

  /** Limpia las claves de v1. Solo se llama cuando el usuario confirmó que los totales coinciden. */
  confirmMigration = () =>
    this.write(async () => {
      if (this.state.isSessionOnly || this.state.migration === null) return;
      if (this.deps.keepPrefs && !this.deps.keepPrefs()) throw new Error("No se pudieron conservar los benchmarks y escenarios guardados");
      confirmLegacyCleanup(this.deps.storage);
      this.set({ migration: null });
    });

  clearError = () => this.set({ error: null });
}

/** La misma fila en dos cuentas son dos operaciones: la huella lleva la cuenta. */
export const importHash = (accountId: string, rowHash: string): string => `${accountId}:${rowHash}`;

/** Las huellas vigentes de una cuenta, sin la cuenta: contra esto se comparan las filas de un archivo. */
export function knownHashesOf(events: readonly PortfolioEvent[], accountId: string | null): Set<string> {
  const prefix = `${accountId}:`;
  return new Set(
    resolveActiveEvents(events).active.flatMap((ev) => (ev.accountId === accountId && ev.sourceRowHash?.startsWith(prefix) ? [ev.sourceRowHash.slice(prefix.length)] : []))
  );
}

/** Una importación posterior, todavía vigente, que reemplazó algo de esta o que ajustó el libro contando con ella. Se deshacen de la última a la primera. */
export function laterBatchOver(batchId: string, batches: readonly ImportBatch[], events: readonly PortfolioEvent[]): ImportBatch | null {
  const own = new Set(events.flatMap((ev) => (ev.importBatchId === batchId ? [ev.id] : [])));
  const over = new Set(events.flatMap((ev) => (ev.reversesEventId !== null && own.has(ev.reversesEventId) && ev.importBatchId !== batchId ? [ev.importBatchId] : [])));
  const batch = batches.find((b) => b.id === batchId);
  const adjusted = new Set(events.flatMap((ev) => (ev.type === "ADJUST" && !ev.income && !ev.coveredSnapshot && ev.reversesEventId === null ? [ev.importBatchId] : [])));
  const isLater = (b: ImportBatch) => batch !== undefined && b.accountId === batch.accountId && b.importedAt > batch.importedAt;
  return batches.find((b) => b.revertedAt === null && b.id !== batchId && (over.has(b.id) || (isLater(b) && adjusted.has(b.id)))) ?? null;
}

const toError = (err: unknown): StoreError => ({ kind: classifyStorageError(err), message: err instanceof Error ? err.message : String(err) });

