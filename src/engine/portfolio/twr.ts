import { isoToDayNum } from "@/lib/calendarAR";
import { mean, SESSIONS_PER_YEAR, stdev } from "@/engine/portfolio/stats";

/**
 * Time-Weighted Return (TWR) diario con caja, retorno real (CER vs IPC sin mezclar),
 * ratios ajustados por riesgo con umbral estadístico y descomposición Precio/Renta/FX
 * con término cruzado explícito (Fase 1, RFC §4.1, §4.3, §4.4 y §4.5).
 */

const EPS = 1e-9;
const FLAT = 1e-12;

export interface TwrDayInput {
  date: string;
  nav: number;
  externalFlow: number;
  timing?: "SOD" | "EOD";
}

export interface TwrDayPoint {
  date: string;
  nav: number;
  externalFlow: number;
  timing: "SOD" | "EOD";
  dailyReturn: number;
  cumulativeFactor: number;
}

export interface TwrResult {
  days: TwrDayPoint[];
  cumulativeReturn: number | null;
  annualizedReturn: number | null;
  calendarDays: number;
  monthlyReturns: Record<string, number>;
  annualReturns: Record<string, number>;
  warning: string | null;
}

function chainFactors(factors: readonly number[]): number {
  let prod = 1;
  for (const f of factors) prod *= f;
  return prod - 1;
}

/**
 * Encadena TWR diario desde flujos externos únicamente (`DEPOSIT`, `WITHDRAWAL`, `TRANSFER_*`).
 * `BUY`, `SELL`, cupones, amortizaciones, dividendos y cauciones son internos y no entran en `externalFlow`.
 */
export function computeDailyTwr(points: readonly TwrDayInput[]): TwrResult {
  if (points.length === 0) {
    return {
      days: [],
      cumulativeReturn: null,
      annualizedReturn: null,
      calendarDays: 0,
      monthlyReturns: {},
      annualReturns: {},
      warning: "Sin ruedas para calcular TWR.",
    };
  }

  const ordered = [...points].sort((a, b) => a.date.localeCompare(b.date));
  const days: TwrDayPoint[] = [];
  const monthlyFactors = new Map<string, number>();
  const annualFactors = new Map<string, number>();

  let cumFactor = 1;
  for (let i = 0; i < ordered.length; i++) {
    const pt = ordered[i];
    let timing: "SOD" | "EOD" = pt.timing ?? "SOD";
    let dailyReturn = 0;

    if (i === 0) {
      if (timing !== "EOD" && pt.externalFlow > EPS) {
        dailyReturn = pt.nav / pt.externalFlow - 1;
      } else {
        dailyReturn = 0;
      }
    } else {
      const prevNav = ordered[i - 1].nav;
      // Un retiro total al cierre se trata como EOD para no dividir por cero.
      if (timing === "SOD" && pt.externalFlow < 0 && prevNav + pt.externalFlow <= EPS) {
        timing = "EOD";
      }
      if (timing === "EOD") {
        dailyReturn = prevNav > EPS ? (pt.nav - pt.externalFlow) / prevNav - 1 : 0;
      } else {
        const denom = prevNav + pt.externalFlow;
        dailyReturn = denom > EPS ? pt.nav / denom - 1 : 0;
      }
    }

    if (!Number.isFinite(dailyReturn)) dailyReturn = 0;
    const stepFactor = 1 + dailyReturn;
    cumFactor *= stepFactor;
    days.push({
      date: pt.date,
      nav: pt.nav,
      externalFlow: pt.externalFlow,
      timing,
      dailyReturn,
      cumulativeFactor: cumFactor,
    });

    if (i > 0 || Math.abs(dailyReturn) > EPS) {
      const month = pt.date.slice(0, 7);
      const year = pt.date.slice(0, 4);
      monthlyFactors.set(month, (monthlyFactors.get(month) ?? 1) * stepFactor);
      annualFactors.set(year, (annualFactors.get(year) ?? 1) * stepFactor);
    }
  }

  const startNum = isoToDayNum(ordered[0].date);
  const endNum = isoToDayNum(ordered[ordered.length - 1].date);
  const calendarDays = Number.isFinite(startNum) && Number.isFinite(endNum) ? Math.max(0, endNum - startNum) : 0;
  const cumulativeReturn = cumFactor - 1;

  let annualizedReturn: number | null = null;
  let warning: string | null = null;
  if (calendarDays > 365 && cumFactor > 0) {
    annualizedReturn = Math.pow(cumFactor, 365 / calendarDays) - 1;
  } else if (calendarDays >= 30) {
    warning = "Ventana menor o igual a 365 días: se muestra el retorno acumulado porque anualizar amplifica ruido.";
  }

  const monthlyReturns: Record<string, number> = {};
  for (const [k, f] of monthlyFactors) monthlyReturns[k] = f - 1;
  const annualReturns: Record<string, number> = {};
  for (const [k, f] of annualFactors) annualReturns[k] = f - 1;

  return {
    days,
    cumulativeReturn,
    annualizedReturn,
    calendarDays,
    monthlyReturns,
    annualReturns,
    warning,
  };
}

