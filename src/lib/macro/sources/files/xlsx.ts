import { inflateRawSync } from "node:zlib";
import type { Cell, Grid } from "@/lib/macro/sources/files/xls";

/**
 * Lector mínimo de planillas .xlsx, el formato en que el BCRA publica la historia del REM. Un .xlsx
 * es un .zip con un XML por hoja; acá se leen los valores y nada más.
 */
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;

/** Archivos de adentro del .zip, todavía comprimidos. */
function listZipEntries(zip: Buffer): Map<string, () => Buffer> {
  // El índice está al final, después de un comentario de largo variable.
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error("No es un .xlsx");
  const entries = new Map<string, () => Buffer>();
  let at = zip.readUInt32LE(end + 16);
  for (let i = zip.readUInt16LE(end + 10); i > 0 && zip.readUInt32LE(at) === 0x02014b50; i--) {
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    const local = zip.readUInt32LE(at + 42);
    entries.set(name, () => {
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + size);
      return method === 0 ? data : inflateRawSync(data, { maxOutputLength: MAX_ENTRY_BYTES });
    });
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return entries;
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

/** Una hoja del libro, por su nombre. Lanza si el archivo no es un .xlsx o si la hoja no está. */
export function readXlsxSheet(file: Buffer, sheetName: string): Grid {
  const entries = listZipEntries(file);
  const text = (name: string) => entries.get(name)?.().toString("utf8") ?? null;
  const sheets = Array.from((text("xl/workbook.xml") ?? "").matchAll(/<sheet\b[^>]*>/g), (m) => m[0]);
  const wanted = sheets.find((tag) => decodeXml(/\bname="([^"]*)"/.exec(tag)?.[1] ?? "").trim() === sheetName);
  const relId = wanted && /\br:id="([^"]+)"/.exec(wanted)?.[1];
  const relation = Array.from((text("xl/_rels/workbook.xml.rels") ?? "").matchAll(/<Relationship\b[^>]*>/g), (m) => m[0]).find((tag) =>
    tag.includes(`Id="${relId}"`)
  );
  const target = relation && /\bTarget="([^"]+)"/.exec(relation)?.[1];
  const xml = target ? text(target.startsWith("/") ? target.slice(1) : `xl/${target}`) : null;
  if (xml === null) throw new Error(`El .xlsx no trae la hoja "${sheetName}"`);
  const strings = Array.from((text("xl/sharedStrings.xml") ?? "").matchAll(/<si>([\s\S]*?)<\/si>/g), (m) => joinRuns(m[1]));
  return parseSheet(xml, strings);
}

/** Fecha de una planilla (días desde el 30/12/1899) a YYYY-MM-DD. */
export function excelDateToISO(serial: number): string {
  return new Date(Math.round((serial - 25_569) * 86_400_000)).toISOString().slice(0, 10);
}
