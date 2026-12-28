import type { PortfolioRepositorySnapshot } from "@/lib/portfolio/repository";
import { backupConfig, readSnapshot } from "@/lib/portfolio/snapshotValidation";
import { pruneTickerOverride } from "@/engine/dcfEngine";
import {
  inScenarioRange,
  isValidMonthKey,
  isValidTickerKey,
  sanitizeAlertRules,
  sanitizeCaucionTakerMargin,
  sanitizeLongEndSpreadBps,
  sanitizeSignalThresholds,
  type ScenarioLimitField,
} from "@/lib/scenarioLimits";
import { isValidIsoDate } from "@/lib/isoDate";
import { sanitizePortfolioAssets } from "@/lib/portfolio/assetsStorage";
import {
  DEFAULT_BENCHMARK_ID,
  MAX_BENCHMARKS,
  sanitizeSavedBenchmarks,
  type SavedBenchmarks,
} from "@/lib/portfolio/benchmarksStorage";
import { sanitizeInstrumentAliases, type InstrumentAliases } from "@/lib/portfolio/instrumentAliases";
import { sanitizeTargets, type PortfolioTargets } from "@/lib/portfolio/targetsStorage";
import { MAX_SCENARIOS, sanitizeScenarios, type CustomScenario } from "@/lib/portfolio/scenariosStorage";
import { sanitizeKnownSplits, type KnownSplits } from "@/lib/portfolio/splitsStorage";
import { DEFAULT_EXECUTION_COSTS, parseExecutionCosts } from "@/lib/storage";
import type {
  AlertRule,
  CalculatorSpecies,
  ExecutionCostConfig,
  GlobalScenarioOverrides,
  MonthlyMacroOverride,
  OverridesByTicker,
  PortfolioPosition,
  PortfolioTrade,
  SignalThresholds,
  TickerOverride,
} from "@/types/turbonos";
import type { PortfolioAssets } from "@/types/portfolio";

/**
 * Respaldo JSON versionado de la cartera y los escenarios (puro, sin React ni fetch).
 * El archivo es auditable a ojo: JSON con sangría y claves estables.
 */

export const BACKUP_SCHEMA_VERSION = 3;
export const BACKUP_MAX_BYTES = 50 * 1024 * 1024;
const MAX_REPORTED_ERRORS = 20;

export interface TurbonosBackupV3 {
  schemaVersion: 3;
  exportedAt: string;
  app: "TURBONOS";
  portfolioTrades: PortfolioTrade[];
  /** Bonos y ONs cargados sin fecha de compra (backups viejos no lo traen: ahí no se toca lo cargado). */
  portfolioPositions?: PortfolioPosition[];
  /** Acciones, CEDEARs, fondos y efectivo (igual que las tenencias: puede faltar en un backup viejo). */
  portfolioAssets?: PortfolioAssets;
  /** Benchmarks propios y seleccionado (respaldos v2 no lo traen). */
  portfolioBenchmarks?: SavedBenchmarks;
  /** Escenarios propios de estrés de cartera (respaldos v2 no lo traen). */
  portfolioScenarios?: CustomScenario[];
  /** Alias de instrumentos recordados de importaciones (respaldos v2 no lo traen). */
  portfolioAliases?: InstrumentAliases;
  /** Splits recordados de acciones y CEDEARs (respaldos v2 no lo traen). */
  portfolioSplits?: KnownSplits;
  /** Objetivos de composición de cada cartera (backups viejos no lo traen). */
  portfolioTargets?: PortfolioTargets;
  /** Todas las carteras, cuentas y eventos. Si viene, manda sobre las listas de arriba, que son solo la cartera que se veía. */
  portfolioV2?: PortfolioRepositorySnapshot;
  globalScenario?: GlobalScenarioOverrides;
  tickerOverrides?: OverridesByTicker;
  costProfile?: ExecutionCostConfig;
  /** Umbrales del semáforo que difieren de los defaults (opcional; backups viejos no lo traen). */
  signalThresholds?: Partial<SignalThresholds>;
  /** Reglas de alertas operativas (opcional; backups viejos no lo traen). */
  alerts?: AlertRule[];
  /** Margen tomador de la caución en pp de TNA (opcional; backups viejos no lo traen). */
  caucionTakerMarginPct?: number;
}

export type TurbonosBackup = TurbonosBackupV3;
export type TurbonosBackupV2 = TurbonosBackupV3;

export type BackupParseResult =
  | { ok: true; data: TurbonosBackupV3; warnings: string[] }
  | { ok: false; errors: string[] };

