import { isValidIsoDate } from "@/lib/isoDate";

/**
 * Lectura de un CSV sin saber de dónde viene: el separador, la codificación y el formato de los números
 * salen del propio archivo. No sabe nada de brokers; eso está en `cocosImport.ts`.
 */

export type DecimalMark = "," | ".";

export interface CsvRow {
  /** Línea del archivo en la que empieza la fila. */
  line: number;
  cells: string[];
}

export interface CsvTable {
  delimiter: string;
  encoding: string;
  /** Sin las filas vacías. */
  rows: CsvRow[];
  /** Por qué no se pudo leer. null si salió bien. */
  problem: string | null;
}

export const MAX_BYTES = 5 * 1024 * 1024;
/** La coma va última: es la única que también aparece adentro de números y nombres. */
const DELIMITERS = [";", "\t", "|", ","] as const;
const MIN_COLUMNS = 3;

function decode(bytes: Uint8Array): { text: string; encoding: string } {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder("utf-16le").decode(bytes), encoding: "UTF-16" };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: new TextDecoder("utf-16be").decode(bytes), encoding: "UTF-16" };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "UTF-8" };
  } catch {
    return { text: new TextDecoder("windows-1252").decode(bytes), encoding: "Windows-1252" };
  }
}

/** null si una comilla queda abierta hasta el final: ahí las comillas no son de CSV. */
function splitRows(text: string, delimiter: string, quoted: boolean): CsvRow[] | null {
  const rows: CsvRow[] = [];
  let cells: string[] = [];
  let cell = "";
  let inQuotes = false;
  let line = 1;
  let startLine = 1;
  const endRow = () => {
    cells.push(cell);
    const clean = cells.map((c) => c.replace(/[\s\u00a0]+/g, " ").trim());
    if (clean.some((c) => c !== "")) rows.push({ line: startLine, cells: clean });
    cells = [];
    cell = "";
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\n") line += 1;
    if (inQuotes) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else inQuotes = false;
    } else if (quoted && ch === '"' && cell.trim() === "") {
      inQuotes = true;
      cell = "";
    } else if (ch === delimiter) {
      cells.push(cell);
      cell = "";
    } else if (ch === "\n" || (ch === "\r" && text[i + 1] !== "\n")) {
      endRow();
      startLine = ch === "\n" ? line : (line += 1);
    } else if (ch !== "\r") {
      cell += ch;
    }
  }
  if (inQuotes) return null;
  endRow();
  return rows;
}

const parseWith = (text: string, delimiter: string): CsvRow[] =>
  splitRows(text, delimiter, true) ?? splitRows(text, delimiter, false) ?? [];

function pickDelimiter(text: string): string {
  const sample = text.slice(0, 40_000);
  const isWide = (delimiter: string, columns: number) => {
    const rows = parseWith(sample, delimiter);
    const wide = rows.filter((r) => r.cells.length >= columns).length;
    return wide >= 2 && wide >= rows.length * 0.3;
  };
  return DELIMITERS.find((d) => isWide(d, MIN_COLUMNS)) ?? DELIMITERS.find((d) => isWide(d, 2)) ?? ",";
}

function binaryProblem(bytes: Uint8Array): string | null {
  if (bytes.length === 0) return "El archivo está vacío.";
  if (bytes.length > MAX_BYTES) return "El archivo pesa más de 5 MB: no parece una cartera.";
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return "Es una planilla de Excel, no un CSV.";
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) return "Es una planilla .xls vieja o con contraseña. Abrila y guardala como .xlsx o CSV, sin contraseña.";
  if (bytes[0] === 0x25 && bytes[1] === 0x50) return "Es un PDF. Hace falta el archivo CSV.";
  return null;
}

export function readCsv(bytes: Uint8Array): CsvTable {
  const empty = { delimiter: ",", encoding: "UTF-8", rows: [] };
  const problem = binaryProblem(bytes);
  if (problem) return { ...empty, problem };
  const { text, encoding } = decode(bytes);
  if (text.includes("\0")) return { ...empty, encoding, problem: "El archivo no es de texto." };
  if (/^\s*<(!doctype|html|table)/i.test(text)) {
    return { ...empty, encoding, problem: "Es una página web guardada, no un CSV. Volvé a bajarlo desde el broker." };
  }
  // Excel anota el separador en la primera línea.
  const declared = /^sep=(.)\r?\n/i.exec(text);
  const body = declared ? text.slice(declared[0].length) : text;
  const delimiter = declared ? declared[1] : pickDelimiter(body);
  const rows = parseWith(body, delimiter).map((r) => (declared ? { ...r, line: r.line + 1 } : r));
  const hasColumns = rows.some((r) => r.cells.length > 1);
  return { delimiter, encoding, rows, problem: hasColumns ? null : "No se encontraron columnas en el archivo." };
}

