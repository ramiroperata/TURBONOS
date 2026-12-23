import type { MacroSeriesId } from "@/data/macro/catalog";
import { averageOf, oneYearBefore, pctChangeSince } from "@/engine/macro/points";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import type { MacroPoint } from "@/types/macro";

/**
 * Tipo de cambio real: cuánto rinde un dólar en bienes de acá contra los de los países con los que se
 * comercia. Es el índice multilateral del BCRA (ITCRM), con base 100 en el 17 de diciembre de 2015:
 * más alto, el peso está más barato. Bilateral es la misma cuenta contra un solo país.
 */
const PARTNERS: ReadonlyArray<{ id: MacroSeriesId; label: string }> = [
  { id: "tcr-brasil", label: "Brasil" },
  { id: "tcr-eeuu", label: "Estados Unidos" },
  { id: "tcr-china", label: "China" },
  { id: "tcr-euro", label: "Zona euro" },
];

export interface RealFxRow {
  id: MacroSeriesId;
  label: string;
  value: number;
  /** Variación contra la misma fecha del año anterior, en %. */
  yearPct: number | null;
}

/** Diez años, contando el mes en curso. */
const HISTORY_MONTHS = 120;

export interface RealFxReading {
  last: MacroPoint;
  yearPct: number | null;
  /** % de los días de los últimos diez años con un valor igual o más bajo. */
  percentile: number | null;
  /** Promedio de cada mes de los últimos diez años. Lo guardado puede traer algún mes más. */
  months: MacroPoint[];
  /** Promedio de `months`. */
  average: number | null;
  partners: RealFxRow[];
}

const changeInYear = (points: readonly MacroPoint[]) => {
  const last = points.at(-1);
  return last ? pctChangeSince(points, oneYearBefore(last[0])) : null;
};

export function readRealFx(series: MacroSeriesPoints): RealFxReading | null {
  const last = series.tcr.at(-1);
  if (!last) return null;
  const percentile = series["tcr-percentil"].at(-1);
  const months = series["tcr-mensual"].slice(-HISTORY_MONTHS);
  return {
    last,
    yearPct: changeInYear(series.tcr),
    percentile: percentile && percentile[0] === last[0] ? percentile[1] : null,
    months,
    average: averageOf(months),
    partners: PARTNERS.flatMap(({ id, label }) => {
      const value = series[id].at(-1);
      return value ? [{ id, label, value: value[1], yearPct: changeInYear(series[id]) }] : [];
    }),
  };
}
