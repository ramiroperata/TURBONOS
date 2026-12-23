import { MACRO_CATALOG, type MacroCatalogEntry } from "@/data/macro/catalog";
import { IMPACT_FACTORS, type FamilyImpact, type ImpactCurrency, type ImpactFactor, type ShockInputs } from "@/engine/macro/bondImpact";
import type { MacroBoardResponse, MacroPoint, MacroUnit } from "@/types/macro";

const UNIT_SUFFIX: Record<MacroUnit, string> = {
  USD_M: "usd_millones",
  ARS_M: "ars_millones",
  ARS_PER_USD: "ars_por_usd",
  CNY_PER_USD: "cny_por_usd",
  BRL_PER_USD: "brl_por_usd",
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

/**
 * El efecto de cada movimiento en cada bono, en %. El tamaño del movimiento va en el encabezado: el
 * archivo se tiene que entender solo.
 */
export function buildImpactCsv(input: {
  families: readonly FamilyImpact[];
  inputs: ShockInputs;
  nextIpcMonth: string;
  currency: ImpactCurrency;
}): string {
  const { families, inputs, nextIpcMonth, currency } = input;
  const columns: Record<ImpactFactor, string> = {
    ipc: `ipc_${inputs.ipcPp}_pp_desde_${nextIpcMonth}_por_${inputs.ipcMonths}_mes`,
    dolar: `dolar_oficial_${inputs.fxPct}_pct`,
    tasa: `tasa_en_pesos_${inputs.arsRateBps}_pb`,
    riesgo: `riesgo_pais_${inputs.countryRiskBps}_pb`,
  };
  const header = ["familia", "ticker", "vencimiento", "put", "duration_modificada", "ultimo_ipc", ...IMPACT_FACTORS.map((f) => columns[f]), `todo_junto_en_${currency.toLowerCase()}`];
  const rows = families.flatMap((family) =>
    family.rows.map((r) => [
      family.label,
      r.ticker,
      r.maturityDate,
      r.putDate ?? "",
      r.modifiedDuration?.toFixed(3) ?? "",
      r.lastIpcMonth ?? "",
      ...IMPACT_FACTORS.map((f) => r.byFactor[f].toFixed(4)),
      r.total.toFixed(4),
    ])
  );
  return toCsv([header, ...rows].map((cells) => cells.join(",")));
}