export interface CreateBackupParams {
  portfolioTrades: PortfolioTrade[];
  portfolioPositions?: PortfolioPosition[] | null;
  portfolioAssets?: PortfolioAssets | null;
  portfolioBenchmarks?: SavedBenchmarks | null;
  portfolioScenarios?: readonly CustomScenario[] | null;
  portfolioAliases?: InstrumentAliases | null;
  portfolioSplits?: KnownSplits | null;
  portfolioTargets?: PortfolioTargets | null;
  portfolioV2?: PortfolioRepositorySnapshot | null;
  globalScenario?: GlobalScenarioOverrides | null;
  tickerOverrides?: OverridesByTicker | null;
  costProfile?: ExecutionCostConfig | null;
  signalThresholds?: Partial<SignalThresholds> | null;
  alerts?: AlertRule[] | null;
  caucionTakerMarginPct?: number | null;
  now?: Date;
}

export function createBackupPayload(params: CreateBackupParams): TurbonosBackupV3 {
  const payload: TurbonosBackupV3 = {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: (params.now ?? new Date()).toISOString(),
    app: "TURBONOS",
    portfolioTrades: params.portfolioTrades.map((t) => ({ ...t })),
  };
  // Van aunque estén vacíos: si faltan, es un respaldo de antes, que no los guardaba.
  if (params.portfolioPositions) payload.portfolioPositions = params.portfolioPositions.map((p) => ({ ...p }));
  if (params.portfolioAssets) payload.portfolioAssets = params.portfolioAssets;
  if (params.portfolioBenchmarks) {
    const clean = sanitizeSavedBenchmarks(params.portfolioBenchmarks);
    if (clean.custom.length > 0 || clean.selectedId !== DEFAULT_BENCHMARK_ID) {
      payload.portfolioBenchmarks = clean;
    }
  }
  if (params.portfolioScenarios) {
    const clean = sanitizeScenarios(params.portfolioScenarios);
    if (clean.length > 0) payload.portfolioScenarios = clean;
  }
  if (params.portfolioAliases) {
    const clean = sanitizeInstrumentAliases(params.portfolioAliases);
    if (Object.keys(clean).length > 0) payload.portfolioAliases = clean;
  }
  if (params.portfolioSplits) {
    const clean = sanitizeKnownSplits(params.portfolioSplits);
    if (clean.keys.length > 0 || clean.adjustments.length > 0) payload.portfolioSplits = clean;
  }
  if (params.portfolioTargets) {
    const clean = sanitizeTargets(params.portfolioTargets);
    if (Object.keys(clean).length > 0) payload.portfolioTargets = clean;
  }
  // Ni la caché de precios ni la copia de la migración: el respaldo es el libro y cómo se mide su caja.
  if (params.portfolioV2) {
    payload.portfolioV2 = { ...params.portfolioV2, config: backupConfig(params.portfolioV2.config, params.portfolioV2.portfolios) };
  }
  if (params.globalScenario && Object.keys(params.globalScenario).length > 0) {
    payload.globalScenario = params.globalScenario;
  }
  if (params.tickerOverrides && Object.keys(params.tickerOverrides).length > 0) {
    payload.tickerOverrides = params.tickerOverrides;
  }
  if (params.costProfile) payload.costProfile = params.costProfile;
  if (params.signalThresholds) {
    const clean = sanitizeSignalThresholds(params.signalThresholds).overrides;
    if (Object.keys(clean).length > 0) payload.signalThresholds = clean;
  }
  if (params.alerts && params.alerts.length > 0) {
    const clean = sanitizeAlertRules(params.alerts).rules;
    if (clean.length > 0) payload.alerts = clean;
  }
  const takerMargin = sanitizeCaucionTakerMargin(params.caucionTakerMarginPct);
  if (takerMargin !== null) payload.caucionTakerMarginPct = takerMargin;
  return payload;
}

export function serializeBackup(payload: TurbonosBackupV3): string {
  const readable = `${JSON.stringify(payload, null, 2)}\n`;
  // Un libro muy grande va sin sangría: mejor difícil de leer a ojo que imposible de restaurar.
  return isBackupTooBig(readable) ? `${JSON.stringify(payload)}\n` : readable;
}

export function backupFileName(payload: TurbonosBackupV3): string {
  return `turbonos-respaldo-${payload.exportedAt.slice(0, 10)}.json`;
}

// ---------------------------------------------------------------------------
// Type guards
// ---------------------------------------------------------------------------

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function isSpecies(v: unknown): v is CalculatorSpecies {
  return v === "ars" || v === "mep" || v === "ccl";
}

