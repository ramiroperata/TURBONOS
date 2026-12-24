import { excelDateToISO, listXlsxSheets, readXlsxSheet } from "@/lib/macro/sources/files/xlsx";
import type { Cell, Grid } from "@/lib/macro/sources/files/xls";

/** Un mes del Sector Público Nacional en base caja, en millones de pesos. */
export interface FiscalMonth {
  ingresos: number;
  gasto: number;
  primario: number;
  intereses: number;
  financiero: number;
  /** Hacienda los informa desde 2026. */
  extraordinarios?: number;
  programa?: number;
}
export type FiscalMonths = Record<string, FiscalMonth>;

const ROWS: Record<keyof FiscalMonth, RegExp> = {
  ingresos: /^ingresos totales$/,
  gasto: /^gastos primarios$/,
  primario: /^resultado primario$/,
  intereses: /^intereses netos$/,
  financiero: /^resultado financiero$/,
  extraordinarios: /^recursos extraordinarios/,
  programa: /^resultado primario segun programa/,
};
const REQUIRED = ["ingresos", "gasto", "primario", "intereses", "financiero"] as const;

/** Los títulos ocupan las primeras columnas, corridos según el nivel. */
const LABEL_COLUMNS = 6;
const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").replace(/\s+/g, " ").trim().toLowerCase();
const labelOf = (row: readonly Cell[]) => plain(String(row.slice(0, LABEL_COLUMNS).find((c) => typeof c === "string" && c.trim() !== "") ?? ""));

/** YYYY-MM si la celda es el primer día de un mes, que es como el archivo encabeza cada columna. */
function monthOf(cell: Cell): string | null {
  if (typeof cell !== "number" || cell < 40_000 || cell > 80_000) return null;
  const date = excelDateToISO(cell);
  return date.endsWith("-01") ? date.slice(0, 7) : null;
}

/** Diferencia, en millones, que puede dejar el redondeo. */
const TOLERANCE = 1;
const round = (value: number) => Math.round(value * 10) / 10 + 0;

function monthsInSheet(grid: Grid): FiscalMonths {
  const top = grid.findIndex((row) => ROWS.ingresos.test(labelOf(row)));
  const header = grid.slice(0, Math.max(0, top)).findLast((row) => row.some((cell) => monthOf(cell) !== null));
  if (!header) return {};
  const rows = Object.fromEntries(
    Object.entries(ROWS).map(([key, title]) => [key, grid.find((row) => title.test(labelOf(row)))])
  ) as Record<keyof FiscalMonth, Cell[] | undefined>;
  const months: FiscalMonths = {};
  header.forEach((cell, column) => {
    const month = monthOf(cell);
    if (!month || months[month]) return;
    const at = (key: keyof FiscalMonth) => {
      const value = rows[key]?.[column];
      return typeof value === "number" && Number.isFinite(value) ? round(value) : undefined;
    };
    const values = Object.fromEntries((Object.keys(ROWS) as Array<keyof FiscalMonth>).flatMap((key) => (at(key) === undefined ? [] : [[key, at(key)]])));
    if (REQUIRED.some((key) => values[key] === undefined)) return;
    const { ingresos, gasto, primario, intereses, financiero } = values as unknown as FiscalMonth;
    // Si las partes no cierran, se leyó otra columna u otro renglón.
    if (Math.abs(ingresos - gasto - primario) > TOLERANCE || Math.abs(primario - intereses - financiero) > TOLERANCE) {
      throw new Error(`Las cuentas de ${month} no cierran`);
    }
    months[month] = values as unknown as FiscalMonth;
  });
  return months;
}

/**
 * Lee el informe mensual de ingresos y gastos (IMIG) de la Secretaría de Hacienda. Según el mes, el libro
 * trae una hoja con todos los meses del año o sólo una con el mes y el mismo mes del año anterior: se usa la
 * que más trae. Lanza si ninguna tiene `month`.
 */
export function readFiscalReport(file: Buffer, month: string): FiscalMonths {
  const sheets = listXlsxSheets(file).map((name) => monthsInSheet(readXlsxSheet(file, name)));
  const best = sheets.filter((months) => months[month]).sort((a, b) => Object.keys(b).length - Object.keys(a).length)[0];
  if (!best) throw new Error(`El archivo no trae ${month}`);
  return best;
}
