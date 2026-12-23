/** Arma un .xls mínimo para probar lo que los archivos del INDEC no traen: textos cortados, fórmulas, libros chicos. */

const SECTOR = 512;

export function record(type: number, data: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt16LE(type, 0);
  head.writeUInt16LE(data.length, 2);
  return Buffer.concat([head, data]);
}

const u16 = (n: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
};
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
};
const f64 = (n: number) => {
  const b = Buffer.alloc(8);
  b.writeDoubleLE(n);
  return b;
};
const at = (row: number, column: number) => Buffer.concat([u16(row), u16(column), u16(0)]);

export const cells = {
  shared: (row: number, column: number, index: number) => record(0xfd, Buffer.concat([at(row, column), u32(index)])),
  number: (row: number, column: number, value: number) => record(0x203, Buffer.concat([at(row, column), f64(value)])),
  rk: (row: number, column: number, raw: number) => record(0x27e, Buffer.concat([at(row, column), u32(raw)])),
  rks: (row: number, column: number, raws: number[]) =>
    record(0xbd, Buffer.concat([u16(row), u16(column), ...raws.map((raw) => Buffer.concat([u16(0), u32(raw)])), u16(column + raws.length - 1)])),
  label: (row: number, column: number, text: string) =>
    record(0x204, Buffer.concat([at(row, column), u16(text.length), Buffer.from([0]), Buffer.from(text, "latin1")])),
  formula: (row: number, column: number, value: number) => record(0x06, Buffer.concat([at(row, column), f64(value), Buffer.alloc(8)])),
  /** Fórmula que da un texto: el valor va en el registro que sigue. */
  textFormula: (row: number, column: number, text: string) =>
    Buffer.concat([
      record(0x06, Buffer.concat([at(row, column), Buffer.from([0, 0, 0, 0, 0, 0, 0xff, 0xff]), Buffer.alloc(8)])),
      record(0x207, Buffer.concat([u16(text.length), Buffer.from([1]), Buffer.from(text, "utf16le")])),
    ]),
};

const BOF = record(0x809, Buffer.alloc(16));
const EOF = record(0x0a, Buffer.alloc(0));

/** Libro con una hoja. `strings` son los registros de textos compartidos, ya armados. */
export function buildXls(sheetName: string, strings: Buffer, rows: Buffer[], { small = false } = {}): Buffer {
  const name = Buffer.from(sheetName, "latin1");
  const sheetRecord = (start: number) => record(0x85, Buffer.concat([u32(start), u16(0), Buffer.from([name.length, 0]), name]));
  const start = BOF.length + sheetRecord(0).length + strings.length + EOF.length;
  const book = Buffer.concat([BOF, sheetRecord(start), strings, EOF, BOF, ...rows, EOF]);
  if (small && book.length >= 4096) throw new Error("No entra en un libro chico");
  const size = small ? book.length : Math.max(4096, book.length);
  const data = Buffer.concat([book, Buffer.alloc(Math.ceil(size / SECTOR) * SECTOR - book.length)]);
  const dataSectors = data.length / SECTOR;

  // Sectores: 0 la tabla de asignación, 1 el directorio, 2 la tabla de los chicos y desde el 3 los datos.
  const chainFrom = (first: number, count: number) =>
    Array.from({ length: count }, (_, i) => (i === count - 1 ? 0xfffffffe : first + i + 1));
  const table = (entries: number[]) =>
    Buffer.concat([...entries.map(u32), ...Array.from({ length: SECTOR / 4 - entries.length }, () => u32(0xffffffff))]);
  const fat = table([0xfffffffd, 0xfffffffe, 0xfffffffe, ...chainFrom(3, dataSectors)]);
  const miniFat = table(small ? chainFrom(0, Math.ceil(size / 64)) : []);
  const entry = (label: string, type: number, first: number, bytes: number) => {
    const b = Buffer.alloc(128);
    b.write(label, 0, "utf16le");
    b.writeUInt16LE((label.length + 1) * 2, 64);
    b[66] = type;
    b.writeUInt32LE(first, 116);
    b.writeUInt32LE(bytes, 120);
    return b;
  };
  const directory = Buffer.concat([
    entry("Root Entry", 5, small ? 3 : 0xfffffffe, small ? data.length : 0),
    entry("Workbook", 2, small ? 0 : 3, size),
    Buffer.alloc(256),
  ]);

  const header = Buffer.alloc(SECTOR);
  header.write("d0cf11e0a1b11ae1", 0, "hex");
  header.writeUInt16LE(9, 30);
  header.writeUInt16LE(6, 32);
  header.writeUInt32LE(1, 44);
  header.writeUInt32LE(1, 48);
  header.writeUInt32LE(4096, 56);
  header.writeUInt32LE(2, 60);
  header.writeUInt32LE(0xfffffffe, 68);
  for (let i = 0; i < 109; i++) header.writeUInt32LE(i === 0 ? 0 : 0xffffffff, 76 + i * 4);
  return Buffer.concat([header, fat, directory, miniFat, data]);
}
