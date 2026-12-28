import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import bondsCatalog from "@/data/bonds_catalog.json";
import { cashLinesOf } from "@/engine/portfolio/portfolioState";
import { buildUnifiedBook } from "@/engine/portfolio/unifiedLedger";
import { applyCocosImport, buildCocosImport, detectCocosFile, type ImportContext, type ImportPreview } from "@/lib/portfolio/cocosImport";
import { readCsv, type CsvTable } from "@/lib/portfolio/csvTable";
import { projectLegacy } from "@/lib/portfolio/eventAdapters";
import { IMPORT_SOURCES, openImportFile } from "@/lib/portfolio/importFile";
import { knownHashesOf, PortfolioStore } from "@/lib/portfolio/portfolioStore";
import { MemoryPortfolioRepository } from "@/lib/portfolio/repository";
import { buildTemplateCsv, buildTemplateImport, findTemplateHeader, type TemplateContext } from "@/lib/portfolio/templateImport";
import { readXlsx } from "@/lib/portfolio/xlsxTable";
import { createBackupPayload, parseAndValidateBackup, serializeBackup } from "@/lib/portfolioBackup";
import { EMPTY_ASSETS } from "@/types/portfolio";
import type { BondsCatalogFile } from "@/types/turbonos";

const catalog = (bondsCatalog as unknown as BondsCatalogFile).bonds;
const TODAY = "2026-12-23";
const universe = { stocks: ["GGAL", "YPFD"], cedears: ["AAPL"] };
const bytes = (text: string) => new TextEncoder().encode(text);

