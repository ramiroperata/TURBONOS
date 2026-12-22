/**
 * Prueba histórica de las señales de valor relativo: ¿seguirlas ganó plata después de costos?
 *
 * Sin mirar el futuro: el z-score usa solo ruedas anteriores, la señal se lee al cierre y se opera
 * al cierre de la rueda siguiente (así un último precio viejo que se corrige solo no cuenta como
 * ganancia). El resultado es retorno total: precio más cupones y amortizaciones cobrados.
 *
 * Contra el azar: el mismo número de operaciones, con igual dirección y duración, entrando en
 * fechas sorteadas. El promedio de ese sorteo ya incluye el devengamiento de estar en el bono que
 * más rinde, así que lo que se mide es si la señal eligió bien el momento.
 *
 * Los costos no entran acá: dependen del perfil del usuario y se restan al mostrar.
 */
import { diffCalendarDays } from "@/engine/dcfEngine";
import { buildBondTrack, type BondTrack } from "@/engine/bondTrack";
import type { HistoricalPricePoint } from "@/engine/relativeValueEngine";
import { LEGISLATION_THRESHOLDS } from "@/engine/marketSignalsEngine";
import type { BondCatalogItem } from "@/types/turbonos";

/** Mismo umbral con el que el panel marca un par como caro o barato. */
export const BACKTEST_ENTRY_Z = 1.5;
/** Si el spread no volvió a su media en este plazo, se cierra igual. */
export const BACKTEST_MAX_HOLD = 60;
export const BACKTEST_GRID_Z = [1.5, 2, 2.5] as const;
export const BACKTEST_GRID_WINDOWS = [60, 120, 252] as const;
/** Menos operaciones que estas, en total o en el tramo reciente, no permiten concluir nada. */
export const BACKTEST_MIN_TRADES = 10;
export const BACKTEST_MIN_RECENT_TRADES = 3;
/** Tramo reciente que tiene que haber ganado para dar la señal por vigente. */
export const BACKTEST_RECENT_YEARS = 2;
/** Tasa de falsos positivos admitida sobre el conjunto de pares mirados. */
export const BACKTEST_FDR = 0.1;
const PLACEBO_RUNS = 1000;
const MIN_WINDOW_OBS = 20;

export interface BacktestLeg {
  ticker: string;
  /** Coeficiente de su TIR en el spread: + si el spread sube cuando este bono se abarata. */
  yieldCoef: number;
}

export interface BacktestTrade {
  entryDate: string;
  exitDate: string;
  sessions: number;
  /** Posición por cada 1 comprado: + compra, − venta. */
  weights: Record<string, number>;
  entryZ: number;
  /** Retorno total sin costos, en % de lo comprado. */
  grossPct: number;
  reason: "mean" | "time";
}

export interface BacktestGridCell {
  entryZ: number;
  windowDays: number;
  trades: number;
  avgGrossPct: number | null;
  /** Suma media de |peso| de las patas: multiplica al costo por punta, ida y vuelta. */
  avgTurnover: number | null;
}

export interface SignalBacktest {
  from: string;
  to: string;
  sessions: number;
  /** Se puede hacer rotando tenencia (sin vender en corto). */
  isSwitch: boolean;
  trades: BacktestTrade[];
  /** Señal abierta al final de la muestra: no se cuenta como operación. */
  openTrade: Pick<BacktestTrade, "entryDate" | "weights" | "entryZ"> | null;
  /** Promedio por operación de las entradas al azar, sin costos. */
  placeboAvgPct: number | null;
  /** Fracción de sorteos que igualó o superó a la señal. */
  pValue: number | null;
  grid: BacktestGridCell[];
}

/** z-score móvil con las `windowDays` observaciones anteriores (sin incluir la actual). */
export function rollingZScores(values: number[], windowDays: number): Array<number | null> {
  const minObs = Math.max(MIN_WINDOW_OBS, windowDays / 2);
  // Centrar evita perder precisión al restar sumas de cuadrados grandes.
  const c = values[0] ?? 0;
  let sum = 0;
  let sq = 0;
  return values.map((v, i) => {
    if (i > 0) {
      sum += values[i - 1] - c;
      sq += (values[i - 1] - c) ** 2;
    }
    if (i > windowDays) {
      sum -= values[i - 1 - windowDays] - c;
      sq -= (values[i - 1 - windowDays] - c) ** 2;
    }
    const n = Math.min(i, windowDays);
    if (n < minObs) return null;
    const mean = sum / n;
    const variance = (sq - n * mean * mean) / (n - 1);
    return variance > 1e-9 ? (v - c - mean) / Math.sqrt(variance) : null;
  });
}