/** Un archivo así no se puede restaurar. */
export const isBackupTooBig = (text: string): boolean => new TextEncoder().encode(text).length > BACKUP_MAX_BYTES;

// ---------------------------------------------------------------------------
// Operaciones
// ---------------------------------------------------------------------------

export function tradeNaturalKey(
  t: Pick<PortfolioTrade, "ticker" | "date" | "side" | "nominalVN" | "pricePer100">
): string {
  return [t.ticker.trim().toUpperCase(), t.date, t.side, t.nominalVN, t.pricePer100].join("|");
}

function validateTrade(
  raw: unknown,
  index: number,
  errors: string[],
  warnings: string[]
): PortfolioTrade | null {
  const label = `Operación #${index + 1}`;
  if (!isRecord(raw)) {
    errors.push(`${label}: no es un objeto válido.`);
    return null;
  }
  const ticker = typeof raw.ticker === "string" ? raw.ticker.trim().toUpperCase() : "";
  const where = ticker ? `${label} (${ticker})` : label;
  const before = errors.length;

  if (!ticker) errors.push(`${label}: falta el ticker.`);
  else if (!isValidTickerKey(ticker)) errors.push(`${where}: ticker con formato inválido.`);
  if (!isValidIsoDate(raw.date)) {
    errors.push(`${where}: fecha inválida (se espera AAAA-MM-DD).`);
  }
  if (raw.side !== "BUY" && raw.side !== "SELL") {
    errors.push(`${where}: tipo de operación inválido (BUY o SELL).`);
  }
  if (!isSpecies(raw.species)) {
    errors.push(`${where}: especie/moneda inválida (ars, mep o ccl).`);
  }
  if (!isFiniteNumber(raw.nominalVN) || raw.nominalVN <= 0) {
    errors.push(`${where}: los nominales tienen que ser mayores a 0.`);
  }
  if (!isFiniteNumber(raw.pricePer100) || raw.pricePer100 <= 0) {
    errors.push(`${where}: el precio tiene que ser mayor a 0.`);
  }
  if (raw.feePct !== undefined && (!isFiniteNumber(raw.feePct) || raw.feePct < 0)) {
    errors.push(`${where}: la comisión no puede ser negativa.`);
  }
  if (
    raw.fxMepAtTrade !== undefined &&
    raw.fxMepAtTrade !== null &&
    (!isFiniteNumber(raw.fxMepAtTrade) || raw.fxMepAtTrade <= 0)
  ) {
    errors.push(`${where}: el MEP de la operación tiene que ser mayor a 0.`);
  }
  if (
    raw.fxCclAtTrade !== undefined &&
    raw.fxCclAtTrade !== null &&
    (!isFiniteNumber(raw.fxCclAtTrade) || raw.fxCclAtTrade <= 0)
  ) {
    errors.push(`${where}: el CCL de la operación tiene que ser mayor a 0.`);
  }
  if (errors.length > before) return null;

  const date = raw.date as string;
  const side = raw.side as PortfolioTrade["side"];
  const species = raw.species as CalculatorSpecies;
  const nominalVN = raw.nominalVN as number;
  const pricePer100 = raw.pricePer100 as number;
  const fxMepAtTrade = isFiniteNumber(raw.fxMepAtTrade) ? raw.fxMepAtTrade : null;
  if (fxMepAtTrade === null) {
    warnings.push(`${where}: sin MEP histórico; el resultado en la otra moneda queda sin dato hasta cargarlo.`);
  }
  const fxCclAtTrade = isFiniteNumber(raw.fxCclAtTrade) ? raw.fxCclAtTrade : null;
  if (species === "ccl" && fxCclAtTrade === null) {
    warnings.push(`${where}: operación en cable sin CCL histórico; el costo en pesos y en dólares MEP queda sin dato.`);
  }

  const id =
    typeof raw.id === "string" && raw.id.trim()
      ? raw.id.trim()
      : `imp-${tradeNaturalKey({ ticker, date, side, nominalVN, pricePer100 })}`;

  const trade: PortfolioTrade = {
    id,
    date,
    side,
    ticker,
    species,
    nominalVN,
    pricePer100,
    feePct: isFiniteNumber(raw.feePct) ? raw.feePct : 0,
    fxMepAtTrade,
  };
  if (fxCclAtTrade !== null) trade.fxCclAtTrade = fxCclAtTrade;
  if (typeof raw.notes === "string" && raw.notes) trade.notes = raw.notes;
  if (raw.settlementTerm === "CI" || raw.settlementTerm === "24H") {
    trade.settlementTerm = raw.settlementTerm;
  } else if (raw.settlementTerm !== undefined) {
    warnings.push(`${where}: plazo de liquidación inválido, se toma CI.`);
  }
  if (raw.settlementDate !== undefined) {
    if (isValidIsoDate(raw.settlementDate) && raw.settlementDate >= date) {
      trade.settlementDate = raw.settlementDate;
    } else {
      warnings.push(`${where}: fecha de liquidación inválida, se descarta.`);
    }
  }
  return trade;
}