export type RealReturnBasis = "REAL_CER" | "REAL_IPC";

export interface RealReturnResult {
  basis: RealReturnBasis;
  label: string;
  value: number | null;
  warning: string | null;
}

export const REAL_LABELS: Record<RealReturnBasis, string> = {
  REAL_CER: "Real (CER — sigue al IPC con ~45 días de rezago)",
  REAL_IPC: "Real (IPC oficial INDEC)",
};

/**
 * Deflacta un retorno nominal en pesos usando estrictamente CER o IPC oficial INDEC.
 * Nunca interpola meses aún no publicados ni mezcla ambos deflactores.
 */
export function computeRealReturn(params: {
  nominalReturn: number;
  deflatorStart: number | null;
  deflatorEnd: number | null;
  basis: RealReturnBasis;
}): RealReturnResult {
  const { nominalReturn, deflatorStart, deflatorEnd, basis } = params;
  const label = REAL_LABELS[basis];
  if (
    deflatorStart === null ||
    deflatorEnd === null ||
    !Number.isFinite(deflatorStart) ||
    !Number.isFinite(deflatorEnd) ||
    deflatorStart <= 0 ||
    deflatorEnd <= 0
  ) {
    return {
      basis,
      label,
      value: null,
      warning:
        basis === "REAL_IPC"
          ? "IPC oficial aún no publicado para el período pedido."
          : "Sin dato CER suficiente para deflactar el período.",
    };
  }
  const inflationFactor = deflatorEnd / deflatorStart;
  return {
    basis,
    label,
    value: (1 + nominalReturn) / inflationFactor - 1,
    warning: null,
  };
}

export type SampleStatus = "insufficient" | "low" | "ok";

export interface RiskAdjustedMetrics {
  observations: number;
  sampleStatus: SampleStatus;
  lowSample: boolean;
  sharpe: number | null;
  sortino: number | null;
  calmar: number | null;
  annualizedVolatility: number | null;
  cagr: number | null;
  maxDrawdown: number | null;
  warning: string | null;
}

/**
 * Calcula Sharpe, Sortino y Calmar aplicando los umbrales estadísticos del RFC §4.4:
 * - `N < 60`: todos null ("muestra insuficiente").
 * - `60 <= N < 126`: Sharpe y Sortino con `lowSample: true`, Calmar null.
 * - `N >= 252`: habilita Calmar si `maxDrawdown < 0`.
 */