/** ZIP mínimo: lo justo para armar una planilla sin sumar una dependencia. */
function zip(files: Record<string, string>): Uint8Array {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text);
    const data = deflateRawSync(raw);
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(8, 4);
    common.writeUInt32LE(data.length, 14);
    common.writeUInt32LE(raw.length, 18);
    common.writeUInt16LE(Buffer.byteLength(name), 22);
    const local = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), common, Buffer.from(name), data]);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    central.push(Buffer.concat([Buffer.from("PK\x01\x02", "latin1"), Buffer.from([20, 0]), common, tail, Buffer.from(name)]));
    parts.push(local);
    offset += local.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(18);
  end.writeUInt16LE(central.length, 4);
  end.writeUInt16LE(central.length, 6);
  end.writeUInt32LE(directory.length, 8);
  end.writeUInt32LE(offset, 12);
  return new Uint8Array(Buffer.concat([...parts, directory, Buffer.from("PK\x05\x06", "latin1"), end]));
}

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const workbook = (rows: string, extra: Record<string, string> = {}) =>
  zip({
    "xl/workbook.xml": `<workbook ${NS}><sheets><sheet name="Tenencia &amp; saldos" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/styles.xml": `<styleSheet ${NS}><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>`,
    "xl/sharedStrings.xml": `<sst ${NS}><si><t>instrumento</t></si><si><r><t>Banco </t></r><r><t>Galicia</t></r></si></sst>`,
    "xl/worksheets/sheet1.xml": `<worksheet ${NS}><sheetData>${rows}</sheetData></worksheet>`,
    ...extra,
  });

describe("lectura de planillas .xlsx", () => {
  it("lee textos compartidos, fechas, números y celdas salteadas", async () => {
    const { sheets, problem } = await readXlsx(
      workbook(
        '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>fecha</t></is></c><c r="D1" t="str"><v>total</v></c></row>' +
          '<row r="3"><c r="A3" t="s"><v>1</v></c><c r="B3" s="1"><v>46023</v></c><c r="D3"><v>1.234</v></c></row>'
      )
    );
    expect(problem).toBeNull();
    expect(sheets[0].name).toBe("Tenencia & saldos");
    expect(sheets[0].table.rows.map((r) => r.cells.slice(0, 3))).toEqual([["instrumento", "fecha", ""], ["Banco Galicia", "2026-01-01", ""]]);
    // 1,234 en la planilla es un decimal: no puede leerse como mil doscientos treinta y cuatro.
    expect(Number(sheets[0].table.rows[1].cells[3])).toBe(1.234);
    expect(sheets[0].table.rows[1].cells[3]).not.toMatch(/^\d\.\d{3}$/);
  });

  it("lee etiquetas con prefijo, celdas vacías y texto con guía fonética", async () => {
    const { sheets } = await readXlsx(
      workbook(
        '<x:row r="1"><x:c r="A1" t="s"><x:v>0</x:v></x:c><x:c r="B1"/><x:c r="C1" t="inlineStr"><x:is><x:t>uno</x:t><x:rPh sb="0" eb="1"><x:t>NO</x:t></x:rPh><x:t> dos</x:t></x:is></x:c></x:row><row r="2"/>',
      )
    );
    expect(sheets[0].table.rows).toEqual([{ line: 1, cells: ["instrumento", "", "uno dos"] }]);
  });

  // Con el recorrido anterior, 200.000 etiquetas sin cerrar tardaban más de 20 segundos con la pestaña congelada.
  const MANY = 200_000;
  it.each([
    ["textos sin cerrar", { "xl/sharedStrings.xml": `<sst>${"<si>".repeat(MANY)}</sst>` }],
    ["etiquetas a medio escribir", { "xl/sharedStrings.xml": `<sst>${"<si ".repeat(MANY)}` }],
    ["guías fonéticas sin cerrar", { "xl/sharedStrings.xml": `<sst><si>${"<rPh>".repeat(MANY)}</si></sst>` }],
    ["celdas sin cerrar", { "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row>${"<c>".repeat(MANY)}</row></sheetData></worksheet>` }],
    ["un formato de número con corchetes sueltos", { "xl/styles.xml": `<styleSheet><numFmt numFmtId="200" formatCode="${"[".repeat(MANY)}"/><cellXfs><xf numFmtId="200"/></cellXfs></styleSheet>` }],
  ])("un archivo dañado con %s no congela la pestaña", async (_, files) => {
    const file = workbook('<row r="1"><c r="A1"><v>1</v></c></row>', files);
    const start = performance.now();
    await readXlsx(file);
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it("dice qué pasa con un archivo que no es una planilla y reconoce el mismo contenido con otro nombre", async () => {
    expect((await readXlsx(zip({ "word/document.xml": "<w/>" }))).problem).not.toBeNull();
    expect((await readXlsx(bytes("PK\x03\x04 roto"))).problem).not.toBeNull();
    const file = bytes("a;b;c\n1;2;3");
    const [a, b] = [await openImportFile("uno.csv", file), await openImportFile("dos.csv", file)];
    expect(a.ok && b.ok && a.file.hash === b.file.hash && a.file.hash.length).toBe(64);
  });

  it("ningún broker figura validado sin un extracto real", () => {
    expect(IMPORT_SOURCES.filter((s) => s.isValidated)).toEqual([]);
  });
});

const HEADER = "fecha;liquidacion;movimiento;papel;clase;cantidad;precio;moneda;importe;moneda_destino;importe_destino;gastos;impuestos;mep;ccl;nota";
const template = (...rows: string[]): CsvTable => readCsv(bytes([HEADER, ...rows].join("\r\n")));
const contextOf = (extra: Partial<TemplateContext> = {}): TemplateContext => ({
  catalog,
  universe,
  aliases: {},
  assets: EMPTY_ASSETS,
  events: [],
  knownHashes: new Set(),
  fxMepAt: () => 1500,
  todayISO: TODAY,
  ...extra,
});
const statuses = (p: ImportPreview) => p.rows.map((r) => r.status);

const DEPOSIT = "02/03/2026;;Depósito;;;;;ARS;5.000.000;;;;;;;";
const BUY = "03/03/2026;;Compra;AL30;Bono;1000;90000,50;ARS;;;;4500;945;;;";
const SELL = "10/03/2026;;Venta;AL30;Bono;400;91000;ARS;364000;;;0;0;;;";