// ---------------------------------------------------------------------------
// Tenencias sin fecha de compra y activos que no son bonos
// ---------------------------------------------------------------------------

const isPositiveNumber = (v: unknown): v is number => isFiniteNumber(v) && v > 0;

function readPositions(raw: unknown, warnings: string[]): PortfolioPosition[] | null {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) {
    warnings.push("Tenencias sin fecha con formato inválido: se ignoran.");
    return null;
  }
  const out: PortfolioPosition[] = [];
  raw.forEach((item: unknown, i) => {
    const ticker = isRecord(item) && typeof item.ticker === "string" ? item.ticker.trim().toUpperCase() : "";
    if (!isRecord(item) || !isValidTickerKey(ticker) || !isSpecies(item.species) || !isPositiveNumber(item.nominalVN)) {
      warnings.push(`Tenencia #${i + 1}: no se puede leer, se descarta.`);
      return;
    }
    out.push({
      id: typeof item.id === "string" && item.id.trim() ? item.id.trim() : `imp-${ticker}-${item.species}`,
      ticker,
      species: item.species,
      nominalVN: item.nominalVN,
      ...(isValidIsoDate(item.asOfISO) ? { asOfISO: item.asOfISO } : {}),
      ...(isPositiveNumber(item.avgCostPrice) ? { avgCostPrice: item.avgCostPrice } : {}),
      ...(typeof item.notes === "string" && item.notes.trim() ? { notes: item.notes.trim() } : {}),
    });
  });
  return out;
}

export const countAssets = (a: PortfolioAssets): number => a.positions.length + a.trades.length + a.incomes.length;

const rawAssetsCount = (raw: Record<string, unknown>): number =>
  [raw.positions, raw.trades, raw.incomes].reduce<number>((n, list) => n + (Array.isArray(list) ? list.length : 0), 0);

// ---------------------------------------------------------------------------
// Escenarios (acotados por lib/scenarioLimits)
// ---------------------------------------------------------------------------

const GLOBAL_NUMERIC_FIELDS = [
  "discountRateTNA",
  "discountRateUSD",
  "cerCurrent",
  "fxA3500Current",
  "targetRealRatePct",
  "mepBrechaTarget12mPct",
] as const satisfies readonly ScenarioLimitField[];

const MACRO_FIELDS = [
  "inflationMonthlyPct",
  "tamarTNA",
  "devalMonthlyPct",
] as const satisfies readonly ScenarioLimitField[];

