import { getReleaseDef, type ReleaseDef } from "@/data/macro/releases";
import { endOfMonthISO, shiftMonth } from "@/engine/macro/months";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import type { MacroPoint, MacroUnit, ReleaseEvent } from "@/types/macro";

export interface AgendaFigure {
  value: number;
  unit: MacroUnit;
}

export interface AgendaItem {
  event: ReleaseEvent;
  def: ReleaseDef;
  /** Mediana del REM para ese dato. null si el REM no lo pregunta. */
  expected: AgendaFigure | null;
  /** Lo que descuentan los bonos. Sólo hay para la inflación. */
  market: AgendaFigure | null;
  /** El dato anterior, con su mes. null si la vista no sigue esa serie. */
  previous: (AgendaFigure & { date: string }) | null;
  /** El dato, si ya se publicó. */
  actual: AgendaFigure | null;
}

const valueAt = (points: readonly MacroPoint[], date: string) => points.find(([d]) => d === date)?.[1] ?? null;
const figure = (value: number | null, unit: MacroUnit): AgendaFigure | null => (value === null ? null : { value, unit });

/** Publicaciones desde hoy hasta `untilISO`, con lo que se espera de cada una. */
export function buildAgenda(input: {
  events: readonly ReleaseEvent[];
  series: MacroSeriesPoints;
  marketInflation: ReadonlyArray<{ month: string; inflationMonthlyPct: number }> | null;
  fromISO: string;
  untilISO: string;
}): AgendaItem[] {
  const { events, series, marketInflation, fromISO, untilISO } = input;
  return events
    .filter((e) => e.date >= fromISO && e.date <= untilISO)
    .map((event) => {
      const def = getReleaseDef(event.release);
      const date = endOfMonthISO(event.period);
      const before = endOfMonthISO(shiftMonth(event.period, -1));
      const base = { event, def, expected: null, market: null, previous: null, actual: null };
      const track = (points: readonly MacroPoint[], unit: MacroUnit) => {
        const previous = valueAt(points, before);
        return { previous: previous === null ? null : { value: previous, unit, date: before }, actual: figure(valueAt(points, date), unit) };
      };
      if (event.release === "ipc") {
        const market = marketInflation?.find((m) => m.month === event.period)?.inflationMonthlyPct;
        return {
          ...base,
          ...track(series["inflacion-mensual"], "PCT"),
          expected: figure(valueAt(series["rem-inflacion"], date), "PCT"),
          market: figure(market !== undefined && Number.isFinite(market) ? market : null, "PCT"),
        };
      }
      if (event.release === "ica") {
        const exports = valueAt(series["rem-exportaciones"], date);
        const imports = valueAt(series["rem-importaciones"], date);
        return {
          ...base,
          ...track(series["saldo-comercial"], "USD_M"),
          expected: figure(exports !== null && imports !== null ? exports - imports : null, "USD_M"),
        };
      }
      if (event.release === "fiscal") return { ...base, ...track(series["fiscal-primario"], "ARS_M") };
      if (event.release === "emae") return { ...base, ...track(series["emae-mensual"], "PCT") };
      return base;
    });
}