interface PreparedLeg {
  coef: number;
  ticker: string;
  track: BondTrack[];
}

/** Ruedas en común con precio en todas las patas. */
function prepareLegs(params: {
  points: Array<{ date: string; value: number }>;
  legs: BacktestLeg[];
  tracks: Record<string, ReadonlyMap<string, BondTrack>>;
}): { dates: string[]; values: number[]; legs: PreparedLeg[] } | null {
  const { legs, tracks } = params;
  if (legs.some((l) => !tracks[l.ticker])) return null;
  const points = params.points.filter((p) => legs.every((l) => tracks[l.ticker].has(p.date)));
  return {
    dates: points.map((p) => p.date),
    values: points.map((p) => p.value),
    legs: legs.map((l) => ({
      coef: l.yieldCoef,
      ticker: l.ticker,
      track: points.map((p) => tracks[l.ticker].get(p.date) as BondTrack),
    })),
  };
}

type Prepared = NonNullable<ReturnType<typeof prepareLegs>>;

/**
 * Pesos por 1 comprado. Rotación: se vende uno y se compra el otro por igual monto. El resto se
 * arma neutral a movimientos paralelos: cada pata pesa la inversa de su duration.
 */
function weightsAt(p: Prepared, i: number, side: 1 | -1, isSwitch: boolean): number[] | null {
  const raw = p.legs.map((l) => (side * l.coef) / (isSwitch ? Math.abs(l.coef) : l.track[i].duration));
  const long = raw.reduce((a, w) => a + Math.max(0, w), 0);
  return raw.every(Number.isFinite) && long > 0 ? raw.map((w) => w / long) : null;
}

/** Retorno total de la posición abierta en `i` y cerrada en `j`, en % de lo comprado. */
function grossReturnPct(p: Prepared, weights: number[], i: number, j: number): number {
  return (
    100 *
    p.legs.reduce((sum, l, k) => {
      const a = l.track[i];
      const b = l.track[j];
      return sum + weights[k] * ((b.price + b.collected - a.collected) / a.price - 1);
    }, 0)
  );
}

interface RawTrade {
  i: number;
  j: number;
  side: 1 | -1;
  z: number;
  reason: BacktestTrade["reason"];
}

/** Entra al superar el umbral, sale al volver a la media o por plazo. Ejecuta en la rueda siguiente. */
export function simulateMeanReversion(
  z: Array<number | null>,
  entryZ: number,
  maxHold = BACKTEST_MAX_HOLD
): { closed: RawTrade[]; open: Omit<RawTrade, "j" | "reason"> | null } {
  const closed: RawTrade[] = [];
  let open: Omit<RawTrade, "j" | "reason"> | null = null;
  for (let t = 0; t < z.length - 1; t++) {
    const zt = z[t];
    if (open) {
      if (t < open.i) continue;
      const reverted = zt !== null && zt * open.side <= 0;
      if (reverted || t + 1 - open.i >= maxHold) {
        closed.push({ ...open, j: t + 1, reason: reverted ? "mean" : "time" });
        open = null;
      }
    } else if (zt !== null && Math.abs(zt) >= entryZ) {
      open = { i: t + 1, side: zt > 0 ? 1 : -1, z: zt };
    }
  }
  return { closed, open };
}

/** Generador determinístico (mulberry32): el sorteo da siempre el mismo resultado. */
function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const yearsBefore = (iso: string, years: number) => `${Number(iso.slice(0, 4)) - years}${iso.slice(4)}`;
const avg = (xs: number[]) => xs.reduce((a, x) => a + x, 0) / xs.length;

