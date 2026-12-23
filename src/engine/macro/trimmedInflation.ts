import type { MacroPoint } from "@/types/macro";

/**
 * Media recortada, mediana y difusión de la inflación del mes, con las aperturas del IPC: los grupos
 * más finos que publica el INDEC. Sirven para ver si la suba es de unos pocos precios o de muchos.
 *
 * El INDEC publica las aperturas por región y sin cuánto pesa cada una. Acá la variación de cada
 * apertura es el promedio de las regiones, cada una con su peso, y todas las aperturas valen lo mismo.
 * Es una aproximación: no reemplaza a la núcleo.
 */

/**
 * Peso de cada región en el nivel general nacional. El INDEC no los publica en el archivo: salen de
 * ajustar el índice nacional contra los seis regionales, de diciembre de 2016 a noviembre de 2026,
 * con un error menor a 0,002 puntos de índice.
 */
export const REGION_WEIGHTS: Readonly<Record<string, number>> = {
  GBA: 0.452,
  Pampeana: 0.338,
  Noroeste: 0.068,
  Cuyo: 0.051,
  Noreste: 0.045,
  Patagonia: 0.045,
};

/** Parte de las aperturas que se saca de cada punta. */
const TRIM = 0.25;
/** Desde qué suba mensual cuenta una apertura en la difusión, en %. */
export const DIFFUSION_THRESHOLD_PCT = 2;

/** Aperturas sin otras adentro: si está "01.1.1", "01.1" ya la incluye. El nivel general no entra. */
export function leafCodes(codes: readonly string[]): string[] {
  return codes.filter((code) => code !== "0" && !codes.some((other) => other.startsWith(`${code}.`)));
}

export function trimmedMean(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const cut = Math.floor(sorted.length * TRIM);
  const middle = sorted.slice(cut, sorted.length - cut);
  return middle.reduce((sum, v) => sum + v, 0) / middle.length;
}

export function medianOf(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}

export interface TrimmedInflation {
  date: string;
  trimmed: number;
  median: number;
  /** % de aperturas que subieron más de 2% en el mes. */
  diffusion: number;
}

/** `indexes`: código de la apertura → región → índice por mes. */
export function buildTrimmedInflation(indexes: ReadonlyMap<string, ReadonlyMap<string, readonly MacroPoint[]>>): TrimmedInflation[] {
  const leaves = leafCodes([...indexes.keys()]);
  /** Por mes, la variación de cada apertura. */
  const byMonth = new Map<string, number[]>();
  for (const code of leaves) {
    const change = new Map<string, { sum: number; weight: number }>();
    for (const [region, points] of indexes.get(code)!) {
      const weight = REGION_WEIGHTS[region];
      if (!weight) throw new Error(`Región sin peso: ${region}`);
      points.forEach(([date, value], i) => {
        if (i === 0) return;
        const total = change.get(date) ?? { sum: 0, weight: 0 };
        change.set(date, { sum: total.sum + (value / points[i - 1][1] - 1) * 100 * weight, weight: total.weight + weight });
      });
    }
    for (const [date, { sum, weight }] of change) byMonth.set(date, [...(byMonth.get(date) ?? []), sum / weight]);
  }
  return [...byMonth]
    .filter(([, changes]) => changes.length === leaves.length)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, changes]) => ({
      date,
      trimmed: trimmedMean(changes),
      median: medianOf(changes),
      diffusion: (changes.filter((c) => c > DIFFUSION_THRESHOLD_PCT).length / changes.length) * 100,
    }));
}
