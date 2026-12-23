/** Marcas "redondas" (pasos 1, 2 o 5 × 10^k) que cubren [min, max] por fuera. */
export function computeNiceTicks(min: number, max: number, targetCount = 6): number[] {
  const span = Math.max(1e-6, max - min);
  const rawStep = span / Math.max(2, targetCount - 1);
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  const niceNorm = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  const step = niceNorm * mag;
  const start = Math.floor(min / step) * step;
  const end = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let t = start; t <= end + step * 0.001 && ticks.length < 12; t += step) {
    ticks.push(Number(t.toFixed(6)));
  }
  return ticks;
}

export interface LinearAxisScale {
  domain: [number, number];
  ticks: number[];
  /** Decimales con los que cada marca se escribe exacta. */
  decimals: number;
}

const MIN_TICKS = 2;

/**
 * Eje numérico ajustado a los datos con marcas redondas adentro del dominio. Las marcas
 * nunca se redondean al escribirlas: la etiqueta dice exactamente dónde está la línea.
 */
export function buildLinearAxis(
  values: number[],
  opts: { pad: number; min?: number; targetCount?: number }
): LinearAxisScale {
  const finite = values.filter((v) => Number.isFinite(v));
  const floor = opts.min ?? -Infinity;
  const lo = Math.max(floor, (finite.length > 0 ? Math.min(...finite) : 0) - opts.pad);
  const hi = Math.max(lo + 1e-6, (finite.length > 0 ? Math.max(...finite) : 1) + opts.pad);
  // Un paso redondo puede dejar una sola marca adentro: con una no se lee la escala.
  let all: number[] = [];
  let ticks: number[] = [];
  for (let count = opts.targetCount ?? 6; ticks.length < MIN_TICKS && count <= 12; count++) {
    all = computeNiceTicks(lo, hi, count);
    ticks = all.filter((t) => t >= lo - 1e-9 && t <= hi + 1e-9);
  }
  const step = all.length > 1 ? all[1] - all[0] : 1;
  const decimals = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
  return { domain: [lo, hi], ticks, decimals };
}

/** Eje de barras: parte de cero y termina en una marca redonda, con las etiquetas exactas. */
export function buildBarAxis(values: Array<number | null | undefined>, targetCount = 5): LinearAxisScale {
  const finite = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const ticks = computeNiceTicks(Math.min(0, ...finite), Math.max(1e-6, ...finite), targetCount);
  const step = ticks.length > 1 ? ticks[1] - ticks[0] : 1;
  return {
    domain: [ticks[0], ticks[ticks.length - 1]],
    ticks,
    decimals: Math.max(0, -Math.floor(Math.log10(step) + 1e-9)),
  };
}
