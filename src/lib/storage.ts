import {
  DEFAULT_CAUCION_TAKER_MARGIN_PCT,
  inScenarioRange,
  isValidTickerKey,
  sanitizeLongEndSpreadBps,
  sanitizeAlertHistory,
  sanitizeAlertRules,
  sanitizeCaucionTakerMargin,
  sanitizeSignalThresholds,
} from "@/lib/scenarioLimits";
import type {
  AlertRule,
  AlertTriggerEvent,
  DiscountCurveMode,
  ExecutionCostConfig,
  GlobalScenarioOverrides,
  MarketDevalSource,
  MonthlyMacroOverride,
  OverridesByTicker,
  PortfolioPosition,
  PortfolioTrade,
  PriceMode,
  PrimaryAuctionCall,
  PrimaryConnectorConfig,
  RemDefaults,
  RofexFutureQuote,
  ScenarioAssumptions,
  SignalThresholds,
  SyntheticsRofexOverrides,
} from "@/types/turbonos";
import {
  DEFAULT_LONG_END_SPREAD_BPS,
  DEFAULT_TARGET_REAL_RATE_PCT,
  createGlobalFromRem,
  pruneTickerOverride,
} from "@/engine/dcfEngine";
import {
  UPCOMING_AUCTION_STORAGE_KEY,
  serializePrimaryAuctionCall,
} from "@/engine/primaryAuctionEngine";

export const DEFAULT_APP_DISCOUNT_MODE: DiscountCurveMode = "market_curve";
export const DEFAULT_MARKET_DEVAL_SOURCE: MarketDevalSource = "dl";

export type UiLayout = "rail" | "topbar";
export type ScreenerSide = "buy" | "mid" | "sell";
export type ExecutionPricingMode = "executable" | "mid";

export interface UiPrefs {
  layout: UiLayout;
}

export const DEFAULT_UI_PREFS: UiPrefs = {
  layout: "rail",
};

const GLOBAL_OVERRIDES_KEY = "turbonos:v2:global_overrides";
const OVERRIDES_BY_TICKER_KEY = "turbonos:v1:overrides_by_ticker";
const PRICE_MODE_KEY = "turbonos:v1:price_mode";
const SCREENER_SIDE_KEY = "turbonos:v1:screener_side";
const EXECUTION_PRICING_MODE_KEY = "turbonos:v1:execution_pricing_mode";
const FAVORITES_KEY = "turbonos:v1:favorites";
const EXECUTION_COSTS_KEY = "turbonos:v1:execution_costs";
const PORTFOLIO_KEY = "turbonos:v1:portfolio";
const PORTFOLIO_TRADES_KEY = "turbonos:v2:portfolio_trades";
/** Lo que suma la Cartera completa (activos, benchmarks, escenarios): ver `src/lib/portfolio/`. */
export const PORTFOLIO_EXTRA_PREFIX = "turbonos:v1:portfolio_";
/** Preferencias de Cartera (benchmarks, escenarios, alias, splits y objetivos). No llevan tenencias: esas van en IndexedDB. */
export const PORTFOLIO_PREF_PREFIX = "turbonos:v2:portfolio_pref_";
export const PORTFOLIO_PREFS = ["benchmarks", "scenarios", "aliases", "splits", "targets"] as const;
export type PortfolioPref = (typeof PORTFOLIO_PREFS)[number];
const PRIMARY_CONFIG_KEY = "turbonos:v1:primary_config";
const SYNTHETICS_OVERRIDES_KEY = "turbonos:v1:synthetics_rofex_overrides";
const UI_PREFS_KEY = "turbonos:v1:ui_prefs";
const UPCOMING_AUCTION_KEY = UPCOMING_AUCTION_STORAGE_KEY;
const SIGNAL_THRESHOLDS_KEY = "turbonos:v2:signal_thresholds";
const CAUCION_TAKER_MARGIN_KEY = "turbonos:v2:caucion_taker_margin";
export const ALERTS_KEY = "turbonos:v2:alerts";
export const ALERT_HISTORY_KEY = "turbonos:v2:alert_history";
const ALERT_DESKTOP_NOTIFY_KEY = "turbonos:v2:alert_desktop_notify";
const EPSILON = 1e-6;

export const DEFAULT_EXECUTION_COSTS: ExecutionCostConfig = {
  brokerFeeBps: 10,
  bymaFeeBps: 1,
  ivaOnBroker: true,
  shortBorrowTnaPct: 12,
  shortHorizonDays: 30,
};

export const DEFAULT_PRIMARY_CONFIG: PrimaryConnectorConfig = {
  enabled: false,
  environment: "remarkets",
  settlement: "24hs",
  wsBridgeUrl: "ws://localhost:8765",
};

export interface StorageWriteError {
  key: string;
  kind: "quota" | "unavailable";
  at: number;
}

type Listener = () => void;
const listeners = new Set<Listener>();
let lastStorageWriteError: StorageWriteError | null = null;

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function classifyWriteError(err: unknown): "quota" | "unavailable" {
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
  }
  return "unavailable";
}

