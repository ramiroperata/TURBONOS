/**
 * Retornos diarios de cada activo, en la moneda que se elija. Es la única cuenta de retornos de la
 * Cartera: rendimiento, benchmarks y riesgo parten de acá.
 */
import type {
  Benchmark,
  BenchmarkRef,
  FeedKey,
  FxRoute,
  PortfolioHistoryResponse,
  ReturnCurrency,
} from "@/types/portfolio";

/** Retorno de cada rueda, en fracción. null: la primera, o una rueda sin dato para medirlo. */
export type ReturnSeries = Array<number | null>;

export interface ReturnPanel {
  dates: string[];
  history: PortfolioHistoryResponse;
}

export const buildReturnPanel = (history: PortfolioHistoryResponse): ReturnPanel => ({ dates: history.dates, history });

/**
 * Último dato hasta cada rueda. No completa hacia atrás: antes del primero queda null, y después
 * del último precio conocido se repite ese.
 */
export function carryForward(values: ReadonlyArray<number | null>): Array<number | null> {
  let last: number | null = null;
  return values.map((v) => (last = v ?? last));
}

/** Cociente contra la rueda anterior con dato. Una rueda sin dato queda null y la siguiente junta los días. */
function changes(values: ReadonlyArray<number | null>): ReturnSeries {
  let previous: number | null = null;
  return values.map((v) => {
    if (v === null) return null;
    const change = previous !== null && previous > 0 ? v / previous - 1 : null;
    previous = v;
    return change;
  });
}

/** Retorno total de un activo en la moneda de su precio: precio más lo que pagó. */
export function nativeReturns(panel: ReturnPanel, key: FeedKey): ReturnSeries {
  const { dates, prices, payments } = panel.history;
  const closes = prices[key];
  if (!closes) return dates.map(() => null);
  const pays = [...(payments[key] ?? [])].sort((a, b) => a.date.localeCompare(b.date));
  let next = 0;
  let previous: number | null = null;
  return dates.map((date, i) => {
    const close = closes[i];
    if (close === null) return null;
    let paid: number | null = 0;
    while (next < pays.length && pays[next].date <= date) {
      const { amount } = pays[next];
      // Un pago anterior al primer precio no cambia ningún retorno.
      if (previous !== null) paid = paid === null || amount === null ? null : paid + amount;
      next += 1;
    }
    const change = previous !== null && previous > 0 && paid !== null ? (close + paid) / previous - 1 : null;
    previous = close;
    return change;
  });
}

/** Pesos por unidad de `currency` en cada rueda, sin huecos: para pasar un valor en pesos a esa moneda. */
export function pesosPer(panel: ReturnPanel, currency: ReturnCurrency): Array<number | null> {
  const { fx, cer, dates } = panel.history;
  switch (currency) {
    case "ARS":
      return dates.map(() => 1);
    case "MEP":
      return carryForward(fx.mep);
    case "CCL":
      return carryForward(fx.ccl);
    case "OFFICIAL":
      return carryForward(fx.official);
    case "REAL":
      return carryForward(cer);
  }
}

/**
 * Lleva retornos de una moneda a otra. `from` y `to` son pesos por unidad de cada moneda. Cuando el
 * activo no operó, su retorno siguiente junta varias ruedas: el tipo de cambio se mide en ese mismo tramo.
 */
export function convertReturns(
  returns: ReturnSeries,
  from: ReadonlyArray<number | null>,
  to: ReadonlyArray<number | null>,
  /** Ruedas en las que el activo tuvo precio, aunque su retorno sea null. */
  priced: ReadonlyArray<boolean>
): ReturnSeries {
  let last = -1;
  return returns.map((r, i) => {
    if (!priced[i]) return null;
    const start = last;
    last = i;
    if (r === null || start < 0) return null;
    const [f0, f1, t0, t1] = [from[start], from[i], to[start], to[i]];
    if (f0 === null || f1 === null || t0 === null || t1 === null || !(f0 > 0) || !(t0 > 0) || !(t1 > 0)) return null;
    return ((1 + r) * (f1 / f0)) / (t1 / t0) - 1;
  });
}

/**
 * Retorno total de un activo en la moneda elegida. Un precio en dólares se pasa a pesos por `route`:
 * MEP para la especie D y CCL para la C.
 */
export function assetReturns(
  panel: ReturnPanel,
  key: FeedKey,
  currency: ReturnCurrency,
  route: FxRoute = key.startsWith("bonds:") && key.endsWith("C") ? "ccl" : "mep"
): ReturnSeries {
  const native = nativeReturns(panel, key);
  const isUsd = panel.history.currency[key] === "USD";
  if (!isUsd && currency === "ARS") return native;
  const { prices, fx, dates } = panel.history;
  const from = isUsd ? carryForward(fx[route]) : dates.map(() => 1);
  return convertReturns(native, from, pesosPer(panel, currency), (prices[key] ?? []).map((p) => p !== null));
}

