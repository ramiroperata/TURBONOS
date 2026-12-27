import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { parsePortfolioAssets } from "@/lib/portfolio/assetsStorage";
import { DEFAULT_BENCHMARK_ID, parseBenchmarks } from "@/lib/portfolio/benchmarksStorage";
import { catalogMapOf, instantsFrom, legacyToEvents } from "@/lib/portfolio/eventAdapters";
import { parseInstrumentAliases } from "@/lib/portfolio/instrumentAliases";
import type { PortfolioRepository } from "@/lib/portfolio/repository";
import { parseScenarios } from "@/lib/portfolio/scenariosStorage";
import { parseSplits } from "@/lib/portfolio/splitsStorage";
import { createBackupPayload, type TurbonosBackupV3 } from "@/lib/portfolioBackup";
import { parsePortfolio, parsePortfolioTrades } from "@/lib/storage";
import { formatDateAR } from "@/lib/format";
import { newUuidV7, type Account, type ImportBatch, type Portfolio } from "@/types/portfolioV2";
import type { BondCatalogItem } from "@/types/turbonos";

/**
 * Migración no destructiva desde las 7 claves legacy de `localStorage` hacia `PortfolioRepository`
 * (IndexedDB v2), según RFC Fase 1 §5.3 y caso golden G-20.
 *
 * Nunca borra las claves legacy hasta que el usuario confirme explícitamente con `confirmLegacyCleanup`.
 * Nunca inventa depósitos automáticos para tapar compras sin efectivo cargado.
 */

export const MIGRATION_DONE_KEY = "migration_v1_done";
export const LEGACY_BACKUP_KEY = "legacy_backup_snapshot";

export const LEGACY_PORTFOLIO_KEYS = [
  "turbonos:v1:portfolio",
  "turbonos:v2:portfolio_trades",
  "turbonos:v1:portfolio_assets",
  "turbonos:v1:portfolio_benchmarks",
  "turbonos:v1:portfolio_scenarios",
  "turbonos:v1:portfolio_aliases",
  "turbonos:v1:portfolio_splits",
] as const;

export interface LegacyStorageAccess {
  getItem(key: string): string | null;
  removeItem(key: string): void;
}

export type MigrationV1Result =
  | { status: "already_done" }
  | { status: "nothing_to_migrate" }
  | {
      status: "migrated";
      portfolioId: string;
      accountId: string;
      batchId: string;
      eventCount: number;
      backup: TurbonosBackupV3;
      warnings: string[];
    };

function defaultStorage(): LegacyStorageAccess | null {
  if (typeof window === "undefined" || typeof window.localStorage === "undefined") return null;
  return window.localStorage;
}

