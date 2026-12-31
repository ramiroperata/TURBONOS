/**
 * Regímenes macroeconómicos (Investment Clock): clasifica cada mes según la aceleración o
 * desaceleración en 3 meses de la actividad y la inflación interanuales (MA3(t) − MA3(t−3)),
 * y cruza cada régimen con retornos mensuales de carteras y activos.
 * Módulo puro: sin red, sin React y sin recomendaciones.
 */
import { shiftMonth } from "@/engine/macro/months";
import { mean, stdev } from "@/engine/portfolio/stats";
import type { MacroPoint } from "@/types/macro";
import type {
  MacroRegimeId,
  MacroRegimeMonth,
  MacroRegimeRegionPayload,
  MacroRegion,
  YieldCurveContext,
} from "@/types/macroRegimes";

export const MACRO_REGIME_ORDER: readonly MacroRegimeId[] = [
  "recuperacion",
  "sobrecalentamiento",
  "estanflacion",
  "desaceleracion",
];

export interface MacroRegimeMeta {
  label: string;
  short: string;
  growthDir: "Acelera" | "Desacelera";
  inflationDir: "Acelera" | "Desacelera";
  /** Variable CSS categórica de globals.css (no usa verde/rojo de señales). */
  color: string;
  description: string;
}

export const MACRO_REGIME_META: Record<MacroRegimeId, MacroRegimeMeta> = {
  recuperacion: {
    label: "Recuperación",
    short: "Recuperación",
    growthDir: "Acelera",
    inflationDir: "Desacelera",
    color: "var(--data-series-3)",
    description: "Actividad en aceleración con inflación en baja.",
  },
  sobrecalentamiento: {
    label: "Sobrecalentamiento",
    short: "Sobrecalent.",
    growthDir: "Acelera",
    inflationDir: "Acelera",
    color: "var(--data-series-1)",
    description: "Actividad e inflación acelerando a la vez.",
  },
  estanflacion: {
    label: "Estanflación",
    short: "Estanflación",
    growthDir: "Desacelera",
    inflationDir: "Acelera",
    color: "var(--data-series-4)",
    description: "Actividad en desaceleración con inflación al alza.",
  },
  desaceleracion: {
    label: "Desaceleración",
    short: "Desaceleración",
    growthDir: "Desacelera",
    inflationDir: "Desacelera",
    color: "var(--data-series-2)",
    description: "Actividad e inflación desacelerando en conjunto.",
  },
};

export function emptyRegimeCounts(): Record<MacroRegimeId, number> {
  return {
    recuperacion: 0,
    sobrecalentamiento: 0,
    estanflacion: 0,
    desaceleracion: 0,
  };
}

/** Clasifica el cuadrante según los cambios de 3 meses en actividad e inflación. */
export function classifyMacroRegime(growthDelta: number, inflationDelta: number): MacroRegimeId {
  if (growthDelta >= 0 && inflationDelta < 0) return "recuperacion";
  if (growthDelta >= 0 && inflationDelta >= 0) return "sobrecalentamiento";
  if (growthDelta < 0 && inflationDelta >= 0) return "estanflacion";
  return "desaceleracion";
}

function pointsToMonthlyMap(points: readonly MacroPoint[]): Map<string, number> {
  const byMonth = new Map<string, number>();
  const sorted = [...points].sort(([a], [b]) => a.localeCompare(b));
  for (const [date, value] of sorted) {
    if (!Number.isFinite(value) || typeof date !== "string" || date.length < 7) continue;
    byMonth.set(date.slice(0, 7), value);
  }
  return byMonth;
}

/**
 * Convierte una serie mensual en niveles (índice) a variación interanual en puntos porcentuales.
 * Saltea los meses que no tienen dato 12 meses atrás: nunca interpola ni inventa huecos.
 */
export function yoyFromMonthlyIndex(points: readonly MacroPoint[]): MacroPoint[] {
  const byMonth = pointsToMonthlyMap(points);
  const months = [...byMonth.keys()].sort();
  const out: MacroPoint[] = [];
  for (const month of months) {
    const prev = byMonth.get(shiftMonth(month, -12));
    const cur = byMonth.get(month);
    if (cur === undefined || prev === undefined || !(prev > 0)) continue;
    out.push([`${month}-01`, (cur / prev - 1) * 100]);
  }
  return out;
}

