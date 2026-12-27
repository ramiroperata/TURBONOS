import { buildUnifiedBook } from "@/engine/portfolio/unifiedLedger";
import { resolveActiveEvents, resolveSettlementDate } from "@/engine/portfolio/events";
import { detectDecimal, listUnresolved, quantityText, type ImportPreview, type ImportRow, type PaperGap } from "@/lib/portfolio/cocosImport";
import { fingerprint, normalizeText, parseDate, parseNumber, textKey, type CsvTable } from "@/lib/portfolio/csvTable";
import { catalogMapOf, makeAssetInstrument, makeBondInstrument } from "@/lib/portfolio/eventAdapters";
import { draftsFrom, type EventForm, type EventKind } from "@/lib/portfolio/eventForms";
import {
  buildInstrumentIndex,
  identifyInstrument,
  instrumentKey,
  type Identification,
  type InstrumentAliases,
} from "@/lib/portfolio/instrumentAliases";
import type { EventDraft, ImportDraft } from "@/lib/portfolio/portfolioStore";
import type { PortfolioAssets, PortfolioQuotesResponse } from "@/types/portfolio";
import type { CashCurrency, FxSnapshotRef, InstrumentRef, PortfolioEvent } from "@/types/portfolioV2";
import type { BondCatalogItem, CalculatorSpecies } from "@/types/turbonos";

/**
 * La plantilla propia: una fila por movimiento, con columnas fijas. A diferencia de los archivos de brokers no
 * hay nada que adivinar, así que lo que no se entiende es un error de esa fila y no se importa.
 */

const COLUMNS = [
  "fecha",
  "liquidacion",
  "movimiento",
  "papel",
  "clase",
  "cantidad",
  "precio",
  "moneda",
  "importe",
  "moneda_destino",
  "importe_destino",
  "gastos",
  "impuestos",
  "mep",
  "ccl",
  "nota",
] as const;
type Column = (typeof COLUMNS)[number];
const REQUIRED: readonly Column[] = ["fecha", "movimiento", "moneda", "importe"];

type Movement = "BUY" | "SELL" | "DIVIDEND" | "TRANSFER_OUT" | Extract<EventKind, "DEPOSIT" | "WITHDRAWAL" | "FX_CONVERSION" | "FEE" | "TAX" | "TRANSFER_IN" | "SPLIT">;

const MOVEMENTS: Record<string, { type: Movement; label: string }> = {
  compra: { type: "BUY", label: "Compra" },
  venta: { type: "SELL", label: "Venta" },
  deposito: { type: "DEPOSIT", label: "Depósito" },
  retiro: { type: "WITHDRAWAL", label: "Retiro" },
  cambiodemoneda: { type: "FX_CONVERSION", label: "Cambio de moneda" },
  dividendo: { type: "DIVIDEND", label: "Dividendo" },
  gasto: { type: "FEE", label: "Gasto" },
  impuesto: { type: "TAX", label: "Impuesto" },
  transferenciarecibida: { type: "TRANSFER_IN", label: "Transferencia recibida" },
  transferenciaenviada: { type: "TRANSFER_OUT", label: "Transferencia enviada" },
  split: { type: "SPLIT", label: "Split" },
};
const MOVEMENT_NAMES = Object.values(MOVEMENTS).map((m) => m.label);
const CURRENCIES: Record<string, CashCurrency> = { ars: "ARS", mep: "USD_MEP", ccl: "USD_CCL", ext: "USD_EXT" };
const SPECIES: Record<CashCurrency, CalculatorSpecies | null> = { ARS: "ars", USD_MEP: "mep", USD_CCL: "ccl", USD_EXT: null };
/** Diferencia aceptada entre el importe y cantidad × precio. */
const GROSS_TOLERANCE = 0.01;

