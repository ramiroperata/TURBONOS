import type { ImpactAssessment, ImpactLevel, ImpactScores, InstrumentTag } from "@/types/calendar";

/**
 * Cuánto importa un evento, con seis criterios de 0 a 3. Es una cuenta propia para ordenar la agenda,
 * igual para todos los eventos de un mismo tipo: no dice para dónde se va a mover el precio.
 */

/** Desde cuántos puntos empieza cada nivel. */
export const LEVELS: ReadonlyArray<{ level: ImpactLevel; from: number }> = [
  { level: "CRITICO", from: 13 },
  { level: "ALTO", from: 9 },
  { level: "MEDIO", from: 5 },
  { level: "BAJO", from: 0 },
];

/** Cuántos tipos de instrumento toca: 1 o 2, 3 o 4, 5 o más. */
const reach = (instruments: readonly InstrumentTag[]) =>
  instruments.length === 0 ? 0 : instruments.length <= 2 ? 1 : instruments.length <= 4 ? 2 : 3;

export function assessImpact(scores: ImpactScores, instruments: readonly InstrumentTag[]): ImpactAssessment {
  const all = { ...scores, alcance: reach(instruments) };
  const total = Object.values(all).reduce((sum, n) => sum + n, 0);
  return { level: LEVELS.find((l) => total >= l.from)!.level, total, scores: all };
}

const RANK: Readonly<Record<ImpactLevel, number>> = { BAJO: 0, MEDIO: 1, ALTO: 2, CRITICO: 3 };
export const impactRank = (level: ImpactLevel) => RANK[level];
