import { MACRO_CATALOG, type MacroCatalogEntry } from "@/data/macro/catalog";
import type { MacroBoardResponse, MacroPoint, MacroUnit } from "@/types/macro";

const UNIT_SUFFIX: Record<MacroUnit, string> = {
  USD_M: "usd_millones",
  ARS_M: "ars_millones",
  ARS_PER_USD: "ars_por_usd",
  CNY_PER_USD: "cny_por_usd",
  TNA_PCT: "tna_pct",
  PCT: "pct",
  BPS: "pb",
  INDEX: "indice",
};

const columnName = (def: MacroCatalogEntry) => `${def.id.replace(/-/g, "_")}_${UNIT_SUFFIX[def.unit]}`;
/** La marca del principio hace que Excel lea bien los acentos. */
const toCsv = (lines: string[]) => `\uFEFF${lines.join("\r\n")}`;

/** CSV con la fecha y el valor tal como lo publica la fuente. La unidad va en el encabezado. */
export function buildSeriesCsv(def: MacroCatalogEntry, points: readonly MacroPoint[]): string {
  return toCsv([`fecha,${columnName(def)}`, ...points.map(([date, value]) => `${date},${value}`)]);
}

/**
 * Las series del tablero en un archivo, desde la primera fecha de las diarias: una fila por fecha y
 * una columna por serie. Los pronósticos siguen más allá de hoy.
 */
export function buildBoardCsv(board: MacroBoardResponse): string {
  const starts = MACRO_CATALOG.flatMap((def) => (def.frequency === "D" ? (board.series[def.id].points[0]?.[0] ?? []) : [])).sort();
  const from = starts[0] ?? "";
  const defs = MACRO_CATALOG.filter((def) => def.onBoard && board.series[def.id].points.length > 0);
  const byDate = new Map<string, string[]>();
  defs.forEach((def, column) => {
    for (const [date, value] of board.series[def.id].points) {
      if (date < from) continue;
      const row = byDate.get(date) ?? new Array<string>(defs.length).fill("");
      row[column] = String(value);
      byDate.set(date, row);
    }
  });
  const rows = [...byDate].sort(([a], [b]) => a.localeCompare(b)).map(([date, values]) => [date, ...values].join(","));
  return toCsv([["fecha", ...defs.map(columnName)].join(","), ...rows]);
}
