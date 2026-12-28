import type { CsvRow, CsvTable } from "@/lib/portfolio/csvTable";

/**
 * Lee las hojas de un .xlsx sin sumar una dependencia: es un ZIP con XML, y el navegador ya sabe descomprimir.
 * Devuelve la misma tabla de textos que `readCsv`. Las fechas salen como AAAA-MM-DD y los números con punto.
 * Las fórmulas se leen con el último valor que guardó Excel.
 */

export interface NamedTable {
  name: string;
  table: CsvTable;
}

/** Una planilla chica puede inflarse a gigas: se corta antes de llenar la memoria. */
const MAX_UNZIPPED = 60 * 1024 * 1024;
const MAX_ROWS = 50_000;
const MAX_COLUMNS = 200;

interface ZipEntry {
  method: number;
  size: number;
  offset: number;
}

const BROKEN = "La planilla está dañada o incompleta. Abrila en Excel y volvé a guardarla.";
class XlsxError extends Error {}

function zipEntries(bytes: Uint8Array): Map<string, ZipEntry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  // El índice está al final, antes de un comentario de hasta 64 KB.
  while (end >= 0 && bytes.length - end < 65_600 && view.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < 0 || view.getUint32(end, true) !== 0x06054b50) throw new XlsxError(BROKEN);
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const entries = new Map<string, ZipEntry>();
  for (let i = 0; i < count; i++) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new XlsxError(BROKEN);
    const nameLength = view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    if (view.getUint16(at + 8, true) & 1) throw new XlsxError("La planilla tiene contraseña. Guardá una copia sin contraseña.");
    entries.set(name.replace(/^\//, ""), {
      method: view.getUint16(at + 10, true),
      size: view.getUint32(at + 20, true),
      offset: view.getUint32(at + 42, true),
    });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return entries;
}