export function getLastStorageWriteError(): StorageWriteError | null {
  return lastStorageWriteError;
}

export function clearStorageWriteError(): void {
  if (lastStorageWriteError === null) return;
  lastStorageWriteError = null;
  emitChange();
}

function writeLocalStorage(key: string, value: string | null): boolean {
  if (!isBrowser()) return false;
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
    lastStorageWriteError = null;
    emitChange();
    return true;
  } catch (err) {
    lastStorageWriteError = { key, kind: classifyWriteError(err), at: Date.now() };
    emitChange();
    return false;
  }
}

export function subscribeStorage(listener: Listener): () => void {
  listeners.add(listener);
  if (typeof window !== "undefined") {
    const onStorage = (e: StorageEvent) => {
      if (
        e.key === GLOBAL_OVERRIDES_KEY ||
        e.key === OVERRIDES_BY_TICKER_KEY ||
        e.key === PRICE_MODE_KEY ||
        e.key === SCREENER_SIDE_KEY ||
        e.key === EXECUTION_PRICING_MODE_KEY ||
        e.key === FAVORITES_KEY ||
        e.key === EXECUTION_COSTS_KEY ||
        e.key === PORTFOLIO_KEY ||
        e.key === PORTFOLIO_TRADES_KEY ||
        e.key === PRIMARY_CONFIG_KEY ||
        e.key === SYNTHETICS_OVERRIDES_KEY ||
        e.key === UI_PREFS_KEY ||
        e.key === UPCOMING_AUCTION_KEY ||
        e.key === SIGNAL_THRESHOLDS_KEY ||
        e.key === ALERTS_KEY ||
        e.key === ALERT_HISTORY_KEY ||
        e.key === ALERT_DESKTOP_NOTIFY_KEY ||
        e.key?.startsWith(PORTFOLIO_EXTRA_PREFIX) ||
        e.key?.startsWith(PORTFOLIO_PREF_PREFIX) ||
        e.key === null
      ) {
        listener();
      }
    };
    window.addEventListener("storage", onStorage);
    return () => {
      listeners.delete(listener);
      window.removeEventListener("storage", onStorage);
    };
  }
  return () => {
    listeners.delete(listener);
  };
}