function sanitizeMacro(
  raw: unknown,
  label: string,
  warnings: string[]
): MonthlyMacroOverride | undefined {
  if (!isRecord(raw)) return undefined;
  const out: MonthlyMacroOverride = {};
  for (const f of MACRO_FIELDS) {
    const v = raw[f];
    if (v === undefined) continue;
    if (inScenarioRange(f, v)) out[f] = v;
    else warnings.push(`Escenario: ${label}.${f} fuera de rango, se descarta.`);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function sanitizeGlobalScenario(
  raw: unknown,
  warnings: string[]
): GlobalScenarioOverrides | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isRecord(raw)) {
    warnings.push("Escenario global con formato inválido: se ignora.");
    return undefined;
  }
  const out: GlobalScenarioOverrides = {};
  for (const f of GLOBAL_NUMERIC_FIELDS) {
    const v = raw[f];
    if (v === undefined) continue;
    if (inScenarioRange(f, v)) out[f] = v;
    else warnings.push(`Escenario: ${f} fuera de rango, se descarta.`);
  }
  // Prima del empalme largo: se acota (no se descarta) y acepta el nombre anterior.
  const rawSpread = raw.longEndSpreadBps ?? raw.longTermTamarSpreadBps;
  if (rawSpread !== undefined) {
    const spread = sanitizeLongEndSpreadBps(rawSpread);
    if (spread === null) {
      warnings.push("Escenario: longEndSpreadBps inválido, se usa el default de 200 pb.");
    } else {
      if (spread !== rawSpread) {
        warnings.push(`Escenario: longEndSpreadBps acotado a ${spread} pb.`);
      }
      out.longEndSpreadBps = spread;
    }
  }
  if (
    raw.discountCurveMode === "market_curve" ||
    raw.discountCurveMode === "fisher_real" ||
    raw.discountCurveMode === "flat"
  ) {
    out.discountCurveMode = raw.discountCurveMode;
  }
  if (raw.marketDevalSource === "rofex" || raw.marketDevalSource === "dl") {
    out.marketDevalSource = raw.marketDevalSource;
  }
  const lt = sanitizeMacro(raw.longTerm, "largo plazo", warnings);
  if (lt) out.longTerm = lt;
  if (isRecord(raw.monthly)) {
    const monthly: Record<string, MonthlyMacroOverride> = {};
    for (const [month, vals] of Object.entries(raw.monthly)) {
      if (!isValidMonthKey(month)) {
        warnings.push(`Escenario: mes "${month}" inválido, se descarta.`);
        continue;
      }
      const m = sanitizeMacro(vals, month, warnings);
      if (m) monthly[month] = m;
    }
    if (Object.keys(monthly).length > 0) out.monthly = monthly;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function countNumericLeaves(v: unknown): number {
  if (isFiniteNumber(v)) return 1;
  if (!isRecord(v)) return 0;
  return Object.values(v).reduce<number>((acc, x) => acc + countNumericLeaves(x), 0);
}

export function sanitizeTickerOverrides(
  raw: unknown,
  warnings: string[]
): OverridesByTicker | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isRecord(raw)) {
    warnings.push("Overrides por ticker con formato inválido: se ignoran.");
    return undefined;
  }
  const out: OverridesByTicker = {};
  for (const [ticker, ov] of Object.entries(raw)) {
    if (!isValidTickerKey(ticker)) {
      warnings.push(`Override con ticker inválido "${ticker}": se descarta.`);
      continue;
    }
    if (!isRecord(ov)) continue;
    const pruned = pruneTickerOverride(ov as TickerOverride);
    const dropped = countNumericLeaves(ov) - countNumericLeaves(pruned);
    if (dropped > 0) {
      warnings.push(`Override de ${ticker}: ${dropped} valor(es) fuera de rango descartado(s).`);
    }
    if (pruned) out[ticker] = pruned;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeCostProfile(
  raw: unknown,
  warnings: string[]
): ExecutionCostConfig | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isRecord(raw)) {
    warnings.push("Perfil de costos con formato inválido: se ignora.");
    return undefined;
  }
  const clean = parseExecutionCosts(JSON.stringify(raw));
  const keys = Object.keys(DEFAULT_EXECUTION_COSTS) as Array<keyof ExecutionCostConfig>;
  for (const k of keys) {
    if (raw[k] !== undefined && raw[k] !== clean[k]) {
      warnings.push(`Perfil de costos: ${k} fuera de rango, se ajusta.`);
    }
  }
  return clean;
}

// ---------------------------------------------------------------------------
// Parseo y validación
// ---------------------------------------------------------------------------

