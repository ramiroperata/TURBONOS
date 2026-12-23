import { toTimestamp } from "@/engine/macro/chartRows";
import type { DeskRowId, Drawable } from "@/engine/macro/desk";
import { endOfMonthISO, shiftMonth } from "@/engine/macro/months";
import { writeChange, type Measure } from "@/engine/macro/overview";
import { lastOnOrBefore } from "@/engine/macro/points";
import { buildLinearAxis, type LinearAxisScale } from "@/lib/axisTicks";
import { formatDayMonth, formatMonthTick } from "@/lib/macro/formatMacro";
import type { MacroPoint } from "@/types/macro";

/** El gráfico de la pantalla de mesa ya calculado: con esto se dibuja en la página y en la imagen que se copia. */
export type LineRole = "main" | "versus" | "limit" | "ahead";

export interface ChartLine {
  role: LineRole;
  label: string;
  frequency: "D" | "M";
  /** Lo que se ve, en la unidad del eje. */
  points: readonly MacroPoint[];
  /** El último valor, escrito. */
  last: string;
}

export interface ChartPane {
  /** Qué renglón pone el nombre y la unidad del cuadro. */
  rowId: DeskRowId;
  measure: Measure;
  lines: readonly ChartLine[];
  axis: LinearAxisScale;
}

export interface PeriodStats {
  /** Del primer dato que se ve al último. null si se ve uno solo. */
  change: string | null;
  min: string;
  max: string;
  fromISO: string;
}

export interface DeskChartModel {
  fromISO: string;
  untilISO: string;
  /** Uno, o dos si lo que se compara va en otra unidad: nunca dos ejes en el mismo cuadro. */
  panes: readonly ChartPane[];
  ticks: ReadonlyArray<{ date: string; label: string }>;
  stats: PeriodStats;
}

/** El mismo día, `months` meses antes. En las mensuales, el fin de ese mes. */
function monthsBefore(dateISO: string, months: number, frequency: "D" | "M"): string {
  const month = shiftMonth(dateISO.slice(0, 7), -months);
  const end = endOfMonthISO(month);
  const sameDay = `${month}-${dateISO.slice(8)}`;
  return frequency === "M" || sameDay > end ? end : sameDay;
}

/** Marcas del eje: días si se ven pocos meses, y si no, el arranque de cada mes. Un dato mensual va al final del suyo. */
function buildTicks(fromISO: string, untilISO: string, months: number, main: Drawable): DeskChartModel["ticks"] {
  if (main.frequency === "D" && months <= 3) {
    const dates = main.points.flatMap(([date]) => (date >= fromISO && date <= untilISO ? [date] : []));
    const step = Math.max(1, Math.ceil(dates.length / 7));
    return dates.filter((_, i) => i % step === 0).map((date) => ({ date, label: formatDayMonth(date) }));
  }
  const step = months <= 12 ? 1 : months <= 24 ? 3 : 6;
  const ticks = [];
  for (let month = fromISO.slice(0, 7); month <= untilISO.slice(0, 7); month = shiftMonth(month, 1)) {
    const date = main.frequency === "M" ? endOfMonthISO(month) : `${month}-01`;
    if (date >= fromISO && date <= untilISO && (Number(month.slice(5)) - 1) % step === 0) ticks.push({ date, label: formatMonthTick(date) });
  }
  return ticks;
}

