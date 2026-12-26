/** Liquidez de un papel: cuánto opera en una rueda normal, cuánto lleva hoy y cuánto separa sus puntas. */
import { medianOf } from "@/engine/macro/trimmedInflation";
import type { NormalTurnover } from "@/types/equity";

/** Ruedas con las que se mide lo normal. */
export const NORMAL_SESSIONS = 20;
/** Con menos, un papel recién listado no tiene un "normal". */
export const MIN_NORMAL_SESSIONS = 5;
/** Antes de esta parte de la rueda, comparar lo operado con lo normal es ruido. */
export const MIN_ELAPSED = 0.1;

/** Reglas de "opera poco". La pantalla las explica con estos números. */
export const THIN_NORMAL_USD = 20_000;
export const THIN_TRADED_SESSIONS = 15;
export const THIN_OPERATIONS = 20;

/**
 * Lo que opera en una rueda normal. `byDate`: operado en pesos en cada rueda que operó. `sessions`: ruedas de la
 * más vieja a la más nueva, sin la que está en curso. null si el papel tiene menos de `MIN_NORMAL_SESSIONS`.
 */
export function normalTurnover(byDate: ReadonlyMap<string, number>, sessions: readonly string[]): NormalTurnover | null {
  let listed: string | null = null;
  for (const date of byDate.keys()) if (listed === null || date < listed) listed = date;
  if (listed === null) return null;
  const since = listed;
  const amounts = sessions.slice(-NORMAL_SESSIONS).flatMap((d) => (d >= since ? [byDate.get(d) ?? 0] : []));
  if (amounts.length < MIN_NORMAL_SESSIONS) return null;
  return { medianArs: medianOf(amounts), sessions: amounts.length, traded: amounts.filter((v) => v > 0).length };
}

/** Diferencia entre puntas sobre el punto medio, en %. null si falta una o están cruzadas. */
export function spreadPct(bid: number | null, ask: number | null): number | null {
  if (bid === null || ask === null || !(bid > 0) || !(ask > bid)) return null;
  return ((ask - bid) / ((ask + bid) / 2)) * 100;
}

/** Operado sobre lo normal a esta altura de la rueda. `elapsed`: qué parte de la rueda pasó, de 0 a 1. */
export function relativeVolume(turnoverArs: number | null, normalArs: number | null, elapsed: number): number | null {
  if (turnoverArs === null || normalArs === null || !(normalArs > 0) || !(elapsed >= MIN_ELAPSED)) return null;
  return turnoverArs / (normalArs * elapsed);
}

/**
 * Opera poco: menos de `THIN_NORMAL_USD` en una rueda normal, o falta en más de una de cada cuatro. Sin historia
 * decide la cantidad de operaciones, y sin ningún dato no se marca: no se sabe.
 */
export function isThinPaper(input: { normalUsd: number | null; normal: NormalTurnover | null; operations: number | null }): boolean {
  const { normalUsd, normal, operations } = input;
  if (normal && normal.traded / normal.sessions < THIN_TRADED_SESSIONS / NORMAL_SESSIONS) return true;
  if (normalUsd !== null) return normalUsd < THIN_NORMAL_USD;
  return operations !== null && operations < THIN_OPERATIONS;
}