/** Minúsculas, sin tildes ni espacios de más. */
export const normalizeText = (text: string): string =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

/** Huella corta y estable de un texto (cyrb53). */
export function fingerprint(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** Solo letras y números: para comparar textos escritos de distinta forma. */
export const textKey = (text: string): string => normalizeText(text).replace(/[^a-z0-9]/g, "");

// ---------------------------------------------------------------------------
// Números y fechas
// ---------------------------------------------------------------------------

const CURRENCY_MARK = /u\$[sd]|us\$|usd|ars|\$/gi;

function bareNumber(text: string): { digits: string; negative: boolean } | null {
  let t = text
    .replace(/[\s\u00a0\u202f']/g, "")
    .replace(/[\u2212\u2013]/g, "-")
    .replace(CURRENCY_MARK, "")
    .replace(/%$/, "");
  let negative = false;
  if (/^\(.+\)$/.test(t)) {
    negative = true;
    t = t.slice(1, -1);
  }
  const m = /^([+-]?)(\d[\d.,]*|[.,]\d+)([+-]?)$/.exec(t);
  if (!m) return null;
  return { digits: m[2], negative: negative || m[1] === "-" || m[3] === "-" };
}

/** Separador decimal que delata el propio número. "both": sirve con los dos ("1.234"). null: no es un número. */
export function decimalEvidence(text: string): DecimalMark | "both" | null {
  const digits = bareNumber(text)?.digits;
  if (digits === undefined) return null;
  const dot = digits.lastIndexOf(".");
  const comma = digits.lastIndexOf(",");
  if (dot < 0 && comma < 0) return "both";
  if (dot >= 0 && comma >= 0) return dot > comma ? "." : ",";
  const mark: DecimalMark = dot >= 0 ? "." : ",";
  const [whole, ...groups] = digits.split(mark);
  if (groups.length > 1) return mark === "." ? "," : ".";
  return groups[0].length !== 3 || whole.length > 3 || /^0*$/.test(whole) ? mark : "both";
}

/** `mark` solo decide los números que se pueden leer de las dos formas. */
export function parseNumber(text: string | undefined, mark: DecimalMark): number | null {
  const bare = text === undefined ? null : bareNumber(text);
  if (!bare) return null;
  const evidence = decimalEvidence(text!);
  const decimal = evidence === "both" || evidence === null ? mark : evidence;
  const [whole, fraction = "", ...rest] = bare.digits.split(decimal);
  const thousands = whole.split(decimal === "," ? "." : ",");
  const isGrouped = thousands.length === 1 || (thousands[0].length <= 3 && thousands.slice(1).every((g) => g.length === 3));
  if (rest.length > 0 || !isGrouped || !/^\d*$/.test(fraction)) return null;
  const value = Number(`${thousands.join("") || "0"}.${fraction || "0"}`);
  return Number.isFinite(value) ? (bare.negative ? -value : value) : null;
}

/** Día/mes/año o año-mes-día, con o sin hora. */
export function parseDate(text: string | undefined): string | null {
  const t = (text ?? "").trim();
  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?=$|[T ])/.exec(t) ?? /^(\d{4})(\d{2})(\d{2})$/.exec(t);
  const local = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?=$|[T ,])/.exec(t);
  const parts = iso ? [iso[1], iso[2], iso[3]] : local ? [local[3], local[2], local[1]] : null;
  if (!parts) return null;
  const [y, m, d] = parts;
  const date = `${y.length === 2 ? `20${y}` : y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  if (!isValidIsoDate(date)) return null;
  // Hora universal: después de las 21 de Buenos Aires ya figura el día siguiente. A las 00:00 es solo una fecha.
  const instant = /T(\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)Z$/.exec(t);
  if (!instant || /^00:00(:00(\.0+)?)?$/.test(instant[1])) return date;
  const ms = Date.parse(`${date}T${instant[1]}Z`);
  return Number.isNaN(ms) ? null : new Date(ms - 3 * 3_600_000).toISOString().slice(0, 10);
}
