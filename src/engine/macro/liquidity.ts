import { averageOf, changeOverSessions, lastOnOrBefore, oneYearBefore, pointsBetween, type SessionChange } from "@/engine/macro/points";
import type { MacroPoint } from "@/types/macro";

/** Ruedas para medir el ritmo de compras: un mes. Con cinco, un solo día grande cambia la lectura. */
export const PACE_SESSIONS = 20;

export interface PurchasesReading {
  last: MacroPoint;
  /** Promedio por rueda, en millones de dólares. */
  avgRecent: number;
  avgYear: number;
  /** Ruedas sin compras ni ventas entre las últimas 20. */
  zeroDays: number;
  /** Ruedas en que vendió más de lo que compró, entre las últimas 20. */
  soldDays: number;
  state: "vende" | "no compra" | "más lentas" | "parejas" | "más rápidas";
}

/** Cambio de ritmo que hace falta para decir que las compras se aceleran o se frenan. */
export const PACE_BAND = 0.25;

export function readPurchases(points: readonly MacroPoint[]): PurchasesReading | null {
  const last = points.at(-1);
  if (!last || points.length < PACE_SESSIONS) return null;
  const recent = points.slice(-PACE_SESSIONS);
  const avgRecent = averageOf(recent)!;
  const avgYear = averageOf(pointsBetween(points, oneYearBefore(last[0]), last[0]))!;
  const ratio = avgYear > 0 ? avgRecent / avgYear : null;
  const state =
    avgRecent < -0.5
      ? "vende"
      : avgRecent < 0.5
        ? "no compra"
        : ratio === null || ratio > 1 + PACE_BAND
          ? "más rápidas"
          : ratio < 1 - PACE_BAND
            ? "más lentas"
            : "parejas";
  return { last, avgRecent, avgYear, zeroDays: recent.filter(([, v]) => v === 0).length, soldDays: recent.filter(([, v]) => v < 0).length, state };
}

/** Promedio móvil: un punto por fecha desde que la ventana está completa. */
export function movingAverage(points: readonly MacroPoint[], sessions: number): MacroPoint[] {
  const out: MacroPoint[] = [];
  let sum = 0;
  points.forEach(([date, value], i) => {
    sum += value;
    if (i >= sessions) sum -= points[i - sessions][1];
    if (i >= sessions - 1) out.push([date, sum / sessions]);
  });
  return out;
}

export interface PesoLiquidityReading {
  balance: MacroPoint;
  /** Saldo en % de la base monetaria. */
  pctOfBase: number | null;
  /** Ruedas con saldo negativo entre las últimas 20. */
  negativeDays: number;
  state: "con margen" | "justo" | "faltan pesos";
}

/**
 * Desde acá sobran pesos. En los doce meses hasta el 21/12/2026, con un saldo de 2% de la base o
 * más la tasa entre bancos superó a la TAMAR en 7 de 190 ruedas; con menos, en 23 de 48.
 */
export const COMFORTABLE_PCT_OF_BASE = 2;

export function readPesoLiquidity(repo: readonly MacroPoint[], base: readonly MacroPoint[]): PesoLiquidityReading | null {
  const balance = repo.at(-1);
  if (!balance) return null;
  const baseThen = lastOnOrBefore(base, balance[0]);
  const pctOfBase = baseThen ? (balance[1] / baseThen[1]) * 100 : null;
  return {
    balance,
    pctOfBase,
    negativeDays: repo.slice(-PACE_SESSIONS).filter(([, v]) => v < 0).length,
    state:
      balance[1] < 0 ? "faltan pesos" : pctOfBase !== null && pctOfBase < COMFORTABLE_PCT_OF_BASE ? "justo" : "con margen",
  };
}

export interface ShortRateReading {
  rate: MacroPoint;
  reference: MacroPoint;
  /** BAIBAR menos TAMAR, en puntos porcentuales. */
  gapPp: number;
  state: "tranquila" | "tensa";
}

/** Tensa: a los bancos les sale más caro conseguir pesos por unos días que por un mes. */
export function readShortRate(baibar: readonly MacroPoint[], tamar: readonly MacroPoint[]): ShortRateReading | null {
  const rate = baibar.at(-1);
  const reference = rate && lastOnOrBefore(tamar, rate[0]);
  if (!rate || !reference) return null;
  const gapPp = rate[1] - reference[1];
  return { rate, reference, gapPp, state: gapPp > 0 ? "tensa" : "tranquila" };
}

export interface TrendReading extends SessionChange {
  changePct: number;
  state: "sube" | "estable" | "baja";
}

/** Tendencia contra `sessions` ruedas atrás. El umbral va en % o en unidades de la serie. */
export function readTrend(
  points: readonly MacroPoint[],
  sessions: number,
  threshold: { pct: number } | { units: number }
): TrendReading | null {
  const move = changeOverSessions(points, sessions);
  if (!move) return null;
  const changePct = (move.change / Math.abs(move.from[1])) * 100;
  const size = "pct" in threshold ? changePct : move.change;
  const limit = "pct" in threshold ? threshold.pct : threshold.units;
  return { ...move, changePct, state: size > limit ? "sube" : size < -limit ? "baja" : "estable" };
}

/** Serie en pesos llevada a dólares con el A3500 de la misma fecha. Sin A3500 ese día, no hay punto. */
export function convertToUsd(arsMillions: readonly MacroPoint[], a3500: readonly MacroPoint[]): MacroPoint[] {
  const fx = new Map(a3500);
  return arsMillions.flatMap(([date, value]): MacroPoint[] => {
    const rate = fx.get(date);
    return rate ? [[date, value / rate]] : [];
  });
}
