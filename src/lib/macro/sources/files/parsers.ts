import { endOfMonthISO, monthNumber } from "@/engine/macro/months";
import { monthlyAverages, rollingPercentile } from "@/engine/macro/points";
import { buildTrimmedInflation } from "@/engine/macro/trimmedInflation";
import { readXls, type Cell, type Grid } from "@/lib/macro/sources/files/xls";
import { excelDateToISO, readXlsxSheet } from "@/lib/macro/sources/files/xlsx";
import type { MacroFileId, MacroPoint } from "@/types/macro";

/**
 * Qué series trae cada archivo del INDEC y del BCRA. La clave de cada una es el `sourceKey` del
 * catálogo. Las columnas se buscan por su título: si el organismo cambia el armado del archivo, la
 * lectura falla con un aviso en vez de tomar otra columna.
 */
export type FileSeries = Map<string, MacroPoint[]>;

/** El +0 saca el cero negativo que deja redondear, por ejemplo, −0,001. */
const round = (value: number, decimals: number) => Math.round(value * 10 ** decimals) / 10 ** decimals + 0;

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

interface IpcRow {
  code: string;
  region: string;
  date: string;
  /** null si la celda viene vacía o con "NA". */
  value: (column: "Indice_IPC" | "v_m_IPC" | "v_i_a_IPC") => number | null;
}

