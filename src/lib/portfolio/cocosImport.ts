import { addDays, format, parseISO } from "date-fns";
import { assetKey, buildAssetLedger } from "@/engine/portfolio/assetLedger";
import { formatMoney, formatNumberAR } from "@/lib/format";
import { isValidIsoDate } from "@/lib/isoDate";
import {
  decimalEvidence,
  normalizeText,
  parseDate,
  parseNumber,
  textKey,
  type CsvRow,
  type CsvTable,
  type DecimalMark,
} from "@/lib/portfolio/csvTable";
import {
  buildInstrumentIndex,
  identifyInstrument,
  instrumentKey,
  type Identification,
  type InstrumentAliases,
  type InstrumentIndex,
  type InstrumentRef,
} from "@/lib/portfolio/instrumentAliases";
import type {
  AssetIncome,
  AssetPosition,
  AssetTrade,
  Ccy,
  PortfolioAssets,
  PortfolioQuotesResponse,
  PriceAdjustment,
} from "@/types/portfolio";
import type { BondCatalogItem, CalculatorSpecies, PortfolioPosition, PortfolioTrade } from "@/types/turbonos";

/**
 * Tenencia y movimientos que baja Cocos, llevados a la cartera. El formato es estimado: sale de proyectos
 * públicos de terceros, no de un archivo real. Por eso el encabezado se busca por sinónimos, todo se puede
 * corregir antes de confirmar y ninguna fila se descarta sin decir por qué.
 */

export type CocosFileKind = "holdings" | "movements";

export type CocosField =
  | "instrument"
  | "ticker"
  | "category"
  | "currency"
  | "quantity"
  | "price"
  | "total"
  | "avgCost"
  | "tradeDate"
  | "settlementDate"
  | "operation"
  | "gross"
  | "fee"
  | "rights"
  | "vat"
  | "other"
  | "ticketId"
  | "receiptId";

export type OperationKind = "BUY" | "SELL" | "INCOME" | "CASH" | "FX" | "TAX" | "CAUCION" | "EVENT" | "IGNORE";

export interface CocosMapping {
  kind: CocosFileKind;
  /** Posición del encabezado en `table.rows`. -1: el archivo no trae. */
  headerIndex: number;
  /** Número de columna de cada dato. */
  columns: Partial<Record<CocosField, number>>;
  /** Decide los números que se pueden leer de dos formas, como 1.234. */
  decimal: DecimalMark;
  /** Fecha de la tenencia, que viene en el nombre del archivo. */
  dateISO: string | null;
  /** Qué es cada tipo de operación que no se reconoce solo. Por `textKey`. */
  operations: Record<string, OperationKind>;
}

export const FIELD_LABELS: Record<CocosField, string> = {
  instrument: "Instrumento",
  ticker: "Ticker",
  category: "Tipo de activo",
  currency: "Moneda",
  quantity: "Cantidad",
  price: "Precio",
  total: "Total",
  avgCost: "Costo promedio",
  tradeDate: "Fecha de la operación",
  settlementDate: "Fecha de liquidación",
  operation: "Tipo de operación",
  gross: "Monto bruto",
  fee: "Comisión",
  rights: "Derechos de mercado",
  vat: "IVA",
  other: "Otros gastos",
  ticketId: "Número de ticket",
  receiptId: "Número de comprobante",
};

export const KIND_FIELDS: Record<CocosFileKind, CocosField[]> = {
  holdings: ["instrument", "ticker", "quantity", "price", "total", "currency", "category", "avgCost"],
  movements: [
    "tradeDate",
    "settlementDate",
    "operation",
    "instrument",
    "ticker",
    "currency",
    "quantity",
    "price",
    "gross",
    "fee",
    "rights",
    "vat",
    "other",
    "total",
    "ticketId",
    "receiptId",
  ],
};

/** Encabezados posibles, ya sin tildes, espacios ni signos. */
const HEADERS: Record<CocosField, string[]> = {
  instrument: ["instrumento", "especie", "activo", "titulo", "descripcion", "nombre", "papel", "denominacion", "fondo", "instrument", "asset"],
  ticker: ["ticker", "simbolo", "codigo", "symbol"],
  category: ["tipodeactivo", "tipoactivo", "tipodeinstrumento", "tipoinstrumento", "categoria", "clase", "tipo"],
  currency: ["moneda", "divisa", "currency"],
  quantity: ["cantidad", "cant", "nominales", "valornominal", "vn", "cuotapartes", "unidades", "quantity"],
  price: ["precio", "ultimoprecio", "cotizacion", "valorcuotaparte", "valorcuota", "ultimo", "price"],
  total: ["total", "importe", "monto", "montototal", "importetotal", "montoneto", "importeneto", "neto", "valuacion", "valorizado", "valoractual", "valordemercado"],
  avgCost: ["costo", "costopromedio", "costounitario", "preciopromedio", "ppc", "preciodecompra", "preciocompra"],
  tradeDate: ["fechaejecucion", "fechaconcertacion", "fechadeconcertacion", "concertacion", "fechaoperacion", "fechadeoperacion", "fecha", "date"],
  settlementDate: ["fechaliquidacion", "fechadeliquidacion", "liquidacion"],
  operation: ["tipooperacion", "tipodeoperacion", "operacion", "tipomovimiento", "tipodemovimiento", "movimiento", "concepto", "tipo", "detalle"],
  gross: ["montobruto", "importebruto", "bruto"],
  fee: ["comision", "comisiones", "arancel"],
  rights: ["ddmm", "derechosdemercado", "derechosmercado", "derechos"],
  vat: ["iva"],
  other: ["otros", "otrosgastos", "gastos", "impuestos"],
  ticketId: ["nroticket", "ticket", "numeroticket", "numerodeticket", "nroorden", "numerodeorden", "orden"],
  receiptId: ["nrocomprobante", "comprobante", "numerocomprobante", "numerodecomprobante", "boleto", "nroboleto"],
};

/** "Precio (US$)" y "Total en pesos" son "precio" y "total": la moneda se lee aparte. */
const headerKey = (cell: string): string => textKey(cell.replace(/\(.*?\)/g, ""));

function mapHeader(cells: string[], kind: CocosFileKind): CocosMapping["columns"] {
  const columns: CocosMapping["columns"] = {};
  const taken = new Set<number>();
  const assign = (matches: (key: string, header: string) => boolean) => {
    const options = KIND_FIELDS[kind]
      .flatMap((field) => HEADERS[field].map((header) => ({ field, header })))
      .sort((a, b) => b.header.length - a.header.length);
    for (const { field, header } of options) {
      if (columns[field] !== undefined) continue;
      const at = cells.findIndex((c, i) => !taken.has(i) && matches(headerKey(c), header));
      if (at < 0) continue;
      columns[field] = at;
      taken.add(at);
    }
  };
  assign((key, header) => key === header);
  assign((key, header) => header.length >= 5 && key.startsWith(header));
  return columns;
}

const isUsable = (columns: CocosMapping["columns"], kind: CocosFileKind): boolean => {
  const hasInstrument = columns.instrument !== undefined || columns.ticker !== undefined;
  return kind === "holdings"
    ? hasInstrument && (columns.quantity !== undefined || columns.total !== undefined)
    : columns.tradeDate !== undefined && columns.operation !== undefined;
};

/** Filas en las que se busca el encabezado: antes puede haber títulos. */
const HEADER_SCAN = 40;

function findHeader(table: CsvTable, kind: CocosFileKind): { index: number; columns: CocosMapping["columns"]; score: number } {
  let best = { index: -1, columns: {} as CocosMapping["columns"], score: 0 };
  table.rows.slice(0, HEADER_SCAN).forEach(({ cells }, index) => {
    const columns = mapHeader(cells, kind);
    const score = Object.keys(columns).length + (isUsable(columns, kind) ? 100 : 0);
    if (score > best.score && score >= 2) best = { index, columns, score };
  });
  return best;
}