function zipReader(bytes: Uint8Array) {
  const entries = zipEntries(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let left = MAX_UNZIPPED;
  return async (name: string): Promise<string | null> => {
    const entry = entries.get(name);
    if (!entry) return null;
    const start = entry.offset + 30 + view.getUint16(entry.offset + 26, true) + view.getUint16(entry.offset + 28, true);
    const data = bytes.slice(start, start + entry.size);
    if (entry.method !== 0 && entry.method !== 8) throw new XlsxError(BROKEN);
    const source = new Blob([data]).stream();
    const reader = (entry.method === 8 ? source.pipeThrough(new DecompressionStream("deflate-raw")) : source).getReader();
    const decoder = new TextDecoder();
    let text = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      left -= value.byteLength;
      if (left < 0) {
        await reader.cancel();
        throw new XlsxError("La planilla es demasiado grande: no parece una cartera.");
      }
      text += decoder.decode(value, { stream: true });
    }
  };
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (text: string): string =>
  text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => {
    if (name) return ENTITIES[name] ?? all;
    const code = hex ? parseInt(hex, 16) : Number(dec);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
const attribute = (tag: string, name: string): string | null => {
  const m = new RegExp(`(?:^|\\s)(?:\\w+:)?${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag);
  return m ? decode(m[1] ?? m[2]) : null;
};
interface XmlElement {
  attributes: string;
  body: string;
  start: number;
  end: number;
}

/**
 * Las etiquetas pueden venir con prefijo (`x:row`), según qué programa la guardó. El texto se recorre una sola
 * vez: si a una etiqueta le falta el cierre, tampoco lo tienen las que siguen, y no se vuelve a buscar.
 */
function elements(xml: string, name: string): XmlElement[] {
  const open = new RegExp(`<(?:\\w+:)?${name}(\\s[^<>]*?)?(/)?>`, "g");
  const close = new RegExp(`</(?:\\w+:)?${name}>`, "g");
  const found: XmlElement[] = [];
  let hasClose = true;
  for (let m = open.exec(xml); m; m = open.exec(xml)) {
    const attributes = m[1] ?? "";
    if (m[2]) {
      found.push({ attributes, body: "", start: m.index, end: open.lastIndex });
      continue;
    }
    if (!hasClose) continue;
    close.lastIndex = open.lastIndex;
    const end = close.exec(xml);
    if (!end) {
      hasClose = false;
      continue;
    }
    found.push({ attributes, body: xml.slice(open.lastIndex, end.index), start: m.index, end: close.lastIndex });
    open.lastIndex = close.lastIndex;
  }
  return found;
}

/** El texto de una celda, sin la guía fonética. */
function textOf(xml: string): string {
  let [text, from] = ["", 0];
  for (const guide of elements(xml, "rPh")) {
    text += xml.slice(from, guide.start);
    from = guide.end;
  }
  return elements(text + xml.slice(from), "t").map((t) => decode(t.body)).join("");
}

/** Formatos de fecha que Excel trae numerados. */
const isBuiltInDate = (id: number): boolean => (id >= 14 && id <= 17) || id === 22 || (id >= 27 && id <= 36) || (id >= 50 && id <= 58);
const isDateFormat = (code: string): boolean => /[dy]/i.test(code.replace(/"[^"]*"|\\.|\[[^[\]]*\]/g, ""));

/** Qué estilos de celda son fechas. */
function dateStyles(xml: string | null): boolean[] {
  if (xml === null) return [];
  const custom = new Map(elements(xml, "numFmt").map((f) => [Number(attribute(f.attributes, "numFmtId")), attribute(f.attributes, "formatCode") ?? ""]));
  return elements(elements(xml, "cellXfs")[0]?.body ?? "", "xf").map((xf) => {
    const id = Number(attribute(xf.attributes, "numFmtId") ?? 0);
    const code = custom.get(id);
    return code === undefined ? isBuiltInDate(id) : isDateFormat(code);
  });
}

const DAY_MS = 86_400_000;
function serialDate(serial: number, is1904: boolean): string | null {
  // Excel cree que 1900 fue bisiesto: desde marzo de ese año, el día cero cae el 30/12/1899.
  const ms = Date.UTC(is1904 ? 1904 : 1899, is1904 ? 0 : 11, is1904 ? 1 : 30) + Math.floor(serial) * DAY_MS;
  return serial >= 61 && ms < Date.UTC(2200, 0, 1) ? new Date(ms).toISOString().slice(0, 10) : null;
}

/** Con punto decimal y sin dejar dudas: "1.234" se podría leer como mil doscientos treinta y cuatro. */
function numberText(raw: string): string {
  const value = Number(raw);
  if (raw.trim() === "" || !Number.isFinite(value)) return raw;
  let text = String(Number(value.toPrecision(15)));
  if (text.includes("e")) text = value.toFixed(12).replace(/\.?0+$/, "");
  return /\.\d{3}$/.test(text) ? `${text}0` : text;
}

function columnOf(reference: string | null): number | null {
  const letters = /^[A-Z]+/.exec(reference ?? "")?.[0];
  return letters ? [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1 : null;
}

function readSheet(xml: string, shared: readonly string[], isDate: readonly boolean[], is1904: boolean): CsvRow[] {
  const rows: CsvRow[] = [];
  let line = 0;
  for (const row of elements(elements(xml, "sheetData")[0]?.body ?? "", "row")) {
    line = Number(attribute(row.attributes, "r")) || line + 1;
    const cells: string[] = [];
    let column = -1;
    for (const c of elements(row.body, "c")) {
      column = columnOf(attribute(c.attributes, "r")) ?? column + 1;
      if (column >= MAX_COLUMNS) break;
      const type = attribute(c.attributes, "t") ?? "n";
      const raw = decode(elements(c.body, "v")[0]?.body ?? "");
      let text = raw;
      if (type === "s") text = shared[Number(raw)] ?? "";
      else if (type === "inlineStr") text = textOf(c.body);
      else if (type === "d") text = raw.slice(0, 10);
      else if (type === "e") text = "";
      else if (type === "n" && raw !== "") {
        text = (isDate[Number(attribute(c.attributes, "s") ?? 0)] ? serialDate(Number(raw), is1904) : null) ?? numberText(raw);
      }
      while (cells.length < column) cells.push("");
      cells[column] = text.replace(/[\s\u00a0]+/g, " ").trim();
    }
    if (cells.some((c) => c !== "")) rows.push({ line, cells });
    if (rows.length > MAX_ROWS) throw new XlsxError("La planilla tiene demasiadas filas: no parece una cartera.");
  }
  return rows;
}

/** Las hojas visibles que tienen algo. Con `problem`, no se pudo leer ninguna. */
export async function readXlsx(bytes: Uint8Array): Promise<{ sheets: NamedTable[]; problem: string | null }> {
  try {
    const read = zipReader(bytes);
    const workbook = await read("xl/workbook.xml");
    if (workbook === null) return { sheets: [], problem: "El archivo no es una planilla .xlsx." };
    const links = new Map(
      elements((await read("xl/_rels/workbook.xml.rels")) ?? "", "Relationship").map((r) => [attribute(r.attributes, "Id"), attribute(r.attributes, "Target") ?? ""])
    );
    const shared = elements((await read("xl/sharedStrings.xml")) ?? "", "si").map((si) => textOf(si.body));
    const isDate = dateStyles(await read("xl/styles.xml"));
    const is1904 = /^(1|true)$/.test(attribute(elements(workbook, "workbookPr")[0]?.attributes ?? "", "date1904") ?? "");
    const sheets: NamedTable[] = [];
    for (const sheet of elements(elements(workbook, "sheets")[0]?.body ?? "", "sheet")) {
      if ((attribute(sheet.attributes, "state") ?? "visible") !== "visible") continue;
      const target = links.get(/(?:^|\s)\w+:id\s*=\s*["']([^"']*)/.exec(sheet.attributes)?.[1] ?? null);
      if (!target) continue;
      const xml = await read(target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`);
      const rows = xml === null ? [] : readSheet(xml, shared, isDate, is1904);
      if (!rows.some((r) => r.cells.filter((c) => c !== "").length > 1)) continue;
      sheets.push({ name: attribute(sheet.attributes, "name") ?? "Hoja", table: { delimiter: "", encoding: "XLSX", rows, problem: null } });
    }
    return { sheets, problem: sheets.length > 0 ? null : "No se encontraron columnas en la planilla." };
  } catch (err) {
    return { sheets: [], problem: err instanceof XlsxError ? err.message : BROKEN };
  }
}
