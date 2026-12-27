import { resolveSettlementDate } from "@/engine/portfolio/events";
import { parsePortfolioAssets } from "@/lib/portfolio/assetsStorage";
import { DEFAULT_BENCHMARK_ID, parseBenchmarks } from "@/lib/portfolio/benchmarksStorage";
import { parseInstrumentAliases } from "@/lib/portfolio/instrumentAliases";
import type { PortfolioRepository } from "@/lib/portfolio/repository";
import { parseScenarios } from "@/lib/portfolio/scenariosStorage";
import { parseSplits } from "@/lib/portfolio/splitsStorage";
import { createBackupPayload, type TurbonosBackupV3 } from "@/lib/portfolioBackup";
import { parsePortfolio, parsePortfolioTrades } from "@/lib/storage";
import type { AssetClass, Ccy } from "@/types/portfolio";
import {
  newUuidV7,
  type Account,
  type CashCurrency,
  type EconomicExposure,
  type EventEnvelope,
  type FxSnapshotRef,
  type ImportBatch,
  type InstrumentRef,
  type Portfolio,
  type PortfolioEvent,
} from "@/types/portfolioV2";
import type { BondCatalogItem, CalculatorSpecies } from "@/types/turbonos";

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

function bondEconomicExposure(bond: BondCatalogItem | undefined, species: CalculatorSpecies): EconomicExposure {
  if (!bond) return species === "ars" ? "ARS_FIXED" : "USD_HD";
  switch (bond.type) {
    case "HARD_DOLLAR":
    case "BOPREAL":
      return "USD_HD";
    case "CER":
      return "ARS_CER";
    case "TAMAR":
      return "ARS_TAMAR";
    case "DOLLAR_LINKED":
      return "ARS_DL";
    case "FIXED":
      return "ARS_FIXED";
    case "DUAL_CER_TAMAR":
    case "DUAL_TAMAR_DL":
      return "MIXED";
  }
}

function bondSettlementCurrency(bond: BondCatalogItem | undefined, species: CalculatorSpecies): CashCurrency {
  const paysUsd = !bond || bond.type === "HARD_DOLLAR" || bond.type === "BOPREAL";
  if (!paysUsd || species === "ars") return "ARS";
  return species === "ccl" ? "USD_CCL" : "USD_MEP";
}

function makeBondInstrument(
  ticker: string,
  species: CalculatorSpecies,
  catalogMap: ReadonlyMap<string, BondCatalogItem>
): InstrumentRef {
  const bond = catalogMap.get(ticker);
  const quoteCurrency = bondSettlementCurrency(bond, species);
  const paysUsd = !bond || bond.type === "HARD_DOLLAR" || bond.type === "BOPREAL";
  const paymentCurrency: CashCurrency = !paysUsd
    ? "ARS"
    : species === "ccl"
      ? "USD_CCL"
      : "USD_MEP";
  const speciesTicker =
    paysUsd && species === "ccl"
      ? bond?.tickerCCL ?? ticker
      : paysUsd && species === "mep"
        ? bond?.tickerMEP ?? ticker
        : ticker;
  const prefix = bond ? "BONO" : "ON";
  return {
    instrumentId: `${prefix}:${speciesTicker}`,
    underlyingId: `${prefix}:${ticker}`,
    assetKind: bond ? "bond" : "on",
    symbol: speciesTicker,
    species,
    quoteCurrency,
    paymentCurrency,
    economicExposure: bondEconomicExposure(bond, species),
    catalogSource: bond ? "bonds_catalog" : "corporate_catalog",
  };
}