function dateInName(fileName: string): string | null {
  const ymd = /(20\d{2})[-_.]?(\d{2})[-_.]?(\d{2})/.exec(fileName);
  const dmy = /(\d{2})[-_.](\d{2})[-_.](20\d{2})/.exec(fileName);
  const candidates = [ymd && `${ymd[1]}-${ymd[2]}-${ymd[3]}`, dmy && `${dmy[3]}-${dmy[2]}-${dmy[1]}`];
  return candidates.find((c): c is string => isValidIsoDate(c)) ?? null;
}

const UNIT_TOLERANCE = 0.05;
type PriceUnit = 1 | 100 | 1000;

/** Cuántas unidades cubre el precio, según el total. null: el total no sale de cantidad × precio. */
function priceUnit(quantity: number, price: number, total: number): PriceUnit | null {
  const ratio = (quantity * price) / total;
  return ([1, 100, 1000] as const).find((u) => Math.abs(ratio / u - 1) <= UNIT_TOLERANCE) ?? null;
}

/** Coma o punto: decide el que hace que cantidad × precio dé el total; si no alcanza, los números que no dejan duda. */
function detectDecimal(table: CsvTable, headerIndex: number, columns: CocosMapping["columns"]): DecimalMark {
  const score = { ",": 0, ".": 0 };
  const seen = { ",": 0, ".": 0 };
  const total = columns.gross ?? columns.total;
  for (const { cells } of table.rows.slice(headerIndex + 1, headerIndex + 400)) {
    for (const column of [columns.quantity, columns.price, total]) {
      const evidence = column === undefined ? null : decimalEvidence(cells[column] ?? "");
      if (evidence === "," || evidence === ".") seen[evidence] += 1;
    }
    if (columns.quantity === undefined || columns.price === undefined || total === undefined) continue;
    for (const mark of [",", "."] as const) {
      const [q, p, t] = [columns.quantity, columns.price, total].map((c) => Math.abs(parseNumber(cells[c], mark) ?? 0));
      // Leer mal los miles corre el total por 1.000: acá esa unidad no cuenta como acierto.
      const unit = q > 0 && p > 0 && t > 0 ? priceUnit(q, p, t) : null;
      if (unit === 1 || unit === 100) score[mark] += 1;
    }
  }
  if (score[","] !== score["."]) return score[","] > score["."] ? "," : ".";
  if (seen[","] !== seen["."]) return seen[","] > seen["."] ? "," : ".";
  return table.delimiter === "," ? "." : ",";
}

/** Propone qué archivo es y dónde está cada dato. Con `kind` busca las columnas de ese tipo. */
export function detectCocosFile(table: CsvTable, fileName: string, kind?: CocosFileKind): CocosMapping {
  const guess = (): CocosFileKind => {
    if (isUsable(findHeader(table, "movements").columns, "movements")) return "movements";
    return /movim|operac|transac/i.test(fileName) && !isUsable(findHeader(table, "holdings").columns, "holdings") ? "movements" : "holdings";
  };
  const chosen = kind ?? guess();
  const { index, columns } = findHeader(table, chosen);
  return {
    kind: chosen,
    headerIndex: index,
    columns,
    decimal: detectDecimal(table, index, columns),
    dateISO: chosen === "holdings" ? dateInName(fileName) : null,
    operations: {},
  };
}

/** Nombre de cada columna para elegirla en pantalla. */
export function columnNames(table: CsvTable, headerIndex: number): string[] {
  const width = Math.max(0, ...table.rows.slice(Math.max(0, headerIndex), HEADER_SCAN + 1).map((r) => r.cells.length));
  const header = table.rows[headerIndex]?.cells ?? [];
  const sample = table.rows[headerIndex + 1]?.cells ?? [];
  return Array.from({ length: width }, (_, i) => header[i] || (sample[i] ? `Columna ${i + 1} (${sample[i]})` : `Columna ${i + 1}`));
}

/** Los datos sin los que no se puede armar la vista previa. */
export function missingFields(mapping: CocosMapping): string[] {
  const { columns, kind } = mapping;
  const missing: string[] = [];
  if (columns.instrument === undefined && columns.ticker === undefined) missing.push(FIELD_LABELS.instrument);
  if (columns.quantity === undefined) missing.push(FIELD_LABELS.quantity);
  if (kind === "movements") {
    if (columns.tradeDate === undefined) missing.push(FIELD_LABELS.tradeDate);
    if (columns.operation === undefined) missing.push(FIELD_LABELS.operation);
  }
  return missing;
}

// ---------------------------------------------------------------------------
// Vista previa
// ---------------------------------------------------------------------------

export interface ImportContext {
  catalog: BondCatalogItem[];
  universe: PortfolioQuotesResponse["universe"];
  aliases: InstrumentAliases;
  positions: PortfolioPosition[];
  trades: PortfolioTrade[];
  assets: PortfolioAssets;
  fxMepAt: (dateISO: string) => number | null;
  fxCclAt?: (dateISO: string) => number | null;
  todayISO: string;
  /** Splits conocidos de lo que ya está en la cartera: la cantidad comprada antes no es la de hoy. */
  splits?: readonly PriceAdjustment[];
  /** Pisar lo cargado a mano con lo del archivo, conservando el costo. */
  replaceManual?: boolean;
  /** Importar también los papeles a los que les faltan operaciones. */
  includeIncomplete?: boolean;
}

/**
 * - `ready` y `warn` se importan; `warn` lleva un aviso.
 * - `pick`: falta decir qué papel es. `outside`: es un bono que no está en el catálogo.
 * - `covered`: el papel ya tiene operaciones, y valen esas. `manual`: ya está cargado a mano.
 * - `incomplete`: al papel le faltan operaciones. `duplicate`: ya estaba.
 * - `skipped`: no corresponde importarla. `error`: no se entiende.
 */
export type RowStatus = "ready" | "warn" | "pick" | "outside" | "covered" | "manual" | "incomplete" | "duplicate" | "skipped" | "error";

export interface ImportRow {
  line: number;
  /** El papel como lo escribe el archivo: ticker y nombre. */
  text: string;
  /** Solo el nombre, para usarlo si el usuario dice que es un fondo. */
  name: string;
  /** Con esta clave se guarda la elección del usuario. */
  key: string;
  ref: InstrumentRef | null;
  action: string;
  dateISO: string | null;
  quantity: number | null;
  price: number | null;
  /** 100 en bonos, 1 en el resto. */
  priceUnit: 1 | 100;
  total: number | null;
  currency: Ccy;
  status: RowStatus;
  reason: string | null;
}

export interface UnresolvedText {
  key: string;
  text: string;
  name: string;
  rows: number;
  candidates: InstrumentRef[];
  outside: string | null;
}

/** Un papel en el que el archivo y la cartera no dicen lo mismo. Cantidades en unidades o VN. */
export interface PaperGap {
  paper: string;
  label: string;
  file: number;
  saved: number | null;
  reason: string;
}

export interface ImportPreview {
  kind: CocosFileKind;
  rows: ImportRow[];
  notices: string[];
  unresolved: UnresolvedText[];
  unknownOperations: Array<{ key: string; text: string; rows: number }>;
  /** Tenencia: lo que dice el archivo contra lo que dan las operaciones cargadas. */
  covered: PaperGap[];
  /** Tenencia: papeles que ya están cargados a mano. */
  manual: PaperGap[];
  /** Movimientos: papeles a los que les faltan operaciones. */
  incomplete: PaperGap[];
  /** Cuántas tenencias de una importación anterior se reemplazan. */
  replaced: number;
  /** Las que salen de la cartera: en la tenencia, porque ya no están; en los movimientos, porque valen las operaciones. */
  removed: string[];
  /** Valor de lo que se importa según el archivo. Solo en la tenencia. */
  value: Record<Ccy, number>;
  output: ImportOutput;
}