const DAY_MS = 86_400_000;
const daysBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / DAY_MS;

/** Una colocación que se renueva a la tasa del día anterior, con interés simple entre ruedas. */
function rateReturns(dates: readonly string[], tna: ReadonlyArray<number | null>): ReturnSeries {
  const known = carryForward(tna);
  return dates.map((date, i) => {
    const rate = i > 0 ? known[i - 1] : null;
    return rate === null ? null : (rate / 100) * (daysBetween(dates[i - 1], date) / 365);
  });
}

function refReturns(panel: ReturnPanel, ref: BenchmarkRef, currency: ReturnCurrency): ReturnSeries {
  const { dates, history } = panel;
  if (ref.kind === "feed") return assetReturns(panel, ref.key, currency);
  const to = pesosPer(panel, currency);
  const every = dates.map(() => true);
  const pesos = dates.map((): number => 1);
  if (ref.kind === "rate") return convertReturns(rateReturns(dates, history.rates[ref.rate]), pesos, to, every);
  const level = carryForward(ref.kind === "fx" ? history.fx[ref.route] : history.cer);
  return convertReturns(changes(level), pesos, to, level.map((v) => v !== null));
}

/**
 * Para sumar activos: una rueda sin precio vale 0, porque el retorno siguiente ya junta esos días.
 * Antes del primer retorno queda null.
 */
export function zeroWhenQuiet(returns: ReturnSeries): ReturnSeries {
  let started = false;
  return returns.map((r) => {
    if (r !== null) started = true;
    return r ?? (started ? 0 : null);
  });
}

/** Retornos del benchmark. Arranca cuando ya tienen historia todos sus componentes. */
export function benchmarkReturns(panel: ReturnPanel, benchmark: Benchmark, currency: ReturnCurrency): ReturnSeries {
  const total = benchmark.components.reduce((sum, c) => sum + Math.max(0, c.weightPct), 0);
  const legs = benchmark.components
    .filter((c) => c.weightPct > 0)
    .map((c) => ({ weight: c.weightPct / total, returns: zeroWhenQuiet(refReturns(panel, c.ref, currency)) }));
  if (legs.length === 0) return panel.dates.map(() => null);
  return panel.dates.map((_, i) => {
    let sum = 0;
    for (const { weight, returns } of legs) {
      const r = returns[i];
      if (r === null) return null;
      sum += weight * r;
    }
    return sum;
  });
}

/** Las historias que necesita un benchmark, para pedirlas junto con las de la cartera. */
export const benchmarkFeedKeys = (benchmarks: readonly Benchmark[]): FeedKey[] => [
  ...new Set(benchmarks.flatMap((b) => b.components.flatMap((c) => (c.ref.kind === "feed" ? [c.ref.key] : [])))),
];

export const BENCHMARK_PRESETS: readonly Benchmark[] = [
  {
    id: "spy",
    name: "S&P 500 (CEDEAR SPY)",
    components: [{ ref: { kind: "feed", key: "cedears:SPY" }, weightPct: 100 }],
  },
  {
    id: "acciones-ar",
    name: "Acciones argentinas (GGAL, YPFD, PAMP, BMA y TGSU2, partes iguales)",
    components: (["GGAL", "YPFD", "PAMP", "BMA", "TGSU2"] as const).map((s) => ({
      ref: { kind: "feed" as const, key: `stocks:${s}` as const },
      weightPct: 20,
    })),
  },
  {
    id: "soberanos-usd",
    name: "Soberanos en dólares (AL30, GD30, AL35 y GD35, partes iguales)",
    components: (["AL30D", "GD30D", "AL35D", "GD35D"] as const).map((s) => ({
      ref: { kind: "feed" as const, key: `bonds:${s}` as const },
      weightPct: 25,
    })),
  },
  { id: "mep", name: "Dólar MEP", components: [{ ref: { kind: "fx", route: "mep" }, weightPct: 100 }] },
  { id: "ccl", name: "Dólar CCL", components: [{ ref: { kind: "fx", route: "ccl" }, weightPct: 100 }] },
  { id: "inflacion", name: "Inflación (CER)", components: [{ ref: { kind: "cer" }, weightPct: 100 }] },
  { id: "tamar", name: "TAMAR", components: [{ ref: { kind: "rate", rate: "tamar" }, weightPct: 100 }] },
  { id: "plazo-fijo", name: "Plazo fijo", components: [{ ref: { kind: "rate", rate: "plazoFijo" }, weightPct: 100 }] },
];