function isBrowser(): boolean {
  return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/**
 * Calcula únicamente los campos que difieren entre el escenario editado y la referencia base.
 * Así nunca se congelan datos spot o cotizaciones de mercado de sesiones anteriores en localStorage.
 */
export function diffGlobalScenarioToOverrides(
  next: ScenarioAssumptions,
  rem: RemDefaults,
  defaultMode: DiscountCurveMode = "flat"
): GlobalScenarioOverrides | undefined {
  const overrides: GlobalScenarioOverrides = {};

  if (Math.abs(next.discountRateTNA - rem.defaultDiscountRateTNA) > EPSILON) {
    overrides.discountRateTNA = next.discountRateTNA;
  }
  if (Math.abs(next.discountRateUSD - rem.defaultDiscountRateUSD) > EPSILON) {
    overrides.discountRateUSD = next.discountRateUSD;
  }
  if (Math.abs(next.cerCurrent - rem.cerCurrent) > EPSILON) {
    overrides.cerCurrent = next.cerCurrent;
  }
  if (Math.abs(next.fxA3500Current - rem.fxA3500Current) > EPSILON) {
    overrides.fxA3500Current = next.fxA3500Current;
  }
  const effectiveNextMode = next.discountCurveMode ?? defaultMode;
  if (effectiveNextMode !== defaultMode) {
    overrides.discountCurveMode = effectiveNextMode;
  }
  if (
    next.marketDevalSource &&
    next.marketDevalSource !== DEFAULT_MARKET_DEVAL_SOURCE
  ) {
    overrides.marketDevalSource = next.marketDevalSource;
  }
  if (
    isFiniteNum(next.targetRealRatePct) &&
    Math.abs(next.targetRealRatePct - DEFAULT_TARGET_REAL_RATE_PCT) > EPSILON
  ) {
    overrides.targetRealRatePct = next.targetRealRatePct;
  }
  if (
    isFiniteNum(next.longEndSpreadBps) &&
    Math.abs(next.longEndSpreadBps - DEFAULT_LONG_END_SPREAD_BPS) > EPSILON
  ) {
    overrides.longEndSpreadBps = next.longEndSpreadBps;
  }
  if (isFiniteNum(next.mepBrechaTarget12mPct)) {
    overrides.mepBrechaTarget12mPct = next.mepBrechaTarget12mPct;
  }

  const ltDiff: NonNullable<GlobalScenarioOverrides["longTerm"]> = {};
  if (
    Math.abs(next.longTerm.inflationMonthlyPct - rem.longTerm.inflationMonthlyPct) >
    EPSILON
  ) {
    ltDiff.inflationMonthlyPct = next.longTerm.inflationMonthlyPct;
  }
  if (Math.abs(next.longTerm.tamarTNA - rem.longTerm.tamarTNA) > EPSILON) {
    ltDiff.tamarTNA = next.longTerm.tamarTNA;
  }
  if (
    Math.abs(next.longTerm.devalMonthlyPct - rem.longTerm.devalMonthlyPct) > EPSILON
  ) {
    ltDiff.devalMonthlyPct = next.longTerm.devalMonthlyPct;
  }
  if (Object.keys(ltDiff).length > 0) {
    overrides.longTerm = ltDiff;
  }

  const remMap = new Map(rem.monthly.map((m) => [m.month, m]));
  const monthlyDiff: Record<string, MonthlyMacroOverride> = {};

  for (const pt of next.monthly) {
    const base = remMap.get(pt.month);
    if (!base) continue;
    const entry: MonthlyMacroOverride = {};
    if (Math.abs(pt.inflationMonthlyPct - base.inflationMonthlyPct) > EPSILON) {
      entry.inflationMonthlyPct = pt.inflationMonthlyPct;
    }
    if (Math.abs(pt.tamarTNA - base.tamarTNA) > EPSILON) {
      entry.tamarTNA = pt.tamarTNA;
    }
    if (Math.abs(pt.devalMonthlyPct - base.devalMonthlyPct) > EPSILON) {
      entry.devalMonthlyPct = pt.devalMonthlyPct;
    }
    if (Object.keys(entry).length > 0) {
      monthlyDiff[pt.month] = entry;
    }
  }

  if (Object.keys(monthlyDiff).length > 0) {
    overrides.monthly = monthlyDiff;
  }

  return Object.keys(overrides).length > 0 ? overrides : undefined;
}

export function readStoredScenarioPrefs(
  raw: string | null,
  defaultMode: DiscountCurveMode = DEFAULT_APP_DISCOUNT_MODE
): {
  discountCurveMode: DiscountCurveMode;
  marketDevalSource: MarketDevalSource;
} {
  if (!raw) {
    return {
      discountCurveMode: defaultMode,
      marketDevalSource: DEFAULT_MARKET_DEVAL_SOURCE,
    };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<GlobalScenarioOverrides>;
    const discountCurveMode: DiscountCurveMode =
      parsed?.discountCurveMode === "market_curve" ||
      parsed?.discountCurveMode === "fisher_real" ||
      parsed?.discountCurveMode === "flat"
        ? parsed.discountCurveMode
        : defaultMode;
    const marketDevalSource: MarketDevalSource =
      parsed?.marketDevalSource === "rofex" || parsed?.marketDevalSource === "dl"
        ? parsed.marketDevalSource
        : DEFAULT_MARKET_DEVAL_SOURCE;
    return { discountCurveMode, marketDevalSource };
  } catch {
    return {
      discountCurveMode: defaultMode,
      marketDevalSource: DEFAULT_MARKET_DEVAL_SOURCE,
    };
  }
}

export function readRawGlobalScenario(): string | null {
  if (!isBrowser()) return null;
  try {
    return window.localStorage.getItem(GLOBAL_OVERRIDES_KEY);
  } catch {
    return null;
  }
}

export function parseGlobalScenario(
  raw: string | null,
  rem: RemDefaults,
  defaultMode: DiscountCurveMode = "flat"
): ScenarioAssumptions {
  const base: ScenarioAssumptions = {
    ...createGlobalFromRem(rem),
    discountCurveMode: defaultMode,
    marketDevalSource: DEFAULT_MARKET_DEVAL_SOURCE,
  };
  if (!raw) return base;

  try {
    const parsed = JSON.parse(raw) as Partial<GlobalScenarioOverrides>;
    if (!parsed || typeof parsed !== "object") return base;

    const monthlyOverrides =
      parsed.monthly && typeof parsed.monthly === "object"
        ? parsed.monthly
        : undefined;

    const monthly = base.monthly.map((pt) => {
      const ov = Object.prototype.hasOwnProperty.call(monthlyOverrides ?? {}, pt.month)
        ? monthlyOverrides?.[pt.month]
        : undefined;
      if (!ov || typeof ov !== "object") return pt;
      return {
        month: pt.month,
        inflationMonthlyPct: inScenarioRange("inflationMonthlyPct", ov.inflationMonthlyPct)
          ? ov.inflationMonthlyPct
          : pt.inflationMonthlyPct,
        tamarTNA: inScenarioRange("tamarTNA", ov.tamarTNA) ? ov.tamarTNA : pt.tamarTNA,
        devalMonthlyPct: inScenarioRange("devalMonthlyPct", ov.devalMonthlyPct)
          ? ov.devalMonthlyPct
          : pt.devalMonthlyPct,
      };
    });

    const discountCurveMode: DiscountCurveMode =
      parsed.discountCurveMode === "market_curve" ||
      parsed.discountCurveMode === "fisher_real" ||
      parsed.discountCurveMode === "flat"
        ? parsed.discountCurveMode
        : defaultMode;

    const marketDevalSource: MarketDevalSource =
      parsed.marketDevalSource === "rofex" || parsed.marketDevalSource === "dl"
        ? parsed.marketDevalSource
        : DEFAULT_MARKET_DEVAL_SOURCE;

    return {
      cerCurrent: inScenarioRange("cerCurrent", parsed.cerCurrent) ? parsed.cerCurrent : base.cerCurrent,
      fxA3500Current: inScenarioRange("fxA3500Current", parsed.fxA3500Current)
        ? parsed.fxA3500Current
        : base.fxA3500Current,
      discountRateTNA: inScenarioRange("discountRateTNA", parsed.discountRateTNA)
        ? parsed.discountRateTNA
        : base.discountRateTNA,
      discountRateUSD: inScenarioRange("discountRateUSD", parsed.discountRateUSD)
        ? parsed.discountRateUSD
        : base.discountRateUSD,
      discountCurveMode,
      marketDevalSource,
      targetRealRatePct: inScenarioRange("targetRealRatePct", parsed.targetRealRatePct)
        ? parsed.targetRealRatePct
        : base.targetRealRatePct,
      longEndSpreadBps:
        sanitizeLongEndSpreadBps(parsed.longEndSpreadBps, parsed.longTermTamarSpreadBps) ??
        base.longEndSpreadBps,
      mepBrechaTarget12mPct: inScenarioRange("mepBrechaTarget12mPct", parsed.mepBrechaTarget12mPct)
        ? parsed.mepBrechaTarget12mPct
        : undefined,
      monthly,
      longTerm: {
        inflationMonthlyPct: inScenarioRange("inflationMonthlyPct", parsed.longTerm?.inflationMonthlyPct)
          ? parsed.longTerm.inflationMonthlyPct
          : base.longTerm.inflationMonthlyPct,
        tamarTNA: inScenarioRange("tamarTNA", parsed.longTerm?.tamarTNA)
          ? parsed.longTerm.tamarTNA
          : base.longTerm.tamarTNA,
        devalMonthlyPct: inScenarioRange("devalMonthlyPct", parsed.longTerm?.devalMonthlyPct)
          ? parsed.longTerm.devalMonthlyPct
          : base.longTerm.devalMonthlyPct,
      },
    };
  } catch {
    return base;
  }
}

export function saveGlobalScenario(
  scenario: ScenarioAssumptions,
  rem: RemDefaults,
  defaultMode: DiscountCurveMode = "flat"
): void {
  if (!isBrowser()) return;
  try {
    const delta = diffGlobalScenarioToOverrides(scenario, rem, defaultMode);
    if (!delta) {
      window.localStorage.removeItem(GLOBAL_OVERRIDES_KEY);
    } else {
      window.localStorage.setItem(GLOBAL_OVERRIDES_KEY, JSON.stringify(delta));
    }
    emitChange();
  } catch {
    // Ignorar errores de cuota o modo privado
  }
}

/** Escribe directamente los deltas del escenario global (restaurar un respaldo ya validado). */
export function saveGlobalOverridesDelta(delta: GlobalScenarioOverrides | undefined): void {
  if (!isBrowser()) return;
  try {
    if (!delta || Object.keys(delta).length === 0) {
      window.localStorage.removeItem(GLOBAL_OVERRIDES_KEY);
    } else {
      window.localStorage.setItem(GLOBAL_OVERRIDES_KEY, JSON.stringify(delta));
    }
    emitChange();
  } catch {
    // Ignorar errores de cuota o modo privado
  }
}

export function clearGlobalScenario(): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.removeItem(GLOBAL_OVERRIDES_KEY);
    emitChange();
  } catch {
    // Ignorar
  }
}