function* ipcRows(file: Buffer): Generator<IpcRow> {
  const lines = file.toString("latin1").split(/\r?\n/);
  const header = lines[0].replace(/"/g, "").split(";").map((h) => h.trim());
  const at = (name: string) => {
    const index = header.indexOf(name);
    if (index < 0) throw new Error(`Falta la columna ${name}`);
    return index;
  };
  const [code, period, region] = ["Codigo", "Periodo", "Region"].map(at);
  const columns = { Indice_IPC: at("Indice_IPC"), v_m_IPC: at("v_m_IPC"), v_i_a_IPC: at("v_i_a_IPC") };
  for (const line of lines.slice(1)) {
    const cells = line.replace(/"/g, "").split(";").map((c) => c.trim());
    const month = cells[period] ?? "";
    if (!/^\d{6}$/.test(month)) continue;
    yield {
      code: cells[code],
      region: cells[region] ?? "",
      date: endOfMonthISO(`${month.slice(0, 4)}-${month.slice(4)}`),
      value: (column) => {
        const raw = cells[columns[column]] ?? "";
        const value = Number(raw.replace(",", "."));
        return raw !== "" && Number.isFinite(value) ? value : null;
      },
    };
  }
}

function parseIpc(file: Buffer): FileSeries {
  const columns = [["indice", "Indice_IPC"], ["mes", "v_m_IPC"], ["anio", "v_i_a_IPC"]] as const;
  const out: FileSeries = new Map();
  for (const { code, region, date, value } of ipcRows(file)) {
    if (region !== "Nacional") continue;
    for (const [name, column] of columns) {
      const cell = value(column);
      if (cell !== null) add(out, `${code}:${name}`, date, cell);
    }
  }
  return sorted(out);
}

/** Las aperturas vienen sólo por región: acá salen la media recortada, la mediana y la difusión del país. */
function parseIpcOpenings(file: Buffer): FileSeries {
  const byRegion: FileSeries = new Map();
  for (const { code, region, date, value } of ipcRows(file)) {
    const index = value("Indice_IPC");
    if (index !== null && index > 0) add(byRegion, `${code}|${region}`, date, index);
  }
  const indexes = new Map<string, Map<string, MacroPoint[]>>();
  for (const [key, points] of sorted(byRegion)) {
    const [code, region] = key.split("|");
    if (!indexes.has(code)) indexes.set(code, new Map());
    indexes.get(code)!.set(region, points);
  }
  const out: FileSeries = new Map();
  for (const { date, trimmed, median, diffusion } of buildTrimmedInflation(indexes)) {
    add(out, "recortada", date, round(trimmed, 2));
    add(out, "mediana", date, round(median, 2));
    add(out, "difusion", date, round(diffusion, 1));
  }
  return out;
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

/** Precio y cantidad de lo que se exporta e importa. Las tres columnas se llaman igual en los dos bloques. */
function parseTradePrices(file: Buffer): FileSeries {
  const grid = firstSheet(readXls(file));
  const blocks = [
    ["expo", columnTitled(grid, /^exportaciones/i)],
    ["impo", columnTitled(grid, /^importaciones/i)],
  ] as const;
  const columns = blocks.flatMap(([key, from]) => [
    [`${key}:precio`, columnTitled(grid, /^precio/i, from)] as const,
    [`${key}:cantidad`, columnTitled(grid, /^cantidad/i, from)] as const,
  ]);
  if (columns[1][1] >= blocks[1][1]) throw new Error("Las columnas de exportación e importación se mezclan");
  const out: FileSeries = new Map();
  for (const { date, cells } of monthlyRows(grid)) {
    for (const [key, column] of columns) {
      const value = asNumber(cells[column]);
      if (value !== null) add(out, key, date, round(value, 2));
    }
  }
  return sorted(out);
}

const SECTOR_LETTERS = "ABCDEFGHIJKLMNO";

/** Variación en 12 meses de cada sector. La clave es la letra con que lo publica el INDEC. */
function parseEmaeSectors(file: Buffer): FileSeries {
  const grid = readXls(file).get("Tabla Var Letras");
  if (!grid) throw new Error("Falta la hoja con las variaciones por sector");
  const columns = [...SECTOR_LETTERS].map((letter) => [letter, columnTitled(grid, new RegExp(`^${letter}\\s*-`))] as const);
  const taxes = columnTitled(grid, /^impuestos netos/i);
  const out: FileSeries = new Map();
  for (const { date, cells } of monthlyRows(grid)) {
    for (const [key, column] of [...columns, ["impuestos", taxes] as const]) {
      const value = asNumber(cells[column]);
      if (value !== null) add(out, key, date, round(value, 2));
    }
  }
  return sorted(out);
}

// ---------------------------------------------------------------------------
// Series diarias en .xlsx: la fecha en la primera columna
// ---------------------------------------------------------------------------

/** Lee las columnas pedidas. Las filas del final, sin fecha, se saltean. */
function dailyColumns(grid: Grid, columns: ReadonlyArray<readonly [key: string, column: number]>, decimals: number): FileSeries {
  const out: FileSeries = new Map();
  for (const row of grid) {
    const serial = asNumber(row[0]);
    if (serial === null) continue;
    for (const [key, column] of columns) {
      const value = asNumber(row[column]);
      if (value !== null) add(out, key, excelDateToISO(serial), round(value, decimals));
    }
  }
  return sorted(out);
}

/** Años contra los que se compara el tipo de cambio real de hoy. */
const REAL_FX_YEARS = 10;

function parseRealFx(file: Buffer): FileSeries {
  const grid = readXlsxSheet(file, "ITCRM y bilaterales");
  const out = dailyColumns(
    grid,
    [
      ["itcrm", columnTitled(grid, /^ITCRM\s*$/)],
      ["brasil", columnTitled(grid, /^ITCRB Brasil/)],
      ["eeuu", columnTitled(grid, /^ITCRB Estados Unidos/)],
      ["china", columnTitled(grid, /^ITCRB China/)],
      ["euro", columnTitled(grid, /^ITCRB Zona Euro/)],
    ],
    2
  );
  const total = out.get("itcrm") ?? [];
  const lastYear = Number(total.at(-1)?.[0].slice(0, 4) ?? 0);
  // El percentil va contra diez años de datos, que no viajan al tablero: se calcula acá.
  out.set("itcrm:percentil", rollingPercentile(total, REAL_FX_YEARS, `${lastYear - 2}-01-01`).map(([date, v]) => [date, round(v, 1)]));
  out.set("itcrm:mes", monthlyAverages(total).map(([date, v]) => [date, round(v, 2)]));
  return out;
}

function parseCommodities(file: Buffer): FileSeries {
  const grid = readXlsxSheet(file, "IPMP diario");
  return dailyColumns(
    grid,
    [
      ["total", columnTitled(grid, /^IPMP\s*\(/)],
      ["agro", columnTitled(grid, /^IPMP\s+Productos agropecuarios/)],
      ["metales", columnTitled(grid, /^IPMP\s+Metales/)],
      ["hidrocarburos", columnTitled(grid, /^IPMP\s+Hidrocarburos/)],
    ],
    2
  );
}

// ---------------------------------------------------------------------------
// Balance cambiario: cada columna tiene un código fijo
// ---------------------------------------------------------------------------

export const EXCHANGE_BALANCE_SHEET = "Balance Cambiario";

/**
 * Columnas del balance cambiario, por su código y con el título que tienen que llevar. Los títulos
 * ocupan varias filas; en cada concepto el neto es la primera columna y no repite el nombre, que
 * está en la de al lado.
 */
const EXCHANGE_COLUMNS: ReadonlyArray<{ key: string; code: string; title: RegExp; titleAt: 0 | 1 }> = [
  { key: "cuenta-corriente", code: "bal001", title: /BALANCE CAMBIARIO/, titleAt: 0 },
  { key: "inversion-directa", code: "bal025", title: /^Inversión directa/, titleAt: 1 },
  { key: "deuda-privada", code: "bal031", title: /^Préstamos financieros, títulos de deuda/, titleAt: 1 },
  { key: "dolarizacion", code: "bal040", title: /^Compra-venta de billetes/, titleAt: 1 },
];

export function parseExchangeBalance(grid: Grid): FileSeries {
  const codesRow = grid.findIndex((row) => row.includes(EXCHANGE_COLUMNS[0].code));
  if (codesRow < 0) throw new Error("Falta la fila con los códigos de las columnas");
  const columns = EXCHANGE_COLUMNS.map(({ key, code, title, titleAt }) => {
    const column = grid[codesRow].indexOf(code);
    const titled = grid.slice(0, codesRow).some((row) => typeof row[column + titleAt] === "string" && title.test(String(row[column + titleAt])));
    if (column < 0 || !titled) throw new Error(`Cambió la columna ${code}`);
    return [key, column] as const;
  });
  const out: FileSeries = new Map();
  for (const row of grid.slice(codesRow + 1)) {
    const month = asNumber(row[0]);
    if (month === null) continue;
    for (const [key, column] of columns) {
      const value = asNumber(row[column]);
      if (value !== null) add(out, key, endOfMonthISO(excelDateToISO(month).slice(0, 7)), round(value, 2));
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
/** Se releva por año y no por mes, en miles de millones: acá va en millones, como lo publica Hacienda. */
const REM_FISCAL = { variable: /^Resultado primario del SPNF$/i, reference: /^miles de millones \$$/ };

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
    if (REM_FISCAL.variable.test(name.trim()) && REM_FISCAL.reference.test(ref.trim())) {
      const ahead = Number(periodText) - Number(surveyed.slice(0, 4));
      const key = ahead === 0 ? "primario:anio" : ahead === 1 ? "primario:siguiente" : null;
      if (key) add(out, key, endOfMonthISO(surveyed.slice(0, 7)), round(value * 1000, 1));
      continue;
    }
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

/**
 * Archivos que se bajan enteros y están siempre en la misma dirección. La planilla de reservas es un PDF por
 * mes, la curva de EE.UU. un archivo por año, del balance cambiario se baja una hoja y el resultado fiscal se
 * busca en las noticias de Hacienda.
 */
export type WholeFileId = Exclude<MacroFileId, "bcra-planilla" | "bcra-cambios" | "us-treasury" | "hacienda-imig">;

/** Lee un archivo entero. Lanza si no tiene el formato esperado. */
export const FILE_PARSERS: Record<WholeFileId, (file: Buffer) => FileSeries> = {
  "indec-ipc": parseIpc,
  "indec-emae": parseEmae,
  "indec-ica": parseIca,
  "indec-aperturas": parseIpcOpenings,
  "indec-emae-sectores": parseEmaeSectors,
  "indec-precios-comercio": parseTradePrices,
  "bcra-itcrm": parseRealFx,
  "bcra-ipmp": parseCommodities,
  "bcra-rem": parseRem,
};