/** null si el renglón no tiene al menos dos datos para dibujar. */
export function buildDeskChart(row: Drawable, versus: Drawable | null, months: number): DeskChartModel | null {
  const last = row.points.at(-1);
  if (!last || row.points.length < 2) return null;
  const fromISO = monthsBefore(last[0], months, row.frequency);
  const seen = (points: readonly MacroPoint[]) => points.filter(([date]) => date >= fromISO);
  const compared = versus && versus.points.length > 0 ? versus : null;
  const ends = [last[0], row.ahead?.points.at(-1)?.[0], compared?.points.at(-1)?.[0]].filter((d): d is string => d !== undefined);
  const untilISO = ends.reduce((a, b) => (b > a ? b : a));

  const line = (role: LineRole, owner: Drawable, label: string, points: readonly MacroPoint[], measure: Measure): ChartLine => ({
    role,
    label,
    frequency: owner.frequency,
    points: points.map(([date, value]) => [date, value / (measure.divisor ?? 1)]),
    last: measure.value((points.at(-1) ?? owner.points.at(-1)!)[1]),
  });
  const pane = (owner: Drawable, lines: readonly ChartLine[], targetCount: number): ChartPane => {
    const values = lines.flatMap((l) => l.points.map(([, v]) => v));
    const span = Math.max(...values) - Math.min(...values);
    return { rowId: owner.id, measure: owner.measure, lines, axis: buildLinearAxis(values, { pad: span * 0.06 || Math.abs(values[0]) * 0.02, targetCount }) };
  };

  const main = seen(row.points);
  const lines = [line("main", row, row.label, main, row.measure)];
  // La línea de lo que se espera sale del último dato, para que no quede suelta.
  if (row.ahead) lines.push(line("ahead", row, row.ahead.label, [last, ...row.ahead.points], row.measure));
  const limit = row.limit ? seen(row.limit.points).filter(([date]) => date <= untilISO) : [];
  if (limit.length > 0) lines.push(line("limit", row, row.limit!.label, limit, row.measure));
  const against = compared && line("versus", compared, compared.label, seen(compared.points), compared.measure);
  const sameAxis = compared !== null && compared.unit === row.unit;

  const values = main.map(([, v]) => v);
  return {
    fromISO,
    untilISO,
    panes: [
      pane(row, against && sameAxis ? [...lines, against] : lines, 8),
      ...(against && against.points.length > 0 && !sameAxis ? [pane(compared!, [against], 5)] : []),
    ],
    ticks: buildTicks(fromISO, untilISO, months, row),
    stats: {
      change: main.length > 1 ? writeChange(row.measure.change(main[0][1], last[1]), row.measure) : null,
      min: row.measure.value(Math.min(...values)),
      max: row.measure.value(Math.max(...values)),
      fromISO: main[0][0],
    },
  };
}

export type ChartRow = { date: string; ts: number } & Record<LineRole, number | null>;

/** Todas las fechas de todos los cuadros, en los mismos renglones: así el cursor marca el mismo día en los dos. */
export function chartRowsOf({ panes }: DeskChartModel): ChartRow[] {
  const byDate = new Map<string, ChartRow>();
  for (const { role, points } of panes.flatMap((p) => p.lines)) {
    for (const [date, value] of points) {
      const row = byDate.get(date) ?? { date, ts: toTimestamp(date), main: null, versus: null, limit: null, ahead: null };
      row[role] = value;
      byDate.set(date, row);
    }
  }
  return [...byDate.values()].sort((a, b) => a.ts - b.ts);
}

/** Lo que vale cada línea en una fecha: su dato de ese día o el último anterior, con su fecha. */
export function readChartAt({ panes }: DeskChartModel, dateISO: string) {
  const lastMain = panes[0].lines[0].points.at(-1)![0];
  return panes.flatMap(({ lines, measure }) =>
    lines.flatMap((l) => {
      const point = lastOnOrBefore(l.points, dateISO);
      // Después del último dato va lo que se espera, y antes no hay nada que esperar.
      if (!point || (l.role === "ahead" && dateISO <= lastMain) || (l.role === "main" && dateISO > lastMain && panes[0].lines.some((o) => o.role === "ahead"))) return [];
      return [{ line: l, date: point[0], value: measure.value(point[1] * (measure.divisor ?? 1)) }];
    })
  );
}

export interface PriceTag {
  line: ChartLine;
  /** Dónde termina la línea. */
  at: MacroPoint;
  /** A qué altura va el número, en la unidad del eje: corrido si pisa a otro. */
  labelAt: number;
}

/** El último valor de cada línea, al borde derecho del cuadro. `gap` es la separación mínima, como parte del alto. */
export function priceTags({ lines, axis: { domain } }: ChartPane, gap: number): PriceTag[] {
  const [lo, hi] = domain;
  const step = (hi - lo) * gap;
  const tags = lines
    .flatMap((line) => {
      const at = line.points.at(-1);
      return at ? [{ line, at, labelAt: at[1] }] : [];
    })
    .sort((a, b) => a.at[1] - b.at[1]);
  tags.forEach((tag, i) => {
    if (i > 0) tag.labelAt = Math.max(tag.labelAt, tags[i - 1].labelAt + step);
  });
  // Si el de arriba se sale del cuadro, bajan todos los que hagan falta.
  for (let i = tags.length - 1, top = hi; i >= 0; i--, top -= step) tags[i].labelAt = Math.min(tags[i].labelAt, top);
  return tags;
}
