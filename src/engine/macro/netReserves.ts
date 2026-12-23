import { shiftMonth } from "@/engine/macro/months";
import { lastOnOrBefore } from "@/engine/macro/points";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import type { MacroPoint } from "@/types/macro";

/**
 * Reservas netas y supernetas, con la planilla oficial de reservas y liquidez que el BCRA manda al
 * FMI todos los meses. Todo en millones de dólares.
 *
 *   netas      = brutas − encajes − swaps − REPO y organismos − otras cuentas
 *   supernetas = netas − depósitos del Tesoro − BOPREAL
 *
 * Se resta lo que el BCRA debe en moneda extranjera y vence en los próximos 12 meses. No se resta
 * lo que el FMI le prestó al Tesoro: es deuda del Tesoro. Por eso no es la cuenta del FMI.
 */

/** Lo que dice la planilla de un mes, columna de las autoridades monetarias. Los drenajes, en positivo. */
export interface ReservesTemplate {
  /** A. Activos de reserva oficiales. */
  brutas: number;
  /** II.1. Préstamos, títulos y depósitos en moneda extranjera, capital e intereses. */
  prestamosYDepositos: number;
  /** De II.1, lo que vence en los próximos 3 meses. */
  prestamosYDepositos3m: number;
  /** II.2. Posiciones a término, con la punta a término de los swaps de monedas. */
  swaps: number;
  /** II.3. Otros: casi todo, REPO. */
  otros: number;
  /** Lo que la nota (c) detalla de II.1. */
  encajes: number;
  tesoro: number;
  organismos: number;
  otrasCuentas: number;
}

/** Qué se resta de las brutas. Los tres primeros más `otras` llevan a las netas; los otros dos, a las supernetas. */
export type DeductionKey = "encajes" | "swap" | "repo" | "otras" | "tesoro" | "bopreal";
export const NET_KEYS = ["encajes", "swap", "repo", "otras"] as const satisfies readonly DeductionKey[];
export const SUPER_KEYS = ["tesoro", "bopreal"] as const satisfies readonly DeductionKey[];

export interface NetReserves {
  brutas: number;
  /** En positivo: lo que se resta. */
  parts: Record<DeductionKey, number>;
  netas: number;
  supernetas: number;
}

const round = (value: number) => Math.round(value * 100) / 100;

function net(brutas: number, parts: Record<DeductionKey, number>): NetReserves {
  const netas = brutas - NET_KEYS.reduce((sum, key) => sum + parts[key], 0);
  return { brutas, parts, netas: round(netas), supernetas: round(netas - parts.tesoro - parts.bopreal) };
}

/**
 * Reparte la planilla. El BOPREAL no tiene renglón propio: es lo que queda de II.1 después de restar
 * todo lo que detalla la nota (c). Lanza si las partes suman más que el total.
 *
 * Lo de los organismos es de corto plazo y la nota puede nombrar más de lo que entra en el cuadro: en
 * noviembre de 2026 dice US$ 702,73 M y hasta tres meses sólo quedan US$ 130,42 M después de encajes,
 * Tesoro y otras cuentas. Se resta lo que entra. Lo que vence después es BOPREAL: ese mes, dos cuotas
 * iguales de capital y los intereses de las Series 1 y 4, al centavo.
 */
export function splitTemplate(t: ReservesTemplate): NetReserves {
  const shortTermRoom = Math.max(0, t.prestamosYDepositos3m - t.encajes - t.tesoro - t.otrasCuentas);
  const organismos = Math.min(t.organismos, shortTermRoom);
  const bopreal = t.prestamosYDepositos - t.encajes - t.tesoro - organismos - t.otrasCuentas;
  if (bopreal < -1) throw new Error("La nota (c) suma más que el renglón II.1");
  return net(t.brutas, {
    encajes: t.encajes,
    swap: t.swaps,
    repo: round(t.otros + organismos),
    otras: t.otrasCuentas,
    tesoro: t.tesoro,
    bopreal: Math.max(0, round(bopreal)),
  });
}

/** Series mensuales de la planilla, en el mismo orden que la cuenta. */
export const TEMPLATE_SERIES = {
  encajes: "planilla-encajes",
  swap: "planilla-swap",
  repo: "planilla-repo",
  otras: "planilla-otras",
  tesoro: "planilla-tesoro",
  bopreal: "planilla-bopreal",
} as const satisfies Record<DeductionKey, string>;

export interface DatedNetReserves extends NetReserves {
  date: string;
}