export function readRawOverridesByTicker(): string | null {
  if (!isBrowser()) return null;
  try {
    return window.localStorage.getItem(OVERRIDES_BY_TICKER_KEY);
  } catch {
    return null;
  }
}

export function parseOverridesByTicker(raw: string | null): OverridesByTicker {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as OverridesByTicker;
    if (!parsed || typeof parsed !== "object") return {};

    const clean: OverridesByTicker = {};
    for (const [ticker, ov] of Object.entries(parsed)) {
      if (!isValidTickerKey(ticker)) continue;
      const pruned = pruneTickerOverride(ov);
      if (pruned) {
        clean[ticker] = pruned;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function saveOverridesByTicker(overrides: OverridesByTicker): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.setItem(
      OVERRIDES_BY_TICKER_KEY,
      JSON.stringify(overrides)
    );
    emitChange();
  } catch {
    // Ignorar
  }
}

export function readPriceMode(): PriceMode {
  if (!isBrowser()) return "ask";
  try {
    const raw = window.localStorage.getItem(PRICE_MODE_KEY);
    if (raw === "mid" || raw === "bid") return raw;
    return "ask";
  } catch {
    return "ask";
  }
}

export function savePriceMode(mode: PriceMode): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.setItem(PRICE_MODE_KEY, mode);
    emitChange();
  } catch {
    // Ignorar
  }
}

