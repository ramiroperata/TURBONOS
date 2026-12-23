import { getMacroSeriesDef, type MacroSeriesId } from "@/data/macro/catalog";
import { endOfMonthISO, shiftMonth } from "@/engine/macro/months";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import type { MacroPoint } from "@/types/macro";

/** Variación entre dos meses de un índice, en %. null si falta alguno. */
export function changeOverMonths(index: readonly MacroPoint[], untilISO: string, months: number): number | null {
  const by = new Map(index);
  const to = by.get(untilISO);
  const from = by.get(endOfMonthISO(shiftMonth(untilISO.slice(0, 7), -months)));
  return to && from ? (to / from - 1) * 100 : null;
}

/**
 * Ritmo de los últimos `months` meses llevado a un año. Sale del índice y no de las variaciones
 * publicadas, que vienen con un decimal: con inflación baja ese redondeo pesa.
 */
export function annualizedPace(index: readonly MacroPoint[], months: number): number | null {
  const last = index.at(-1);
  return last ? paceAt(index, last[0], months) : null;
}

const DIVISION_IDS = [
  "ipc-alimentos",
  "ipc-alcohol-tabaco",
  "ipc-indumentaria",
  "ipc-vivienda",
  "ipc-hogar",
  "ipc-salud",
  "ipc-transporte",
  "ipc-comunicacion",
  "ipc-recreacion",
  "ipc-educacion",
  "ipc-restaurantes",
  "ipc-otros",
] as const satisfies readonly MacroSeriesId[];

export interface DivisionRow {
  id: MacroSeriesId;
  label: string;
  /** Variación del último mes, en %. */
  month: number;
  /** Variación de 12 meses. null si la historia no alcanza. */
  year: number | null;
}

/** Rubros del IPC en el último mes publicado, del que más subió al que menos. */
export function rankDivisions(series: MacroSeriesPoints): { date: string; rows: DivisionRow[] } | null {
  const date = DIVISION_IDS.map((id) => series[id].at(-1)?.[0] ?? "").sort().at(-1);
  if (!date) return null;
  const rows = DIVISION_IDS.flatMap((id): DivisionRow[] => {
    const month = changeOverMonths(series[id], date, 1);
    if (month === null) return [];
    const label = getMacroSeriesDef(id)!.label.replace(/^IPC: /, "");
    return [{ id, label: label.charAt(0).toUpperCase() + label.slice(1), month, year: changeOverMonths(series[id], date, 12) }];
  });
  return rows.length > 0 ? { date, rows: rows.sort((a, b) => b.month - a.month) } : null;
}

export interface InflationRow {
  date: string;
  headline: number | null;
  core: number | null;
  /** Mediana del REM. Arranca en el último dato para que la línea no se corte. */
  expected: number | null;
}

/** Los últimos `months` meses publicados y, adelante, lo que espera la última encuesta del REM. */
export function buildInflationRows(series: MacroSeriesPoints, months: number): InflationRow[] {
  const headline = series["inflacion-mensual"].slice(-months);
  const last = headline.at(-1);
  if (!last) return [];
  const core = new Map(series["ipc-nucleo"]);
  return [
    ...headline.map(([date, value]) => ({
      date,
      headline: value,
      core: core.get(date) ?? null,
      expected: date === last[0] ? value : null,
    })),
    ...series["rem-inflacion"].flatMap(([date, value]) => (date > last[0] ? [{ date, headline: null, core: null, expected: value }] : [])),
  ];
}

/** Ritmo de los `months` meses hasta `untilISO`, llevado a un año. */
export function paceAt(index: readonly MacroPoint[], untilISO: string, months: number): number | null {
  const change = changeOverMonths(index, untilISO, months);
  return change === null ? null : (Math.pow(1 + change / 100, 12 / months) - 1) * 100;
}

export interface MomentumRow {
  date: string;
  /** Ritmos anualizados, en %. */
  three: number | null;
  six: number | null;
  twelve: number | null;
}

/** Ritmo de 3 y 6 meses contra el de 12, por mes. */
export const buildMomentumRows = (index: readonly MacroPoint[], months: number): MomentumRow[] =>
  index.slice(-months).map(([date]) => ({ date, three: paceAt(index, date, 3), six: paceAt(index, date, 6), twelve: paceAt(index, date, 12) }));

/** Momentum: ritmo de 3 meses menos inflación de 12, en puntos. Positivo si la inflación va más rápido que en el año. */
export const momentumOf = (row: MomentumRow): number | null => (row.three === null || row.twelve === null ? null : row.three - row.twelve);

export interface DivisionMomentum {
  id: MacroSeriesId;
  label: string;
  three: number;
  twelve: number;
  gap: number;
}

/** Cada rubro contra su propio ritmo del año, del que más se acelera al que más se frena. */
export function listDivisionMomentum(series: MacroSeriesPoints): { date: string; rows: DivisionMomentum[] } | null {
  const ranking = rankDivisions(series);
  if (!ranking) return null;
  const rows = ranking.rows.flatMap(({ id, label }): DivisionMomentum[] => {
    const three = paceAt(series[id], ranking.date, 3);
    const twelve = paceAt(series[id], ranking.date, 12);
    return three === null || twelve === null ? [] : [{ id, label, three, twelve, gap: three - twelve }];
  });
  return rows.length > 0 ? { date: ranking.date, rows: rows.sort((a, b) => b.gap - a.gap) } : null;
}
