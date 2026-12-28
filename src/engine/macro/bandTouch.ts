import { PREVIOUS_ELECTION, ELECTION } from "@/data/macro/election";
import type { BandProjector } from "@/engine/macro/bandProjection";
import { iterateMonthlySegments } from "@/engine/dcfEngine";
import { annualVolatilityPct } from "@/engine/macro/riskCarry";
import { subArgSessions } from "@/lib/calendarAR";
import type { MacroPoint } from "@/types/macro";

/**
 * Probabilidad de que el dólar oficial toque la banda en algún momento hasta cada vencimiento de futuros.
 *
 * Es la cuenta de una opción de barrera (primer toque). El dólar se mueve al azar con una volatilidad dada
 * y, en promedio, sigue la curva de futuros: esa es la parte implícita. Tocar no es lo mismo que terminar
 * arriba: cuenta también el que llega al techo y vuelve, así que da cerca del doble.
 *
 *   distancia(t) = ln(techo(t) / futuro(t)) + σ²t/2 − σ·W(t)      toca cuando llega a cero
 *
 * Entre un vencimiento y el siguiente la distancia media se une con una recta, y la probabilidad de haber
 * tocado en el medio sale del puente browniano: 1 − exp(−2·a·b / σ²Δt). Con un solo tramo es la fórmula
 * cerrada de siempre.
 */
export interface TouchNode {
  date: string;
  /** Dólar esperado ese día. */
  forward: number;
  barrier: number;
  /** Varianza acumulada desde hoy (σ² × años). */
  variance: number;
}

/** Puntos por desvío del tramo más corto, y tope de la grilla: con esto el error queda debajo de 0,01 puntos. */
const POINTS_PER_DEVIATION = 10;
const MAX_GRID = 700;
/** Más lejos que esto, en desvíos, no queda nada que sumar. */
const TAILS = 7;

const DAY_MS = 86_400_000;
const yearsBetween = (fromISO: string, toISO: string) => (Date.parse(toISO) - Date.parse(fromISO)) / DAY_MS / 365;

/** Probabilidad acumulada, de 0 a 1, de haber tocado la barrera hasta cada nodo. */
export function touchProbabilities(input: { spot: number; barrier: number; side: "techo" | "piso"; nodes: readonly TouchNode[] }): number[] {
  const { spot, barrier, side, nodes } = input;
  const sign = side === "techo" ? 1 : -1;
  const start = sign * Math.log(barrier / spot);
  if (start <= 0) return nodes.map(() => 1);

  const means = nodes.map((n) => sign * (Math.log(n.barrier / n.forward) + n.variance / 2));
  const steps = nodes.map((n, i) => n.variance - (nodes[i - 1]?.variance ?? 0));
  const top = Math.max(start, ...means) + TAILS * Math.sqrt(nodes.at(-1)?.variance ?? 0);
  const size = Math.min(MAX_GRID, Math.ceil((POINTS_PER_DEVIATION * top) / Math.sqrt(Math.min(...steps))));
  const width = top / size;
  const distance = (i: number) => (i + 0.5) * width;

  // Densidad de la distancia entre los caminos que todavía no tocaron.
  let alive: Array<{ at: number; weight: number }> = [{ at: start, weight: 1 }];
  let previousMean = start;
  return nodes.map((_, i) => {
    const variance = steps[i];
    const deviation = Math.sqrt(variance);
    const drift = means[i] - previousMean;
    previousMean = means[i];
    const next = new Float64Array(size);
    for (const { at, weight } of alive) {
      const center = at + drift;
      const from = Math.max(0, Math.floor((center - TAILS * deviation) / width));
      const until = Math.min(size - 1, Math.ceil((center + TAILS * deviation) / width));
      for (let j = from; j <= until; j++) {
        const to = distance(j);
        const z = (to - center) / deviation;
        next[j] += weight * Math.exp(-0.5 * z * z) * (1 - Math.exp((-2 * at * to) / variance));
      }
    }
    const scale = width / (deviation * Math.sqrt(2 * Math.PI));
    alive = [];
    // La densidad arranca de cero en la barrera con pendiente: es lo que la suma por puntos medios cuenta de más.
    let survival = (-next[0] * scale) / 12;
    next.forEach((value, j) => {
      const weight = value * scale;
      survival += weight;
      if (weight > 1e-14) alive.push({ at: distance(j), weight });
    });
    return Math.min(1, Math.max(0, 1 - survival));
  });
}

/** Volatilidad anual que rige desde una fecha, en %. */
export interface VolatilityStep {
  fromISO: string;
  pct: number;
}