export interface ImportOutput {
  bondPositions: PortfolioPosition[];
  assetPositions: AssetPosition[];
  bondTrades: PortfolioTrade[];
  assetTrades: AssetTrade[];
  incomes: AssetIncome[];
  /** Tenencias de fondos que ya tienen operaciones: no cuentan como tenencia, pero guardan el último precio. */
  pricePositions: AssetPosition[];
  dropPositionIds: string[];
}

export const COCOS_NOTE = "cocos";
const isCocosBond = (p: PortfolioPosition): boolean => p.notes === COCOS_NOTE;

/** Precio de un bono en dólares: por encima de esto está en pesos, y por debajo no puede estarlo. */
const MAX_USD_PER_100 = 300;
const MIN_ARS_PER_100 = 1000;
const QUANTITY_TOLERANCE = 1e-4;

/** Clases sin cotización propia: su precio puede ser solo el del archivo. */
const isUnlisted = (a: { assetClass: AssetPosition["assetClass"] }): boolean => a.assetClass === "fci" || a.assetClass === "other";
const paperOf = (ref: Exclude<InstrumentRef, { kind: "ignore" }>): string =>
  ref.kind === "bond" ? `bond:${ref.ticker}` : assetKey(ref);
const paperLabel = (paper: string): string => {
  const symbol = paper.slice(paper.indexOf(":") + 1);
  return paper === "cash:ARS" ? "Pesos" : paper === "cash:USD" ? "Dólares" : symbol;
};
const sameQuantity = (a: number, b: number): boolean => Math.abs(a - b) <= Math.max(a, b) * QUANTITY_TOLERANCE;
const sumBy = <T,>(items: readonly T[], pick: (item: T) => number): number => items.reduce((s, item) => s + pick(item), 0);
const quantityText = (q: number): string => formatNumberAR(q, Number.isInteger(q) ? 0 : 2);

function currencyIn(text: string): { currency: Ccy; isCable: boolean } | null {
  const t = normalizeText(text);
  if (/cable|ccl|usd ?-? ?c\b|exterior|\bext\b/.test(t)) return { currency: "USD", isCable: true };
  if (/u\$[sd]|us\$|usd|dolar|\bmep\b/.test(t)) return { currency: "USD", isCable: false };
  if (/\bars\b|peso|\$/.test(t)) return { currency: "ARS", isCable: false };
  return null;
}

interface RowReader {
  text: (field: CocosField) => string;
  number: (field: CocosField) => number | null;
  /** La celda tiene algo escrito que no es un número. */
  isBroken: (field: CocosField) => boolean;
}

interface Setup {
  mapping: CocosMapping;
  context: ImportContext;
  index: InstrumentIndex;
  header: string[];
  body: CsvRow[];
  usdBonds: ReadonlySet<string>;
}

const reader = (row: CsvRow, mapping: CocosMapping): RowReader => {
  const text = (field: CocosField) => {
    const column = mapping.columns[field];
    return column === undefined ? "" : (row.cells[column] ?? "");
  };
  const number = (field: CocosField) => parseNumber(text(field), mapping.decimal);
  return { text, number, isBroken: (field) => /[a-z0-9]/i.test(text(field)) && number(field) === null };
};

interface ParsedRow {
  row: ImportRow;
  id: Identification;
  read: RowReader;
  /** Precio por unidad en `row.currency`. null si no se puede saber. */
  unitPrice: number | null;
  species: CalculatorSpecies;
  /** El archivo no dice la moneda. */
  isCurrencyAssumed: boolean;
  /** Divide el costo promedio, que viene en la misma unidad que el precio. */
  unit: PriceUnit;
}

function parseRow(source: CsvRow, setup: Setup, action: string): ParsedRow {
  const { mapping, context, index, header, usdBonds } = setup;
  const read = reader(source, mapping);
  const named = { ticker: read.text("ticker"), name: read.text("instrument"), category: read.text("category") };
  const headerCurrency = (field: CocosField) => {
    const found = currencyIn(header[mapping.columns[field] ?? -1] ?? "");
    return found?.currency === "USD" ? found : null;
  };
  const written =
    currencyIn(read.text("currency")) ??
    currencyIn(read.text("price")) ??
    currencyIn(read.text("total")) ??
    headerCurrency("price") ??
    headerCurrency("total");
  const id = identifyInstrument({ ...named, currency: written?.currency ?? null }, index, context.aliases);

  const abs = (field: CocosField) => {
    const value = read.number(field);
    return value === null ? null : Math.abs(value);
  };
  const quantity = read.number("quantity");
  const total = abs("gross") || abs("total") || null;
  const rawPrice = abs("price") || null;
  const isBond = id.ref ? id.ref.kind === "bond" : id.outside !== null;
  const size = Math.abs(quantity ?? 0);

  let unit: PriceUnit = isBond ? 100 : 1;
  let price = rawPrice;
  let reason: string | null = null;
  if (size > 0 && total !== null) {
    if (price === null) {
      price = total / size;
      unit = 1;
    } else {
      const found = priceUnit(size, price, total);
      if (found !== null) unit = found;
      else {
        price = null;
        reason = "El total no coincide con cantidad × precio";
      }
    }
  }
  const unitPrice = price === null ? null : price / unit;
  const per100 = price === null ? null : unit === 100 ? price : (price * 100) / unit;

  let currency = id.species && id.species !== "ars" ? "USD" : (written?.currency ?? "ARS");
  let isCurrencyAssumed = !id.species && !written;
  // Un bono en dólares vale decenas de dólares o decenas de miles de pesos: el nivel no deja dudas.
  if (id.ref?.kind === "bond" && usdBonds.has(id.ref.ticker) && per100 !== null) {
    if (per100 < MAX_USD_PER_100) currency = "USD";
    else if (per100 > MIN_ARS_PER_100) currency = "ARS";
    isCurrencyAssumed = false;
  }
  const isCable = id.species === "ccl" || (id.species === null && Boolean(written?.isCable));
  const net = abs("total") ?? abs("gross");
  return {
    id,
    read,
    unitPrice,
    unit,
    species: currency === "ARS" ? "ars" : isCable ? "ccl" : "mep",
    isCurrencyAssumed,
    row: {
      line: source.line,
      text: named.name && named.ticker && textKey(named.name) !== textKey(named.ticker) ? `${named.ticker} · ${named.name}` : named.name || named.ticker,
      name: named.name || named.ticker,
      key: instrumentKey(named),
      ref: id.ref,
      action,
      dateISO: null,
      quantity: quantity === null ? null : size,
      price: isBond ? per100 : unitPrice,
      priceUnit: isBond ? 100 : 1,
      total: net,
      currency,
      status: reason ? "warn" : "ready",
      reason,
    },
  };
}

/** El nombre del archivo, si dice algo más que el ticker. */
const longName = (name: string): { name?: string } => (/\s|.{9}/.test(name) ? { name } : {});

const stop = (row: ImportRow, status: RowStatus, reason: string) => Object.assign(row, { status, reason });

/** Filas que no son un dato: totales, títulos de sección o el encabezado repetido. */
function decoration(source: CsvRow, setup: Setup): string | null {
  const filled = source.cells.filter((c) => c !== "");
  if (/^(sub ?)?total(es)?\b/.test(normalizeText(filled[0]))) return "Total del archivo";
  if (filled.length === 1) return "Título";
  if (setup.header.length > 0 && filled.every((c) => setup.header.includes(c))) return "Encabezado repetido";
  return null;
}

