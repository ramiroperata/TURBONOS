import { buildReversalEvents, resolveActiveEvents } from "@/engine/portfolio/events";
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
import type { TurbonosBackupV3 } from "@/lib/portfolioBackup";
import { newUuidV7, type Account, type BaseCurrency, type BrokerId, type EventEnvelope, type EventSource, type ImportBatch, type Portfolio, type PortfolioEvent } from "@/types/portfolioV2";
import type { PortfolioAssets } from "@/types/portfolio";
import type { BondCatalogItem } from "@/types/turbonos";

/**
 * Estado de Cartera, sin React: lo guardado en IndexedDB y las únicas formas de cambiarlo. Cada cambio se
 * escribe primero y se muestra después, así que lo que se ve es siempre lo que quedó guardado.
 */

const ACTIVE_KEY = "active_portfolio";
const BACKUP_AT_KEY = "last_backup_at";
const cashModeKey = (portfolioId: string) => `cash_mode:${portfolioId}`;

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
  migration: null,
};

/** Lo que completa un formulario. El resto del sobre lo pone el libro. */
type BodyOf<T> = T extends PortfolioEvent ? Omit<T, keyof EventEnvelope> : never;
export type EventDraft = BodyOf<PortfolioEvent> & Pick<EventEnvelope, "tradeDate" | "settlementDate" | "settlementTerm" | "settlementCurrency" | "fxRefs"> & Partial<Pick<EventEnvelope, "accountId" | "fees" | "taxes" | "note">>;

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
    const [accounts, events, cashMode, lastBackupAt, migration] = await Promise.all([
      activeId ? this.repo.listAccounts(activeId) : [],
      activeId ? this.repo.listEvents({ portfolioId: activeId }) : [],
      activeId ? this.repo.getMeta<CashMode>(cashModeKey(activeId)) : null,
      this.repo.getMeta<string>(BACKUP_AT_KEY),
      this.readMigration(),
    ]);
    const accountId = accounts.some((a) => a.id === this.state.accountId) ? this.state.accountId : null;
    this.set({ portfolios, accounts, activeId, accountId, events, cashMode: cashMode ?? "full", lastBackupAt, migration });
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

  /** Para los formularios y el importador, que trabajan con listas de operaciones y tenencias. */
  updateLegacy = (change: (current: LegacyPortfolio) => LegacyPortfolio, source: EventSource = "manual") =>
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
        })
      );
    });

  updateAssets = (change: (current: PortfolioAssets) => PortfolioAssets) => this.updateLegacy((c) => ({ ...c, assets: change(c.assets) }));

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

  /** Suma lo que falta por id. No borra ni reactiva nada de lo que ya está. */
  restoreSnapshot = (snapshot: PortfolioRepositorySnapshot) =>
    this.write(async () => {
      const wasEmpty = this.state.events.length === 0;
      const known = new Set(this.state.portfolios.map((p) => p.id));
      const knownAccounts = new Set((await this.repo.listAccounts()).map((a) => a.id));
      for (const p of snapshot.portfolios) if (!known.has(p.id)) await this.repo.savePortfolio(p);
      for (const a of snapshot.accounts) if (!knownAccounts.has(a.id)) await this.repo.saveAccount(a);
      if (snapshot.events.length > 0) await this.repo.appendEvents(snapshot.events);
      const first = snapshot.portfolios.find((p) => p.archivedAt === null && snapshot.events.some((ev) => ev.portfolioId === p.id));
      await this.load(wasEmpty && first ? first.id : null);
      await this.repo.setMeta(ACTIVE_KEY, this.state.activeId);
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

const toError = (err: unknown): StoreError => ({ kind: classifyStorageError(err), message: err instanceof Error ? err.message : String(err) });