export function readScreenerSide(): ScreenerSide {
  if (!isBrowser()) return "buy";
  try {
    const raw = window.localStorage.getItem(SCREENER_SIDE_KEY);
    if (raw === "buy" || raw === "mid" || raw === "sell") return raw;
    // Fallback retrocompatible desde la preferencia global anterior
    const legacy = window.localStorage.getItem(PRICE_MODE_KEY);
    if (legacy === "bid") return "sell";
    if (legacy === "mid") return "mid";
    return "buy";
  } catch {
    return "buy";
  }
}

export function saveScreenerSide(side: ScreenerSide): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.setItem(SCREENER_SIDE_KEY, side);
    emitChange();
  } catch {
    // Ignorar
  }
}

export function readExecutionPricingMode(): ExecutionPricingMode {
  if (!isBrowser()) return "executable";
  try {
    const raw = window.localStorage.getItem(EXECUTION_PRICING_MODE_KEY);
    return raw === "mid" ? "mid" : "executable";
  } catch {
    return "executable";
  }
}

export function saveExecutionPricingMode(mode: ExecutionPricingMode): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.setItem(EXECUTION_PRICING_MODE_KEY, mode);
    emitChange();
  } catch {
    // Ignorar
  }
}

export function readRawFavorites(): string | null {
  if (!isBrowser()) return null;
  try {
    return window.localStorage.getItem(FAVORITES_KEY);
  } catch {
    return null;
  }
}

export function parseFavorites(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return Array.from(
      new Set(
        parsed
          .filter((x): x is string => typeof x === "string")
          .map((x) => x.trim().toUpperCase())
          .filter(Boolean)
      )
    );
  } catch {
    return [];
  }
}

export function readFavorites(): string[] {
  return parseFavorites(readRawFavorites());
}

export function saveFavorites(tickers: string[]): void {
  if (!isBrowser()) return;
  try {
    const clean = Array.from(
      new Set(tickers.map((t) => t.trim().toUpperCase()).filter(Boolean))
    );
    window.localStorage.setItem(FAVORITES_KEY, JSON.stringify(clean));
    emitChange();
  } catch {
    // Ignorar
  }
}

export function toggleFavorite(ticker: string): void {
  const normalized = ticker.trim().toUpperCase();
  if (!normalized) return;
  const current = readFavorites();
  const next = current.includes(normalized)
    ? current.filter((t) => t !== normalized)
    : [...current, normalized];
  saveFavorites(next);
}

export function readRawExecutionCosts(): string | null {
  if (!isBrowser()) return null;
  try {
    return window.localStorage.getItem(EXECUTION_COSTS_KEY);
  } catch {
    return null;
  }
}

export function parseExecutionCosts(raw: string | null): ExecutionCostConfig {
  if (!raw) return DEFAULT_EXECUTION_COSTS;
  try {
    const parsed = JSON.parse(raw) as Partial<ExecutionCostConfig>;
    if (!parsed || typeof parsed !== "object") return DEFAULT_EXECUTION_COSTS;
    return {
      brokerFeeBps:
        isFiniteNum(parsed.brokerFeeBps) && parsed.brokerFeeBps >= 0
          ? Math.min(200, parsed.brokerFeeBps)
          : DEFAULT_EXECUTION_COSTS.brokerFeeBps,
      bymaFeeBps:
        isFiniteNum(parsed.bymaFeeBps) && parsed.bymaFeeBps >= 0
          ? Math.min(50, parsed.bymaFeeBps)
          : DEFAULT_EXECUTION_COSTS.bymaFeeBps,
      shortBorrowTnaPct:
        isFiniteNum(parsed.shortBorrowTnaPct) && parsed.shortBorrowTnaPct >= 0
          ? Math.min(200, parsed.shortBorrowTnaPct)
          : DEFAULT_EXECUTION_COSTS.shortBorrowTnaPct,
      shortHorizonDays:
        isFiniteNum(parsed.shortHorizonDays) && parsed.shortHorizonDays >= 1
          ? Math.min(365, Math.round(parsed.shortHorizonDays))
          : DEFAULT_EXECUTION_COSTS.shortHorizonDays,
      ivaOnBroker:
        typeof parsed.ivaOnBroker === "boolean"
          ? parsed.ivaOnBroker
          : DEFAULT_EXECUTION_COSTS.ivaOnBroker,
    };
  } catch {
    return DEFAULT_EXECUTION_COSTS;
  }
}

export function saveExecutionCosts(cfg: ExecutionCostConfig): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.setItem(EXECUTION_COSTS_KEY, JSON.stringify(cfg));
    emitChange();
  } catch {
    // Ignorar
  }
}

export function readRawPortfolio(): string | null {
  if (!isBrowser()) return null;
  try {
    return window.localStorage.getItem(PORTFOLIO_KEY);
  } catch {
    return null;
  }
}