export function backtestSpread(params: {
  points: Array<{ date: string; value: number }>;
  legs: BacktestLeg[];
  /** Series por ticker de catálogo (ver buildBondTrack). */
  tracks: Record<string, ReadonlyMap<string, BondTrack>>;
  windowDays: number;
  isSwitch: boolean;
}): SignalBacktest | null {
  const { windowDays, isSwitch } = params;
  const p = prepareLegs(params);
  if (!p || p.dates.length < windowDays) return null;

  const run = (z: Array<number | null>, entryZ: number) =>
    simulateMeanReversion(z, entryZ).closed.flatMap((t) => {
      const weights = weightsAt(p, t.i, t.side, isSwitch);
      return weights ? [{ ...t, weights, grossPct: grossReturnPct(p, weights, t.i, t.j) }] : [];
    });

  const z = rollingZScores(p.values, windowDays);
  const raw = run(z, BACKTEST_ENTRY_Z);
  const { open } = simulateMeanReversion(z, BACKTEST_ENTRY_Z);
  const byTicker = (weights: number[]) => Object.fromEntries(p.legs.map((l, k) => [l.ticker, weights[k]]));

  let placeboAvgPct: number | null = null;
  let pValue: number | null = null;
  const firstTradable = z.findIndex((v) => v !== null) + 1;
  if (raw.length > 0 && firstTradable > 0) {
    const actual = avg(raw.map((t) => t.grossPct));
    const random = seededRandom(20260904);
    const runs: number[] = [];
    for (let r = 0; r < PLACEBO_RUNS; r++) {
      const rets = raw.flatMap((t) => {
        const hold = t.j - t.i;
        const i = firstTradable + Math.floor(random() * (p.dates.length - hold - firstTradable));
        const weights = weightsAt(p, i, t.side, isSwitch);
        return weights ? [grossReturnPct(p, weights, i, i + hold)] : [];
      });
      if (rets.length > 0) runs.push(avg(rets));
    }
    placeboAvgPct = avg(runs);
    pValue = (1 + runs.filter((x) => x >= actual).length) / (runs.length + 1);
  }

  const openWeights = open ? weightsAt(p, open.i, open.side, isSwitch) : null;
  return {
    from: p.dates[0],
    to: p.dates[p.dates.length - 1],
    sessions: p.dates.length,
    isSwitch,
    trades: raw.map((t) => ({
      entryDate: p.dates[t.i],
      exitDate: p.dates[t.j],
      sessions: t.j - t.i,
      weights: byTicker(t.weights),
      entryZ: t.z,
      grossPct: t.grossPct,
      reason: t.reason,
    })),
    openTrade: open && openWeights ? { entryDate: p.dates[open.i], weights: byTicker(openWeights), entryZ: open.z } : null,
    placeboAvgPct,
    pValue,
    grid: BACKTEST_GRID_WINDOWS.flatMap((w) => {
      const zw = rollingZScores(p.values, w);
      return BACKTEST_GRID_Z.map((entryZ): BacktestGridCell => {
        const trades = run(zw, entryZ);
        return {
          entryZ,
          windowDays: w,
          trades: trades.length,
          avgGrossPct: trades.length > 0 ? avg(trades.map((t) => t.grossPct)) : null,
          avgTurnover:
            trades.length > 0 ? avg(trades.map((t) => t.weights.reduce((a, x) => a + Math.abs(x), 0))) : null,
        };
      });
    }),
  };
}

/** Costo de abrir y cerrar, en % de lo comprado: comisión por punta más media punta de cada bono. */
export function roundTripCostPct(
  weights: Record<string, number>,
  oneWayBps: number,
  halfSpreadBps: Record<string, number>
): number {
  return Object.entries(weights).reduce(
    (sum, [tk, w]) => sum + (2 * Math.abs(w) * (oneWayBps + (halfSpreadBps[tk] ?? 0))) / 100,
    0
  );
}

/**
 * proven: ganó, no por azar y sigue ganando · faded: ganó en el total pero no en los últimos dos
 * años · costs: los costos se comen la ganancia · chance: no se distingue del azar.
 */
export type BacktestVerdict = "proven" | "faded" | "chance" | "costs" | "few" | "nodata";

export interface BacktestSummary {
  verdict: BacktestVerdict;
  trades: number;
  avgNetPct: number | null;
  winRatePct: number | null;
  worstNetPct: number | null;
  /** Retorno neto anualizado simple sobre los días en posición. */
  netPerYearPct: number | null;
  /** Lo mismo, solo con las entradas de los últimos dos años. */
  recent: { trades: number; avgNetPct: number | null };
  /** Combinaciones de ventana y umbral que ganaron después de costos. */
  gridWins: number;
  gridCells: number;
  nets: number[];
}

