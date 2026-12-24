import { yieldMeasure, describePoints, lastYear, RATE, type MarketMove, type Measure, type MoveSessions } from "@/engine/macro/overview";
import type { DeskMarketRow, DeskRowId } from "@/engine/macro/desk";
import type { GlobalRow, GlobalRowId } from "@/engine/macro/globalContext";
import type { BondRow, BondRowId } from "@/engine/macro/marketBonds";
import { addDaysISO } from "@/engine/curveEngine";
import { depositTem, tamarTem } from "@/engine/macro/realRate";
import type { MacroPoint } from "@/types/macro";

/**
 * La tabla Mercado del monitoreo general. No calcula nada: elige y ordena renglones que ya están en la
 * pantalla de mesa, en los bonos y en el contexto global, para que las dos pantallas digan lo mismo.
 */
export type OverviewRowId = DeskRowId | BondRowId | GlobalRowId;

export interface OverviewRow {
  id: OverviewRowId;
  label: string;
  note: string;
  value: string | null;
  moves: Record<MoveSessions, MarketMove | null>;
  /** Qué porcentaje de los días de los últimos 12 meses estuvo más abajo que hoy. */
  percentile: number | null;
  /** Los últimos 12 meses, para dibujarlos. Vacía si la historia es muy corta. */
  line: readonly MacroPoint[];
  when: string;
  delayed: boolean;
}

export interface OverviewGroup {
  /** Lleva la unidad, para no repetirla en cada renglón. */
  label: string;
  rows: OverviewRow[];
}

/**
 * Lo que entra en la tabla. Cada renglón nuevo empuja lo que descuenta el mercado hacia abajo: para sumar
 * uno hay que sacar otro (`macroOverviewTable.test.ts`).
 */
export const MAX_ROWS = 22;

/** Con menos historia que esto, la línea de 12 meses sería la de unos días estirada. */
const MIN_LINE_DAYS = 90;

/** Como las Lecaps, para comparar en qué conviene colocar o tomar pesos. */
const TEM = yieldMeasure(2);

type Source = Pick<OverviewRow, "label" | "note" | "value" | "moves" | "when" | "delayed"> & {
  points: readonly MacroPoint[];
  range: { percentile: number } | null;
};

function lineOf(points: readonly MacroPoint[]): readonly MacroPoint[] {
  const year = lastYear(points);
  return year.length > 1 && year[0][0] <= addDaysISO(year[year.length - 1][0], -MIN_LINE_DAYS) ? year : [];
}

const toRow = (id: OverviewRowId, { label, note, value, moves, range, points, when, delayed }: Source, changes: Partial<OverviewRow> = {}): OverviewRow => ({
  id,
  label,
  note,
  value,
  moves,
  percentile: range?.percentile ?? null,
  line: lineOf(points),
  when,
  delayed,
  ...changes,
});

/** Una tasa que se publica en TNA, llevada a TEM. La TNA queda al lado. */
function inTem(row: DeskMarketRow, tem: (tna: number) => number, measure: Measure = TEM): Source {
  const tna = row.numbers.value;
  return {
    ...row,
    ...describePoints(row.points.map(([date, value]): MacroPoint => [date, tem(value)]), measure),
    // Una caución a más de un día no tiene historia para comparar, pero sí nivel.
    value: tna === null ? null : measure.value(tem(tna)),
    note: tna === null ? "" : `TNA ${RATE.value(tna)}`,
  };
}

export function buildOverviewTable(input: {
  desk: readonly DeskMarketRow[];
  bonds: readonly BondRow[];
  global: readonly GlobalRow[];
  /** Plazo de la caución que se muestra. */
  caucionDays: number;
}): OverviewGroup[] {
  const desk = new Map(input.desk.map((row) => [row.id, row]));
  const from = (id: DeskMarketRow["id"], change?: (row: DeskMarketRow) => Partial<OverviewRow>) => {
    const row = desk.get(id);
    return row ? [toRow(id, row, change?.(row))] : [];
  };
  const tem = (id: DeskMarketRow["id"], convert: (tna: number) => number) => {
    const row = desk.get(id);
    return row ? [toRow(id, inTem(row, convert))] : [];
  };
  const bonds = (ids: readonly BondRowId[]) => input.bonds.filter((row) => ids.includes(row.id)).map((row) => toRow(row.id, row));

  const room = desk.get("techo")?.numbers.value ?? null;
  const gap = (id: "brecha-mep" | "brecha") => {
    const row = desk.get(id);
    return row?.value ? { note: `Brecha ${row.value}${row.note && `, ${row.note}`}` } : {};
  };
  const gross = desk.get("reservas")?.value;

  return [
    {
      label: "Dólar, en pesos",
      rows: [
        ...from("dolar", () => ({ note: room === null ? "" : room > 0 ? `Techo a ${RATE.value(room)}` : "Encima del techo" })),
        ...from("mep", () => gap("brecha-mep")),
        ...from("ccl", () => gap("brecha")),
        ...from("canje"),
      ],
    },
    {
      label: "Tasas en pesos, TEM",
      rows: [...tem("caucion", (tna) => depositTem(tna, input.caucionDays)), ...tem("tamar", tamarTem), ...bonds(["fija-corta", "fija-larga"])],
    },
    { label: "CER en TEA real, dólares en TIR MEP", rows: bonds(["cer-corto", "cer-largo", "al30", "gd35", "forward-eleccion"]) },
    {
      label: "Riesgo país, reservas y bancos, en US$ M",
      rows: [
        ...from("riesgo"),
        ...from("netas", ({ note }) => ({ note: [note && "Estimadas", gross && `brutas ${gross}`].filter(Boolean).join(", ") })),
        ...from("compras", () => ({ label: "Compras BCRA", note: "12 meses" })),
        ...from("depositos", () => ({ label: "Depósitos en US$" })),
        ...from("pesos", () => ({ note: "En billones" })),
      ],
    },
    { label: "Afuera, al cierre", rows: input.global.map((row) => toRow(row.id, row)) },
  ].filter((group) => group.rows.length > 0);
}
