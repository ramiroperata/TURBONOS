/**
 * Lector mínimo de planillas .xls (Excel 97 a 2003), el formato en que el INDEC publica el EMAE y
 * la balanza comercial. Devuelve los valores de cada hoja: ni formatos, ni fórmulas, ni gráficos.
 *
 * Un .xls son dos capas: un contenedor con sectores (CFB) y, adentro, una lista de registros (BIFF8).
 */
export type Cell = string | number | null;
/** Filas y columnas desde cero. Lo que no está es null. */
export type Grid = Cell[][];

const CFB_SIGNATURE = "d0cf11e0a1b11ae1";
const END_OF_CHAIN = 0xfffffffa;
const MAX_ROWS = 65_536;

/** El libro de adentro del contenedor. */
function readWorkbookStream(file: Buffer): Buffer {
  if (file.length < 512 || file.toString("hex", 0, 8) !== CFB_SIGNATURE) throw new Error("No es un .xls");
  const sectorSize = 1 << file.readUInt16LE(30);
  const miniSize = 1 << file.readUInt16LE(32);
  const sector = (n: number) => file.subarray((n + 1) * sectorSize, (n + 2) * sectorSize);
  const maxSectors = Math.ceil(file.length / sectorSize);

  // Dónde están los sectores de la tabla de asignación: 109 en el encabezado y el resto encadenado.
  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i++) fatSectors.push(file.readUInt32LE(76 + i * 4));
  let extra = file.readUInt32LE(68);
  for (let guard = 0; extra < END_OF_CHAIN && guard < maxSectors; guard++) {
    const block = sector(extra);
    const entries = sectorSize / 4 - 1;
    for (let i = 0; i < entries; i++) fatSectors.push(block.readUInt32LE(i * 4));
    extra = block.readUInt32LE(entries * 4);
  }
  const fat: number[] = [];
  for (const n of fatSectors) {
    if (n >= END_OF_CHAIN) continue;
    const block = sector(n);
    for (let i = 0; i + 4 <= block.length; i += 4) fat.push(block.readUInt32LE(i));
  }

  const chain = (start: number, table: readonly number[], read: (n: number) => Buffer): Buffer => {
    const blocks: Buffer[] = [];
    for (let n = start; n < END_OF_CHAIN && blocks.length <= table.length; n = table[n] ?? END_OF_CHAIN) blocks.push(read(n));
    return Buffer.concat(blocks);
  };

  const directory = chain(file.readUInt32LE(48), fat, sector);
  let root: { start: number } | null = null;
  let book: { start: number; size: number } | null = null;
  for (let at = 0; at + 128 <= directory.length; at += 128) {
    const nameBytes = directory.readUInt16LE(at + 64);
    const name = directory.toString("utf16le", at, at + Math.max(0, Math.min(64, nameBytes) - 2));
    const entry = { start: directory.readUInt32LE(at + 116), size: directory.readUInt32LE(at + 120) };
    if (directory[at + 66] === 5) root = entry;
    else if (name === "Workbook") book = entry;
  }
  if (!book) throw new Error("El .xls no trae un libro de Excel 97");
  if (book.size >= file.readUInt32LE(56)) return chain(book.start, fat, sector).subarray(0, book.size);

  // Los libros chicos van en sectores de 64 bytes, adentro del flujo de la raíz.
  if (!root) throw new Error("El .xls está incompleto");
  const miniStream = chain(root.start, fat, sector);
  const miniFatBytes = chain(file.readUInt32LE(60), fat, sector);
  const miniFat = Array.from({ length: Math.floor(miniFatBytes.length / 4) }, (_, i) => miniFatBytes.readUInt32LE(i * 4));
  return chain(book.start, miniFat, (n) => miniStream.subarray(n * miniSize, (n + 1) * miniSize)).subarray(0, book.size);
}

const REC = {
  EOF: 0x0a,
  FORMULA: 0x06,
  CONTINUE: 0x3c,
  BOUNDSHEET: 0x85,
  MULRK: 0xbd,
  SST: 0xfc,
  LABELSST: 0xfd,
  NUMBER: 0x203,
  LABEL: 0x204,
  STRING: 0x207,
  RK: 0x27e,
} as const;

interface BiffRecord {
  type: number;
  data: Buffer;
  /** Dónde sigue el próximo registro. */
  next: number;
}

function recordAt(stream: Buffer, at: number): BiffRecord | null {
  if (at + 4 > stream.length) return null;
  const size = stream.readUInt16LE(at + 2);
  return { type: stream.readUInt16LE(at), data: stream.subarray(at + 4, at + 4 + size), next: at + 4 + size };
}