export function parseAndValidateBackup(rawText: string): BackupParseResult {
  if (isBackupTooBig(rawText)) {
    return {
      ok: false,
      errors: [`El archivo supera los ${BACKUP_MAX_BYTES / 1024 / 1024} MB: no parece un respaldo de TURBONOS.`],
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, errors: ["El archivo no es un JSON válido."] };
  }
  if (!isRecord(parsed)) {
    return { ok: false, errors: ["El respaldo tiene que ser un objeto JSON."] };
  }
  if (parsed.schemaVersion !== 2 && parsed.schemaVersion !== BACKUP_SCHEMA_VERSION) {
    return {
      ok: false,
      errors: [
        `Versión de respaldo no soportada (${String(parsed.schemaVersion ?? "sin versión")}): se espera la 2 o ${BACKUP_SCHEMA_VERSION}.`,
      ],
    };
  }
  const errors: string[] = [];
  const warnings: string[] = [];
  if (parsed.app !== "TURBONOS") {
    errors.push("El archivo no fue generado por TURBONOS.");
  }
  const exportedAt =
    typeof parsed.exportedAt === "string" && !Number.isNaN(Date.parse(parsed.exportedAt))
      ? parsed.exportedAt
      : null;
  if (!exportedAt) errors.push("Falta la fecha de exportación (exportedAt) o es inválida.");
  // Con el libro entero, las listas de operaciones y tenencias son un resumen que no se restaura: un ajuste o una
  // transferencia va ahí con precio 0, y rechazar el archivo por eso dejaría sin recuperar todo lo demás.
  const bookWarnings: string[] = [];
  const book = readSnapshot(parsed.portfolioV2, bookWarnings);
  const listErrors = book ? [] : errors;
  const listWarnings = book ? [] : warnings;
  if (!book && !Array.isArray(parsed.portfolioTrades)) {
    errors.push("Falta la lista de operaciones (portfolioTrades).");
  }

  const trades: PortfolioTrade[] = [];
  if (Array.isArray(parsed.portfolioTrades)) {
    parsed.portfolioTrades.forEach((raw, i) => {
      const t = validateTrade(raw, i, listErrors, listWarnings);
      if (t) trades.push(t);
    });
  }
  if (errors.length > 0) {
    const extra = errors.length - MAX_REPORTED_ERRORS;
    return {
      ok: false,
      errors:
        extra > 0
          ? [...errors.slice(0, MAX_REPORTED_ERRORS), `…y ${extra} error(es) más.`]
          : errors,
    };
  }

  const data: TurbonosBackupV3 = {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: exportedAt as string,
    app: "TURBONOS",
    portfolioTrades: trades,
  };
  const positions = readPositions(parsed.portfolioPositions, listWarnings);
  if (positions) data.portfolioPositions = positions;
  if (isRecord(parsed.portfolioAssets)) {
    const assets = sanitizePortfolioAssets(parsed.portfolioAssets);
    const dropped = rawAssetsCount(parsed.portfolioAssets) - countAssets(assets);
    if (dropped > 0) listWarnings.push(`Acciones, CEDEARs y fondos: ${dropped} registro(s) ilegible(s) descartado(s).`);
    data.portfolioAssets = assets;
  }
  if (parsed.portfolioBenchmarks !== undefined && parsed.portfolioBenchmarks !== null) {
    if (!isRecord(parsed.portfolioBenchmarks)) {
      warnings.push("Benchmarks propios con formato inválido: se ignoran.");
    } else {
      const clean = sanitizeSavedBenchmarks(parsed.portfolioBenchmarks);
      const rawCount = Array.isArray(parsed.portfolioBenchmarks.custom)
        ? parsed.portfolioBenchmarks.custom.length
        : 0;
      if (rawCount > clean.custom.length) {
        warnings.push(`Benchmarks: ${rawCount - clean.custom.length} elemento(s) inválido(s) o excedente(s) descartado(s).`);
      }
      data.portfolioBenchmarks = clean;
    }
  }
  if (parsed.portfolioScenarios !== undefined && parsed.portfolioScenarios !== null) {
    if (!Array.isArray(parsed.portfolioScenarios)) {
      warnings.push("Escenarios propios con formato inválido: se ignoran.");
    } else {
      const clean = sanitizeScenarios(parsed.portfolioScenarios);
      if (parsed.portfolioScenarios.length > clean.length) {
        warnings.push(
          `Escenarios propios: ${parsed.portfolioScenarios.length - clean.length} elemento(s) inválido(s) o duplicado(s) descartado(s).`
        );
      }
      data.portfolioScenarios = clean;
    }
  }
  if (parsed.portfolioAliases !== undefined && parsed.portfolioAliases !== null) {
    if (!isRecord(parsed.portfolioAliases)) {
      warnings.push("Alias de instrumentos con formato inválido: se ignoran.");
    } else {
      const clean = sanitizeInstrumentAliases(parsed.portfolioAliases);
      const rawCount = Object.keys(parsed.portfolioAliases).length;
      const cleanCount = Object.keys(clean).length;
      if (rawCount > cleanCount) {
        warnings.push(`Alias de instrumentos: ${rawCount - cleanCount} entrada(s) inválida(s) descartada(s).`);
      }
      data.portfolioAliases = clean;
    }
  }
  if (parsed.portfolioSplits !== undefined && parsed.portfolioSplits !== null) {
    if (!isRecord(parsed.portfolioSplits)) {
      warnings.push("Splits recordados con formato inválido: se ignoran.");
    } else {
      const clean = sanitizeKnownSplits(parsed.portfolioSplits);
      const rawAdj = Array.isArray(parsed.portfolioSplits.adjustments)
        ? parsed.portfolioSplits.adjustments.length
        : 0;
      if (rawAdj > clean.adjustments.length) {
        warnings.push(`Splits: ${rawAdj - clean.adjustments.length} ajuste(s) inválido(s) descartado(s).`);
      }
      data.portfolioSplits = clean;
    }
  }
  if (parsed.portfolioTargets !== undefined && parsed.portfolioTargets !== null) {
    if (!isRecord(parsed.portfolioTargets)) warnings.push("Objetivos de composición con formato inválido: se ignoran.");
    else data.portfolioTargets = sanitizeTargets(parsed.portfolioTargets);
  }
  warnings.push(...bookWarnings);
  if (book) data.portfolioV2 = book;
  const globalScenario = sanitizeGlobalScenario(parsed.globalScenario, warnings);
  if (globalScenario) data.globalScenario = globalScenario;
  const tickerOverrides = sanitizeTickerOverrides(parsed.tickerOverrides, warnings);
  if (tickerOverrides) data.tickerOverrides = tickerOverrides;
  const costProfile = sanitizeCostProfile(parsed.costProfile, warnings);
  if (costProfile) data.costProfile = costProfile;
  if (parsed.signalThresholds !== undefined && parsed.signalThresholds !== null) {
    if (typeof parsed.signalThresholds !== "object" || Array.isArray(parsed.signalThresholds)) {
      warnings.push("Umbrales del semáforo con formato inválido: se ignoran.");
    } else {
      const st = sanitizeSignalThresholds(parsed.signalThresholds);
      for (const w of st.warnings) warnings.push(`Semáforo: ${w}`);
      data.signalThresholds = st.overrides;
    }
  }
  if (parsed.alerts !== undefined && parsed.alerts !== null) {
    const al = sanitizeAlertRules(parsed.alerts);
    for (const w of al.warnings) warnings.push(`Alertas: ${w}`);
    if (Array.isArray(parsed.alerts)) data.alerts = al.rules;
  }
  if (parsed.caucionTakerMarginPct !== undefined && parsed.caucionTakerMarginPct !== null) {
    const margin = sanitizeCaucionTakerMargin(parsed.caucionTakerMarginPct);
    if (margin === null) {
      warnings.push("Margen tomador de la caución inválido: se ignora.");
    } else {
      if (margin !== parsed.caucionTakerMarginPct) {
        warnings.push(`Margen tomador de la caución acotado a ${margin} pp.`);
      }
      data.caucionTakerMarginPct = margin;
    }
  }
  return { ok: true, data, warnings };
}

