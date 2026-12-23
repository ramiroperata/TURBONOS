import { shiftMonth } from "@/engine/macro/months";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { readSurprises } from "@/engine/macro/surprise";
import type { MacroPoint } from "@/types/macro";

/**
 * Índice de sorpresa nominal: promedio de las sorpresas de inflación general y núcleo contra el REM,
 * en desvíos, donde cada mes pesa la mitad que el dato de tres meses después. Positivo: los precios
 * vienen saliendo por encima de lo que esperaba la encuesta.
 */
export const HALF_LIFE_MONTHS = 3;
/** Con menos datos que esto, un solo mes decide el índice. */
const MIN_MONTHS = 3;

export function buildNominalSurprise(series: MacroSeriesPoints): MacroPoint[] {
  const { inflacion, nucleo } = readSurprises(series);
  const byMonth = new Map<string, number[]>();
  for (const { date, deviations } of [...inflacion, ...nucleo]) {
    if (deviations === null) continue;
    const values = byMonth.get(date);
    if (values) values.push(deviations);
    else byMonth.set(date, [deviations]);
  }
  const months = [...byMonth].sort(([a], [b]) => a.localeCompare(b));
  return months.flatMap(([date], i): MacroPoint[] => {
    if (i + 1 < MIN_MONTHS) return [];
    let [sum, weights] = [0, 0];
    for (const [past, values] of months.slice(0, i + 1)) {
      const weight = Math.pow(0.5, monthsApart(past, date) / HALF_LIFE_MONTHS);
      for (const value of values) {
        sum += value * weight;
        weights += weight;
      }
    }
    return [[date, sum / weights]];
  });
}

function monthsApart(from: string, to: string): number {
  let months = 0;
  for (let month = from.slice(0, 7); month < to.slice(0, 7); month = shiftMonth(month, 1)) months += 1;
  return months;
}