/** Los meses que ya publicó el BCRA, del más viejo al más nuevo. */
export function listTemplates(series: MacroSeriesPoints): DatedNetReserves[] {
  const byKey = Object.entries(TEMPLATE_SERIES).map(([key, id]) => [key, new Map(series[id])] as const);
  return series["planilla-brutas"].flatMap(([date, brutas]) => {
    const parts: Partial<Record<DeductionKey, number>> = {};
    for (const [key, points] of byKey) {
      const value = points.get(date);
      if (value === undefined) return [];
      parts[key as DeductionKey] = value;
    }
    return [{ date, ...net(brutas, parts as Record<DeductionKey, number>) }];
  });
}

/**
 * Estimación por día después de la última planilla. Las reservas, los encajes y los depósitos del
 * Tesoro salen por día; el resto se arrastra de la planilla, con el swap al yuan de cada fecha.
 */
export function estimateAfter(last: DatedNetReserves, series: MacroSeriesPoints): DatedNetReserves[] {
  const encajes = new Map(series["encajes-dolares"]);
  const tesoro = new Map(series["tesoro-dolares"]);
  const a3500 = new Map(series["dolar-oficial"]);
  const yuanThen = lastOnOrBefore(series.yuan, last.date)?.[1];
  return series.reservas.flatMap(([date, brutas]) => {
    const [bank, treasury, rate] = [encajes.get(date), tesoro.get(date), a3500.get(date)];
    if (date <= last.date || bank === undefined || treasury === undefined || !rate) return [];
    const yuanNow = lastOnOrBefore(series.yuan, date)?.[1];
    // Más yuanes por dólar: el mismo swap vale menos dólares.
    const swap = yuanThen && yuanNow ? last.parts.swap * (yuanThen / yuanNow) : last.parts.swap;
    return [{ date, ...net(brutas, { ...last.parts, encajes: bank, tesoro: round(treasury / rate), swap: round(swap) }) }];
  });
}

export interface CarryError {
  /** La mitad de las veces la diferencia fue menor. */
  typical: number;
  max: number;
}

/**
 * Cuánto se puede equivocar la estimación: cuánto cambió entre planillas lo que se arrastra, con la
 * misma cantidad de meses de atraso. null si no hay al menos seis casos.
 */
export function measureCarryError(
  templates: readonly DatedNetReserves[],
  monthsBehind: number
): { netas: CarryError; supernetas: CarryError; cases: number } | null {
  const byMonth = new Map(templates.map((t) => [t.date.slice(0, 7), t]));
  const carried = { netas: [] as number[], supernetas: [] as number[] };
  for (const now of templates) {
    const then = byMonth.get(shiftMonth(now.date.slice(0, 7), -monthsBehind));
    if (!then) continue;
    const change = (key: DeductionKey) => now.parts[key] - then.parts[key];
    const netas = change("swap") + change("repo") + change("otras");
    carried.netas.push(Math.abs(netas));
    carried.supernetas.push(Math.abs(netas + change("bopreal")));
  }
  if (carried.netas.length < 6) return null;
  const summarize = (errors: number[]): CarryError => {
    const sorted = [...errors].sort((a, b) => a - b);
    const middle = sorted.length / 2;
    return {
      typical: Number.isInteger(middle) ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[Math.floor(middle)],
      max: sorted[sorted.length - 1],
    };
  };
  return { netas: summarize(carried.netas), supernetas: summarize(carried.supernetas), cases: carried.netas.length };
}

export interface NetReservesReading {
  /** Última planilla publicada. */
  official: DatedNetReserves;
  /** Estimación con el último dato diario. null si no hay ninguno posterior a la planilla. */
  estimate: DatedNetReserves | null;
  templates: DatedNetReserves[];
  daily: DatedNetReserves[];
  error: ReturnType<typeof measureCarryError>;
}

export function readNetReserves(series: MacroSeriesPoints): NetReservesReading | null {
  const templates = listTemplates(series);
  const official = templates.at(-1);
  if (!official) return null;
  const daily = estimateAfter(official, series);
  const estimate = daily.at(-1) ?? null;
  // El 18/12 con la planilla de octubre: se compara contra planillas de dos meses antes.
  const behind = estimate ? monthsApart(official.date, estimate.date) : 0;
  return { official, estimate, templates, daily, error: estimate ? measureCarryError(templates, Math.max(1, behind)) : null };
}

const monthsApart = (from: string, to: string) =>
  (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7));

/** Un punto por mes o por día, para dibujar. */
export const pointsOf = (rows: readonly DatedNetReserves[], key: "netas" | "supernetas"): MacroPoint[] => rows.map((r) => [r.date, r[key]]);
