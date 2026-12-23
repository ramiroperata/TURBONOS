import type { DeskMarketRow, EconomyRow } from "@/engine/macro/desk";
import { MOVE_SESSIONS } from "@/engine/macro/overview";
import { formatDateAR, formatMonthLabel } from "@/lib/format";
import { UNIT_LABEL } from "@/lib/macro/formatMacro";
import type { MacroUnit } from "@/types/macro";

/** En qué se mide el cambio: un precio cambia en %, y una tasa, en puntos. */
const CHANGE_UNIT: Partial<Record<MacroUnit, string>> = { ARS_PER_USD: "%", PCT: "pp" };

/** Con coma y sin puntos de miles, que es como lo lee un Excel en español. Vacío si falta. */
const cell = (value: number | null) => (value === null ? "" : String(Number(value.toFixed(6))).replace(".", ","));

const MARKET_HEAD = ["Mercado", "Unidad", "Fecha", "Último", "Cambio en", "1 rueda", "5 ruedas", "20 ruedas", "Mínimo 12 meses", "Máximo 12 meses", "Fuente"];
const ECONOMY_HEAD = ["Economía", "Unidad", "Mes", "Último", "REM", "Desvíos", "Mes anterior", "Un año antes", "Fuente"];

/** Las dos tablas de la pantalla de mesa, con los números sin redondear. Cada una lleva su encabezado. */
export function buildDeskCells(market: readonly DeskMarketRow[], economy: readonly EconomyRow[]): string[][][] {
  return [
    [
      MARKET_HEAD,
      ...market.map((r) => {
        const last = r.points.at(-1);
        return [
          r.label,
          UNIT_LABEL[r.unit],
          last ? formatDateAR(last[0]) : "",
          cell(r.numbers.value),
          CHANGE_UNIT[r.unit] ?? UNIT_LABEL[r.unit],
          ...MOVE_SESSIONS.map((n) => cell(r.numbers.moves[n])),
          cell(r.numbers.min),
          cell(r.numbers.max),
          r.source,
        ];
      }),
    ],
    [
      ECONOMY_HEAD,
      ...economy.map((r) => {
        const last = r.points.at(-1);
        const { value, expected, deviations, previous, yearAgo } = r.numbers;
        return [r.label, UNIT_LABEL[r.unit], last ? formatMonthLabel(last[0].slice(0, 7)) : "", ...[value, expected, deviations, previous, yearAgo].map(cell), r.source];
      }),
    ],
  ];
}

const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** Para pegar: separado por tabulaciones en una planilla, y como tabla en un mail. */
export function toClipboardTable(tables: readonly string[][][]): { text: string; html: string } {
  return {
    text: tables.map((rows) => rows.map((cells) => cells.join("\t")).join("\n")).join("\n\n"),
    html: tables
      .map((rows) => `<table>${rows.map((cells, i) => `<tr>${cells.map((c) => (i === 0 ? `<th>${escape(c)}</th>` : `<td>${escape(c)}</td>`)).join("")}</tr>`).join("")}</table>`)
      .join("<br>"),
  };
}