/** Resume con los costos del usuario. `significant` sale de comparar todos los pares juntos. */
export function summarizeBacktest(
  bt: SignalBacktest | null | undefined,
  oneWayBps: number,
  halfSpreadBps: Record<string, number>,
  significant: boolean
): BacktestSummary {
  const nets = (bt?.trades ?? []).map((t) => t.grossPct - roundTripCostPct(t.weights, oneWayBps, halfSpreadBps));
  if (!bt || nets.length === 0) {
    return {
      verdict: "nodata", trades: 0, avgNetPct: null, winRatePct: null, worstNetPct: null,
      netPerYearPct: null, recent: { trades: 0, avgNetPct: null }, gridWins: 0, gridCells: 0, nets,
    };
  }
  const avgNetPct = avg(nets);
  const cut = yearsBefore(bt.to, BACKTEST_RECENT_YEARS);
  const recentNets = nets.filter((_, i) => bt.trades[i].entryDate >= cut);
  const recentAvg = recentNets.length > 0 ? avg(recentNets) : null;
  const days = bt.trades.reduce((a, t) => a + diffCalendarDays(t.entryDate, t.exitDate), 0);
  const halfAvg = avg(Object.keys(bt.trades[0].weights).map((tk) => halfSpreadBps[tk] ?? 0));
  const cells = bt.grid.filter((c) => c.avgGrossPct !== null && c.avgTurnover !== null);
  return {
    verdict:
      nets.length < BACKTEST_MIN_TRADES
        ? "few"
        : avgNetPct <= 0
          ? "costs"
          : !significant
            ? "chance"
            : recentAvg === null || recentNets.length < BACKTEST_MIN_RECENT_TRADES
              ? "few"
              : recentAvg > 0
                ? "proven"
                : "faded",
    trades: nets.length,
    avgNetPct,
    winRatePct: (100 * nets.filter((x) => x > 0).length) / nets.length,
    worstNetPct: Math.min(...nets),
    netPerYearPct: days > 0 ? (nets.reduce((a, x) => a + x, 0) * 365) / days : null,
    recent: { trades: recentNets.length, avgNetPct: recentAvg },
    gridWins: cells.filter(
      (c) => (c.avgGrossPct as number) - (2 * (c.avgTurnover as number) * (oneWayBps + halfAvg)) / 100 > 0
    ).length,
    gridCells: cells.length,
    nets,
  };
}

/**
 * Benjamini-Hochberg: mirando una docena de pares, alguno da bien por casualidad. Devuelve cuáles
 * siguen siendo significativos controlando la tasa de falsos positivos del conjunto.
 */
export function significantAfterMultipleTests(
  pValues: Record<string, number | null>,
  fdr = BACKTEST_FDR
): Set<string> {
  const ranked = Object.entries(pValues)
    .filter((e): e is [string, number] => e[1] !== null)
    .sort((a, b) => a[1] - b[1]);
  let last = -1;
  ranked.forEach(([, pv], i) => {
    if (pv <= (fdr * (i + 1)) / ranked.length) last = i;
  });
  return new Set(ranked.slice(0, last + 1).map(([id]) => id));
}

/** Rendimiento anual (%) de un tramo, sin costos. */
export interface RotationPeriod {
  from: string;
  years: number;
  /** Rotaciones hechas en el tramo: cada una vende un bono y compra el otro. */
  switches: number;
  rulePct: number;
  nyPct: number;
  argPct: number;
}

/** Demora de la prueba de sensibilidad: si ahí la ventaja se pierde, dependía de agarrar el día justo. */
export const ROTATION_LATE_SESSIONS = 3;

/** La regla fija del semáforo, probada como rotación permanente entre las dos leyes. */
export interface RotationBacktest {
  full: RotationPeriod;
  recent: RotationPeriod | null;
  /** Lo mismo ejecutando ROTATION_LATE_SESSIONS ruedas después de la señal, no en la siguiente. */
  late: { full: RotationPeriod; recent: RotationPeriod | null };
}

/**
 * Tener siempre uno de los dos bonos: Ley ARG desde que el spread toca el umbral alto, Ley NY desde
 * que toca el bajo. Hasta la primera señal, mitad y mitad. Se opera al cierre siguiente.
 */
export function backtestRotationRule(params: {
  ny: ReadonlyMap<string, BondTrack>;
  arg: ReadonlyMap<string, BondTrack>;
  toArgBps?: number;
  toNyBps?: number;
}): RotationBacktest | null {
  const { ny, arg, toArgBps = LEGISLATION_THRESHOLDS.toArgBps, toNyBps = LEGISLATION_THRESHOLDS.toNyBps } = params;
  const dates = [...ny.keys()].filter((d) => arg.has(d)).sort();
  if (dates.length < 2) return null;
  const at = (m: ReadonlyMap<string, BondTrack>, i: number) => m.get(dates[i]) as BondTrack;
  const growth = (m: ReadonlyMap<string, BondTrack>, i: number) =>
    (at(m, i + 1).price + at(m, i + 1).collected - at(m, i).collected) / at(m, i).price;

  const run = (start: number, delay: number): RotationPeriod => {
    let held: "ny" | "arg" | null = null;
    let switches = 0;
    let rule = 1;
    let holdNy = 1;
    let holdArg = 1;
    for (let i = start; i < dates.length - 1; i++) {
      if (i - delay >= start) {
        const spread = (at(arg, i - delay).yieldPct - at(ny, i - delay).yieldPct) * 100;
        const target: "ny" | "arg" | null = spread >= toArgBps ? "arg" : spread <= toNyBps ? "ny" : held;
        if (target !== held) {
          if (held !== null) switches++;
          held = target;
        }
      }
      const gNy = growth(ny, i);
      const gArg = growth(arg, i);
      rule *= held === "ny" ? gNy : held === "arg" ? gArg : (gNy + gArg) / 2;
      holdNy *= gNy;
      holdArg *= gArg;
    }
    const years = Math.max(1, diffCalendarDays(dates[start], dates[dates.length - 1])) / 365;
    const annual = (x: number) => (Math.pow(x, 1 / years) - 1) * 100;
    return { from: dates[start], years, switches, rulePct: annual(rule), nyPct: annual(holdNy), argPct: annual(holdArg) };
  };

  const cut = yearsBefore(dates[dates.length - 1], BACKTEST_RECENT_YEARS);
  const recentStart = dates.findIndex((d) => d >= cut);
  const both = (delay: number) => ({
    full: run(0, delay),
    recent: recentStart > 0 && recentStart < dates.length - 20 ? run(recentStart, delay) : null,
  });
  return { ...both(1), late: both(ROTATION_LATE_SESSIONS) };
}