/** Lee los textos compartidos, que pueden cortarse en el medio y seguir en otro registro. */
function readSharedStrings(blocks: readonly Buffer[]): string[] {
  let block = 0;
  let at = 8;
  const total = blocks[0].readUInt32LE(4);
  const nextBlock = () => {
    block += 1;
    at = 0;
    if (block >= blocks.length) throw new Error("Los textos del .xls están cortados");
  };
  const take = (bytes: number): Buffer => {
    const parts: Buffer[] = [];
    let missing = bytes;
    while (missing > 0) {
      if (at >= blocks[block].length) nextBlock();
      const part = blocks[block].subarray(at, at + missing);
      parts.push(part);
      at += part.length;
      missing -= part.length;
    }
    return parts.length === 1 ? parts[0] : Buffer.concat(parts);
  };

  const strings: string[] = [];
  for (let i = 0; i < total; i++) {
    const length = take(2).readUInt16LE(0);
    const flags = take(1)[0];
    const runs = flags & 0x08 ? take(2).readUInt16LE(0) : 0;
    const extended = flags & 0x04 ? take(4).readUInt32LE(0) : 0;
    let wide = (flags & 0x01) !== 0;
    let text = "";
    while (text.length < length) {
      if (at >= blocks[block].length) {
        // Al seguir en otro registro, el primer byte vuelve a decir de cuántos bytes es cada letra.
        nextBlock();
        wide = (blocks[block][at++] & 0x01) !== 0;
      }
      const width = wide ? 2 : 1;
      const chars = Math.min(length - text.length, Math.floor((blocks[block].length - at) / width));
      if (chars === 0) throw new Error("Los textos del .xls están cortados");
      text += blocks[block].toString(wide ? "utf16le" : "latin1", at, at + chars * width);
      at += chars * width;
    }
    take(runs * 4 + extended);
    strings.push(text);
  }
  return strings;
}

/** Número comprimido en cuatro bytes: los dos primeros bits dicen si es entero y si va dividido por cien. */
function decodeRk(raw: number): number {
  let value: number;
  if (raw & 0x02) value = raw >> 2;
  else {
    const double = Buffer.alloc(8);
    double.writeInt32LE(raw & ~0x03, 4);
    value = double.readDoubleLE(0);
  }
  return raw & 0x01 ? value / 100 : value;
}

function readText(data: Buffer, at: number): string {
  const length = data.readUInt16LE(at);
  const wide = (data[at + 2] & 0x01) !== 0;
  return data.toString(wide ? "utf16le" : "latin1", at + 3, at + 3 + length * (wide ? 2 : 1));
}

function readSheet(stream: Buffer, start: number, strings: readonly string[]): Grid {
  const grid: Grid = [];
  const set = (row: number, column: number, value: Cell) => {
    if (row >= MAX_ROWS) return;
    while (grid.length <= row) grid.push([]);
    while (grid[row].length < column) grid[row].push(null);
    grid[row][column] = value;
  };
  /** Fórmula que da un texto: el valor viene en el registro siguiente. */
  let pendingText: [row: number, column: number] | null = null;
  // El primer registro abre la hoja; los gráficos incrustados abren y cierran el suyo adentro.
  let depth = 0;
  for (let rec = recordAt(stream, start); rec; rec = recordAt(stream, rec.next)) {
    const { type, data } = rec;
    if (type === 0x809) depth += 1;
    else if (type === REC.EOF) {
      depth -= 1;
      if (depth <= 0) break;
    }
    if (depth !== 1 || data.length < 6) continue;
    const row = data.readUInt16LE(0);
    const column = data.readUInt16LE(2);
    if (type === REC.LABELSST) set(row, column, strings[data.readUInt32LE(6)] ?? null);
    else if (type === REC.NUMBER) set(row, column, data.readDoubleLE(6));
    else if (type === REC.RK) set(row, column, decodeRk(data.readInt32LE(6)));
    else if (type === REC.LABEL) set(row, column, readText(data, 6));
    else if (type === REC.MULRK) {
      for (let i = 0; 4 + (i + 1) * 6 <= data.length - 2; i++) set(row, column + i, decodeRk(data.readInt32LE(6 + i * 6)));
    } else if (type === REC.FORMULA) {
      if (data.readUInt16LE(12) !== 0xffff) set(row, column, data.readDoubleLE(6));
      else if (data[6] === 0) pendingText = [row, column];
    } else if (type === REC.STRING && pendingText) {
      set(pendingText[0], pendingText[1], readText(data, 0));
      pendingText = null;
    }
  }
  return grid;
}

/** Hojas del libro, por nombre. Lanza si el archivo no es un .xls o está cortado. */
export function readXls(file: Buffer): Map<string, Grid> {
  const stream = readWorkbookStream(file);
  const sheets: Array<{ name: string; start: number }> = [];
  let strings: string[] = [];
  for (let rec = recordAt(stream, 0); rec && rec.type !== REC.EOF; rec = recordAt(stream, rec.next)) {
    if (rec.type === REC.BOUNDSHEET) {
      const length = rec.data[6];
      const wide = (rec.data[7] & 0x01) !== 0;
      sheets.push({
        start: rec.data.readUInt32LE(0),
        name: rec.data.toString(wide ? "utf16le" : "latin1", 8, 8 + length * (wide ? 2 : 1)),
      });
    } else if (rec.type === REC.SST) {
      const blocks = [rec.data];
      for (let more = recordAt(stream, rec.next); more?.type === REC.CONTINUE; more = recordAt(stream, more.next)) blocks.push(more.data);
      strings = readSharedStrings(blocks);
    }
  }
  return new Map(sheets.map(({ name, start }) => [name, readSheet(stream, start, strings)]));
}