describe("plantilla TURBONOS", () => {
  it("la que se baja se reconoce, y sus ejemplos no se importan", () => {
    const table = readCsv(bytes(buildTemplateCsv()));
    expect(findTemplateHeader(table)?.index).toBe(0);
    expect(buildTemplateImport(table, contextOf()).rows).toEqual([]);
    expect(findTemplateHeader(readCsv(bytes("fecha;movimiento;moneda;importe\n1;2;3;4")))).toBeNull();
  });

  it("los ejemplos, sin el numeral, se importan todos", () => {
    const csv = buildTemplateCsv().replace(/^#(?=\d)/gm, "");
    const p = buildTemplateImport(readCsv(bytes(csv)), contextOf());
    expect(p.rows.map((r) => [r.status, r.reason])).toEqual(Array(4).fill(["ready", null]));
  });

  it("arma cada movimiento con sus gastos, su liquidación y el dólar del día", () => {
    const { drafts } = buildTemplateImport(
      template(DEPOSIT, BUY, "05/03/2026;;Cambio de moneda;;;;;ARS;1450000;MEP;1000;;;1450;;", "06/03/2026;;Dividendo;GGAL;Acción;;;ARS;1000;;;;70;;;", "06/03/2026;;Split;AAPL;CEDEAR;2;;ARS;;;;;;;;"),
      contextOf()
    ).output;
    expect(drafts[1]).toMatchObject({ type: "BUY", quantity: 1000, grossAmount: 900_005, settlementDate: "2026-03-04", settlementTerm: "24H", fees: [{ amount: 4500 }], taxes: [{ amount: 945 }], fxRefs: { mep: 1500, source: "al30_close" } });
    expect(drafts[2]).toMatchObject({ type: "FX_CONVERSION", fromAmount: 1_450_000, toCurrency: "USD_MEP", toAmount: 1000, fxRefs: { mep: 1450, source: "user" } });
    expect(drafts[3]).toMatchObject({ type: "DIVIDEND", grossAmount: 1000, taxes: [{ kind: "withholding", amount: 70 }] });
    expect(drafts[4]).toMatchObject({ type: "SPLIT", factor: 0.5 });
  });

  it("lo que no se entiende es un error de su fila, no un cero", () => {
    const p = buildTemplateImport(
      template(
        "99/03/2026;;Depósito;;;;;ARS;100;;;;;;;",
        "02/03/2026;;Depósito;;;;;USD;100;;;;;;;",
        "02/03/2026;;Depósito;;;;;ARS;cien;;;;;;;",
        "02/03/2026;;Depósito;;;;;ARS;-100;;;;;;;",
        "02/03/2026;;Canje;;;;;ARS;100;;;;;;;",
        "02/03/2026;;Compra;AL30;Bono;1000;900;ARS;900005;;;;;;;",
        "02/03/2026;;Compra;AL30D;Bono;1000;60;ARS;;;;;;;;",
        "02/03/2026;;Compra;ZZZZ9;;10;5;ARS;;;;;;;;"
      ),
      contextOf()
    );
    expect(statuses(p)).toEqual(["error", "error", "error", "error", "error", "error", "error", "pick"]);
    expect(p.output.drafts).toEqual([]);
  });

  it("sin dólar MEP entra con el dato vacío y lo avisa", () => {
    const p = buildTemplateImport(template(DEPOSIT), contextOf({ fxMepAt: () => null }));
    expect(p.output.drafts[0].fxRefs).toMatchObject({ mep: null, source: "legacy_missing" });
    expect(p.notices[0]).toContain("sin dólar MEP");
  });

  it("deja afuera el papel que se vende sin haberse comprado, salvo que se pida", () => {
    expect(statuses(buildTemplateImport(template(DEPOSIT, SELL), contextOf()))).toEqual(["ready", "incomplete"]);
    expect(statuses(buildTemplateImport(template(DEPOSIT, SELL), contextOf({ includeIncomplete: true })))).toEqual(["ready", "warn"]);
  });
});

function newStore(repo = new MemoryPortfolioRepository()) {
  let ms = Date.parse("2026-12-23T18:00:00Z");
  const store = new PortfolioStore({ repo, catalog, storage: null, now: () => new Date((ms += 1000)), requestPersistence: async () => "persisted" });
  return store;
}
const accountOf = (store: PortfolioStore) => store.getState().accounts[0]?.id ?? null;
const cashOf = (store: PortfolioStore) => Object.fromEntries(cashLinesOf(buildUnifiedBook(store.getState().events, TODAY).cash).map((l) => [l.key, l.amount]));

async function importTemplate(store: PortfolioStore, rows: string[], fileName = "plantilla.csv", accountId = accountOf(store)) {
  const events = store.getState().events.filter((ev) => ev.accountId === accountId);
  const preview = buildTemplateImport(template(...rows), contextOf({ events, knownHashes: knownHashesOf(events, accountId) }));
  const ok = await store.importBatch({ accountId, adapterId: "turbonos_template", fileName, fileHash: fileName, rowCount: preview.output.drafts.length, warnings: [], drafts: preview.output.drafts });
  expect(ok).toBe(true);
  return preview;
}

const brokerContext = (store: PortfolioStore, extra: Partial<ImportContext> = {}): ImportContext => ({
  ...projectLegacy(store.getState().events),
  catalog,
  universe,
  aliases: {},
  fxMepAt: () => 1500,
  todayISO: TODAY,
  knownHashes: knownHashesOf(store.getState().events, accountOf(store)),
  ...extra,
});
async function importBroker(store: PortfolioStore, csv: string, fileName: string, extra: Partial<ImportContext> = {}) {
  const table = readCsv(bytes(csv));
  const preview = buildCocosImport({ table, mapping: detectCocosFile(table, fileName), context: brokerContext(store, { fileName, ...extra }) });
  expect(
    await store.importBatch({ accountId: accountOf(store), adapterId: "cocos_csv", fileName, fileHash: fileName, rowCount: preview.rows.length, warnings: [], change: (c) => ({ ...c, ...applyCocosImport(preview, c) }), drafts: preview.output.drafts })
  ).toBe(true);
  return preview;
}
const HOLDINGS = "instrumento;cantidad;precio;total";
const MOVES = "fechaEjecucion;tipoOperacion;instrumento;moneda;cantidad;precio;total";

describe("lotes de importación", () => {
  it("el mismo archivo dos veces no suma nada, y deshecho se puede volver a importar", async () => {
    const store = newStore();
    await store.start();
    await importTemplate(store, [DEPOSIT, DEPOSIT, BUY]);
    expect(cashOf(store)["cash:ARS"]).toBeCloseTo(10_000_000 - 905_450, 2);
    const again = await importTemplate(store, [DEPOSIT, DEPOSIT, BUY]);
    expect(statuses(again)).toEqual(["duplicate", "duplicate", "duplicate"]);
    expect(store.getState().batches).toHaveLength(1);

    await store.revertBatch(store.getState().batches[0].id);
    expect(store.getState().batches[0].revertedAt).not.toBeNull();
    expect(store.getState().events).toHaveLength(6);
    expect(cashOf(store)["cash:ARS"] ?? 0).toBe(0);
    expect(statuses(await importTemplate(store, [DEPOSIT, DEPOSIT, BUY]))).toEqual(["ready", "ready", "ready"]);
    expect(cashOf(store)["cash:ARS"]).toBeCloseTo(10_000_000 - 905_450, 2);
  });

  it("lo cargado a mano se reconoce por contenido, una vez cada uno", async () => {
    const store = newStore();
    await store.start();
    const { drafts } = buildTemplateImport(template(DEPOSIT), contextOf()).output;
    expect(await store.addEvents(drafts)).toBe(true);
    expect(statuses(await importTemplate(store, [DEPOSIT, DEPOSIT]))).toEqual(["duplicate", "ready"]);
  });

  it("la misma fila en dos cuentas son dos operaciones", async () => {
    const store = newStore();
    await store.start();
    await importTemplate(store, [DEPOSIT]);
    await store.createAccount("iol", "IOL");
    const second = store.getState().accounts[1].id;
    await importTemplate(store, [DEPOSIT], "otra.csv", second);
    expect(cashOf(store)["cash:ARS"]).toBe(10_000_000);
    expect(store.getState().batches.map((b) => b.accountId)).toContain(second);
  });

  it("deshacer una tenencia vuelve a contar la que había reemplazado; se deshacen de la última a la primera", async () => {
    const store = newStore();
    await store.start();
    await importBroker(store, `${HOLDINGS}\nGGAL;500;7.000;3.500.000\nYPFD;10;50.000;500.000`, "tenencia-1.csv");
    await importBroker(store, `${HOLDINGS}\nGGAL;800;7.000;5.600.000`, "tenencia-2.csv");
    const held = () => projectLegacy(store.getState().events).assets.positions.map((p) => [p.symbol, p.quantity]).sort();
    expect(held()).toEqual([["GGAL", 800]]);
    const [last, first] = ["tenencia-2.csv", "tenencia-1.csv"].map((name) => store.getState().batches.find((b) => b.fileName === name)!);

    expect(await store.revertBatch(first.id)).toBe(false);
    expect(store.getState().error?.message).toContain("tenencia-2.csv");
    expect(await store.revertBatch(last.id)).toBe(true);
    expect(held()).toEqual([["GGAL", 500], ["YPFD", 10]]);
    expect(await store.revertBatch(first.id)).toBe(true);
    expect(held()).toEqual([]);
  });

  it("con dos pestañas, deshacer dos veces no duplica lo que vuelve ni saltea una importación posterior", async () => {
    const repo = new MemoryPortfolioRepository();
    const [store, other] = [newStore(repo), newStore(repo)];
    await store.start();
    await importBroker(store, `${HOLDINGS}\nGGAL;100;7.000;700.000`, "tenencia-1.csv");
    await other.start();
    await importBroker(store, `${HOLDINGS}\nGGAL;800;7.000;5.600.000`, "tenencia-2.csv");
    const batchOf = (name: string) => store.getState().batches.find((b) => b.fileName === name)!.id;
    const held = (s: PortfolioStore) => projectLegacy(s.getState().events).assets.positions.map((p) => p.quantity);

    // La otra pestaña no vio la segunda importación, y aun así no la saltea.
    expect(await other.revertBatch(batchOf("tenencia-1.csv"))).toBe(false);
    expect(other.getState().error?.message).toContain("tenencia-2.csv");

    await other.load();
    expect(await Promise.all([store, other].map((s) => s.revertBatch(batchOf("tenencia-2.csv"))))).toEqual([true, true]);
    await store.load();
    expect([held(store), held(other)]).toEqual([[100], [100]]);
  });

  it("lo importado y corregido a mano se va con su importación", async () => {
    const store = newStore();
    await store.start();
    await importBroker(store, `${MOVES}\n03/03/2026;Compra;GGAL;ARS;100;7.500;-750.000`, "movimientos.csv");
    await store.updateLegacy((c) => ({ ...c, assets: { ...c.assets, trades: c.assets.trades.map((t) => ({ ...t, quantity: 90 })) } }));
    await store.revertBatch(store.getState().batches[0].id);
    expect(projectLegacy(store.getState().events).assets.trades).toEqual([]);
  });

  it("los lotes viajan en el respaldo y se pueden deshacer después de restaurar", async () => {
    const store = newStore();
    await store.start();
    await importTemplate(store, [DEPOSIT, BUY]);
    const parsed = parseAndValidateBackup(serializeBackup(createBackupPayload({ portfolioTrades: [], portfolioV2: await store.exportSnapshot() })));
    if (!parsed.ok) throw new Error(parsed.errors.join());
    expect(parsed.data.portfolioV2?.importBatches.map((b) => b.fileName)).toEqual(["plantilla.csv"]);
    const other = newStore();
    await other.start();
    await other.restoreSnapshot(parsed.data.portfolioV2!);
    expect(await other.revertBatch(other.getState().batches[0].id)).toBe(true);
    expect(cashOf(other)["cash:ARS"] ?? 0).toBe(0);
  });
});

describe("conciliación con la tenencia del broker", () => {
  const csv = `${HOLDINGS}\nAL30;900;90.000;810.000\nPesos;1;4.100.000;4.100.000`;

  it("muestra las diferencias sin tocar nada, y ajusta solo lo elegido", async () => {
    const store = newStore();
    await store.start();
    await importTemplate(store, [DEPOSIT, BUY, "03/03/2026;;Compra;GGAL;Acción;10;7500;ARS;;;;;;;;"]);
    const cashAt = () => cashOf(store)["cash:ARS"];
    const seen = await importBroker(store, csv, "tenencia.csv", { cashAt });
    expect(seen.covered.map((g) => [g.paper, g.file, g.saved, g.matches])).toEqual([
      ["bond:AL30", 900, 1000, false],
      ["cash:ARS", 4_100_000, 5_000_000 - 905_450 - 75_000, false],
      ["stock:GGAL", 0, 10, false],
    ]);
    expect(seen.output.drafts).toEqual([]);
    const count = store.getState().events.length;
    expect(store.getState().batches).toHaveLength(1);

    await importBroker(store, csv, "tenencia.csv", { cashAt, reconcile: new Set(["bond:AL30", "cash:ARS"]) });
    const adjusts = store.getState().events.slice(count);
    expect(adjusts).toHaveLength(2);
    expect(adjusts.find((ev) => ev.type === "ADJUST" && ev.instrument)).toMatchObject({ type: "ADJUST", quantityDelta: -100, reason: "Conciliación con tenencia.csv: el archivo dice 900 y el libro, 1.000" });
    expect(cashOf(store)["cash:ARS"]).toBeCloseTo(4_100_000, 2);
    expect(buildUnifiedBook(store.getState().events, TODAY).lots.find((l) => l.instrument.symbol === "AL30")?.quantity).toBe(900);

    const batch = store.getState().batches.find((b) => b.fileName === "tenencia.csv")!;
    // El ajuste se calculó contando con la plantilla: sin ella quedaría descolgado.
    expect(await store.revertBatch(store.getState().batches.find((b) => b.fileName === "plantilla.csv")!.id)).toBe(false);
    await store.revertBatch(batch.id);
    expect(buildUnifiedBook(store.getState().events, TODAY).lots.find((l) => l.instrument.symbol === "AL30")?.quantity).toBe(1000);
  });

  it("la plata de los movimientos entra una vez y no pisa lo cargado a mano", async () => {
    const store = newStore();
    await store.start();
    const file = `${MOVES}\n02/03/2026;Depósito;;ARS;;;1.000.000\n03/03/2026;Extracción;;ARS;;;-200.000\n04/03/2026;Transferencia;;ARS;;;50.000`;
    const p = await importBroker(store, file, "movimientos.csv", { bookedCash: [{ date: "2026-03-02", currency: "ARS", amount: 1_000_000 }] });
    expect(p.rows[0]).toMatchObject({ status: "duplicate", reason: "Ya lo habías cargado a mano" });
    expect(p.output.drafts[0]).toMatchObject({ type: "WITHDRAWAL", amount: 200_000 });
    expect(statuses(await importBroker(store, file, "movimientos.csv"))[1]).toBe("duplicate");
  });
});
