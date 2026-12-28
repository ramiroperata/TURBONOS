/**
 * Simulación Monte Carlo de trayectorias patrimoniales con aportes y retiros periódicos.
 * Soporta bootstrap circular por bloques (preserva colas gruesas y agrupamiento de volatilidad)
 * y modelo paramétrico log-normal. Módulo puro, sin React, Next, red ni variables de entorno.
 */
import { mean, stdev } from "@/engine/portfolio/stats";
import { finiteOrNull } from "@/engine/research/stats";
import type { MonteCarloConfig, MonteCarloPathPoint, MonteCarloResult, ResearchContributionFreq } from "@/types/research";

export const MIN_MC_OBS = 60;
export const LOW_MC_OBS = 126;
export const DAYS_PER_MONTH = 21;
const MONTHS_PER_YEAR = 12;
const DEFAULT_SEED = 20261227;
const DEFAULT_BLOCK_SIZE = 21;

export const DEFAULT_MONTE_CARLO_CONFIG: MonteCarloConfig = {
  method: "block_bootstrap",
  horizonYears: 10,
  simulations: 1000,
  blockSize: DEFAULT_BLOCK_SIZE,
  targetCapital: null,
  seed: DEFAULT_SEED,
};

/** Generador pseudoaleatorio determinístico Mulberry32. */
function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Normal estándar por Box-Muller. */
function boxMuller(rand: () => number): () => number {
  let spare: number | null = null;
  return () => {
    if (spare !== null) {
      const value = spare;
      spare = null;
      return value;
    }
    const u1 = Math.max(rand(), 1e-12);
    const u2 = rand();
    const mag = Math.sqrt(-2 * Math.log(u1));
    spare = mag * Math.sin(2 * Math.PI * u2);
    return mag * Math.cos(2 * Math.PI * u2);
  };
}