export function computeRiskAdjustedMetrics(
  dailyReturns: readonly number[],
  rfDaily: readonly number[] | number,
  options?: { minSessions?: number; lowSampleThreshold?: number }
): RiskAdjustedMetrics {
  const minSessions = options?.minSessions ?? 60;
  const lowSampleThreshold = options?.lowSampleThreshold ?? 126;
  const n = dailyReturns.length;

  let peak = 1;
  let wealth = 1;
  let maxDd = 0;
  for (const r of dailyReturns) {
    wealth *= 1 + r;
    if (wealth > peak) peak = wealth;
    if (peak > 0) {
      const dd = wealth / peak - 1;
      if (dd < maxDd) maxDd = dd;
    }
  }
  const maxDrawdown = n > 0 ? maxDd : null;
  const cagr = n >= SESSIONS_PER_YEAR && wealth > 0 ? Math.pow(wealth, SESSIONS_PER_YEAR / n) - 1 : null;

  if (n < minSessions) {
    return {
      observations: n,
      sampleStatus: "insufficient",
      lowSample: false,
      sharpe: null,
      sortino: null,
      calmar: null,
      annualizedVolatility: null,
      cagr,
      maxDrawdown,
      warning: `Muestra insuficiente (${n} ruedas): se requieren al menos ${minSessions}.`,
    };
  }

  const excess = dailyReturns.map((r, i) => r - (typeof rfDaily === "number" ? rfDaily : (rfDaily[i] ?? 0)));
  const avgExcess = mean(excess)!;
  const volDaily = stdev(excess);
  const volRetDaily = stdev(dailyReturns);
  const downsideSq = excess.reduce((s, e) => {
    const d = Math.min(e, 0);
    return s + d * d;
  }, 0);
  const downsideDev = Math.sqrt(downsideSq / n);
  const sqrtYear = Math.sqrt(SESSIONS_PER_YEAR);

  const sharpe = volDaily !== null && volDaily >= FLAT ? (avgExcess / volDaily) * sqrtYear : null;
  const sortino = downsideDev >= FLAT ? (avgExcess / downsideDev) * sqrtYear : null;
  const calmar =
    n >= SESSIONS_PER_YEAR && cagr !== null && maxDrawdown !== null && maxDrawdown < -FLAT
      ? cagr / Math.abs(maxDrawdown)
      : null;
  const annualizedVolatility = volRetDaily !== null ? volRetDaily * sqrtYear : null;

  const lowSample = n < lowSampleThreshold;
  const warnings: string[] = [];
  if (lowSample) warnings.push(`Muestra reducida (${n} ruedas < ${lowSampleThreshold}): interpretar con cautela.`);
  if (sharpe === null && volDaily !== null && volDaily < FLAT) {
    warnings.push("Desvío del exceso nulo: Sharpe indefinido.");
  }

  return {
    observations: n,
    sampleStatus: lowSample ? "low" : "ok",
    lowSample,
    sharpe,
    sortino,
    calmar,
    annualizedVolatility,
    cagr,
    maxDrawdown,
    warning: warnings.length > 0 ? warnings.join(" ") : null,
  };
}

export interface ReturnDecomposition {
  price: number;
  income: number;
  fx: number;
  /** Término cruzado explícito `(price + income) * fx` para que la suma sea exacta. */
  interaction: number;
  total: number;
}

/**
 * Descomposición algebraicamente exacta Precio / Renta / FX / Cruzado (RFC §4.5):
 * `(1 + r_px + r_inc)(1 + r_fx) - 1 = r_px + r_inc + r_fx + (r_px + r_inc) * r_fx`.
 */
export function decomposeReturnWithInteraction(
  priceReturn: number,
  incomeReturn: number,
  fxReturn: number
): ReturnDecomposition {
  const localTotal = priceReturn + incomeReturn;
  const interaction = localTotal * fxReturn;
  const total = (1 + localTotal) * (1 + fxReturn) - 1;
  return {
    price: priceReturn,
    income: incomeReturn,
    fx: fxReturn,
    interaction,
    total,
  };
}

export { chainFactors };