export async function migrateLegacyPortfolio(params: {
  repo: PortfolioRepository;
  catalog: readonly BondCatalogItem[];
  storage?: LegacyStorageAccess | null;
  now?: Date;
}): Promise<MigrationV1Result> {
  const { repo, catalog } = params;
  const storage = params.storage !== undefined ? params.storage : defaultStorage();
  const now = params.now ?? new Date();
  const nowISO = now.toISOString();
  const todayISO = getTodayBuenosAiresISO(now);

  const alreadyDone = await repo.getMeta<boolean>(MIGRATION_DONE_KEY);
  if (alreadyDone) return { status: "already_done" };
  if (!storage) return { status: "nothing_to_migrate" };

  const rawPositions = storage.getItem(LEGACY_PORTFOLIO_KEYS[0]);
  const rawTrades = storage.getItem(LEGACY_PORTFOLIO_KEYS[1]);
  const rawAssets = storage.getItem(LEGACY_PORTFOLIO_KEYS[2]);
  const rawBenchmarks = storage.getItem(LEGACY_PORTFOLIO_KEYS[3]);
  const rawScenarios = storage.getItem(LEGACY_PORTFOLIO_KEYS[4]);
  const rawAliases = storage.getItem(LEGACY_PORTFOLIO_KEYS[5]);
  const rawSplits = storage.getItem(LEGACY_PORTFOLIO_KEYS[6]);

  const positions = parsePortfolio(rawPositions);
  const trades = parsePortfolioTrades(rawTrades);
  const assets = parsePortfolioAssets(rawAssets);
  const benchmarks = parseBenchmarks(rawBenchmarks);
  const scenarios = parseScenarios(rawScenarios);
  const aliases = parseInstrumentAliases(rawAliases);
  const splits = parseSplits(rawSplits);

  const hasAnyData =
    positions.length > 0 ||
    trades.length > 0 ||
    assets.positions.length > 0 ||
    assets.trades.length > 0 ||
    assets.incomes.length > 0 ||
    benchmarks.custom.length > 0 ||
    benchmarks.selectedId !== DEFAULT_BENCHMARK_ID ||
    scenarios.length > 0 ||
    Object.keys(aliases).length > 0 ||
    splits.keys.length + splits.adjustments.length > 0;

  if (!hasAnyData) return { status: "nothing_to_migrate" };

  // Snapshot Backup JSON v3 previo a cualquier escritura del libro v2.
  const backup = createBackupPayload({
    portfolioTrades: trades,
    portfolioPositions: positions,
    portfolioAssets: assets,
    portfolioBenchmarks: benchmarks,
    portfolioScenarios: scenarios,
    portfolioAliases: aliases,
    portfolioSplits: splits,
    now,
  });

  const portfolio: Portfolio = {
    id: newUuidV7(now),
    name: "Principal",
    baseCurrency: "MEP",
    createdAt: nowISO,
    archivedAt: null,
    tags: [],
  };
  const account: Account = {
    id: newUuidV7(now),
    portfolioId: portfolio.id,
    broker: "manual",
    label: "General",
    currencyScope: ["ARS", "USD_MEP", "USD_CCL", "USD_EXT"],
    createdAt: nowISO,
  };
  const batchId = newUuidV7(now);
  const warnings: string[] = [];
  const { events, coveredSymbols } = legacyToEvents(
    { positions, trades, assets },
    {
      portfolioId: portfolio.id,
      accountId: account.id,
      catalog: catalogMapOf(catalog),
      source: "migration_v1",
      batchId,
      todayISO,
      nextInstant: instantsFrom(now),
      hashOf: (kind, id) => `mig:${kind}:${id}`,
    }
  );
  for (const ev of events) {
    const symbol = "instrument" in ev && ev.instrument ? ev.instrument.symbol : null;
    if ((ev.type === "BUY" || ev.type === "SELL") && ev.fxRefs.mep === null && ev.fxRefs.ccl === null) {
      warnings.push(`${symbol}, operación del ${formatDateAR(ev.tradeDate)}: sin el dólar de ese día.`);
    }
    if (ev.type === "TRANSFER_IN") warnings.push(`${symbol}: no tenía fecha de compra. Cuenta en el valor, no en el rendimiento.`);
  }
  if (coveredSymbols.length > 0) {
    warnings.push(`Tenencias que ya no contaban porque el papel tiene operaciones: ${coveredSymbols.join(", ")}.`);
  }

  const batch: ImportBatch = {
    id: batchId,
    accountId: account.id,
    adapterId: "legacy_migration",
    fileName: "localStorage_v1",
    fileHash: `legacy-v1-${nowISO}`,
    importedAt: nowISO,
    rowCount: events.length,
    eventIds: events.map((e) => e.id),
    warnings,
    revertedAt: null,
  };

  await repo.writeMigrationBundle({
    portfolio,
    account,
    events,
    batch,
    configEntries: {
      [LEGACY_BACKUP_KEY]: backup,
      legacy_benchmarks: benchmarks,
      legacy_scenarios: scenarios,
      legacy_aliases: aliases,
      legacy_splits: splits,
      [MIGRATION_DONE_KEY]: true,
    },
  });

  return {
    status: "migrated",
    portfolioId: portfolio.id,
    accountId: account.id,
    batchId,
    eventCount: events.length,
    backup,
    warnings,
  };
}

/**
 * Elimina las 7 claves legacy de `localStorage` únicamente tras la confirmación explícita
 * del usuario de que los totales reconcilian con la vista previa.
 */
export function confirmLegacyCleanup(storage: LegacyStorageAccess | null = defaultStorage()): string[] {
  if (!storage) return [];
  const removed: string[] = [];
  for (const key of LEGACY_PORTFOLIO_KEYS) {
    if (storage.getItem(key) !== null) {
      storage.removeItem(key);
      removed.push(key);
    }
  }
  return removed;
}