export function parsePortfolio(raw: string | null): PortfolioPosition[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: PortfolioPosition[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Partial<PortfolioPosition>;
      if (typeof obj.id !== "string" || !obj.id.trim()) continue;
      if (typeof obj.ticker !== "string" || !obj.ticker.trim()) continue;
      if (!isFiniteNum(obj.nominalVN) || obj.nominalVN <= 0) continue;
      const species =
        obj.species === "mep" || obj.species === "ccl" || obj.species === "ars"
          ? obj.species
          : "ars";
      out.push({
        id: obj.id.trim(),
        ticker: obj.ticker.trim().toUpperCase(),
        nominalVN: obj.nominalVN,
        avgCostPrice:
          isFiniteNum(obj.avgCostPrice) && obj.avgCostPrice > 0
            ? obj.avgCostPrice
            : undefined,
        species,
        notes: typeof obj.notes === "string" && obj.notes.trim() ? obj.notes.trim() : undefined,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function savePortfolio(positions: PortfolioPosition[]): boolean {
  return writeLocalStorage(PORTFOLIO_KEY, JSON.stringify(positions));
}

export function upsertPortfolioPosition(position: PortfolioPosition): void {
  const current = parsePortfolio(readRawPortfolio());
  const idx = current.findIndex((p) => p.id === position.id);
  const next =
    idx >= 0
      ? current.map((p, i) => (i === idx ? position : p))
      : [...current, position];
  savePortfolio(next);
}

export function removePortfolioPosition(id: string): void {
  const current = parsePortfolio(readRawPortfolio());
  savePortfolio(current.filter((p) => p.id !== id));
}

export function readRawPrimaryConfig(): string | null {
  if (!isBrowser()) return null;
  try {
    return window.localStorage.getItem(PRIMARY_CONFIG_KEY);
  } catch {
    return null;
  }
}

export function parsePrimaryConfig(raw: string | null): PrimaryConnectorConfig {
  if (!raw) return DEFAULT_PRIMARY_CONFIG;
  try {
    const parsed = JSON.parse(raw) as Partial<PrimaryConnectorConfig>;
    if (!parsed || typeof parsed !== "object") return DEFAULT_PRIMARY_CONFIG;
    return {
      enabled: Boolean(parsed.enabled),
      environment:
        parsed.environment === "production" ? "production" : "remarkets",
      settlement: parsed.settlement === "CI" ? "CI" : "24hs",
      wsBridgeUrl:
        typeof parsed.wsBridgeUrl === "string" && parsed.wsBridgeUrl.trim()
          ? parsed.wsBridgeUrl.trim()
          : DEFAULT_PRIMARY_CONFIG.wsBridgeUrl,
    };
  } catch {
    return DEFAULT_PRIMARY_CONFIG;
  }
}

export function savePrimaryConfig(cfg: PrimaryConnectorConfig): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.setItem(PRIMARY_CONFIG_KEY, JSON.stringify(cfg));
    emitChange();
  } catch {
    // Ignorar
  }
}

export function readRawSyntheticsOverrides(): string | null {
  if (!isBrowser()) return null;
  try {
    return window.localStorage.getItem(SYNTHETICS_OVERRIDES_KEY);
  } catch {
    return null;
  }
}

export function parseSyntheticsOverrides(
  raw: string | null
): SyntheticsRofexOverrides {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Partial<SyntheticsRofexOverrides>;
    if (!parsed || typeof parsed !== "object") return {};

    const clean: SyntheticsRofexOverrides = {};

    if (isFiniteNum(parsed.spotA3500) && parsed.spotA3500 > 0) {
      clean.spotA3500 = parsed.spotA3500;
    }

    if (parsed.pricesBySymbol && typeof parsed.pricesBySymbol === "object") {
      const prices: Record<string, number> = {};
      for (const [sym, val] of Object.entries(parsed.pricesBySymbol)) {
        if (isFiniteNum(val) && val > 0) {
          prices[sym.trim().toUpperCase()] = val;
        }
      }
      if (Object.keys(prices).length > 0) {
        clean.pricesBySymbol = prices;
      }
    }

    if (Array.isArray(parsed.extraFutures)) {
      const extras: RofexFutureQuote[] = [];
      for (const f of parsed.extraFutures) {
        if (!f || typeof f !== "object") continue;
        if (typeof f.symbol !== "string" || !f.symbol.trim()) continue;
        if (
          typeof f.maturityDate !== "string" ||
          !/^\d{4}-\d{2}-\d{2}$/.test(f.maturityDate)
        ) {
          continue;
        }
        const last = isFiniteNum(f.last) && f.last > 0 ? f.last : null;
        const settlement =
          isFiniteNum(f.settlement) && f.settlement > 0 ? f.settlement : last;
        if (settlement === null) continue;
        extras.push({
          symbol: f.symbol.trim().toUpperCase(),
          maturityDate: f.maturityDate,
          bid: isFiniteNum(f.bid) && f.bid > 0 ? f.bid : null,
          ask: isFiniteNum(f.ask) && f.ask > 0 ? f.ask : null,
          last: last ?? settlement,
          settlement,
        });
      }
      if (extras.length > 0) {
        clean.extraFutures = extras;
      }
    }

    return clean;
  } catch {
    return {};
  }
}

export function saveSyntheticsOverrides(
  overrides: SyntheticsRofexOverrides
): void {
  if (!isBrowser()) return;
  try {
    const hasData =
      (overrides.spotA3500 !== undefined && overrides.spotA3500 > 0) ||
      (overrides.pricesBySymbol &&
        Object.keys(overrides.pricesBySymbol).length > 0) ||
      (overrides.extraFutures && overrides.extraFutures.length > 0);
    if (!hasData) {
      window.localStorage.removeItem(SYNTHETICS_OVERRIDES_KEY);
    } else {
      window.localStorage.setItem(
        SYNTHETICS_OVERRIDES_KEY,
        JSON.stringify(overrides)
      );
    }
    emitChange();
  } catch {
    // Ignorar
  }
}

export function clearSyntheticsOverrides(): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.removeItem(SYNTHETICS_OVERRIDES_KEY);
    emitChange();
  } catch {
    // Ignorar
  }
}

