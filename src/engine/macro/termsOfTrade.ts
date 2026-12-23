import type { MacroSeriesId } from "@/data/macro/catalog";
import { addDaysISO } from "@/engine/curveEngine";
import { endOfMonthISO, shiftMonth } from "@/engine/macro/months";
import { averageOf, oneYearBefore, pctChangeSince } from "@/engine/macro/points";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { yearAgo } from "@/engine/macro/trade";
import type { MacroPoint } from "@/types/macro";

/**
 * Términos de intercambio: precio de lo que se exporta sobre precio de lo que se importa, con los
 * índices del INDEC (2004 = 100). Si suben, la misma cantidad exportada paga más importaciones.
 */
export function buildTermsOfTrade(series: MacroSeriesPoints): MacroPoint[] {
  const imports = new Map(series["precio-importaciones"]);
  return series["precio-exportaciones"].flatMap(([date, price]): MacroPoint[] => {
    const paid = imports.get(date);
    return paid ? [[date, (price / paid) * 100]] : [];
  });
}

export interface TermsReading {
  last: MacroPoint;
  /** Contra el mismo mes del año anterior, en %. */
  yearPct: number | null;
  /** Promedio de los últimos 3 meses contra los 3 anteriores, en %. */
  quarterPct: number | null;
  average: number;
}

export function readTermsOfTrade(points: readonly MacroPoint[]): TermsReading | null {
  const last = points.at(-1);
  if (!last) return null;
  const before = yearAgo(points, last[0]);
  const month = last[0].slice(0, 7);
  const window = (from: number) => {
    const dates = [0, 1, 2].map((i) => endOfMonthISO(shiftMonth(month, from - i)));
    const values = points.filter(([date]) => dates.includes(date));
    return values.length === 3 ? averageOf(values) : null;
  };
  const [recent, previous] = [window(0), window(-3)];
  return {
    last,
    yearPct: before ? (last[1] / before - 1) * 100 : null,
    quarterPct: recent !== null && previous ? (recent / previous - 1) * 100 : null,
    average: averageOf(points)!,
  };
}

const COMMODITIES: ReadonlyArray<{ id: MacroSeriesId; label: string }> = [
  { id: "materias-primas", label: "Total" },
  { id: "materias-primas-agro", label: "Agro" },
  { id: "materias-primas-metales", label: "Metales" },
  { id: "materias-primas-hidrocarburos", label: "Hidrocarburos" },
];

export const SHORT_DAYS = 90;

export interface CommodityRow {
  id: MacroSeriesId;
  label: string;
  last: MacroPoint;
  /** Variación en 90 días y en un año, en %. */
  shortPct: number | null;
  yearPct: number | null;
}

/** Precios diarios de lo que exporta el país: salen meses antes que los del INDEC. */
export function listCommodities(series: MacroSeriesPoints): CommodityRow[] {
  return COMMODITIES.flatMap(({ id, label }) => {
    const last = series[id].at(-1);
    if (!last) return [];
    return [
      {
        id,
        label,
        last,
        shortPct: pctChangeSince(series[id], addDaysISO(last[0], -SHORT_DAYS)),
        yearPct: pctChangeSince(series[id], oneYearBefore(last[0])),
      },
    ];
  });
}