function makeAssetInstrument(assetClass: Exclude<AssetClass, "cash">, symbol: string, currency: Ccy): InstrumentRef {
  const quoteCurrency: CashCurrency = currency === "USD" ? "USD_MEP" : "ARS";
  if (assetClass === "stock") {
    return {
      instrumentId: `EQ:${symbol}`,
      underlyingId: `EQ:${symbol}`,
      assetKind: "stock",
      symbol,
      species: currency === "USD" ? "mep" : "ars",
      quoteCurrency,
      paymentCurrency: quoteCurrency,
      economicExposure: "ARS_EQUITY",
      catalogSource: "equity_catalog",
    };
  }
  if (assetClass === "cedear") {
    return {
      instrumentId: `CEDEAR:${symbol}`,
      underlyingId: `CEDEAR:${symbol}`,
      assetKind: "cedear",
      symbol,
      species: currency === "USD" ? "mep" : "ars",
      quoteCurrency,
      paymentCurrency: currency === "USD" ? "USD_MEP" : "USD_CCL",
      economicExposure: "USD_EQUITY",
      catalogSource: "equity_catalog",
    };
  }
  if (assetClass === "fci") {
    return {
      instrumentId: `FCI:${symbol}`,
      underlyingId: `FCI:${symbol}`,
      assetKind: "fci",
      symbol,
      species: currency === "USD" ? "mep" : "ars",
      quoteCurrency,
      paymentCurrency: quoteCurrency,
      economicExposure: "MIXED",
      catalogSource: "argentinadatos_fci",
    };
  }
  return {
    instrumentId: `OTHER:${symbol}`,
    underlyingId: `OTHER:${symbol}`,
    assetKind: "other",
    symbol,
    species: currency === "USD" ? "mep" : "ars",
    quoteCurrency,
    paymentCurrency: quoteCurrency,
    economicExposure: currency === "USD" ? "USD_HD" : "MIXED",
    catalogSource: "manual",
  };
}