const EXAMPLES = [
  "# Las filas que empiezan con # no se leen. Movimientos: " + MOVEMENT_NAMES.join(", ") + ".",
  "# Moneda: ARS, MEP, CCL o EXT (dólares en el exterior). El precio de bonos y ONs va cada 100 nominales. Importe: sin gastos ni impuestos.",
  "# mep y ccl son los del día y se pueden dejar vacíos: la app busca el cierre. En un split, cantidad es cuántas unidades nuevas hay por cada una.",
  "#02/03/2026;;Depósito;;;;;ARS;5000000;;;;;;;",
  "#03/03/2026;04/03/2026;Compra;AL30;Bono;1000;90000,50;ARS;900005;;;4500;945;;;",
  "#03/03/2026;;Compra;GGAL;Acción;100;7500;ARS;750000;;;3750;787,50;;;",
  "#10/03/2026;;Cambio de moneda;;;;;ARS;1450000;MEP;1000;;;;;",
];

export const TEMPLATE_FILE_NAME = "turbonos-plantilla-movimientos.csv";
/** Con marca de orden de bytes y punto y coma: así la abre bien Excel en español. */
export const buildTemplateCsv = (): string => `\uFEFF${[COLUMNS.join(";"), ...EXAMPLES].join("\r\n")}\r\n`;

/** Dónde está el encabezado de la plantilla. null: no es la plantilla. */
export function findTemplateHeader(table: CsvTable): { index: number; columns: Partial<Record<Column, number>> } | null {
  for (const [index, { cells }] of table.rows.slice(0, 10).entries()) {
    const keys = cells.map(textKey);
    const columns = Object.fromEntries(COLUMNS.flatMap((c) => (keys.includes(textKey(c)) ? [[c, keys.indexOf(textKey(c))]] : []))) as Partial<Record<Column, number>>;
    // "movimiento" e "importe" también los usa un broker: la columna de destino es solo de la plantilla.
    if (REQUIRED.every((c) => columns[c] !== undefined) && columns.moneda_destino !== undefined) return { index, columns };
  }
  return null;
}

export interface TemplateContext {
  catalog: BondCatalogItem[];
  universe: PortfolioQuotesResponse["universe"];
  aliases: InstrumentAliases;
  assets: PortfolioAssets;
  /** Lo que ya tiene la cuenta donde entra el archivo. */
  events: readonly PortfolioEvent[];
  knownHashes: ReadonlySet<string>;
  fxMepAt: (dateISO: string) => number | null;
  fxCclAt?: (dateISO: string) => number | null;
  todayISO: string;
  includeIncomplete?: boolean;
}

/** Lo que hace igual a dos movimientos cuando no hay una huella que lo diga. null: no se compara. */
function contentKey(ev: PortfolioEvent | EventDraft): string | null {
  const n = (v: number) => v.toFixed(4);
  switch (ev.type) {
    case "BUY":
    case "SELL":
      return [ev.type, ev.tradeDate, ev.instrument.instrumentId, n(ev.quantity), n(ev.unitPrice)].join("|");
    case "DEPOSIT":
    case "WITHDRAWAL":
      return "snapshot" in ev && ev.snapshot ? null : [ev.type, ev.tradeDate, ev.cashCurrency, n(ev.amount)].join("|");
    default:
      return null;
  }
}

interface Read {
  row: ImportRow;
  id: Identification;
  draft: ImportDraft | null;
}