/**
 * Un bono fuera del catálogo no se guarda como otro activo si ya venció o si viene de los movimientos: nadie le
 * registra el vencimiento y quedaría abierto para siempre. En la tenencia, el próximo archivo lo saca.
 */
export function canSaveAs(assetClass: AssetPosition["assetClass"], kind: CocosFileKind, outside: string | null): boolean {
  if (outside === null) return true;
  if (outside.startsWith("Venció")) return false;
  return kind === "holdings" || assetClass !== "other";
}

/** Lo que corta igual en la tenencia y en los movimientos. true: la fila ya tiene su estado. */
function isStopped(parsed: ParsedRow, source: CsvRow, setup: Setup): boolean {
  const { row, id, read } = parsed;
  const width = setup.header.length;
  if (width > 0 && source.cells.slice(width).some((c) => c !== "")) {
    stop(row, "error", "Tiene más columnas que el encabezado");
  } else if (!row.text) {
    stop(row, "error", "No dice qué papel es");
  } else if (id.ref === null) {
    if (id.outside) stop(row, "outside", id.outside);
    else stop(row, "pick", id.candidates.length > 1 ? "Coincide con más de un papel" : "No se reconoce el papel");
  } else if (id.ref.kind === "ignore") {
    stop(row, "skipped", "Elegiste no importarlo");
  } else if (id.ref.kind === "asset" && textKey(id.ref.symbol) === textKey(row.name) && !canSaveAs(id.ref.assetClass, setup.mapping.kind, id.outside)) {
    stop(row, "outside", id.outside ?? "");
  } else if (read.isBroken("quantity")) {
    stop(row, "error", "No se entiende la cantidad");
  } else {
    // En la tenencia alcanza con la cantidad: el precio lo pone el mercado. Una operación sin precio no sirve.
    const isBroken = read.isBroken("price") || read.isBroken("total") || read.isBroken("gross");
    if (isBroken && setup.mapping.kind === "holdings") stop(row, "warn", "No se entiende el precio o el total");
    return false;
  }
  return true;
}

function listUnresolved(parsed: ParsedRow[]): UnresolvedText[] {
  const byKey = new Map<string, UnresolvedText>();
  for (const { row, id } of parsed) {
    if (row.status !== "pick" && row.status !== "outside") continue;
    const known = byKey.get(row.key);
    if (known) known.rows += 1;
    else byKey.set(row.key, { key: row.key, text: row.text, name: row.name, rows: 1, candidates: id.candidates, outside: id.outside });
  }
  return [...byKey.values()];
}

// ---------------------------------------------------------------------------
// Cantidades que dan las operaciones
// ---------------------------------------------------------------------------

/** Mismo orden que el libro: fecha y después id. */
const inOrder = <T extends { date: string; id: string }>(items: readonly T[]): T[] =>
  [...items].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

interface Open {
  open: number;
  /** Lo que se vendió sin haberse comprado. */
  oversold: number;
}

function openBond(trades: readonly PortfolioTrade[]): Open {
  let open = 0;
  let oversold = 0;
  for (const t of inOrder(trades)) {
    open += t.side === "BUY" ? t.nominalVN : -t.nominalVN;
    if (open < 0) {
      oversold -= open;
      open = 0;
    }
  }
  return { open, oversold };
}

/** Lo que dan las operaciones de un papel hasta una fecha. null: no tiene. En bonos suma todas las especies. */
function openQuantity(
  paper: string,
  data: { trades: readonly PortfolioTrade[]; assetTrades: readonly AssetTrade[]; splits: readonly PriceAdjustment[] },
  untilISO: string | null = null
): Open | null {
  const isIn = (t: { date: string }) => untilISO === null || t.date <= untilISO;
  const bonds = data.trades.filter((t) => `bond:${t.ticker}` === paper);
  const assets = data.assetTrades.filter((t) => assetKey(t) === paper);
  if (bonds.length + assets.length === 0) return null;
  let result = openBond(bonds.filter(isIn));
  if (assets.length > 0) {
    // El MEP no cambia la cantidad: alcanza con cualquiera.
    const ledger = buildAssetLedger({ positions: [], trades: assets.filter(isIn), incomes: [] }, 1, data.splits.filter(isIn));
    result = { open: ledger.lots[0]?.quantity ?? 0, oversold: sumBy(ledger.oversold, (o) => o.excessVN) };
  }
  const bought = sumBy([...bonds, ...assets].filter((t) => t.side === "BUY"), (t) => ("nominalVN" in t ? t.nominalVN : t.quantity));
  // Los fondos redondean las cuotapartes: una diferencia mínima no es una venta de más.
  return { open: result.open, oversold: result.oversold > bought * QUANTITY_TOLERANCE ? result.oversold : 0 };
}

// ---------------------------------------------------------------------------
// Tenencia
// ---------------------------------------------------------------------------

type SavedPosition =
  | { kind: "bond"; paper: string; quantity: number; isCocos: boolean; position: PortfolioPosition }
  | { kind: "asset"; paper: string; quantity: number; isCocos: boolean; position: AssetPosition };

const savedPositions = (context: ImportContext): SavedPosition[] => [
  ...context.positions.map((p) => ({ kind: "bond" as const, paper: `bond:${p.ticker}`, quantity: p.nominalVN, isCocos: isCocosBond(p), position: p })),
  ...context.assets.positions.map((p) => ({
    kind: "asset" as const,
    paper: assetKey(p),
    quantity: p.quantity,
    isCocos: p.source === "cocos",
    position: p,
  })),
];

function cashAmount(quantity: number | null, price: number | null, total: number | null): number | null {
  if (quantity !== null && quantity > 0 && !(quantity === 1 && price !== null && price > 1)) return quantity;
  return total;
}