export function readRawUiPrefs(): string | null {
  if (!isBrowser()) return null;
  try {
    return window.localStorage.getItem(UI_PREFS_KEY);
  } catch {
    return null;
  }
}

export function parseUiPrefs(raw: string | null): UiPrefs {
  if (!raw) return DEFAULT_UI_PREFS;
  try {
    const parsed = JSON.parse(raw) as Partial<UiPrefs>;
    const layout: UiLayout =
      parsed?.layout === "topbar" || parsed?.layout === "rail"
        ? parsed.layout
        : DEFAULT_UI_PREFS.layout;
    return { layout };
  } catch {
    return DEFAULT_UI_PREFS;
  }
}

export function saveUiPrefs(prefs: UiPrefs): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.setItem(UI_PREFS_KEY, JSON.stringify(prefs));
    emitChange();
  } catch {
    // Ignorar
  }
}

export function readRawPortfolioTrades(): string | null {
  if (!isBrowser()) return null;
  try {
    return window.localStorage.getItem(PORTFOLIO_TRADES_KEY);
  } catch {
    return null;
  }
}

export function parsePortfolioTrades(raw: string | null): PortfolioTrade[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: PortfolioTrade[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const t = item as Partial<PortfolioTrade>;
      if (typeof t.id !== "string" || !t.id.trim()) continue;
      if (typeof t.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(t.date)) continue;
      if (t.side !== "BUY" && t.side !== "SELL") continue;
      if (typeof t.ticker !== "string" || !t.ticker.trim()) continue;
      const species =
        t.species === "mep" || t.species === "ccl" || t.species === "ars"
          ? t.species
          : "ars";
      if (!isFiniteNum(t.nominalVN) || t.nominalVN <= 0) continue;
      if (!isFiniteNum(t.pricePer100) || t.pricePer100 <= 0) continue;
      const feePct = isFiniteNum(t.feePct) && t.feePct >= 0 ? t.feePct : 0;
      const fxMepAtTrade =
        isFiniteNum(t.fxMepAtTrade) && t.fxMepAtTrade > 0 ? t.fxMepAtTrade : null;
      const fxCclAtTrade =
        isFiniteNum(t.fxCclAtTrade) && t.fxCclAtTrade > 0 ? t.fxCclAtTrade : undefined;
      out.push({
        id: t.id,
        date: t.date,
        side: t.side,
        ticker: t.ticker.trim().toUpperCase(),
        species,
        nominalVN: t.nominalVN,
        pricePer100: t.pricePer100,
        feePct,
        fxMepAtTrade,
        ...(fxCclAtTrade !== undefined ? { fxCclAtTrade } : {}),
        notes: typeof t.notes === "string" ? t.notes : undefined,
        ...(t.settlementTerm === "CI" || t.settlementTerm === "24H"
          ? { settlementTerm: t.settlementTerm }
          : {}),
        ...(typeof t.settlementDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(t.settlementDate)
          ? { settlementDate: t.settlementDate }
          : {}),
      });
    }
    return out.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  } catch {
    return [];
  }
}

export function savePortfolioTrades(trades: PortfolioTrade[]): boolean {
  return writeLocalStorage(PORTFOLIO_TRADES_KEY, JSON.stringify(trades));
}

export function addPortfolioTrade(trade: PortfolioTrade): void {
  const current = parsePortfolioTrades(readRawPortfolioTrades());
  savePortfolioTrades([...current, trade]);
}

export function removePortfolioTrade(id: string): void {
  const current = parsePortfolioTrades(readRawPortfolioTrades());
  savePortfolioTrades(current.filter((t) => t.id !== id));
}


/** Borrador del próximo llamado (JSON crudo; se valida con parsePrimaryAuctionCall). */
export function readRawUpcomingAuction(): string | null {
  if (!isBrowser()) return null;
  try {
    return window.localStorage.getItem(UPCOMING_AUCTION_KEY);
  } catch {
    return null;
  }
}