/** Varianza acumulada entre dos fechas con una volatilidad que cambia de escalón. */
export function varianceUntil(steps: readonly VolatilityStep[], fromISO: string, untilISO: string): number {
  return steps.reduce((sum, { fromISO: own, pct }, i) => {
    const start = own > fromISO ? own : fromISO;
    const next = steps[i + 1]?.fromISO;
    const end = next !== undefined && next < untilISO ? next : untilISO;
    return end > start ? sum + (pct / 100) ** 2 * yearsBetween(start, end) : sum;
  }, 0);
}

export interface BandTouchRow {
  date: string;
  /** % de tocar el techo hasta ese día si el dólar se sigue moviendo como en el último año. */
  calm: number;
  /** Lo mismo si en las ruedas previas al voto se mueve como antes de la elección de 2025. */
  election: number;
  /**
   * % que hace falta ponerle al techo para que el promedio con el dólar del REM dé el futuro. No usa
   * volatilidad y mira solo dónde termina. null si falta el REM o si el REM ya está arriba del techo.
   */
  twoOutcomes: number | null;
}

export interface BandTouchReading {
  spot: MacroPoint;
  /** Volatilidad anual del último año, en %. */
  volatilityPct: number;
  /** Desde cuándo rige la volatilidad de 2025. */
  electionFromISO: string;
  rows: BandTouchRow[];
  /** La mayor probabilidad de tocar el piso entre los dos casos, hasta el último vencimiento. */
  floorPct: number;
}

/** Dólar de una fecha si sube lo que dice el REM desde `spot`, un A3500 con su fecha. null si falta algún mes. */
export function remDollar(spot: MacroPoint, untilISO: string, remPath: ReadonlyArray<{ month: string; devalMonthlyPct: number }>): number | null {
  const byMonth = new Map(remPath.map((m) => [m.month, m.devalMonthlyPct]));
  let value = spot[1];
  for (const { month, days, daysInMonth } of iterateMonthlySegments(spot[0], untilISO)) {
    const pct = byMonth.get(month);
    if (pct === undefined) return null;
    value *= Math.pow(1 + pct / 100, days / daysInMonth);
  }
  return value;
}

export function readBandTouch(input: {
  dollar: readonly MacroPoint[];
  band: BandProjector | null;
  futures: ReadonlyArray<{ maturityDate: string; settlement: number }>;
  remPath: ReadonlyArray<{ month: string; devalMonthlyPct: number }>;
}): BandTouchReading | null {
  const { dollar, band, futures, remPath } = input;
  const spot = dollar.at(-1);
  const today = spot && band?.at(spot[0]);
  const volatilityPct = annualVolatilityPct(dollar);
  if (!spot || !band || !today || !volatilityPct) return null;

  const contracts = [...futures]
    .filter((f) => f.maturityDate > spot[0] && f.settlement > 0)
    .sort((a, b) => a.maturityDate.localeCompare(b.maturityDate))
    .flatMap((f) => {
      const at = band.at(f.maturityDate);
      return at ? [{ date: f.maturityDate, forward: f.settlement, ceiling: at.ceiling, floor: at.floor }] : [];
    });
  if (contracts.length === 0) return null;

  const { pct, sessions } = PREVIOUS_ELECTION.volatility;
  const electionFromISO = subArgSessions(ELECTION.firstRound, sessions);
  const calmPath: VolatilityStep[] = [{ fromISO: spot[0], pct: volatilityPct }];
  const electionPath: VolatilityStep[] = electionFromISO > spot[0] ? [...calmPath, { fromISO: electionFromISO, pct }] : [{ fromISO: spot[0], pct }];
  const touch = (side: "techo" | "piso", path: readonly VolatilityStep[]) =>
    touchProbabilities({
      spot: spot[1],
      barrier: side === "techo" ? today.ceiling : today.floor,
      side,
      nodes: contracts.map((c) => ({
        date: c.date,
        forward: c.forward,
        barrier: side === "techo" ? c.ceiling : c.floor,
        variance: varianceUntil(path, spot[0], c.date),
      })),
    }).map((p) => p * 100);

  const calm = touch("techo", calmPath);
  const election = touch("techo", electionPath);
  return {
    spot,
    volatilityPct,
    electionFromISO,
    rows: contracts.map(({ date, forward, ceiling }, i) => {
      const rem = remDollar(spot, date, remPath);
      return {
        date,
        calm: calm[i],
        election: election[i],
        twoOutcomes: rem === null || rem >= ceiling ? null : Math.min(100, Math.max(0, ((forward - rem) / (ceiling - rem)) * 100)),
      };
    }),
    floorPct: Math.max(touch("piso", calmPath).at(-1)!, touch("piso", electionPath).at(-1)!),
  };
}