/** Ventaja anual (pp) de la regla sobre la mejor de las dos tenencias quietas, después de costos. */
export function rotationNetEdgePct(
  p: RotationPeriod,
  oneWayBps: number,
  halfSpreadsBps: [number, number]
): number {
  const perSwitch = (2 * oneWayBps + halfSpreadsBps[0] + halfSpreadsBps[1]) / 10_000;
  const net = ((1 + p.rulePct / 100) * Math.pow(1 - perSwitch, p.switches / p.years) - 1) * 100;
  return net - Math.max(p.nyPct, p.argPct);
}

export interface SignalEvidence {
  /** Prueba de la señal de z-score. */
  zScore: SignalBacktest;
  /** Significativa después de corregir por mirar todos los pares a la vez. */
  significant: boolean;
  /** Regla fija del semáforo; solo en los pares de legislación. */
  rotation: RotationBacktest | null;
}

/** Coeficientes de TIR de cada spread, por categoría. Las patas siguen el orden de `legs`. */
const YIELD_COEFS: Record<string, number[]> = {
  legislation: [-1, 1],
  parity_ratio: [-1, 1],
  butterfly: [1, -2, 1],
};

/** Prueba todos los spreads de TIR del panel. Los que no son operables con estos bonos no entran. */
export function computeSignalEvidence(params: {
  series: Array<{ id: string; category: string; legs: string[] }>;
  /** Cierres en especie D por ticker de Data912 (AL30D…). */
  pricesByTicker: Record<string, HistoricalPricePoint[]>;
  catalogByTicker: Record<string, BondCatalogItem>;
  windowDays: number;
}): Record<string, SignalEvidence> {
  const { series, pricesByTicker, catalogByTicker, windowDays } = params;
  const tracks: Record<string, Map<string, BondTrack>> = {};
  const trackOf = (tk: string) =>
    (tracks[tk] ??= catalogByTicker[tk]
      ? // Sin operaciones ese día, el cierre es un precio viejo: no se podía operar ahí.
        buildBondTrack(catalogByTicker[tk], (pricesByTicker[`${tk}D`] ?? []).filter((p) => p.volume !== 0))
      : new Map());

  const results: Record<string, Omit<SignalEvidence, "significant">> = {};
  for (const { id, category, legs } of series) {
    const coefs = YIELD_COEFS[category];
    if (!coefs || coefs.length !== legs.length) continue;
    const maps = legs.map(trackOf);
    const points = [...maps[0].keys()]
      .filter((d) => maps.every((m) => m.has(d)))
      .sort()
      .map((date) => ({
        date,
        value: 100 * maps.reduce((sum, m, k) => sum + coefs[k] * (m.get(date) as BondTrack).yieldPct, 0),
      }));
    const zScore = backtestSpread({
      points,
      legs: legs.map((ticker, k) => ({ ticker, yieldCoef: coefs[k] })),
      tracks,
      windowDays,
      isSwitch: category === "legislation",
    });
    if (!zScore) continue;
    results[id] = {
      zScore,
      rotation: category === "legislation" ? backtestRotationRule({ ny: maps[0], arg: maps[1] }) : null,
    };
  }
  const significant = significantAfterMultipleTests(
    Object.fromEntries(Object.entries(results).map(([id, r]) => [id, r.zScore.pValue]))
  );
  return Object.fromEntries(
    Object.entries(results).map(([id, r]) => [id, { ...r, significant: significant.has(id) }])
  );
}