export function buildTemplateImport(table: CsvTable, context: TemplateContext): ImportPreview {
  const found = findTemplateHeader(table);
  const columns = found?.columns ?? {};
  const index = buildInstrumentIndex(context);
  const catalog = catalogMapOf(context.catalog);
  const dollarBonds = new Set(context.catalog.filter((b) => b.type === "HARD_DOLLAR" || b.type === "BOPREAL").map((b) => b.ticker));
  const decimal = detectDecimal(table, found?.index ?? 0, { quantity: columns.cantidad, price: columns.precio, gross: columns.importe });
  const seen = new Map<string, number>();
  const body = table.rows.slice((found?.index ?? 0) + 1).filter((r) => !(r.cells.find((c) => c !== "") ?? "#").startsWith("#"));

  const reads = body.map(({ line, cells }): Read => {
    const text = (c: Column) => (columns[c] === undefined ? "" : (cells[columns[c]] ?? "").trim());
    const number = (c: Column) => parseNumber(text(c), decimal);
    const movement = MOVEMENTS[textKey(text("movimiento"))];
    const currency = CURRENCIES[textKey(text("moneda"))];
    const date = parseDate(text("fecha"));
    const paper = text("papel");
    const source = { ticker: paper.toUpperCase(), name: paper, category: text("clase"), currency: currency === undefined ? null : currency === "ARS" ? ("ARS" as const) : ("USD" as const) };
    const none: Identification = { ref: null, species: null, candidates: [], outside: null, caucion: null };
    const id = paper ? identifyInstrument(source, index, context.aliases) : none;
    const isBond = id.ref?.kind === "bond";
    const row: ImportRow = {
      line,
      text: paper || (movement?.label ?? text("movimiento")),
      name: paper,
      key: instrumentKey(source),
      ref: id.ref,
      action: movement?.label ?? text("movimiento"),
      dateISO: date,
      quantity: number("cantidad"),
      price: number("precio"),
      priceUnit: isBond ? 100 : 1,
      total: number("importe"),
      currency: currency === "ARS" || currency === undefined ? "ARS" : "USD",
      status: "ready",
      reason: null,
    };
    const stop = (reason: string, status: ImportRow["status"] = "error"): Read => ({ row: { ...row, status, reason }, id, draft: null });
    // Un número que está escrito y no se entiende no puede pasar por vacío.
    const unreadable = (["cantidad", "precio", "importe", "importe_destino", "gastos", "impuestos", "mep", "ccl"] as const).find((c) => text(c) !== "" && number(c) === null);
    if (!movement) return stop(`No se reconoce el movimiento. Puede ser: ${MOVEMENT_NAMES.join(", ")}`);
    if (!date) return stop("No se entiende la fecha");
    if (date > context.todayISO) return stop("La fecha es posterior a hoy");
    if (currency === undefined) return stop("La moneda tiene que ser ARS, MEP, CCL o EXT");
    if (unreadable) return stop(`No se entiende el número de ${unreadable}`);
    if ((["cantidad", "precio", "importe", "importe_destino", "gastos", "impuestos", "mep", "ccl"] as const).some((c) => (number(c) ?? 0) < 0)) return stop("Los números van sin signo: el movimiento dice si entra o sale");
    const settlement = text("liquidacion") === "" ? null : parseDate(text("liquidacion"));
    if (text("liquidacion") !== "" && (settlement === null || settlement < date)) return stop("Revisá la fecha de liquidación");

    const { type } = movement;
    const needsPaper = type === "BUY" || type === "SELL" || type === "DIVIDEND" || type === "TRANSFER_IN" || type === "TRANSFER_OUT" || type === "SPLIT";
    let instrument: InstrumentRef | null = null;
    if (needsPaper) {
      if (!paper) return stop("Falta el papel");
      if (id.ref?.kind === "ignore") return stop("Elegiste no importarlo", "skipped");
      if (!id.ref) return id.outside ? stop(id.outside, "outside") : stop("No se sabe qué papel es", "pick");
      if (id.ref.kind === "bond") {
        const species = SPECIES[currency];
        if (species === null) return stop("Los bonos van en ARS, MEP o CCL");
        if (id.species !== null && id.species !== "ars" && id.species !== species) return stop(`${paper.toUpperCase()} es la especie en ${id.species.toUpperCase()}: no coincide con la moneda`);
        if (species !== "ars" && !dollarBonds.has(id.ref.ticker)) return stop(`${id.ref.ticker} es un bono en pesos: cargalo en ARS, con el cambio de moneda en otra fila`);
        instrument = makeBondInstrument(id.ref.ticker, species, catalog);
      } else {
        if (id.ref.assetClass === "cash") return stop("Es efectivo: usá Depósito, Retiro o Cambio de moneda");
        if (currency !== "ARS" && currency !== "USD_MEP") return stop("Acciones, CEDEARs y fondos van en ARS o MEP");
        instrument = makeAssetInstrument(id.ref.assetClass, id.ref.symbol, currency === "ARS" ? "ARS" : "USD");
      }
    }

    const [mep, ccl] = [number("mep"), number("ccl")];
    const isTyped = Boolean(mep || ccl);
    const fx = { mep: mep || context.fxMepAt(date), ccl: ccl || (context.fxCclAt?.(date) ?? null), isLive: false };
    const fxRefs: FxSnapshotRef = { mep: fx.mep, ccl: fx.ccl, a3500: null, source: isTyped ? "user" : fx.mep === null && fx.ccl === null ? "legacy_missing" : "al30_close", asOf: date };
    const [quantity, price, amount] = [row.quantity ?? 0, row.price ?? 0, row.total ?? 0];
    const [fees, taxes] = [number("gastos") ?? 0, number("impuestos") ?? 0];
    const note = text("nota");
    const base = {
      tradeDate: date,
      settlementDate: settlement ?? resolveSettlementDate(date, type === "BUY" || type === "SELL" ? "24H" : "CI"),
      settlementTerm: settlement ? ("CUSTOM" as const) : type === "BUY" || type === "SELL" ? ("24H" as const) : ("CI" as const),
      settlementCurrency: currency,
      fxRefs,
      fees: fees > 0 ? [{ kind: "broker" as const, amount: fees, currency }] : [],
      taxes: taxes > 0 ? [{ kind: type === "DIVIDEND" ? ("withholding" as const) : ("other" as const), amount: taxes, currency }] : [],
      ...(note ? { note } : {}),
    };

    let draft: EventDraft;
    if (type === "BUY" || type === "SELL") {
      if (!(quantity > 0)) return stop("Falta la cantidad");
      const unit = row.priceUnit;
      const unitPrice = price > 0 ? price : (amount / quantity) * unit;
      if (!(unitPrice > 0)) return stop("Falta el precio o el importe");
      const grossAmount = (quantity / unit) * unitPrice;
      if (amount > 0 && Math.abs(grossAmount / amount - 1) > GROSS_TOLERANCE) {
        return stop(`El importe no da: cantidad por precio es ${quantityText(grossAmount)}${unit === 100 ? ", con el precio cada 100 nominales" : ""}`);
      }
      Object.assign(row, { price: unitPrice, total: grossAmount });
      draft = { ...base, type, instrument: instrument!, quantity, unitPrice, priceUnit: unit, grossAmount };
    } else if (type === "DIVIDEND") {
      if (row.priceUnit === 100) return stop("Los cupones y las amortizaciones los calcula la app");
      if (!(amount > 0)) return stop("Falta el importe");
      draft = { ...base, type, instrument: instrument!, grossAmount: amount, sharesHeld: null, exDate: date, paymentDate: date };
    } else if (type === "TRANSFER_OUT") {
      if (!(quantity > 0)) return stop("Falta la cantidad");
      draft = { ...base, type, instrument: instrument!, quantity };
    } else {
      const toCurrency = CURRENCIES[textKey(text("moneda_destino"))];
      if (type === "FX_CONVERSION" && toCurrency === undefined) return stop("Falta la moneda de destino: ARS, MEP, CCL o EXT");
      const form: EventForm = {
        kind: type,
        date,
        accountId: "",
        currency,
        amount,
        toCurrency: toCurrency ?? "ARS",
        toAmount: number("importe_destino") ?? undefined,
        instrument,
        quantity,
        cost: amount,
        toAccountId: null,
        lot: null,
        caucion: null,
        ratio: quantity,
        taxKind: "other",
        description: note,
      };
      const made = draftsFrom(form, fx, context.todayISO);
      if (!made.ok) return stop(made.error.replace(/\.$/, ""));
      // La cuenta la pone el guardado: el archivo no la dice.
      draft = { ...made.drafts[0], accountId: undefined, fxRefs, fees: base.fees, taxes: base.taxes, ...(settlement ? { settlementDate: settlement, settlementTerm: "CUSTOM" as const } : {}) };
    }

    const print = [
      "plantilla",
      type,
      date,
      base.settlementDate,
      instrument ? `${instrument.instrumentId}:${currency}` : currency,
      quantity,
      price,
      amount,
      text("moneda_destino").toLowerCase(),
      number("importe_destino") ?? 0,
      fees,
      taxes,
      normalizeText(note),
    ].join("|");
    const times = (seen.get(print) ?? 0) + 1;
    seen.set(print, times);
    return { row, id, draft: { ...draft, rowHash: `${fingerprint(print)}${times > 1 ? `-${times}` : ""}` } };
  });

  // Primero lo que se reconoce por huella; lo que queda del libro se compara por contenido.
  const active = resolveActiveEvents(context.events).active;
  const fresh = reads.filter((r): r is Read & { draft: ImportDraft } => r.draft !== null);
  const hashes = new Set(fresh.map((r) => r.draft.rowHash));
  const pool = active.filter((ev) => !hashes.has(ev.sourceRowHash?.slice(ev.accountId.length + 1) ?? "")).map(contentKey);
  const news = fresh.filter(({ row, draft }) => {
    const isKnown = context.knownHashes.has(draft.rowHash);
    const key = contentKey(draft);
    const at = isKnown || key === null ? -1 : pool.indexOf(key);
    if (at >= 0) pool.splice(at, 1);
    if (!isKnown && at < 0) return true;
    Object.assign(row, { status: "duplicate", reason: "Ya estaba en la cartera" });
    return false;
  });

  const incomplete = missingPurchases(active, news, context.todayISO);
  const accepted = news.filter(({ row, draft }) => {
    const { instrument } = draft as { instrument?: InstrumentRef | null };
    if (!instrument || !incomplete.has(instrument.instrumentId)) return true;
    Object.assign(row, { status: context.includeIncomplete ? "warn" : "incomplete", reason: "Al papel le faltan operaciones" });
    return context.includeIncomplete === true;
  });
  const withoutFx = accepted.filter((r) => r.draft.fxRefs.mep === null).length;

  return {
    kind: "movements",
    rows: reads.map((r) => r.row),
    notices: withoutFx > 0 ? [`${withoutFx === 1 ? "Una fila entra" : `${quantityText(withoutFx)} filas entran`} sin dólar MEP: no se encontró el del día. Podés ponerlo en la columna mep.`] : [],
    unresolved: listUnresolved(reads),
    unknownOperations: [],
    covered: [],
    manual: [],
    incomplete: [...incomplete.values()],
    replaced: 0,
    removed: [],
    value: { ARS: 0, USD: 0 },
    output: {
      bondPositions: [],
      assetPositions: [],
      bondTrades: [],
      assetTrades: [],
      incomes: [],
      pricePositions: [],
      dropPositionIds: [],
      drafts: accepted.map((r) => r.draft),
    },
  };
}