function buildHoldings(setup: Setup): ImportPreview {
  const { context, mapping, usdBonds } = setup;
  const parsed: ParsedRow[] = [];
  const rows: ImportRow[] = [];
  const drafts: Array<{ row: ImportRow; paper: string; position: SavedPosition["position"]; kind: "bond" | "asset"; value: number }> = [];
  const dateISO = mapping.dateISO !== null && mapping.dateISO <= context.todayISO ? mapping.dateISO : null;

  for (const source of setup.body) {
    const p = parseRow(source, setup, "Tenencia");
    const { row, id, read } = p;
    row.dateISO = dateISO;
    rows.push(row);
    const extra = decoration(source, setup);
    if (extra) {
      row.text = source.cells.find((c) => c !== "") ?? "";
      stop(row, "skipped", extra);
      continue;
    }
    parsed.push(p);
    if (isStopped(p, source, setup) || !id.ref || id.ref.kind === "ignore") continue;
    const ref = id.ref;
    const isCash = ref.kind === "asset" && ref.assetClass === "cash";
    const signed = read.number("quantity") ?? (isCash ? read.number("total") : null);

    if (id.caucion === "borrowed") {
      stop(row, "skipped", "Caución tomada: es una deuda, y la cartera no lleva deudas");
      continue;
    }
    if (signed !== null && signed < 0) {
      stop(row, "error", isCash ? "Saldo negativo: la cartera no lleva deudas" : "Cantidad negativa: la cartera no lleva posiciones vendidas");
      continue;
    }
    if (isCash) {
      const amount = cashAmount(row.quantity, row.price, row.total);
      if (!amount) {
        stop(row, "skipped", "Sin saldo");
        continue;
      }
      const currency = ref.symbol as Ccy;
      Object.assign(row, { quantity: amount, price: 1, total: amount, currency, status: "ready", reason: null });
      if (id.caucion) stop(row, "warn", "Caución colocada: se cuenta como efectivo, sin el interés que falta cobrar");
      drafts.push({
        row,
        kind: "asset",
        paper: paperOf(ref),
        value: amount,
        position: {
          id: `cocos-${id.caucion ? "caucion" : "cash"}-${currency}`,
          assetClass: "cash",
          symbol: currency,
          name: currency === "USD" ? "Dólares" : "Pesos",
          currency,
          quantity: amount,
          source: "cocos",
        },
      });
      continue;
    }
    if (!row.quantity) {
      stop(row, row.quantity === 0 ? "skipped" : "error", "Sin cantidad");
      continue;
    }
    if (row.reason) row.reason += ": se usa solo la cantidad";

    const cost = Math.abs(read.number("avgCost") ?? 0) / p.unit;
    const value = row.total ?? row.quantity * (p.unitPrice ?? 0);
    if (ref.kind === "bond") {
      // Un bono en pesos que cotiza también en dólares se guarda en pesos, que es como lo valúa la app.
      const isPesoBond = !usdBonds.has(ref.ticker);
      const species = isPesoBond ? "ars" : p.species;
      const avgCostPrice = cost > 0 && !(isPesoBond && row.currency === "USD") ? cost * 100 : undefined;
      drafts.push({
        row,
        kind: "bond",
        paper: paperOf(ref),
        value,
        position: {
          id: `cocos-${ref.ticker}-${species}`,
          ticker: ref.ticker,
          nominalVN: row.quantity,
          species,
          notes: COCOS_NOTE,
          ...(avgCostPrice ? { avgCostPrice } : {}),
        },
      });
    } else {
      drafts.push({
        row,
        kind: "asset",
        paper: paperOf(ref),
        value,
        position: {
          id: `cocos-${ref.assetClass}-${textKey(ref.symbol)}-${row.currency}`,
          assetClass: ref.assetClass,
          symbol: ref.symbol,
          ...longName(read.text("instrument")),
          currency: row.currency,
          quantity: row.quantity,
          ...(cost > 0 ? { avgCost: cost } : {}),
          ...(p.unitPrice ? { refPrice: p.unitPrice, ...(dateISO ? { refPriceDate: dateISO } : {}) } : {}),
          source: "cocos",
        },
      });
    }
  }

  const operations = { trades: context.trades, assetTrades: context.assets.trades, splits: context.splits ?? [] };
  const saved = savedPositions(context);
  const covered = new Map<string, PaperGap>();
  const manual = new Map<string, PaperGap>();
  const replacedManual = new Set<string>();
  const accepted = new Map<string, (typeof drafts)[number]>();
  const pricePositions: AssetPosition[] = [];
  const value: Record<Ccy, number> = { ARS: 0, USD: 0 };

  for (const draft of drafts) {
    const { row, paper } = draft;
    const inFile = sumBy(drafts.filter((d) => d.paper === paper), (d) => d.row.quantity ?? 0);
    const trades = openQuantity(paper, operations, dateISO);
    if (trades) {
      stop(row, "covered", "Ya tiene operaciones cargadas: vale lo que dan esas operaciones");
      covered.set(paper, {
        paper,
        label: paperLabel(paper),
        file: inFile,
        saved: trades.open,
        reason: sameQuantity(trades.open, inFile)
          ? "Coincide"
          : "No coincide: falta una operación o hubo un split. Si el archivo está bien, borrá las operaciones de este papel y volvé a importar",
      });
      if (draft.kind === "asset" && isUnlisted(draft.position as AssetPosition)) pricePositions.push(draft.position as AssetPosition);
      continue;
    }
    const byHand = saved.filter((s) => s.paper === paper && !s.isCocos);
    if (byHand.length > 0) {
      manual.set(paper, { paper, label: paperLabel(paper), file: inFile, saved: sumBy(byHand, (s) => s.quantity), reason: "Ya está cargado a mano" });
      if (!context.replaceManual) {
        stop(row, "manual", "Ya está cargado a mano: queda lo tuyo");
        continue;
      }
      byHand.forEach((s) => replacedManual.add(s.position.id));
    }
    value[row.currency] += draft.value;
    const twin = accepted.get(draft.position.id);
    if (!twin) {
      accepted.set(draft.position.id, { ...draft, position: { ...draft.position } });
    } else if (draft.kind === "bond") {
      (twin.position as PortfolioPosition).nominalVN += (draft.position as PortfolioPosition).nominalVN;
    } else {
      (twin.position as AssetPosition).quantity += (draft.position as AssetPosition).quantity;
    }
  }

  // El costo que cargó el usuario sigue valiendo si el papel es el mismo y está en la misma moneda.
  for (const draft of accepted.values()) {
    const { position, row, paper } = draft;
    if (draft.kind === "bond") {
      const next = position as PortfolioPosition;
      const before = saved.find((s) => s.kind === "bond" && s.paper === paper && s.position.species === next.species && s.position.avgCostPrice);
      if (next.avgCostPrice || before?.kind !== "bond") continue;
      next.avgCostPrice = before.position.avgCostPrice;
      if (!sameQuantity(before.quantity, next.nominalVN)) {
        stop(row, "warn", `Conserva el costo de ${formatNumberAR(before.position.avgCostPrice!, 2)}, pero la cantidad cambió: era ${quantityText(before.quantity)}`);
      }
    } else {
      const next = position as AssetPosition;
      const before = saved.find((s) => s.kind === "asset" && s.paper === paper && s.position.currency === next.currency && s.position.avgCost);
      if (next.avgCost || before?.kind !== "asset") continue;
      next.avgCost = before.position.avgCost;
      if (before.position.costFxMep) next.costFxMep = before.position.costFxMep;
      if (!sameQuantity(before.quantity, next.quantity)) {
        stop(row, "warn", `Conserva el costo de ${formatNumberAR(before.position.avgCost!, 2)}, pero la cantidad cambió: era ${quantityText(before.quantity)}`);
      }
    }
  }

  const imported = [...accepted.values()];
  const papers = new Set(drafts.map((d) => d.paper));
  const previous = saved.filter((s) => s.isCocos);
  const assumed = parsed.filter((p) => p.isCurrencyAssumed && (p.row.status === "ready" || p.row.status === "warn")).length;
  const notices = [
    ...(dateISO ? [] : ["El nombre del archivo no dice la fecha: los precios quedan sin fecha."]),
    ...(assumed > 0 ? ["El archivo no dice la moneda: lo que no es una especie en dólares se tomó en pesos."] : []),
  ];
  return {
    kind: "holdings",
    rows,
    notices,
    unresolved: listUnresolved(parsed),
    unknownOperations: [],
    covered: [...covered.values()],
    manual: [...manual.values()],
    incomplete: [],
    replaced: previous.length,
    removed: [...new Set(previous.filter((s) => !papers.has(s.paper)).map((s) => paperLabel(s.paper)))],
    value,
    output: {
      bondPositions: imported.flatMap((d) => (d.kind === "bond" ? [d.position as PortfolioPosition] : [])),
      assetPositions: imported.flatMap((d) => (d.kind === "asset" ? [d.position as AssetPosition] : [])),
      pricePositions,
      bondTrades: [],
      assetTrades: [],
      incomes: [],
      dropPositionIds: [...previous.map((s) => s.position.id), ...replacedManual],
    },
  };
}

// ---------------------------------------------------------------------------
// Movimientos
// ---------------------------------------------------------------------------

