import { inflateRawSync } from "node:zlib";
import type { Cell, Grid } from "@/lib/macro/sources/files/xls";

/**
 * Lector mínimo de planillas .xlsx, el formato en que el BCRA publica el REM, el tipo de cambio real y
 * el balance cambiario. Un .xlsx es un .zip con un XML por hoja; acá se leen los valores y nada más.
 */
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;

/** Una parte del .zip: dónde empieza y cuánto ocupa comprimida. */
export interface ZipEntry {
  method: number;
  size: number;
  nameLength: number;
  offset: number;
}

/** El índice del .zip, que está al final. `start` es en qué byte del archivo empieza `tail`. */
export function readZipDirectory(tail: Buffer, start = 0): Map<string, ZipEntry> {
  // Lo último es un comentario de largo variable.
  let end = tail.length - 22;
  while (end >= 0 && tail.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error("No es un .xlsx");
  const entries = new Map<string, ZipEntry>();
  let at = tail.readUInt32LE(end + 16) - start;
  if (at < 0) throw new Error("El índice del .xlsx no entra en lo que se leyó");
  for (let i = tail.readUInt16LE(end + 10); i > 0 && tail.readUInt32LE(at) === 0x02014b50; i--) {
    const nameLength = tail.readUInt16LE(at + 28);
    entries.set(tail.toString("utf8", at + 46, at + 46 + nameLength), {
      method: tail.readUInt16LE(at + 10),
      size: tail.readUInt32LE(at + 20),
      nameLength,
      offset: tail.readUInt32LE(at + 42),
    });
    at += 46 + nameLength + tail.readUInt16LE(at + 30) + tail.readUInt16LE(at + 32);
  }
  return entries;
}

/** Lugar que puede ocupar el encabezado de una parte además del nombre. */
const MAX_EXTRA_BYTES = 1024;

/** Desde y hasta qué byte pedir para tener una parte entera. */
export const entrySpan = ({ offset, nameLength, size }: ZipEntry): [from: number, to: number] => [
  offset,
  offset + 30 + nameLength + MAX_EXTRA_BYTES + size,
];

/** `bytes` empieza donde empieza la parte. */
export function inflateEntry(bytes: Buffer, { method, size }: ZipEntry): Buffer {
  const start = 30 + bytes.readUInt16LE(26) + bytes.readUInt16LE(28);
  const data = bytes.subarray(start, start + size);
  return method === 0 ? data : inflateRawSync(data, { maxOutputLength: MAX_ENTRY_BYTES });
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decodeXml = (text: string) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, name: string) =>
    name.startsWith("#x") || name.startsWith("#X")
      ? String.fromCodePoint(parseInt(name.slice(2), 16))
      : name.startsWith("#")
        ? String.fromCodePoint(Number(name.slice(1)))
        : (ENTITIES[name] ?? whole)
  );

/** Un texto puede venir partido en tramos con distinto formato. */
const joinRuns = (xml: string) =>
  decodeXml(Array.from(xml.replace(/<rPh[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g), (m) => m[1]).join(""));

function columnIndex(ref: string): number {
  let index = 0;
  for (let i = 0; i < ref.length && ref.charCodeAt(i) >= 65; i++) index = index * 26 + ref.charCodeAt(i) - 64;
  return index - 1;
}

function parseSheet(xml: string, strings: readonly string[]): Grid {
  const grid: Grid = [];
  for (const [, attributes, body] of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const rowNumber = Number(/\br="(\d+)"/.exec(attributes)?.[1] ?? grid.length + 1);
    while (grid.length < rowNumber - 1) grid.push([]);
    const cells: Cell[] = [];
    for (const [, cellAttributes, content] of (body ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = /\br="([A-Z]+)\d+"/.exec(cellAttributes)?.[1];
      const type = /\bt="(\w+)"/.exec(cellAttributes)?.[1] ?? "n";
      const column = ref ? columnIndex(ref) : cells.length;
      while (cells.length < column) cells.push(null);
      const raw = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(content ?? "")?.[1];
      cells[column] =
        type === "inlineStr"
          ? joinRuns(content ?? "")
          : raw === undefined || type === "e"
            ? null
            : type === "s"
              ? (strings[Number(raw)] ?? null)
              : type === "n"
                ? Number(raw)
                : decodeXml(raw);
    }
    grid.push(cells);
  }
  return grid;
}

export const WORKBOOK = "xl/workbook.xml";
export const WORKBOOK_RELS = "xl/_rels/workbook.xml.rels";
export const SHARED_STRINGS = "xl/sharedStrings.xml";

const sheetTags = (workbook: string | null) =>
  Array.from((workbook ?? "").matchAll(/<sheet\b[^>]*>/g), ([tag]) => ({ tag, name: decodeXml(/\bname="([^"]*)"/.exec(tag)?.[1] ?? "").trim() }));

/** En qué parte del .zip está una hoja. Lanza si el libro no la tiene. */
export function sheetPath(workbook: string | null, relations: string | null, sheetName: string): string {
  const wanted = sheetTags(workbook).find(({ name }) => name === sheetName)?.tag;
  const relId = wanted && /\br:id="([^"]+)"/.exec(wanted)?.[1];
  const relation = Array.from((relations ?? "").matchAll(/<Relationship\b[^>]*>/g), (m) => m[0]).find((tag) => tag.includes(`Id="${relId}"`));
  const target = relation && /\bTarget="([^"]+)"/.exec(relation)?.[1];
  if (!target) throw new Error(`El .xlsx no trae la hoja "${sheetName}"`);
  return target.startsWith("/") ? target.slice(1) : `xl/${target}`;
}

export function readSheet(sheet: string, sharedStrings: string | null): Grid {
  return parseSheet(sheet, Array.from((sharedStrings ?? "").matchAll(/<si>([\s\S]*?)<\/si>/g), (m) => joinRuns(m[1])));
}

function textReader(file: Buffer): (part: string) => string | null {
  const directory = readZipDirectory(file);
  return (part) => {
    const entry = directory.get(part);
    // Algunos programas (el de la CNV, por ejemplo) escriben las etiquetas con prefijo: <x:row> es <row>.
    return entry ? inflateEntry(file.subarray(entry.offset), entry).toString("utf8").replace(/<(\/?)x:/g, "<$1") : null;
  };
}

/** Los nombres de las hojas del libro. Lanza si el archivo no es un .xlsx. */
export const listXlsxSheets = (file: Buffer): string[] => sheetTags(textReader(file)(WORKBOOK)).map(({ name }) => name);

/** Una hoja del libro, por su nombre. Lanza si el archivo no es un .xlsx o si la hoja no está. */
export function readXlsxSheet(file: Buffer, sheetName: string): Grid {
  const text = textReader(file);
  const sheet = text(sheetPath(text(WORKBOOK), text(WORKBOOK_RELS), sheetName));
  if (sheet === null) throw new Error(`El .xlsx no trae la hoja "${sheetName}"`);
  return readSheet(sheet, text(SHARED_STRINGS));
}

/** Fecha de una planilla (días desde el 30/12/1899) a YYYY-MM-DD. */
export function excelDateToISO(serial: number): string {
  return new Date(Math.round((serial - 25_569) * 86_400_000)).toISOString().slice(0, 10);
}