export function saveUpcomingAuction(call: PrimaryAuctionCall): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.setItem(UPCOMING_AUCTION_KEY, serializePrimaryAuctionCall(call));
    emitChange();
  } catch {
    // Ignorar
  }
}

export function clearUpcomingAuction(): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.removeItem(UPCOMING_AUCTION_KEY);
    emitChange();
  } catch {
    // Ignorar
  }
}

/** Umbrales del semáforo: se guardan solo los campos que difieren de los defaults. */
export function readRawSignalThresholds(): string | null {
  if (!isBrowser()) return null;
  try {
    return window.localStorage.getItem(SIGNAL_THRESHOLDS_KEY);
  } catch {
    return null;
  }
}

export function parseSignalThresholdOverrides(raw: string | null): Partial<SignalThresholds> {
  if (!raw) return {};
  try {
    return sanitizeSignalThresholds(JSON.parse(raw)).overrides;
  } catch {
    return {};
  }
}

export function saveSignalThresholdOverrides(overrides: Partial<SignalThresholds>): void {
  if (!isBrowser()) return;
  try {
    const clean = sanitizeSignalThresholds(overrides).overrides;
    if (Object.keys(clean).length === 0) window.localStorage.removeItem(SIGNAL_THRESHOLDS_KEY);
    else window.localStorage.setItem(SIGNAL_THRESHOLDS_KEY, JSON.stringify(clean));
    emitChange();
  } catch {
    // Ignorar
  }
}

/** Margen tomador de la caución (pp de TNA): sin dato guardado rige el default. */
export function readRawCaucionTakerMargin(): string | null {
  return readRawKey(CAUCION_TAKER_MARGIN_KEY);
}

export function parseCaucionTakerMargin(raw: string | null): number {
  if (!raw) return DEFAULT_CAUCION_TAKER_MARGIN_PCT;
  try {
    return sanitizeCaucionTakerMargin(JSON.parse(raw)) ?? DEFAULT_CAUCION_TAKER_MARGIN_PCT;
  } catch {
    return DEFAULT_CAUCION_TAKER_MARGIN_PCT;
  }
}

export function saveCaucionTakerMargin(value: number): void {
  if (!isBrowser()) return;
  const clean = sanitizeCaucionTakerMargin(value);
  if (clean === null) return;
  try {
    if (clean === DEFAULT_CAUCION_TAKER_MARGIN_PCT) window.localStorage.removeItem(CAUCION_TAKER_MARGIN_KEY);
    else window.localStorage.setItem(CAUCION_TAKER_MARGIN_KEY, JSON.stringify(clean));
    emitChange();
  } catch {
    // Ignorar
  }
}

// ─── Alertas operativas ──────────────────────────────────────────────────────

export function readRawKey(key: string): string | null {
  if (!isBrowser()) return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeKey(key: string, value: string | null): boolean {
  return writeLocalStorage(key, value);
}

/** Hasta que se guarde de nuevo, vale lo que haya quedado de v1: esas claves se limpian al confirmar la migración. */
export function readPortfolioPref(name: PortfolioPref): string | null {
  return readRawKey(`${PORTFOLIO_PREF_PREFIX}${name}`) ?? readRawKey(`${PORTFOLIO_EXTRA_PREFIX}${name}`);
}

export function writePortfolioPref(name: PortfolioPref, value: string | null): boolean {
  // Borrar la clave haría reaparecer la de v1: vacío se guarda como `null`.
  return writeLocalStorage(`${PORTFOLIO_PREF_PREFIX}${name}`, value ?? "null");
}

export function readRawAlertRules(): string | null {
  return readRawKey(ALERTS_KEY);
}

export function parseAlertRules(raw: string | null): AlertRule[] {
  if (!raw) return [];
  try {
    return sanitizeAlertRules(JSON.parse(raw)).rules;
  } catch {
    return [];
  }
}

export function saveAlertRules(rules: AlertRule[]): void {
  const clean = sanitizeAlertRules(rules).rules;
  writeKey(ALERTS_KEY, clean.length > 0 ? JSON.stringify(clean) : null);
}

export function readRawAlertHistory(): string | null {
  return readRawKey(ALERT_HISTORY_KEY);
}

export function parseAlertHistory(raw: string | null): AlertTriggerEvent[] {
  if (!raw) return [];
  try {
    return sanitizeAlertHistory(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function saveAlertHistory(history: AlertTriggerEvent[]): void {
  const clean = sanitizeAlertHistory(history);
  writeKey(ALERT_HISTORY_KEY, clean.length > 0 ? JSON.stringify(clean) : null);
}

export function readRawAlertDesktopNotify(): string | null {
  return readRawKey(ALERT_DESKTOP_NOTIFY_KEY);
}

export function saveAlertDesktopNotify(enabled: boolean): void {
  writeKey(ALERT_DESKTOP_NOTIFY_KEY, enabled ? "1" : null);
}