export interface BuildMacroRegimeInput {
  region: MacroRegion;
  label: string;
  growthLabel: string;
  inflationLabel: string;
  sources: Array<{ name: string; url: string | null }>;
  growthYoY: readonly MacroPoint[];
  inflationYoY: readonly MacroPoint[];
  yieldCurve?: YieldCurveContext | null;
  isStored?: boolean;
  error?: string | null;
}

/**
 * Construye la serie mensual de regímenes macro exigiendo 6 meses contiguos comunes
 * (`m, m-1, m-2, m-3, m-4, m-5`) para no saltar huecos al calcular `MA3(t) − MA3(t−3)`.
 */
export function buildMacroRegimeSeries(input: BuildMacroRegimeInput): MacroRegimeRegionPayload {
  const growthMap = pointsToMonthlyMap(input.growthYoY);
  const inflationMap = pointsToMonthlyMap(input.inflationYoY);
  const growthKeys = [...growthMap.keys()].sort();
  const inflationKeys = [...inflationMap.keys()].sort();
  const latestGrowthMonth = growthKeys.at(-1) ?? null;
  const latestInflationMonth = inflationKeys.at(-1) ?? null;

  const commonMonths = growthKeys.filter((m) => inflationMap.has(m));
  const counts = emptyRegimeCounts();
  const months: MacroRegimeMonth[] = [];

  for (const month of commonMonths) {
    const needed = [0, -1, -2, -3, -4, -5].map((delta) => shiftMonth(month, delta));
    const hasAll = needed.every((k) => growthMap.has(k) && inflationMap.has(k));
    if (!hasAll) continue;

    const gVals = needed.map((k) => growthMap.get(k)!);
    const iVals = needed.map((k) => inflationMap.get(k)!);
    const growthMa3 = (gVals[0] + gVals[1] + gVals[2]) / 3;
    const growthMa3Prev = (gVals[3] + gVals[4] + gVals[5]) / 3;
    const inflationMa3 = (iVals[0] + iVals[1] + iVals[2]) / 3;
    const inflationMa3Prev = (iVals[3] + iVals[4] + iVals[5]) / 3;
    const growthDelta = growthMa3 - growthMa3Prev;
    const inflationDelta = inflationMa3 - inflationMa3Prev;
    const regime = classifyMacroRegime(growthDelta, inflationDelta);

    counts[regime] += 1;
    months.push({
      month,
      growthYoY: gVals[0],
      inflationYoY: iVals[0],
      growthMa3,
      inflationMa3,
      growthDelta,
      inflationDelta,
      regime,
    });
  }

  const current = months.at(-1) ?? null;
  const previous = months.length >= 2 ? months[months.length - 2] : null;
  let streakMonths = 0;
  if (current) {
    for (let i = months.length - 1; i >= 0; i--) {
      if (months[i].regime !== current.regime) break;
      streakMonths += 1;
    }
  }

  return {
    region: input.region,
    label: input.label,
    growthLabel: input.growthLabel,
    inflationLabel: input.inflationLabel,
    sources: input.sources,
    months,
    current,
    previous,
    streakMonths,
    latestGrowthMonth,
    latestInflationMonth,
    counts,
    yieldCurve: input.yieldCurve ?? null,
    isStored: input.isStored ?? false,
    error: input.error ?? null,
  };
}

// ---------------------------------------------------------------------------
// Cruce con retornos mensuales
// ---------------------------------------------------------------------------

/**
 * Compone retornos diarios en retornos mensuales `YYYY-MM`, descartando meses con menos de `minDays` ruedas.
 * Importante: `returnDates[i]` corresponde 1:1 a `dailyReturns[i]`. En `AlignedDataset` y `BacktestResult`,
 * `dailyReturns` tiene un elemento menos que `dates`/`points`, por lo que debe pasarse `dates.slice(1)`.
 */