export function classifyOperation(text: string): OperationKind | null {
  const t = normalizeText(text);
  if (/\banul|\bcancelad|\breversa/.test(t)) return "EVENT";
  if (/caucion/.test(t)) return "CAUCION";
  if (/dividendo|\brenta\b|amortizacion|interes|cupon/.test(t)) return /en acciones|en especie/.test(t) ? "EVENT" : "INCOME";
  if (/split|canje|cambio de ratio|conversion de titulos|transferencia de titulos/.test(t)) return "EVENT";
  if (/\b(compra|cpra|buy|suscripcion|licitacion)\b|^c$/.test(t)) return "BUY";
  if (/\b(venta|vta|sell|rescate)\b|^v$/.test(t)) return "SELL";
  if (/cambio|conversion|\bfx\b/.test(t)) return "FX";
  if (/impuesto|retencion|percepcion|iibb|ingresos brutos|\biva\b|comision|arancel|custodia|gasto|mantenimiento|derechos/.test(t)) return "TAX";
  if (/deposito|extraccion|transferencia|retiro|ingreso|egreso|acreditacion|debito|credito|\bpago\b|\bcobro\b/.test(t)) return "CASH";
  return null;
}

const ACTION: Record<OperationKind, string> = {
  BUY: "Compra",
  SELL: "Venta",
  INCOME: "Cobro",
  CASH: "Depósito o extracción",
  FX: "Cambio de moneda",
  TAX: "Impuesto o gasto",
  CAUCION: "Caución",
  EVENT: "Otro",
  IGNORE: "Sin importar",
};

const SKIP_REASON: Partial<Record<OperationKind, string>> = {
  CASH: "Depósitos y extracciones: no entran al rendimiento",
  FX: "Cambios de moneda: no entran al rendimiento",
  TAX: "Impuestos y gastos sueltos: no entran al rendimiento",
  CAUCION: "Cauciones: no entran al rendimiento",
  EVENT: "Anulaciones, canjes, splits y transferencias de títulos: revisá la cantidad a mano",
  IGNORE: "Elegiste no importarlo",
};