function quantile(sorted: Float64Array, p: number): number {
  const n = sorted.length;
  if (n === 0) return 0;
  if (n === 1) return sorted[0];
  const pos = (n - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function isFlowMonth(month: number, freq: ResearchContributionFreq): boolean {
  if (freq === "none") return false;
  if (freq === "monthly") return true;
  if (freq === "quarterly") return month % 3 === 0;
  return month % 12 === 0;
}

export interface MonteCarloInput {
  dailyReturns: readonly number[];
  initialCapital: number;
  periodicContribution: number;
  contributionFreq: ResearchContributionFreq;
  config: MonteCarloConfig;
}

/** null si la muestra, el capital, el horizonte o la cantidad de simulaciones no alcanzan. */
export function runMonteCarlo(input: MonteCarloInput): MonteCarloResult | null {
  const { dailyReturns, initialCapital, periodicContribution, contributionFreq, config } = input;
  const obs = dailyReturns.length;
  const horizonYears = Math.round(config.horizonYears);
  const simulations = Math.round(config.simulations);
  if (obs < MIN_MC_OBS || !(initialCapital > 0) || horizonYears < 1 || simulations < 50) return null;

  const totalMonths = horizonYears * MONTHS_PER_YEAR;
  const blockSize = Math.max(1, Math.min(Math.round(config.blockSize ?? DEFAULT_BLOCK_SIZE), obs));
  const seed = config.seed ?? DEFAULT_SEED;
  const rand = mulberry32(seed);
  const normal = boxMuller(rand);
  const flowAmount = contributionFreq === "none" ? 0 : periodicContribution;

  let muLog = 0;
  let sdLog = 0;
  if (config.method === "parametric") {
    const logs = dailyReturns.filter((r) => Number.isFinite(r) && r > -0.999999).map((r) => Math.log(1 + r));
    if (logs.length < MIN_MC_OBS) return null;
    muLog = mean(logs) ?? 0;
    sdLog = stdev(logs) ?? 0;
  }

  // Matriz por mes para calcular percentiles sin reordenar objetos.
  const monthlyValues: Float64Array[] = Array.from({ length: totalMonths + 1 }, () => new Float64Array(simulations));
  const finalCagrs = new Float64Array(simulations);
  const maxDrawdowns = new Float64Array(simulations);
  let gainCount = 0;
  let depletionCount = 0;
  let targetCount = 0;
  const targetCapital = config.targetCapital !== undefined && config.targetCapital !== null && config.targetCapital > 0 ? config.targetCapital : null;

  let plannedNet = initialCapital;
  const contributedByMonth = new Float64Array(totalMonths + 1);
  contributedByMonth[0] = initialCapital;
  for (let m = 1; m <= totalMonths; m++) {
    if (isFlowMonth(m, contributionFreq)) plannedNet += flowAmount;
    contributedByMonth[m] = Math.max(0, plannedNet);
  }
  const gainThreshold = Math.max(0, plannedNet);

  for (let s = 0; s < simulations; s++) {
    let value = initialCapital;
    let twr = 1;
    let peakTwr = 1;
    let maxDd = 0;
    let depleted = false;
    let blockIdx = Math.floor(rand() * obs);
    let blockPos = 0;
    monthlyValues[0][s] = initialCapital;

    for (let m = 1; m <= totalMonths; m++) {
      for (let d = 0; d < DAYS_PER_MONTH; d++) {
        let dayFactor: number;
        if (config.method === "parametric") {
          dayFactor = Math.exp(muLog + sdLog * normal());
        } else {
          if (blockPos >= blockSize) {
            blockIdx = Math.floor(rand() * obs);
            blockPos = 0;
          }
          const r = dailyReturns[(blockIdx + blockPos) % obs];
          blockPos += 1;
          dayFactor = Number.isFinite(r) && r > -1 ? 1 + r : 0;
        }
        twr *= dayFactor;
        if (twr > peakTwr) peakTwr = twr;
        if (peakTwr > 0) {
          const dd = twr / peakTwr - 1;
          if (dd < maxDd) maxDd = dd;
        }
        value *= dayFactor;
      }

      if (isFlowMonth(m, contributionFreq) && !depleted && flowAmount !== 0) {
        const applied = Math.max(flowAmount, -value);
        value += applied;
        if (value <= 0) {
          value = 0;
          depleted = true;
        }
      }
      monthlyValues[m][s] = value;
    }

    finalCagrs[s] = twr > 0 ? twr ** (1 / horizonYears) - 1 : -1;
    maxDrawdowns[s] = maxDd;
    if (value > gainThreshold) gainCount += 1;
    if (depleted) depletionCount += 1;
    if (targetCapital !== null && value >= targetCapital) targetCount += 1;
  }

  const path: MonteCarloPathPoint[] = monthlyValues.map((col, month) => {
    col.sort();
    return {
      month,
      year: month / MONTHS_PER_YEAR,
      p5: quantile(col, 0.05),
      p25: quantile(col, 0.25),
      p50: quantile(col, 0.5),
      p75: quantile(col, 0.75),
      p95: quantile(col, 0.95),
      contributed: contributedByMonth[month],
    };
  });

  finalCagrs.sort();
  maxDrawdowns.sort();
  const last = path[totalMonths];
  const probGain = gainCount / simulations;
  const probDepletion = depletionCount / simulations;

  const warnings: string[] = [];
  if (obs < LOW_MC_OBS) {
    warnings.push(`Muestra corta (${obs} ruedas): las simulaciones dependen demasiado de un período breve.`);
  }
  if (flowAmount < 0 && probDepletion > 0) {
    warnings.push("En una parte de los escenarios los retiros agotan el capital antes del horizonte elegido.");
  }

  return {
    config: { ...config, horizonYears, simulations, blockSize, targetCapital, seed },
    observations: obs,
    path,
    finalP5: last.p5,
    finalP25: last.p25,
    finalP50: last.p50,
    finalP75: last.p75,
    finalP95: last.p95,
    netContributed: plannedNet,
    cagrP5: finiteOrNull(quantile(finalCagrs, 0.05)),
    cagrP50: finiteOrNull(quantile(finalCagrs, 0.5)),
    cagrP95: finiteOrNull(quantile(finalCagrs, 0.95)),
    maxDrawdownP50: finiteOrNull(quantile(maxDrawdowns, 0.5)) ?? 0,
    maxDrawdownP95: finiteOrNull(quantile(maxDrawdowns, 0.05)) ?? 0,
    probGain,
    probLoss: 1 - probGain,
    probDepletion,
    probTarget: targetCapital !== null ? targetCount / simulations : null,
    warnings,
  };
}