// ---------------------------------------------------------------------------
// Fusión
// ---------------------------------------------------------------------------

export interface MergeTradesResult {
  merged: PortfolioTrade[];
  addedCount: number;
  skippedDuplicates: number;
}

/**
 * Fusiona operaciones importadas sin duplicar: una operación se saltea si ya
 * existe una con el mismo id o con la misma clave natural
 * (ticker + fecha + lado + nominales + precio).
 */
export function mergePortfolioTrades(
  existing: PortfolioTrade[],
  incoming: PortfolioTrade[]
): MergeTradesResult {
  const ids = new Set(existing.map((t) => t.id));
  const keys = new Set(existing.map(tradeNaturalKey));
  const merged = [...existing];
  let addedCount = 0;
  let skippedDuplicates = 0;
  for (const t of incoming) {
    const key = tradeNaturalKey(t);
    if (ids.has(t.id) || keys.has(key)) {
      skippedDuplicates += 1;
      continue;
    }
    ids.add(t.id);
    keys.add(key);
    merged.push(t);
    addedCount += 1;
  }
  merged.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  return { merged, addedCount, skippedDuplicates };
}

/**
 * Suma las tenencias sin fecha que falten. Una del mismo papel y especie no se pisa: es la misma
 * tenencia, y la que vale es la que está cargada hoy.
 */
export function mergePortfolioPositions(
  existing: PortfolioPosition[],
  incoming: PortfolioPosition[]
): PortfolioPosition[] {
  const seen = new Set(existing.flatMap((p) => [p.id, `${p.ticker}|${p.species}`]));
  return [...existing, ...incoming.filter((p) => !seen.has(p.id) && !seen.has(`${p.ticker}|${p.species}`))];
}

/** Lo mismo para acciones, CEDEARs, fondos y efectivo: operaciones y cobros por id, tenencias por papel. */
export function mergePortfolioAssets(existing: PortfolioAssets, incoming: PortfolioAssets): PortfolioAssets {
  const missing = <T extends { id: string }>(have: T[], add: T[]): T[] => {
    const ids = new Set(have.map((x) => x.id));
    return [...have, ...add.filter((x) => !ids.has(x.id))];
  };
  const keyOf = (p: PortfolioAssets["positions"][number]) => `${p.assetClass}|${p.symbol}|${p.currency}`;
  const held = new Set(existing.positions.map(keyOf));
  return {
    positions: [...existing.positions, ...incoming.positions.filter((p) => !held.has(keyOf(p)))],
    trades: missing(existing.trades, incoming.trades),
    incomes: missing(existing.incomes, incoming.incomes),
  };
}