/** Huella corta y estable de un texto (cyrb53). */
function fingerprint(text: string): string {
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

/** Una venta que descarga de más de una especie se guarda en partes: comparten la raíz del id. */
const PART = "~";
const rootId = (id: string): string => id.split(PART)[0];

interface TradeDraft {
  row: ImportRow;
  paper: string;
  id: string;
  date: string;
  side: "BUY" | "SELL";
  quantity: number;
  fx: number;
  bond?: PortfolioTrade;
  asset?: AssetTrade;
}

/** Comisión, derechos, IVA y otros. Si no vienen en columnas, lo que separa el neto del bruto. */
function feesOf(read: RowReader, side: "BUY" | "SELL", gross: number): number {
  const columns = (["fee", "rights", "vat", "other"] as const).map((f) => read.number(f));
  if (columns.some((c) => c !== null)) return sumBy(columns, (c) => Math.abs(c ?? 0));
  const net = Math.abs(read.number("total") ?? 0);
  const gap = net > 0 ? (side === "BUY" ? net - gross : gross - net) : 0;
  return gap > gross * 1e-6 && gap <= gross * UNIT_TOLERANCE ? gap : 0;
}

/**
 * Comprar AL30 en pesos y venderlo como AL30D es la forma de hacer dólar MEP. El libro lleva cada especie por
 * separado, así que la venta se descarga de la especie que se compró, llevando el precio al MEP de ese día.
 */
function assignSaleSpecies(saved: PortfolioTrade[], incoming: PortfolioTrade[]): PortfolioTrade[] {
  const isNew = new Set(incoming.map((t) => t.id));
  const open = new Map<string, number>();
  const at = (ticker: string, species: CalculatorSpecies) => open.get(`${ticker}|${species}`) ?? 0;
  const move = (t: PortfolioTrade) => {
    const left = at(t.ticker, t.species) + (t.side === "BUY" ? t.nominalVN : -t.nominalVN);
    open.set(`${t.ticker}|${t.species}`, Math.max(0, left));
  };
  const out: PortfolioTrade[] = [];
  for (const trade of inOrder([...saved, ...incoming])) {
    if (!isNew.has(trade.id)) {
      move(trade);
      continue;
    }
    let parts = [trade];
    if (trade.side === "SELL" && at(trade.ticker, trade.species) < trade.nominalVN * (1 - QUANTITY_TOLERANCE)) {
      let pending = trade.nominalVN;
      parts = [];
      const order = [trade.species, ...(["ars", "mep", "ccl"] as const).filter((s) => s !== trade.species)];
      for (const species of order) {
        const taken = Math.min(pending, at(trade.ticker, species));
        if (!(taken > 0)) continue;
        pending -= taken;
        const wasPesos = trade.species === "ars";
        const isPesos = species === "ars";
        const fxCross =
          trade.species === "ccl" || species === "ccl"
            ? (trade.fxCclAtTrade ?? trade.fxMepAtTrade)
            : trade.fxMepAtTrade;
        if (wasPesos !== isPesos && !(fxCross !== null && fxCross > 0)) continue;
        const factor = wasPesos === isPesos ? 1 : isPesos ? fxCross! : 1 / fxCross!;
        parts.push({
          ...trade,
          id: parts.length === 0 ? trade.id : `${trade.id}${PART}${species}`,
          species,
          nominalVN: taken,
          pricePer100: trade.pricePer100 * factor,
          ...(species === trade.species
            ? {}
            : {
                notes: `Vendido a ${formatMoney(trade.pricePer100, wasPesos ? "ARS" : "USD")} cada 100, llevado al ${trade.species === "ccl" || species === "ccl" ? "CCL" : "MEP"} del día`,
              }),
        });
      }
      if (parts.length === 0) parts = [trade];
      else if (pending > trade.nominalVN * QUANTITY_TOLERANCE) parts[0] = { ...parts[0], nominalVN: parts[0].nominalVN + pending };
    }
    parts.forEach(move);
    out.push(...parts);
  }
  return out;
}

const MANUAL_PRICE_TOLERANCE = 0.005;

function buildMovements(setup: Setup): ImportPreview {
  const { context, mapping, usdBonds } = setup;
  const parsed: ParsedRow[] = [];
  const rows: ImportRow[] = [];
  const drafts: TradeDraft[] = [];
  const incomes: Array<{ row: ImportRow; income: AssetIncome }> = [];
  const unknown = new Map<string, { key: string; text: string; rows: number }>();
  const seen = new Map<string, number>();
  /** Papeles con una compra o una venta que no se pudo leer: sin ella, la cantidad da mal. */
  const broken = new Map<string, string>();

  for (const source of setup.body) {
    const operation = reader(source, mapping).text("operation");
    const p = parseRow(source, setup, operation || "Sin tipo");
    const { row, id, read } = p;
    const isCash = id.ref?.kind === "asset" && id.ref.assetClass === "cash";
    const hasPaper = Boolean(read.text("instrument") || read.text("ticker"));
    let kind = mapping.operations[textKey(operation)] ?? classifyOperation(operation);
    if ((kind === "BUY" || kind === "SELL") && (isCash || (!hasPaper && currencyIn(operation)))) kind = id.caucion ? "CAUCION" : "FX";
    if (kind === "CASH" && id.ref && !isCash) kind = "EVENT";
    if (kind) row.action = ACTION[kind];
    rows.push(row);
    const extra = decoration(source, setup);
    if (extra) {
      row.text = source.cells.find((c) => c !== "") ?? "";
      stop(row, "skipped", extra);
      continue;
    }
    row.dateISO = parseDate(read.text("tradeDate"));
    row.text ||= operation;
    if (kind === null) {
      const key = textKey(operation);
      const known = unknown.get(key);
      if (known) known.rows += 1;
      else unknown.set(key, { key, text: operation || "Sin tipo", rows: 1 });
      stop(row, "error", "No se reconoce el tipo de operación");
      continue;
    }
    if (kind !== "BUY" && kind !== "SELL" && kind !== "INCOME") {
      stop(row, "skipped", SKIP_REASON[kind]!);
      continue;
    }
    if (kind === "INCOME" && (isCash || !hasPaper)) {
      stop(row, "skipped", "Cobros sin un papel: no entran al rendimiento");
      continue;
    }
    if (kind !== "INCOME" && id.ref === null && !id.outside && /suscripcion|rescate/.test(normalizeText(operation)) && id.candidates.length === 0) {
      id.ref = { kind: "asset", assetClass: "fci", symbol: (read.text("instrument") || read.text("ticker")).toUpperCase() };
      row.ref = id.ref;
    }
    parsed.push(p);
    if (isStopped(p, source, setup) || !id.ref || id.ref.kind === "ignore") continue;
    const ref = id.ref;
    const paper = paperOf(ref);
    const fail = (reason: string) => {
      stop(row, "error", reason);
      if (kind !== "INCOME" && !broken.has(paper)) broken.set(paper, reason);
    };

    if (kind === "INCOME") row.price = null;
    if (kind === "INCOME" && ref.kind === "bond") {
      stop(row, "skipped", "Cupones y amortizaciones: los calcula la app");
      continue;
    }
    const date = row.dateISO;
    if (!date || date > context.todayISO) {
      fail(date ? "La fecha es posterior a hoy" : "No se entiende la fecha");
      continue;
    }

    const ticket = [read.text("ticketId"), read.text("receiptId")].map(textKey).filter((t) => /[1-9a-z]/.test(t));
    const quantity = row.quantity ?? 0;
    const print = [date, kind, row.key, quantity, ...(ticket.length > 0 ? ticket : [row.price ?? "", row.total ?? ""])].join("|");
    const times = (seen.get(print) ?? 0) + 1;
    seen.set(print, times);
    // El libro ordena por fecha e id: el 1 y el 2 dejan las compras antes que las ventas del mismo día.
    const order = kind === "BUY" ? "1" : kind === "SELL" ? "2" : "3";
    const tradeId = `cocos-${order}-${ticket[0] ?? "x"}-${fingerprint(print)}${times > 1 ? `-${times}` : ""}`;

    const fx = context.fxMepAt(date);
    if (fx === null || !(fx > 0)) {
      fail("Sin dólar MEP de esa fecha: no se puede medir en dólares");
      continue;
    }
    if (kind === "INCOME") {
      const asset = ref as Extract<InstrumentRef, { kind: "asset" }>;
      const signed = read.number("total") ?? read.number("gross");
      if (!signed) {
        fail("Sin importe");
        continue;
      }
      const op = normalizeText(operation);
      const amount = /retencion|impuesto/.test(op) ? -Math.abs(signed) : signed;
      row.action = /dividendo/.test(op) ? (amount < 0 ? "Retención de dividendo" : "Dividendo") : "Renta";
      row.total = amount;
      incomes.push({
        row,
        income: {
          id: tradeId,
          date,
          kind: /dividendo/.test(op) ? "DIVIDEND" : /renta|interes|cupon/.test(op) ? "INTEREST" : "OTHER",
          assetClass: asset.assetClass,
          symbol: asset.symbol,
          currency: row.currency,
          amount,
          fxMepAtDate: fx,
        },
      });
      continue;
    }

    if (!(quantity > 0)) {
      fail("Sin cantidad");
      continue;
    }
    if (read.isBroken("price") || read.isBroken("gross") || read.isBroken("total")) {
      fail("No se entiende el precio o el importe");
      continue;
    }
    if (p.unitPrice === null || !(p.unitPrice > 0)) {
      fail(row.reason ?? "Sin precio");
      continue;
    }
    const gross = quantity * p.unitPrice;
    const fees = feesOf(read, kind, gross);
    const base = { row, paper, id: tradeId, date, side: kind, quantity, fx };
    if (ref.kind === "bond") {
      const isPesoBond = !usdBonds.has(ref.ticker);
      const settled = parseDate(read.text("settlementDate"));
      const converted = isPesoBond && row.currency === "USD";
      const species = isPesoBond ? "ars" : p.species;
      let fxCcl: number | null = null;
      if (species === "ccl") {
        fxCcl = context.fxCclAt?.(date) ?? null;
        if (fxCcl === null || !(fxCcl > 0)) {
          fail("Sin dólar CCL de esa fecha: no se puede medir en cable");
          continue;
        }
      }
      drafts.push({
        ...base,
        bond: {
          id: tradeId,
          date,
          side: kind,
          ticker: ref.ticker,
          species,
          nominalVN: quantity,
          pricePer100: row.price! * (converted ? fx : 1),
          feePct: (fees / gross) * 100,
          fxMepAtTrade: fx,
          ...(fxCcl !== null ? { fxCclAtTrade: fxCcl } : {}),
          ...(converted ? { notes: `Operado a ${formatMoney(row.price, "USD")} cada 100, llevado al MEP del día` } : {}),
          ...(settled && settled >= date ? { settlementDate: settled } : {}),
        },
      });
    } else {
      drafts.push({
        ...base,
        asset: {
          id: tradeId,
          date,
          side: kind,
          assetClass: ref.assetClass,
          symbol: ref.symbol,
          ...longName(read.text("instrument")),
          currency: row.currency,
          quantity,
          price: p.unitPrice,
          feeAmount: fees,
          fxMepAtTrade: fx,
          source: "cocos",
        },
      });
    }
  }

  // Lo que ya está: por id si vino de Cocos, por contenido si se cargó a mano.
  const known = new Set([...context.trades, ...context.assets.trades, ...context.assets.incomes].map((t) => rootId(t.id)));
  const byHand = [
    ...context.trades.map((t) => ({ ...t, paper: `bond:${t.ticker}`, quantity: t.nominalVN, price: t.pricePer100, currency: t.species === "ars" || !usdBonds.has(t.ticker) ? "ARS" : "USD" })),
    ...context.assets.trades.map((t) => ({ ...t, paper: assetKey(t) })),
  ].filter((t) => !t.id.startsWith("cocos-"));
  const isKnownTrade = (d: TradeDraft): boolean => {
    if (known.has(d.id)) return true;
    const price = d.bond?.pricePer100 ?? d.asset?.price ?? 0;
    const at = byHand.findIndex(
      (t) =>
        t.paper === d.paper &&
        t.date === d.date &&
        t.side === d.side &&
        sameQuantity(t.quantity, d.quantity) &&
        t.currency === (d.bond && !usdBonds.has(d.bond.ticker) ? "ARS" : d.row.currency) &&
        Math.abs(t.price / price - 1) <= MANUAL_PRICE_TOLERANCE
    );
    if (at >= 0) byHand.splice(at, 1);
    return at >= 0;
  };
  const fresh = drafts.filter((d) => {
    if (!isKnownTrade(d)) return true;
    stop(d.row, "duplicate", "Ya estaba en la cartera");
    return false;
  });
  const freshIncomes = incomes.filter(({ row, income }) => {
    if (!known.has(income.id)) return true;
    stop(row, "duplicate", "Ya estaba en la cartera");
    return false;
  });

  // Con operaciones de menos, la cantidad da mal: esos papeles se dejan afuera salvo que el usuario lo pida.
  const operations = {
    trades: [...context.trades, ...fresh.flatMap((d) => (d.bond ? [d.bond] : []))],
    assetTrades: [...context.assets.trades, ...fresh.flatMap((d) => (d.asset ? [d.asset] : []))],
    splits: context.splits ?? [],
  };
  const saved = savedPositions(context).filter((s) => s.isCocos);
  const snapshotISO = context.assets.positions.find((a) => a.source === "cocos" && a.refPriceDate)?.refPriceDate ?? null;
  // La tenencia se pudo bajar antes o después de lo que se operó ese día: valen las dos cuentas.
  const limits = snapshotISO === null ? [null] : [snapshotISO, format(addDays(parseISO(snapshotISO), -1), "yyyy-MM-dd")];
  const incomplete = new Map<string, PaperGap>();
  for (const paper of new Set(fresh.map((d) => d.paper))) {
    const file = openQuantity(paper, operations) ?? { open: 0, oversold: 0 };
    const lots = saved.filter((s) => s.paper === paper);
    const held = lots.length > 0 ? sumBy(lots, (s) => s.quantity) : null;
    const matches = held === null || limits.some((limit) => sameQuantity(openQuantity(paper, operations, limit)?.open ?? 0, held));
    const reason = broken.has(paper)
      ? `Hay una operación que no se puede importar. ${broken.get(paper)}`
      : file.oversold > 0
        ? `Se venden ${quantityText(file.oversold)} que no figuran compradas`
        : !matches
          ? "La cantidad no coincide con la tenencia: puede faltar una compra anterior o haber un split en el medio"
          : null;
    if (reason) incomplete.set(paper, { paper, label: paperLabel(paper), file: file.open, saved: held, reason });
  }
  const accepted = fresh.filter((d) => {
    if (!incomplete.has(d.paper)) return true;
    if (context.includeIncomplete) {
      stop(d.row, "warn", "Al papel le faltan operaciones");
      return true;
    }
    stop(d.row, "incomplete", "Al papel le faltan operaciones");
    return false;
  });

  const bondTrades = assignSaleSpecies(context.trades, accepted.flatMap((d) => (d.bond ? [d.bond] : [])));
  const moved = new Set(bondTrades.filter((t) => t.notes?.startsWith("Vendido a")).map((t) => rootId(t.id)));
  for (const d of accepted) if (moved.has(d.id) && d.row.status === "ready") stop(d.row, "warn", "Vendido en otra moneda que la de compra: se lleva al MEP del día");

  const withTrades = new Set(accepted.map((d) => d.paper));
  const replaced = saved.filter((s) => withTrades.has(s.paper));
  const mepRows = rows.filter((r) => r.reason?.startsWith("Sin dólar MEP")).length;
  const byHandToo = savedPositions(context).filter((s) => !s.isCocos && withTrades.has(s.paper));
  // El libro separa los bonos por especie: una tenencia en otra especie se suma a las operaciones.
  const added = byHandToo.filter((s) => s.kind === "bond" && !bondTrades.some((t) => t.ticker === s.position.ticker && t.species === s.position.species));
  const ignored = byHandToo.filter((s) => !added.includes(s));
  const names = (items: SavedPosition[]) => [...new Set(items.map((s) => paperLabel(s.paper)))].join(", ");
  const notices = [
    ...(mepRows > 0 && drafts.length + incomes.length === 0 ? ["Todavía no llegó la historia del dólar MEP, o la fuente no responde. Esperá unos segundos."] : []),
    ...(parsed.some((p) => p.isCurrencyAssumed && (p.row.status === "ready" || p.row.status === "warn"))
      ? ["Hay filas que no dicen la moneda: lo que no es una especie en dólares se tomó en pesos."]
      : []),
    ...(ignored.length > 0 ? [`La tenencia cargada a mano de ${names(ignored)} deja de contarse: valen las operaciones.`] : []),
    ...(added.length > 0 ? [`También tenés cargada a mano una tenencia de ${names(added)}. Si es la misma, borrala para no contarla dos veces.`] : []),
  ];
  return {
    kind: "movements",
    rows,
    notices,
    unresolved: listUnresolved(parsed),
    unknownOperations: [...unknown.values()],
    covered: [],
    manual: [],
    incomplete: [...incomplete.values()],
    replaced: replaced.length,
    removed: [...new Set(replaced.map((s) => paperLabel(s.paper)))],
    value: { ARS: 0, USD: 0 },
    output: {
      bondPositions: [],
      assetPositions: [],
      pricePositions: [],
      bondTrades,
      assetTrades: accepted.flatMap((d) => (d.asset ? [d.asset] : [])),
      incomes: freshIncomes.map((i) => i.income),
      dropPositionIds: replaced.filter((s) => s.kind === "bond" || !isUnlisted(s.position)).map((s) => s.position.id),
    },
  };
}

export function buildCocosImport(input: { table: CsvTable; mapping: CocosMapping; context: ImportContext }): ImportPreview {
  const { table, mapping, context } = input;
  const setup: Setup = {
    mapping,
    context,
    index: buildInstrumentIndex(context),
    header: table.rows[mapping.headerIndex]?.cells ?? [],
    body: table.rows.slice(mapping.headerIndex + 1),
    usdBonds: new Set(context.catalog.filter((b) => b.type === "HARD_DOLLAR" || b.type === "BOPREAL").map((b) => b.ticker)),
  };
  const preview = mapping.kind === "holdings" ? buildHoldings(setup) : buildMovements(setup);
  const used = new Set(Object.values(mapping.columns));
  const unused = setup.header.filter((h, i) => h !== "" && !used.has(i));
  const { stocks, cedears } = context.universe;
  return {
    ...preview,
    notices: [
      ...(stocks.length + cedears.length === 0 ? ["Todavía no llegó la lista de acciones y CEDEARs: pueden quedar sin identificar."] : []),
      ...preview.notices,
      ...(unused.length > 0 ? [`Columnas que no se usan: ${unused.join(", ")}.`] : []),
      ...(mapping.headerIndex > 0 ? [`Antes del encabezado hay ${mapping.headerIndex === 1 ? "una fila que no se lee" : `${mapping.headerIndex} filas que no se leen`}.`] : []),
    ],
  };
}

export interface PortfolioData {
  positions: PortfolioPosition[];
  trades: PortfolioTrade[];
  assets: PortfolioAssets;
}

/** La cartera como queda después de importar. No guarda nada. */
export function applyCocosImport(preview: ImportPreview, current: PortfolioData): PortfolioData {
  const { output } = preview;
  const dropped = new Set(output.dropPositionIds);
  return {
    positions: [...current.positions.filter((p) => !dropped.has(p.id)), ...output.bondPositions],
    trades: inOrder([...current.trades, ...output.bondTrades]),
    assets: {
      positions: [...current.assets.positions.filter((p) => !dropped.has(p.id)), ...output.assetPositions, ...output.pricePositions],
      trades: inOrder([...current.assets.trades, ...output.assetTrades]),
      incomes: inOrder([...current.assets.incomes, ...output.incomes]),
    },
  };
}

/** Lo que falta después de importar, para que el resultado en dólares y el rendimiento sean ciertos. */
export function nextStep(preview: ImportPreview): string | null {
  if (preview.kind === "movements") {
    return preview.incomplete.length > 0 ? "Hay papeles a los que les faltan operaciones: bajá los movimientos desde la primera compra, o cargala a mano." : null;
  }
  const without = [
    ...preview.output.bondPositions.filter((p) => !p.avgCostPrice).map((p) => p.ticker),
    ...preview.output.assetPositions.filter((p) => p.assetClass !== "cash" && !p.avgCost).map((p) => p.symbol),
  ];
  if (without.length === 0) return null;
  const names = without.length > 6 ? `${without.slice(0, 6).join(", ")} y ${without.length - 6} más` : without.join(", ");
  return `La tenencia de Cocos no trae el costo de ${names}: cargá el precio promedio o importá los movimientos para ver cuánto ganaste.`;
}
