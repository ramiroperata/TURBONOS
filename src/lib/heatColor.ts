import type { CSSProperties } from "react";

/**
 * Fondo verde o rojo, más fuerte cuanto más grande, hasta `scale`. Va con raíz cuadrada para que los
 * movimientos chicos también se distingan. El signo y el número van siempre escritos.
 */
export function heatBackground(value: number, scale: number, maxStrength = 42): CSSProperties | undefined {
  if (value === 0 || !(scale > 0)) return undefined;
  const strength = Math.round(8 + (maxStrength - 8) * Math.min(1, Math.sqrt(Math.abs(value) / scale)));
  return { backgroundColor: `color-mix(in srgb, var(${value > 0 ? "--signal-pos" : "--signal-neg"}) ${strength}%, transparent)` };
}
