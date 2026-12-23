import { endOfMonthISO, monthNumber } from "@/engine/macro/months";
import { readXls, type Cell, type Grid } from "@/lib/macro/sources/files/xls";
import { excelDateToISO, readXlsxSheet } from "@/lib/macro/sources/files/xlsx";
import type { MacroFileId, MacroPoint } from "@/types/macro";

/**
 * Qué series trae cada archivo del INDEC y del BCRA. La clave de cada una es el `sourceKey` del
 * catálogo. Las columnas se buscan por su título: si el organismo cambia el armado del archivo, la
 * lectura falla con un aviso en vez de tomar otra columna.
 */
export type FileSeries = Map<string, MacroPoint[]>;

const round = (value: number, decimals: number) => Math.round(value * 10 ** decimals) / 10 ** decimals;

function add(series: FileSeries, key: string, date: string, value: number): void {
  const points = series.get(key);
  if (points) points.push([date, value]);
  else series.set(key, [[date, value]]);
}

function sorted(series: FileSeries): FileSeries {
  return new Map([...series].map(([key, points]) => [key, [...new Map(points)].sort(([a], [b]) => a.localeCompare(b))]));
}

// ---------------------------------------------------------------------------
// IPC: CSV con una fila por código, mes y región
// ---------------------------------------------------------------------------

