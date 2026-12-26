/**
 * Dólar implícito: los pesos por dólar que surgen de comparar un papel que cotiza acá con el mismo papel en
 * Nueva York. Sirve para los ADR y para los CEDEARs. Es la única cuenta de dólar implícito de acciones.
 *
 * El ratio sale de una lista publicada, nunca del precio: deducirlo escondería la diferencia que se quiere medir.
 */

export interface ImpliedFxInput {
  /** Precio local en pesos, por papel. */
  localArs: number | null;
  /** Cuántos papeles locales equivalen a uno de Nueva York. Puede ser menor que 1. */
  ratio: number | null;
  /** Precio en Nueva York, en dólares. */
  usd: number | null;
}

export interface ImpliedFxRead {
  /** Pesos por dólar. */
  implied: number;
  /** Diferencia contra el CCL de los bonos, en %. null si no hay con qué comparar. */
  gapPct: number | null;
  /** Se aparta más de `MAX_FX_GAP_PCT`: casi siempre es un ratio mal cargado, un precio viejo o poca liquidez. */
  isOff: boolean;
}

/** Desde acá el papel se marca. Los cierres de Buenos Aires y Nueva York no son simultáneos, así que algo se apartan siempre. */
export const MAX_FX_GAP_PCT = 2;

const isPositive = (v: number | null): v is number => v !== null && Number.isFinite(v) && v > 0;

/** Pesos por dólar, o null si falta algún dato. */
export function impliedFx({ localArs, ratio, usd }: ImpliedFxInput): number | null {
  return isPositive(localArs) && isPositive(ratio) && isPositive(usd) ? (localArs * ratio) / usd : null;
}

/** Cuánto se aparta un dólar de otro, en %. */
export function fxGapPct(implied: number | null, reference: number | null): number | null {
  return isPositive(implied) && isPositive(reference) ? (implied / reference - 1) * 100 : null;
}

/** El dólar implícito y su diferencia contra `reference`, el CCL de los bonos. null si falta un precio o el ratio. */
export function readImpliedFx(input: ImpliedFxInput, reference: number | null): ImpliedFxRead | null {
  const implied = impliedFx(input);
  if (implied === null) return null;
  const gapPct = fxGapPct(implied, reference);
  return { implied, gapPct, isOff: gapPct !== null && Math.abs(gapPct) > MAX_FX_GAP_PCT };
}
