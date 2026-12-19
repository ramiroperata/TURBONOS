import type {
  OverridesByTicker,
  PriceMode,
  RemDefaults,
  ScenarioAssumptions,
} from "@/types/turbonos";
import { createGlobalFromRem, pruneTickerOverride } from "@/engine/dcfEngine";

const GLOBAL_SCENARIO_KEY = "turbonos:v1:global_scenario";
const OVERRIDES_BY_TICKER_KEY = "turbonos:v1:overrides_by_ticker";
const PRICE_MODE_KEY = "turbonos:v1:price_mode";

type Listener = () => void;
const listeners = new Set<Listener>();

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeStorage(listener: Listener): () => void {
  listeners.add(listener);
  if (typeof window !== "undefined") {
    const onStorage = (e: StorageEvent) => {
      if (
        e.key === GLOBAL_SCENARIO_KEY ||
        e.key === OVERRIDES_BY_TICKER_KEY ||
        e.key === PRICE_MODE_KEY ||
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

export function readRawGlobalScenario(): string | null {
  if (!isBrowser()) return null;
  try {
    return window.localStorage.getItem(GLOBAL_SCENARIO_KEY);
  } catch {
    return null;
  }
}

export function parseGlobalScenario(
  raw: string | null,
  rem: RemDefaults
): ScenarioAssumptions {
  const fallback = createGlobalFromRem(rem);
  if (!raw) return fallback;

  try {
    const parsed = JSON.parse(raw) as Partial<ScenarioAssumptions>;
    const savedMonthlyMap = new Map(
      Array.isArray(parsed.monthly)
        ? parsed.monthly.map((m) => [m.month, m])
        : []
    );

    const monthly = rem.monthly.map((base) => {
      const saved = savedMonthlyMap.get(base.month);
      return {
        month: base.month,
        inflationMonthlyPct:
          typeof saved?.inflationMonthlyPct === "number" &&
          Number.isFinite(saved.inflationMonthlyPct)
            ? saved.inflationMonthlyPct
            : base.inflationMonthlyPct,
        tamarTNA:
          typeof saved?.tamarTNA === "number" && Number.isFinite(saved.tamarTNA)
            ? saved.tamarTNA
            : base.tamarTNA,
        devalMonthlyPct:
          typeof saved?.devalMonthlyPct === "number" &&
          Number.isFinite(saved.devalMonthlyPct)
            ? saved.devalMonthlyPct
            : base.devalMonthlyPct,
      };
    });

    return {
      cerCurrent:
        typeof parsed.cerCurrent === "number" && Number.isFinite(parsed.cerCurrent)
          ? parsed.cerCurrent
          : fallback.cerCurrent,
      fxA3500Current:
        typeof parsed.fxA3500Current === "number" &&
        Number.isFinite(parsed.fxA3500Current)
          ? parsed.fxA3500Current
          : fallback.fxA3500Current,
      discountRateTNA:
        typeof parsed.discountRateTNA === "number" &&
        Number.isFinite(parsed.discountRateTNA)
          ? parsed.discountRateTNA
          : fallback.discountRateTNA,
      discountRateUSD:
        typeof parsed.discountRateUSD === "number" &&
        Number.isFinite(parsed.discountRateUSD)
          ? parsed.discountRateUSD
          : fallback.discountRateUSD,
      monthly,
      longTerm: {
        inflationMonthlyPct:
          typeof parsed.longTerm?.inflationMonthlyPct === "number" &&
          Number.isFinite(parsed.longTerm.inflationMonthlyPct)
            ? parsed.longTerm.inflationMonthlyPct
            : fallback.longTerm.inflationMonthlyPct,
        tamarTNA:
          typeof parsed.longTerm?.tamarTNA === "number" &&
          Number.isFinite(parsed.longTerm.tamarTNA)
            ? parsed.longTerm.tamarTNA
            : fallback.longTerm.tamarTNA,
        devalMonthlyPct:
          typeof parsed.longTerm?.devalMonthlyPct === "number" &&
          Number.isFinite(parsed.longTerm.devalMonthlyPct)
            ? parsed.longTerm.devalMonthlyPct
            : fallback.longTerm.devalMonthlyPct,
      },
    };
  } catch {
    return fallback;
  }
}

export function saveGlobalScenario(scenario: ScenarioAssumptions): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.setItem(GLOBAL_SCENARIO_KEY, JSON.stringify(scenario));
    emitChange();
  } catch {
    // Ignorar errores de cuota o modo privado
  }
}

export function clearGlobalScenario(): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.removeItem(GLOBAL_SCENARIO_KEY);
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