function parseIpc(file: Buffer): FileSeries {
  const lines = file.toString("latin1").split(/\r?\n/);
  const header = lines[0].replace(/"/g, "").split(";").map((h) => h.trim());
  const at = (name: string) => {
    const index = header.indexOf(name);
    if (index < 0) throw new Error(`Falta la columna ${name}`);
    return index;
  };
  const code = at("Codigo");
  const period = at("Periodo");
  const region = at("Region");
  const columns = [
    ["indice", at("Indice_IPC")],
    ["mes", at("v_m_IPC")],
    ["anio", at("v_i_a_IPC")],
  ] as const;
  const out: FileSeries = new Map();
  for (const line of lines.slice(1)) {
    const cells = line.replace(/"/g, "").split(";");
    const month = cells[period]?.trim() ?? "";
    if (cells[region]?.trim() !== "Nacional" || !/^\d{6}$/.test(month)) continue;
    const date = endOfMonthISO(`${month.slice(0, 4)}-${month.slice(4)}`);
    for (const [name, index] of columns) {
      const raw = cells[index]?.trim() ?? "";
      const value = Number(raw.replace(",", "."));
      if (raw !== "" && Number.isFinite(value)) add(out, `${cells[code].trim()}:${name}`, date, value);
    }
  }
  return sorted(out);
}

// ---------------------------------------------------------------------------
// Planillas con el año en la primera columna, sólo en enero, y el mes en la segunda
// ---------------------------------------------------------------------------

interface MonthlyRow {
  year: number;
  date: string;
  cells: readonly Cell[];
}

function monthlyRows(grid: Grid): MonthlyRow[] {
  const rows: MonthlyRow[] = [];
  let year = 0;
  let last = "";
  for (const cells of grid) {
    // Los años provisorios llevan un asterisco: "2026*".
    const newYear = /^\s*(\d{4})\s*\**\s*$/.exec(String(cells[0] ?? ""))?.[1];
    if (newYear) year = Number(newYear);
    const month = typeof cells[1] === "string" ? monthNumber(cells[1].replace(/[^\p{L}]/gu, "")) : null;
    if (!month || !year) continue;
    const date = endOfMonthISO(`${year}-${String(month).padStart(2, "0")}`);
    // Un año que no se reconoció haría que un mes pise al del año anterior.
    if (date <= last) throw new Error(`Los meses no van en orden: ${date} después de ${last}`);
    rows.push({ year, date, cells });
    last = date;
  }
  return rows;
}

const asNumber = (cell: Cell | undefined) => (typeof cell === "number" && Number.isFinite(cell) ? cell : null);

/** Columna cuyo título empieza con `title`, a partir de `from`. */
function columnTitled(grid: Grid, title: RegExp, from = 0): number {
  for (const row of grid.slice(0, 8)) {
    const index = row.findIndex((cell, i) => i >= from && typeof cell === "string" && title.test(cell));
    if (index >= 0) return index;
  }
  throw new Error(`Falta la columna ${title.source}`);
}

function firstSheet(sheets: ReadonlyMap<string, Grid>): Grid {
  const [grid] = sheets.values();
  if (!grid) throw new Error("El libro no trae hojas");
  return grid;
}

function parseEmae(file: Buffer): FileSeries {
  const grid = firstSheet(readXls(file));
  const adjusted = columnTitled(grid, /serie desestacionalizada/i);
  const yearly = columnTitled(grid, /igual per[ií]odo del a[ñn]o anterior/i);
  const monthly = columnTitled(grid, /mes anterior/i, adjusted);
  const out: FileSeries = new Map();
  const rows = monthlyRows(grid);
  for (const { year, date, cells } of rows) {
    const index = asNumber(cells[adjusted]);
    const month = asNumber(cells[monthly]);
    const twelve = asNumber(cells[yearly]);
    if (index !== null) add(out, "desestacionalizado", date, round(index, 4));
    if (month !== null) add(out, "mes", date, round(month, 2));
    // El primer año no tiene contra qué compararse y el INDEC lo completa con ceros.
    if (twelve !== null && year > rows[0].year) add(out, "anio", date, round(twelve, 2));
  }
  return sorted(out);
}

function parseIca(file: Buffer): FileSeries {
  const grid = firstSheet(readXls(file));
  const columns = [
    ["exportaciones", columnTitled(grid, /^exportaciones/i)],
    ["importaciones", columnTitled(grid, /^importaciones/i)],
    ["saldo", columnTitled(grid, /^saldo/i)],
  ] as const;
  const out: FileSeries = new Map();
  for (const { date, cells } of monthlyRows(grid)) {
    for (const [key, column] of columns) {
      const value = asNumber(cells[column]);
      if (value !== null) add(out, key, date, round(value, 2));
    }
  }
  return sorted(out);
}

// ---------------------------------------------------------------------------
// REM: una fila por encuesta, variable y período
// ---------------------------------------------------------------------------

const REM_VARIABLES: ReadonlyArray<{ key: string; variable: RegExp; reference: RegExp }> = [
  { key: "ipc", variable: /^Precios minoristas \(IPC nivel general; INDEC\)$/, reference: /^var\. % mensual$/ },
  { key: "nucleo", variable: /^Precios minoristas \(IPC núcleo; INDEC\)$/, reference: /^var\. % mensual$/ },
  { key: "expo", variable: /^Exportaciones$/, reference: /^millones de USD$/ },
  { key: "impo", variable: /^Importaciones$/, reference: /^millones de USD$/ },
  { key: "dolar", variable: /^Tipo de cambio nominal$/, reference: /^\$\/USD$/ },
  { key: "tamar", variable: /^Tasa de interés \(TAMAR\)$/, reference: /^TNA; %$/ },
];

function parseRem(file: Buffer): FileSeries {
  const grid = readXlsxSheet(file, "Base de Datos Completa");
  const header = grid.find((row) => row.includes("Mediana"));
  const at = (name: string) => {
    const index = header?.indexOf(name) ?? -1;
    if (index < 0) throw new Error(`Falta la columna ${name}`);
    return index;
  };
  const [survey, variable, reference, period, median, deviation] = [
    "Fecha de pronóstico",
    "Variable",
    "Referencia",
    "Período",
    "Mediana",
    "Desvío",
  ].map(at);

  /** Por serie y mes relevado, la última encuesta. */
  const latest = new Map<string, { surveyed: string; date: string; median: number; deviation: number | null }>();
  const out: FileSeries = new Map();
  const known = new Map<string, string | null>();
  for (const row of grid) {
    const name = row[variable];
    const ref = row[reference];
    const surveyedOn = asNumber(row[survey]);
    const value = asNumber(row[median]);
    if (typeof name !== "string" || typeof ref !== "string" || surveyedOn === null || value === null) continue;
    const surveyed = excelDateToISO(surveyedOn);
    const periodText = row[period];
    if (typeof periodText === "string") {
      // Los períodos anuales y trimestrales también vienen como texto; los mensuales, como fecha.
      if (/^próx\. 12 meses$/i.test(periodText.trim()) && REM_VARIABLES[0].variable.test(name.trim())) {
        add(out, "ipc:12m", endOfMonthISO(surveyed.slice(0, 7)), round(value, 4));
      }
      continue;
    }
    const id = `${name}|${ref}`;
    let key = known.get(id);
    if (key === undefined) {
      key = REM_VARIABLES.find((v) => v.variable.test(name.trim()) && v.reference.test(ref.trim()))?.key ?? null;
      known.set(id, key);
    }
    const month = asNumber(periodText);
    if (!key || month === null) continue;
    const date = endOfMonthISO(excelDateToISO(month).slice(0, 7));
    // Una encuesta posterior al mes ya conocía el dato: no sirve para medir la sorpresa.
    if (surveyed > date) continue;
    const slot = `${key}|${date}`;
    const previous = latest.get(slot);
    if (previous && previous.surveyed >= surveyed) continue;
    latest.set(slot, { surveyed, date, median: value, deviation: asNumber(row[deviation]) });
  }
  for (const [slot, row] of latest) {
    const key = slot.slice(0, slot.indexOf("|"));
    add(out, `${key}:mediana`, row.date, round(row.median, 4));
    if (row.deviation !== null) add(out, `${key}:desvio`, row.date, round(row.deviation, 4));
  }
  return sorted(out);
}

/** Archivos que traen toda la historia. La planilla de reservas va aparte: es un PDF por mes. */
export type WholeFileId = Exclude<MacroFileId, "bcra-planilla">;

/** Lee un archivo entero. Lanza si no tiene el formato esperado. */
export const FILE_PARSERS: Record<WholeFileId, (file: Buffer) => FileSeries> = {
  "indec-ipc": parseIpc,
  "indec-emae": parseEmae,
  "indec-ica": parseIca,
  "bcra-rem": parseRem,
};