/** Fusiona benchmarks propios conservando los locales ante id repetido y respetando el tope. */
export function mergeBenchmarks(existing: SavedBenchmarks, incoming: SavedBenchmarks): SavedBenchmarks {
  const cleanExisting = sanitizeSavedBenchmarks(existing);
  const cleanIncoming = sanitizeSavedBenchmarks(incoming);
  const ids = new Set(cleanExisting.custom.map((b) => b.id));
  const merged = [
    ...cleanExisting.custom,
    ...cleanIncoming.custom.filter((b) => !ids.has(b.id)),
  ].slice(0, MAX_BENCHMARKS);
  const selectedId =
    cleanExisting.selectedId !== DEFAULT_BENCHMARK_ID
      ? cleanExisting.selectedId
      : cleanIncoming.selectedId;
  return sanitizeSavedBenchmarks({ custom: merged, selectedId });
}

/** Fusiona escenarios propios conservando los locales ante id repetido y respetando el tope. */
export function mergeScenarios(
  existing: readonly CustomScenario[],
  incoming: readonly CustomScenario[]
): CustomScenario[] {
  const cleanExisting = sanitizeScenarios(existing);
  const cleanIncoming = sanitizeScenarios(incoming);
  const ids = new Set(cleanExisting.map((s) => s.id));
  return [...cleanExisting, ...cleanIncoming.filter((s) => !ids.has(s.id))].slice(0, MAX_SCENARIOS);
}

/** Fusiona objetivos: los de una cartera que ya tiene los suyos no se tocan. */
export const mergeTargets = (existing: PortfolioTargets, incoming: PortfolioTargets): PortfolioTargets => ({
  ...sanitizeTargets(incoming),
  ...sanitizeTargets(existing),
});

/** Fusiona alias de instrumentos: si una clave ya existe localmente, prevalece la local. */
export function mergeInstrumentAliases(
  existing: InstrumentAliases,
  incoming: InstrumentAliases
): InstrumentAliases {
  return { ...sanitizeInstrumentAliases(incoming), ...sanitizeInstrumentAliases(existing) };
}

/** Fusiona splits recordados: unión de claves y ajustes deduplicados por clave y fecha (gana el local). */
export function mergeKnownSplits(existing: KnownSplits, incoming: KnownSplits): KnownSplits {
  const cleanExisting = sanitizeKnownSplits(existing);
  const cleanIncoming = sanitizeKnownSplits(incoming);
  const keys = [...new Set([...cleanExisting.keys, ...cleanIncoming.keys])].sort();
  const seen = new Set(cleanExisting.adjustments.map((a) => `${a.key}|${a.date}`));
  const adjustments = [
    ...cleanExisting.adjustments,
    ...cleanIncoming.adjustments.filter((a) => !seen.has(`${a.key}|${a.date}`)),
  ].sort((a, b) => a.key.localeCompare(b.key) || a.date.localeCompare(b.date));
  return { keys, adjustments };
}

/** Ajustes del respaldo que se van a escribir al importar (sin operaciones). */
export type BackupSettingsToRestore = Pick<
  TurbonosBackupV3,
  "globalScenario" | "tickerOverrides" | "costProfile" | "signalThresholds" | "alerts" | "caucionTakerMarginPct"
>;

/**
 * Qué ajustes escribe una importación. Con la casilla "Restaurar también…" destildada no
 * se toca ningún ajuste (tampoco los umbrales del semáforo ni las alertas), sea Fusionar o Reemplazar:
 * el modo solo decide qué pasa con las operaciones.
 */
export function selectSettingsToRestore(
  data: TurbonosBackupV3,
  restoreSettings: boolean
): BackupSettingsToRestore {
  if (!restoreSettings) return {};
  const out: BackupSettingsToRestore = {};
  if (data.globalScenario !== undefined) out.globalScenario = data.globalScenario;
  if (data.tickerOverrides !== undefined) out.tickerOverrides = data.tickerOverrides;
  if (data.costProfile !== undefined) out.costProfile = data.costProfile;
  if (data.signalThresholds !== undefined) out.signalThresholds = data.signalThresholds;
  if (data.alerts !== undefined) out.alerts = data.alerts;
  if (data.caucionTakerMarginPct !== undefined) out.caucionTakerMarginPct = data.caucionTakerMarginPct;
  return out;
}