function makeEnvelope(params: {
  portfolioId: string;
  accountId: string;
  batchId: string;
  tradeDate: string;
  settlementDate: string;
  settlementTerm: "CI" | "24H" | "CUSTOM";
  settlementCurrency: CashCurrency;
  fxRefs: FxSnapshotRef;
  fees?: EventEnvelope["fees"];
  sourceRowHash: string;
  note?: string;
  createdAt: string;
  now: Date;
}): EventEnvelope {
  return {
    id: newUuidV7(params.now),
    portfolioId: params.portfolioId,
    accountId: params.accountId,
    tradeDate: params.tradeDate,
    settlementDate: params.settlementDate,
    settlementTerm: params.settlementTerm,
    settlementCurrency: params.settlementCurrency,
    fxRefs: params.fxRefs,
    fees: params.fees ?? [],
    taxes: [],
    source: "migration_v1",
    importBatchId: params.batchId,
    sourceRowHash: params.sourceRowHash,
    reversesEventId: null,
    note: params.note,
    createdAt: params.createdAt,
  };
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
  const todayISO = nowISO.slice(0, 10);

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
    Object.keys(splits).length > 0;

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
  const events: PortfolioEvent[] = [];
  const catalogMap = new Map(catalog.map((b) => [b.ticker, b]));

  // 1. Operaciones de bonos y ONs.
  for (const t of trades) {
    const instrument = makeBondInstrument(t.ticker, t.species, catalogMap);
    const term = t.settlementTerm ?? "CI";
    const settlementDate = t.settlementDate ?? resolveSettlementDate(t.date, term);
    const grossAmount = (t.nominalVN / 100) * t.pricePer100;
    const feeAmount = t.feePct > 0 ? grossAmount * (t.feePct / 100) : 0;
    const fxMep = t.fxMepAtTrade !== null && t.fxMepAtTrade > 0 ? t.fxMepAtTrade : null;
    const fxCcl = t.fxCclAtTrade !== undefined && t.fxCclAtTrade !== null && t.fxCclAtTrade > 0 ? t.fxCclAtTrade : null;
    if (fxMep === null && fxCcl === null) {
      warnings.push(`Operación ${t.ticker} (${t.date}) migrada sin tipo de cambio histórico.`);
    }
    const baseEnv = makeEnvelope({
      portfolioId: portfolio.id,
      accountId: account.id,
      batchId,
      tradeDate: t.date,
      settlementDate,
      settlementTerm: term,
      settlementCurrency: instrument.quoteCurrency,
      fxRefs: {
        mep: fxMep,
        ccl: fxCcl,
        a3500: null,
        source: fxMep !== null || fxCcl !== null ? "user" : "legacy_missing",
        asOf: t.date,
      },
      fees: feeAmount > 0 ? [{ kind: "broker", amount: feeAmount, currency: instrument.quoteCurrency }] : [],
      sourceRowHash: `mig:trade:${t.id}`,
      note: t.notes,
      createdAt: nowISO,
      now,
    });
    events.push({
      ...baseEnv,
      type: t.side,
      instrument,
      quantity: t.nominalVN,
      unitPrice: t.pricePer100,
      priceUnit: 100,
      grossAmount,
    });
  }

  // 2. Tenencias de bonos y ONs sin fecha de compra.
  for (const p of positions) {
    const instrument = makeBondInstrument(p.ticker, p.species, catalogMap);
    const costNative = p.avgCostPrice !== undefined && p.avgCostPrice > 0 ? (p.nominalVN / 100) * p.avgCostPrice : null;
    const carryCostArs = instrument.quoteCurrency === "ARS" ? costNative : null;
    const carryCostUsdMep = instrument.quoteCurrency === "USD_MEP" ? costNative : null;
    const note = p.notes ? `undatedPosition:true | ${p.notes}` : "undatedPosition:true";
    const baseEnv = makeEnvelope({
      portfolioId: portfolio.id,
      accountId: account.id,
      batchId,
      tradeDate: todayISO,
      settlementDate: todayISO,
      settlementTerm: "CI",
      settlementCurrency: instrument.quoteCurrency,
      fxRefs: { mep: null, ccl: null, a3500: null, source: "legacy_missing", asOf: todayISO },
      sourceRowHash: `mig:pos:${p.id}`,
      note,
      createdAt: nowISO,
      now,
    });
    events.push({
      ...baseEnv,
      type: "TRANSFER_IN",
      instrument,
      quantity: p.nominalVN,
      carryCostArs,
      carryCostUsdMep,
    });
    warnings.push(`Posición sin fecha ${p.ticker} migrada como TRANSFER_IN.`);
  }

  // 3. Operaciones de acciones, CEDEARs, fondos y otros.
  for (const t of assets.trades) {
    const currency: CashCurrency = t.currency === "USD" ? "USD_MEP" : "ARS";
    const fxMep = t.fxMepAtTrade > 0 ? t.fxMepAtTrade : null;
    if (fxMep === null) {
      warnings.push(`Operación ${t.symbol} (${t.date}) migrada sin MEP histórico.`);
    }
    if (t.assetClass === "cash") {
      const baseEnv = makeEnvelope({
        portfolioId: portfolio.id,
        accountId: account.id,
        batchId,
        tradeDate: t.date,
        settlementDate: t.date,
        settlementTerm: "CI",
        settlementCurrency: currency,
        fxRefs: {
          mep: fxMep,
          ccl: null,
          a3500: null,
          source: fxMep !== null ? "user" : "legacy_missing",
          asOf: t.date,
        },
        sourceRowHash: `mig:at:${t.id}`,
        createdAt: nowISO,
        now,
      });
      events.push({
        ...baseEnv,
        type: t.side === "BUY" ? "DEPOSIT" : "WITHDRAWAL",
        cashCurrency: currency,
        amount: t.quantity * t.price,
      });
      continue;
    }

    const instrument = makeAssetInstrument(t.assetClass, t.symbol, t.currency);
    const grossAmount = t.quantity * t.price;
    const baseEnv = makeEnvelope({
      portfolioId: portfolio.id,
      accountId: account.id,
      batchId,
      tradeDate: t.date,
      settlementDate: t.date,
      settlementTerm: "CI",
      settlementCurrency: currency,
      fxRefs: {
        mep: fxMep,
        ccl: null,
        a3500: null,
        source: fxMep !== null ? "user" : "legacy_missing",
        asOf: t.date,
      },
      fees: t.feeAmount > 0 ? [{ kind: "broker", amount: t.feeAmount, currency }] : [],
      sourceRowHash: `mig:at:${t.id}`,
      createdAt: nowISO,
      now,
    });
    events.push({
      ...baseEnv,
      type: t.side,
      instrument,
      quantity: t.quantity,
      unitPrice: t.price,
      priceUnit: 1,
      grossAmount,
    });
  }

  // 4. Dividendos y otras rentas.
  for (const inc of assets.incomes) {
    const currency: CashCurrency = inc.currency === "USD" ? "USD_MEP" : "ARS";
    const fxMep = inc.fxMepAtDate > 0 ? inc.fxMepAtDate : null;
    const baseEnv = makeEnvelope({
      portfolioId: portfolio.id,
      accountId: account.id,
      batchId,
      tradeDate: inc.date,
      settlementDate: inc.date,
      settlementTerm: "CI",
      settlementCurrency: currency,
      fxRefs: {
        mep: fxMep,
        ccl: null,
        a3500: null,
        source: fxMep !== null ? "user" : "legacy_missing",
        asOf: inc.date,
      },
      sourceRowHash: `mig:ai:${inc.id}`,
      createdAt: nowISO,
      now,
    });
    if (inc.kind === "DIVIDEND" && inc.assetClass !== "cash") {
      events.push({
        ...baseEnv,
        type: "DIVIDEND",
        instrument: makeAssetInstrument(inc.assetClass, inc.symbol, inc.currency),
        grossAmount: inc.amount,
        sharesHeld: null,
        exDate: inc.date,
        paymentDate: inc.date,
      });
    } else {
      events.push({
        ...baseEnv,
        type: "ADJUST",
        instrument: null,
        cashCurrency: currency,
        quantityDelta: null,
        amountDelta: inc.amount,
        reason: `Renta legacy ${inc.kind} (${inc.symbol})`,
      });
    }
  }

  // 5. Tenencias sin fecha de acciones, CEDEARs, fondos, otros y efectivo.
  for (const p of assets.positions) {
    const currency: CashCurrency = p.currency === "USD" ? "USD_MEP" : "ARS";
    const refDate = p.refPriceDate ?? todayISO;
    const fxMep = p.costFxMep !== undefined && p.costFxMep > 0 ? p.costFxMep : null;
    if (p.assetClass === "cash") {
      const baseEnv = makeEnvelope({
        portfolioId: portfolio.id,
        accountId: account.id,
        batchId,
        tradeDate: refDate,
        settlementDate: refDate,
        settlementTerm: "CI",
        settlementCurrency: currency,
        fxRefs: {
          mep: fxMep,
          ccl: null,
          a3500: null,
          source: fxMep !== null ? "user" : "legacy_missing",
          asOf: refDate,
        },
        sourceRowHash: `mig:ap:${p.id}`,
        note: "Saldo inicial efectivo legacy",
        createdAt: nowISO,
        now,
      });
      events.push({
        ...baseEnv,
        type: "DEPOSIT",
        cashCurrency: currency,
        amount: p.quantity,
      });
      continue;
    }

    const instrument = makeAssetInstrument(p.assetClass, p.symbol, p.currency);
    const totalCost = p.avgCost !== undefined && p.avgCost > 0 ? p.quantity * p.avgCost : null;
    const carryCostArs =
      totalCost === null
        ? null
        : p.currency === "ARS"
          ? totalCost
          : fxMep !== null
            ? totalCost * fxMep
            : null;
    const carryCostUsdMep =
      totalCost === null
        ? null
        : p.currency === "USD"
          ? totalCost
          : fxMep !== null
            ? totalCost / fxMep
            : null;
    const baseEnv = makeEnvelope({
      portfolioId: portfolio.id,
      accountId: account.id,
      batchId,
      tradeDate: refDate,
      settlementDate: refDate,
      settlementTerm: "CI",
      settlementCurrency: currency,
      fxRefs: {
        mep: fxMep,
        ccl: null,
        a3500: null,
        source: fxMep !== null ? "user" : "legacy_missing",
        asOf: refDate,
      },
      sourceRowHash: `mig:ap:${p.id}`,
      note: "undatedPosition:true",
      createdAt: nowISO,
      now,
    });
    events.push({
      ...baseEnv,
      type: "TRANSFER_IN",
      instrument,
      quantity: p.quantity,
      carryCostArs,
      carryCostUsdMep,
    });
    warnings.push(`Tenencia sin fecha ${p.symbol} migrada como TRANSFER_IN.`);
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