export function monthlyReturnsFromDaily(
  returnDates: readonly string[],
  dailyReturns: readonly number[],
  minDays = 10
): Map<string, number> {
  const out = new Map<string, number>();
  if (returnDates.length !== dailyReturns.length || returnDates.length === 0) return out;

  const buckets = new Map<string, { compound: number; count: number; broken: boolean }>();
  for (let i = 0; i < returnDates.length; i++) {
    const date = returnDates[i];
    const r = dailyReturns[i];
    if (typeof date !== "string" || date.length < 7 || !Number.isFinite(r)) continue;
    const month = date.slice(0, 7);
    const bucket = buckets.get(month) ?? { compound: 1, count: 0, broken: false };
    if (!(r > -1)) {
      bucket.broken = true;
    } else {
      bucket.compound *= 1 + r;
    }
    bucket.count += 1;
    buckets.set(month, bucket);
  }

  for (const [month, bucket] of [...buckets.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (bucket.count < minDays) continue;
    out.set(month, bucket.broken ? -1 : bucket.compound - 1);
  }
  return out;
}

export interface RegimeExtreme {
  month: string;
  value: number;
}

export interface RegimeBucketStats {
  regime: MacroRegimeId;
  months: number;
  /** Porcentaje de los meses comunes que cayeron en este régimen (0 a 100). */
  sharePct: number;
  avgMonthlyReturn: number | null;
  /** Compuesto anualizado solo si hay al menos 3 meses y ningún factor <= 0. */
  annualizedReturn: number | null;
  /** Desvío estándar mensual muestral anualizado (×√12) solo con >= 3 meses. */
  volatility: number | null;
  /** Fracción de meses positivos (0 a 1). */
  positivePct: number | null;
  bestMonth: RegimeExtreme | null;
  worstMonth: RegimeExtreme | null;
}

export interface RegimePerformanceSummary {
  totalMatchedMonths: number;
  fromMonth: string | null;
  toMonth: string | null;
  byRegime: Record<MacroRegimeId, RegimeBucketStats>;
}

const MIN_MONTHS_FOR_ANNUALIZED = 3;

export function evaluatePerformanceByRegime(
  monthlyReturns: ReadonlyMap<string, number>,
  regimeMonths: readonly MacroRegimeMonth[]
): RegimePerformanceSummary {
  const regimeByMonth = new Map(regimeMonths.map((m) => [m.month, m.regime]));
  const matched: Array<{ month: string; value: number; regime: MacroRegimeId }> = [];

  for (const [month, value] of [...monthlyReturns.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const regime = regimeByMonth.get(month);
    if (!regime || !Number.isFinite(value)) continue;
    matched.push({ month, value, regime });
  }

  const totalMatchedMonths = matched.length;
  const byRegime = {} as Record<MacroRegimeId, RegimeBucketStats>;

  for (const regime of MACRO_REGIME_ORDER) {
    const rows = matched.filter((r) => r.regime === regime);
    const months = rows.length;
    if (months === 0) {
      byRegime[regime] = {
        regime,
        months: 0,
        sharePct: 0,
        avgMonthlyReturn: null,
        annualizedReturn: null,
        volatility: null,
        positivePct: null,
        bestMonth: null,
        worstMonth: null,
      };
      continue;
    }

    const values = rows.map((r) => r.value);
    const avgMonthlyReturn = mean(values);
    const positivePct = values.filter((v) => v > 0).length / months;

    let annualizedReturn: number | null = null;
    if (months >= MIN_MONTHS_FOR_ANNUALIZED && values.every((v) => v > -1)) {
      const logSum = values.reduce((sum, v) => sum + Math.log(1 + v), 0);
      annualizedReturn = Math.exp((logSum / months) * 12) - 1;
    }

    let volatility: number | null = null;
    if (months >= MIN_MONTHS_FOR_ANNUALIZED) {
      const sd = stdev(values);
      volatility = sd === null ? null : sd * Math.sqrt(12);
    }

    const best = rows.reduce((b, r) => (r.value > b.value ? r : b));
    const worst = rows.reduce((w, r) => (r.value < w.value ? r : w));

    byRegime[regime] = {
      regime,
      months,
      sharePct: totalMatchedMonths > 0 ? (months / totalMatchedMonths) * 100 : 0,
      avgMonthlyReturn,
      annualizedReturn,
      volatility,
      positivePct,
      bestMonth: { month: best.month, value: best.value },
      worstMonth: { month: worst.month, value: worst.value },
    };
  }

  return {
    totalMatchedMonths,
    fromMonth: matched[0]?.month ?? null,
    toMonth: matched.at(-1)?.month ?? null,
    byRegime,
  };
}