/** Papeles en los que el archivo saca más de lo que hay. Lo que ya faltaba en el libro no cuenta. */
function missingPurchases(active: readonly PortfolioEvent[], news: ReadonlyArray<{ draft: ImportDraft }>, todayISO: string): Map<string, PaperGap> {
  const createdAt = new Date(0).toISOString();
  // Una sola cuenta: el lector recibe los eventos de la cuenta donde entra el archivo.
  const envelope = { portfolioId: "", accountId: active[0]?.accountId ?? "", source: "import" as const, importBatchId: null, reversesEventId: null, createdAt };
  const events = news.map(({ draft: { rowHash, ...draft } }, i) => ({ fees: [], taxes: [], ...draft, ...envelope, id: `nuevo-${String(i).padStart(6, "0")}`, sourceRowHash: rowHash }) as PortfolioEvent);
  const before = new Set(buildUnifiedBook(active, todayISO).oversold.map((o) => o.eventId));
  const book = buildUnifiedBook([...active, ...events], todayISO);
  const out = new Map<string, PaperGap>();
  for (const o of book.oversold) {
    if (before.has(o.eventId)) continue;
    const missing = (out.get(o.instrumentId)?.file ?? 0) - o.excessQty;
    out.set(o.instrumentId, { paper: o.instrumentId, label: o.symbol, file: missing, saved: null, reason: `Salen ${quantityText(-missing)} que no figuran compradas` });
  }
  return out;
}
