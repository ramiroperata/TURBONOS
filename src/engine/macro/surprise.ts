import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import type { MacroPoint, MacroUnit } from "@/types/macro";

/**
 * Sorpresa: el dato menos la mediana del REM, medida en desvíos. El desvío es el de la misma
 * encuesta, o sea cuánto diferían los pronósticos entre sí: medio punto sorprende más cuando todos
 * esperaban lo mismo. La mediana es la de la última encuesta anterior al dato.
 */
export interface Surprise {
  /** Mes del dato, por su último día. */
  date: string;
  actual: number;
  expected: number;
  difference: number;
  /** Diferencia en desvíos. null si la encuesta no trae el desvío. */
  deviations: number | null;
}

/** Los datos se publican redondeados: 1,5 − 1,8 da −0,30000000000000004. */
const clean = (value: number) => Math.round(value * 1e6) / 1e6;

/** Los meses con dato y con encuesta, del más viejo al más nuevo. */
export function listSurprises(
  actual: readonly MacroPoint[],
  median: readonly MacroPoint[],
  deviation: readonly MacroPoint[]
): Surprise[] {
  const expectedBy = new Map(median);
  const deviationBy = new Map(deviation);
  return actual.flatMap(([date, value]) => {
    const expected = expectedBy.get(date);
    if (expected === undefined) return [];
    const spread = deviationBy.get(date);
    const difference = clean(value - expected);
    return [{ date, actual: value, expected, difference, deviations: spread ? difference / spread : null }];
  });
}

/** Cuánto se equivocó el REM en promedio, sin importar para qué lado. null si no hay meses. */
export function averageMiss(surprises: readonly Surprise[]): number | null {
  if (surprises.length === 0) return null;
  return surprises.reduce((sum, s) => sum + Math.abs(s.difference), 0) / surprises.length;
}

export type SurpriseId = "inflacion" | "nucleo" | "exportaciones" | "importaciones";

/** Los datos que el REM pronostica mes a mes y que salen con fecha. */
export function readSurprises(series: MacroSeriesPoints): Record<SurpriseId, Surprise[]> {
  return {
    inflacion: listSurprises(series["inflacion-mensual"], series["rem-inflacion"], series["rem-inflacion-desvio"]),
    nucleo: listSurprises(series["ipc-nucleo"], series["rem-nucleo"], series["rem-nucleo-desvio"]),
    exportaciones: listSurprises(series.exportaciones, series["rem-exportaciones"], series["rem-exportaciones-desvio"]),
    importaciones: listSurprises(series.importaciones, series["rem-importaciones"], series["rem-importaciones-desvio"]),
  };
}

export interface SurpriseRow {
  id: SurpriseId;
  label: string;
  unit: MacroUnit;
  surprise: Surprise;
}

const LATEST: ReadonlyArray<Omit<SurpriseRow, "surprise">> = [
  { id: "inflacion", label: "Inflación", unit: "PCT" },
  { id: "nucleo", label: "Núcleo", unit: "PCT" },
  { id: "exportaciones", label: "Exportaciones", unit: "USD_M" },
  { id: "importaciones", label: "Importaciones", unit: "USD_M" },
];

/** El último mes de cada dato, contra lo que esperaba el REM. Falta el que no se puede comparar. */
export function latestSurprises(series: MacroSeriesPoints): SurpriseRow[] {
  const all = readSurprises(series);
  return LATEST.flatMap((row) => {
    const surprise = all[row.id].at(-1);
    return surprise ? [{ ...row, surprise }] : [];
  });
}
