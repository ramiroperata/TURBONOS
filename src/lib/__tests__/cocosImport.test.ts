import { describe, expect, it } from "vitest";
import bondsCatalog from "@/data/bonds_catalog.json";
import corporateCatalog from "@/data/corporate_bonds_catalog.json";
import { buildAssetLedger } from "@/engine/portfolio/assetLedger";
import { corporateBondsWithSchedule } from "@/lib/corporateBonds";
import {
  applyCocosImport,
  buildCocosImport,
  classifyOperation,
  detectCocosFile,
  type CocosMapping,
  type ImportContext,
  type ImportPreview,
  type PortfolioData,
} from "@/lib/portfolio/cocosImport";
import { decimalEvidence, parseDate, parseNumber, readCsv } from "@/lib/portfolio/csvTable";
import { buildInstrumentIndex, identifyInstrument, parseInstrumentAliases, searchInstruments } from "@/lib/portfolio/instrumentAliases";
import { EMPTY_ASSETS } from "@/types/portfolio";
import type { BondCatalogItem, CorporateBondItem, PortfolioTrade } from "@/types/turbonos";

const TODAY = "2026-12-24";
const MEP = 1500;
const catalog = [
  ...(bondsCatalog as unknown as { bonds: BondCatalogItem[] }).bonds,
  ...corporateBondsWithSchedule((corporateCatalog as unknown as { bonds: CorporateBondItem[] }).bonds),
];
/** Con y sin las especies en dólares: la lista puede venir de las dos formas. */
const universe = {
  stocks: ["GGAL", "GGALD", "YPFD", "ALUA", "COME", "TXR"],
  cedears: ["AAPL", "AAPLD", "AAPLC", "SPY", "V", "VD", "KO", "DE", "AMD", "AMDD", "TXR", "BRKB"],
};
const EMPTY: PortfolioData = { positions: [], trades: [], assets: EMPTY_ASSETS };

const bytes = (text: string) => new TextEncoder().encode(text);
const contextOf = (data: PortfolioData, extra: Partial<ImportContext> = {}): ImportContext => ({
  ...data,
  catalog,
  universe,
  aliases: {},
  fxMepAt: (date) => (date < "2021-10-01" ? null : MEP),
  todayISO: TODAY,
  ...extra,
});

function preview(text: string, fileName: string, data = EMPTY, extra: Partial<ImportContext> = {}, map: Partial<CocosMapping> = {}): ImportPreview {
  const table = readCsv(bytes(text));
  return buildCocosImport({ table, mapping: { ...detectCocosFile(table, fileName), ...map }, context: contextOf(data, extra) });
}

const holdings = (rows: string[], data = EMPTY, extra: Partial<ImportContext> = {}) =>
  preview(["instrumento;cantidad;precio;total", ...rows].join("\r\n"), "portfolio_report_20261223.csv", data, extra);

const MOVES_HEADER =
  "nroTicket;nroComprobante;fechaEjecucion;fechaLiquidacion;tipoOperacion;instrumento;moneda;mercado;cantidad;precio;montoBruto;comision;ddmm;iva;otros;total";
const movements = (rows: string[], data = EMPTY, extra: Partial<ImportContext> = {}, map: Partial<CocosMapping> = {}) =>
  preview([MOVES_HEADER, ...rows].join("\n"), "movimientos.csv", data, extra, map);

const statusOf = (p: ImportPreview) => p.rows.map((r) => r.status);

describe("lectura del CSV", () => {
  it("lee UTF-8 con BOM, punto y coma, comillas y saltos adentro de una celda", () => {
    const t = readCsv(new Uint8Array([0xef, 0xbb, 0xbf, ...bytes('a;b;c\r\n"uno; dos";"dijo ""hola""";"dos\nlíneas"\r\n\r\n;;\r\n4;5;6\r\n')]));
    expect(t).toMatchObject({ delimiter: ";", encoding: "UTF-8", problem: null });
    expect(t.rows).toEqual([
      { line: 1, cells: ["a", "b", "c"] },
      { line: 2, cells: ["uno; dos", 'dijo "hola"', "dos líneas"] },
      { line: 6, cells: ["4", "5", "6"] },
    ]);
  });

  it("no confunde las comas decimales con el separador", () => {
    const rows = ["AL30;1.000,5;62,35;623,81", "GD30;2.000,5;63,35;1.267,32", "AE38;10,5;70,1;7,36"];
    expect(readCsv(bytes(["instrumento;cantidad;precio;total", ...rows].join("\n"))).delimiter).toBe(";");
    expect(readCsv(bytes('a,b,c\n1,"2,5",3\n4,5,6')).rows[1].cells).toEqual(["1", "2,5", "3"]);
    expect(readCsv(bytes("a\tb\tc\n1\t2,5\t3")).delimiter).toBe("\t");
    expect(readCsv(bytes("sep=;\na;b\n1;2")).rows).toEqual([
      { line: 2, cells: ["a", "b"] },
      { line: 3, cells: ["1", "2"] },
    ]);
  });

  it("lee Windows-1252 y una comilla suelta no se come el resto", () => {
    const latin = new Uint8Array([...bytes("t"), 0xed, ...bytes("tulo;cantidad;precio\nAL30;1;2")]);
    expect(readCsv(latin)).toMatchObject({ encoding: "Windows-1252" });
    expect(readCsv(latin).rows[0].cells[0]).toBe("título");
    expect(readCsv(bytes('a;b;c\n"abierta;2;3\n4;5;6')).rows).toHaveLength(3);
  });

  it("avisa cuando no es un CSV", () => {
    expect(readCsv(new Uint8Array([0x50, 0x4b, 3, 4])).problem).toMatch(/Excel/);
    expect(readCsv(new Uint8Array()).problem).toMatch(/vacío/);
    expect(readCsv(bytes("<html><table>")).problem).toMatch(/página web/);
    expect(readCsv(bytes("hola\nchau")).problem).toMatch(/columnas/);
  });

  it("números en los tres formatos, con moneda, signo y paréntesis", () => {
    for (const [text, value] of [
      ["1.234,56", 1234.56],
      ["1,234.56", 1234.56],
      ["1234.56", 1234.56],
      ["$ 1.234.567", 1234567],
      ["US$ 1.234,5", 1234.5],
      ["-$ 100,25", -100.25],
      ["(1.234,56)", -1234.56],
      ["12,5%", 12.5],
      ["0.125", 0.125],
      ["1 234,56", 1234.56],
      ["100-", -100],
    ] as const) {
      expect(parseNumber(text, ",")).toBe(value);
      expect(parseNumber(text, ".")).toBe(value);
    }
    // Lo único que depende de la convención: un solo separador con tres cifras detrás.
    expect(decimalEvidence("1.234")).toBe("both");
    expect(parseNumber("1.234", ",")).toBe(1234);
    expect(parseNumber("1.234", ".")).toBe(1.234);
    for (const text of ["", "-", "AL30", "S/C", "1.23.4", "12/11/2025"]) expect(parseNumber(text, ",")).toBeNull();
  });

  it("fechas argentinas, ISO y con hora", () => {
    expect(parseDate("05/03/2026")).toBe("2026-03-05");
    expect(parseDate("5-3-26")).toBe("2026-03-05");
    expect(parseDate("2026-03-05")).toBe("2026-03-05");
    expect(parseDate("05/03/2026 14:30")).toBe("2026-03-05");
    expect(parseDate("20260305")).toBe("2026-03-05");
    expect(parseDate("2026-03-05T00:00:00.000Z")).toBe("2026-03-05");
    expect(parseDate("2026-03-05T01:30:00Z")).toBe("2026-03-04");
    for (const text of ["31/02/2026", "03/25/2026", "ayer", ""]) expect(parseDate(text)).toBeNull();
  });
});

describe("detección del archivo", () => {
  it("reconoce la tenencia, su fecha y sus columnas", () => {
    const table = readCsv(bytes("instrumento;cantidad;precio;total\nGGAL;10;7.150;71.500"));
    expect(detectCocosFile(table, "portfolio_report_20261223.csv")).toMatchObject({
      kind: "holdings",
      headerIndex: 0,
      columns: { instrument: 0, quantity: 1, price: 2, total: 3 },
      decimal: ",",
      dateISO: "2026-12-23",
    });
  });

  it("reconoce los movimientos con cualquier mayúscula y con sinónimos", () => {
    const table = readCsv(bytes(`${MOVES_HEADER.toUpperCase()}\n1;2;12/11/2025;13/11/2025;Compra;GGAL;ARS;BYMA;1;2;2;0;0;0;0;2`));
    const { kind, columns } = detectCocosFile(table, "x.csv");
    expect(kind).toBe("movements");
    expect(columns).toMatchObject({ ticketId: 0, tradeDate: 2, settlementDate: 3, operation: 4, instrument: 5, gross: 10, rights: 12, total: 15 });
    const other = readCsv(bytes("Fecha de concertación;Operación;Especie;Nominales;Precio (US$);Importe neto\n1/2/2026;Venta;AL30D;1;2;3"));
    expect(detectCocosFile(other, "x.csv")).toMatchObject({
      kind: "movements",
      columns: { tradeDate: 0, operation: 1, instrument: 2, quantity: 3, price: 4, total: 5 },
    });
  });

  it("saltea los títulos y la columna vacía de adelante", () => {
    const text = 'Reporte,,,,\nCliente,,,,\n,Ticker,Cantidad Nominal,Último Precio,Valuación\n,GGAL,800,"7,150.00","5,720,000.00"\nTotal,,,,"5,720,000.00"';
    const p = preview(text, "x.csv");
    expect(p.rows[0]).toMatchObject({ line: 4, quantity: 800, price: 7150, status: "ready" });
    expect(p.rows[1]).toMatchObject({ status: "skipped", reason: "Total del archivo" });
    expect(p.notices.join(" ")).toMatch(/2 filas que no se leen/);
  });

  it("cuando un número se lee de dos formas, decide el total", () => {
    const comma = readCsv(bytes("instrumento;cantidad;precio;total\nGGAL;1.000;85.5;85500"));
    expect(detectCocosFile(comma, "x.csv").decimal).toBe(",");
    const dot = readCsv(bytes("instrumento;cantidad;precio;total\nFONDO X;1.500;2.000;3.00"));
    expect(detectCocosFile(dot, "x.csv").decimal).toBe(".");
  });
});

describe("qué papel es", () => {
  const index = buildInstrumentIndex({ catalog, universe, assets: EMPTY_ASSETS, todayISO: TODAY });
  const find = (name: string, extra: { ticker?: string; category?: string } = {}) =>
    identifyInstrument({ ticker: "", category: "", ...extra, name, currency: null }, index, {});
  const asset = (assetClass: string, symbol: string) => ({ kind: "asset", assetClass, symbol });

  it("bonos y ONs por ticker, con sus especies, y por nombre", () => {
    expect(find("AL30")).toMatchObject({ ref: { kind: "bond", ticker: "AL30" }, species: null });
    expect(find("AL30D")).toMatchObject({ ref: { ticker: "AL30" }, species: "mep" });
    expect(find("al30c")).toMatchObject({ ref: { ticker: "AL30" }, species: "ccl" });
    expect(find("YMCXD")).toMatchObject({ ref: { ticker: "YMCXO" }, species: "mep" });
    expect(find("BPA7D")).toMatchObject({ ref: { ticker: "BPOA7" }, species: "mep" });
    expect(find("BONO TESORO CER 2028 (TX28)").ref).toMatchObject({ ticker: "TX28" });
    expect(find("BONO REP ARG STEP UP 2030 AL30").ref).toMatchObject({ ticker: "AL30" });
    expect(find("Lecap 29-01-2027").ref).toMatchObject({ ticker: "S29E7" });
  });

  it("acciones y CEDEARs, con la D de los dólares", () => {
    expect(find("GGAL")).toMatchObject({ ref: asset("stock", "GGAL"), species: null });
    expect(find("GGALD")).toMatchObject({ ref: asset("stock", "GGAL"), species: "mep" });
    expect(find("YPFD")).toMatchObject({ ref: asset("stock", "YPFD"), species: null });
    expect(find("YPFDD")).toMatchObject({ ref: asset("stock", "YPFD"), species: "mep" });
    expect(find("AMD")).toMatchObject({ ref: asset("cedear", "AMD"), species: null });
    expect(find("VD")).toMatchObject({ ref: asset("cedear", "V"), species: "mep" });
    expect(find("BRK.B").ref).toEqual(asset("cedear", "BRKB"));
    expect(find("Grupo Financiero Galicia (GGAL)").ref).toEqual(asset("stock", "GGAL"));
    expect(find("AAPL - Apple Inc").ref).toEqual(asset("cedear", "AAPL"));
    expect(find("Cedear Coca Cola KO").candidates).toEqual([asset("cedear", "KO")]);
  });

  it("una lista sin especies en dólares no confunde un papel con la D de otro", () => {
    const only = { stocks: ["GGAL"], cedears: ["BB", "BBD", "AAPL", "KO", "MELI", "MSFT", "SPY", "TSLA", "NVDA", "QQQ", "BA.C", "BA"] };
    const plain = buildInstrumentIndex({ catalog, universe: only, assets: EMPTY_ASSETS, todayISO: TODAY });
    const at = (name: string) => identifyInstrument({ ticker: "", category: "", name, currency: null }, plain, {});
    expect(at("BBD")).toMatchObject({ ref: asset("cedear", "BBD"), species: null });
    expect(at("BBDD")).toMatchObject({ ref: asset("cedear", "BBD"), species: "mep" });
    expect(at("GGALD")).toMatchObject({ ref: asset("stock", "GGAL"), species: "mep" });
    expect(at("BA.C").ref).toEqual(asset("cedear", "BA.C"));
  });

  it("no asigna una letra, una palabra común ni un ticker repetido", () => {
    expect(find("V").ref).toEqual(asset("cedear", "V"));
    expect(find("Visa Inc (V)")).toMatchObject({ ref: null, candidates: [asset("cedear", "V")] });
    expect(find("TRANSPORTADORA DE GAS DEL SUR S.A.")).toMatchObject({ ref: null, candidates: [] });
    expect(find("GRUPO COME Y BEBE")).toMatchObject({ ref: null, candidates: [asset("stock", "COME")] });
    expect(find("TXR")).toMatchObject({ ref: null, candidates: [asset("stock", "TXR"), asset("cedear", "TXR")] });
    expect(find("TXR", { category: "CEDEARs" }).ref).toEqual(asset("cedear", "TXR"));
  });

  it("efectivo, cauciones y fondos", () => {
    expect(find("Pesos").ref).toEqual(asset("cash", "ARS"));
    expect(find("U$S").ref).toEqual(asset("cash", "USD"));
    expect(find("Dólar MEP").ref).toEqual(asset("cash", "USD"));
    expect(find("Saldo disponible")).toMatchObject({ ref: null, candidates: [asset("cash", "ARS"), asset("cash", "USD")] });
    expect(find("Caución colocadora a 7 días")).toMatchObject({ ref: asset("cash", "ARS"), caucion: "lent" });
    expect(find("Caución tomadora")).toMatchObject({ caucion: "borrowed" });
    expect(find("Cocos Ahorro - Clase A").ref).toEqual(asset("fci", "COCOS AHORRO - CLASE A"));
    expect(find("GRUPO GALICIA ORD. ESC. CLASE B").ref).toBeNull();
  });

  it("dice cuándo un bono está fuera del catálogo", () => {
    expect(find("S31O5")).toMatchObject({ ref: null, outside: "Venció el 31/10/2025" });
    expect(find("TX26").outside).toMatch(/catálogo/);
    expect(find("ON Pan American Clase 12").outside).toMatch(/catálogo/);
  });

  it("recuerda lo que eligió el usuario y descarta lo guardado que viene roto", () => {
    const aliases = parseInstrumentAliases(
      JSON.stringify({ visaincv: asset("cedear", "V"), roto: { kind: "asset", symbol: "X" }, otro: 3 })
    );
    expect(Object.keys(aliases)).toEqual(["visaincv"]);
    expect(identifyInstrument({ ticker: "", category: "", name: "VISA INC. (V)", currency: null }, index, aliases).ref).toEqual(asset("cedear", "V"));
    expect(parseInstrumentAliases("{")).toEqual({});
  });

  it("busca por ticker y por nombre", () => {
    expect(searchInstruments("al30", index)[0]).toEqual({ kind: "bond", ticker: "AL30" });
    expect(searchInstruments("gga", index)).toEqual([asset("stock", "GGAL")]);
    expect(searchInstruments("bopreal serie 4", index)).toHaveLength(2);
  });
});

describe("tenencia", () => {
  it("la unidad del precio sale del total: cada 100 en bonos, por unidad en el resto", () => {
    const p = holdings(["AL30D;20.000;62,35;12.470,00", "GD30;1.000;985,50;985.500,00", "GGAL;800;7.150,00;5.720.000,00", "COCOS AHORRO;2.000.000;912,5;1.825.000,00"]);
    expect(p.rows.map((r) => [r.price, r.currency])).toEqual([
      [62.35, "USD"],
      [98550, "ARS"],
      [7150, "ARS"],
      [0.9125, "ARS"],
    ]);
    expect(p.output.bondPositions).toEqual([
      { id: "cocos-AL30-mep", ticker: "AL30", nominalVN: 20000, species: "mep", notes: "cocos" },
      { id: "cocos-GD30-ars", ticker: "GD30", nominalVN: 1000, species: "ars", notes: "cocos" },
    ]);
    expect(p.output.assetPositions[0]).toEqual({
      id: "cocos-stock-ggal-ARS",
      assetClass: "stock",
      symbol: "GGAL",
      currency: "ARS",
      quantity: 800,
      refPrice: 7150,
      refPriceDate: "2026-12-23",
      source: "cocos",
    });
    expect(p.value).toEqual({ ARS: 985_500 + 5_720_000 + 1_825_000, USD: 12_470 });
  });

  it("un bono en dólares sin la D se reconoce por el nivel del precio", () => {
    expect(holdings(["AL30;1.000;62,00;620,00"]).output.bondPositions[0].species).toBe("mep");
  });

  it("efectivo y caución quedan como efectivo; la tomada no entra", () => {
    const p = holdings(["Pesos;;;1.850.000,50", "Dólares;2.300;1.500,00;3.450.000,00", "Caución colocadora;500.000;1;500.000", "Caución tomadora;10.000;1;10.000"]);
    expect(p.output.assetPositions.map((a) => [a.id, a.currency, a.quantity])).toEqual([
      ["cocos-cash-ARS", "ARS", 1850000.5],
      ["cocos-cash-USD", "USD", 2300],
      ["cocos-caucion-ARS", "ARS", 500000],
    ]);
    expect(statusOf(p)).toEqual(["ready", "ready", "warn", "skipped"]);
  });

  it("no descarta en silencio lo que no entiende", () => {
    const p = holdings(["ZZZZ;5;10;50", "S31O5;100.000;160;160.000", "GGAL;muchas;10;50", "KO;40;s/c;s/c", "AAPL;10;100;5.000", "SPY;-3;10;30"]);
    expect(p.rows.map((r) => [r.status, r.reason])).toEqual([
      ["pick", "No se reconoce el papel"],
      ["outside", "Venció el 31/10/2025"],
      ["error", "No se entiende la cantidad"],
      ["warn", "No se entiende el precio o el total: se usa solo la cantidad"],
      ["warn", "El total no coincide con cantidad × precio: se usa solo la cantidad"],
      ["error", "Cantidad negativa: la cartera no lleva posiciones vendidas"],
    ]);
    expect(p.output.assetPositions.map((a) => [a.symbol, a.quantity, a.refPrice])).toEqual([
      ["KO", 40, undefined],
      ["AAPL", 10, undefined],
    ]);
    expect(p.unresolved.map((u) => u.text)).toEqual(["ZZZZ", "S31O5"]);
  });

  it("importar de nuevo reemplaza lo que vino de Cocos, conserva el costo y no toca lo manual", () => {
    const manual = { id: "m1", assetClass: "cedear" as const, symbol: "SPY", currency: "ARS" as const, quantity: 7, source: "manual" as const };
    const first = applyCocosImport(holdings(["AL30D;1.000;62;620", "GGAL;800;7.150;5.720.000", "KO;40;33.000;1.320.000"]), {
      ...EMPTY,
      positions: [{ id: "mio", ticker: "TX28", nominalVN: 500, species: "ars" }],
      assets: { ...EMPTY_ASSETS, positions: [manual] },
    });
    const withCost: PortfolioData = {
      ...first,
      positions: first.positions.map((p) => (p.ticker === "AL30" ? { ...p, avgCostPrice: 58 } : p)),
      assets: { ...first.assets, positions: first.assets.positions.map((p) => (p.symbol === "GGAL" ? { ...p, avgCost: 6000, costFxMep: 1400 } : p)) },
    };
    const p = holdings(["AL30D;1.000;63;630", "GGAL;900;7.200;6.480.000", "SPY;300;21.000;6.300.000", "TX28;500;1.500;7.500"], withCost);
    expect(p.removed).toEqual(["KO"]);
    expect(p.manual.map((m) => [m.label, m.file, m.saved])).toEqual([["SPY", 300, 7], ["TX28", 500, 500]]);
    expect(p.rows[1]).toMatchObject({ status: "warn", reason: "Conserva el costo de 6.000,00, pero la cantidad cambió: era 800" });

    const second = applyCocosImport(p, withCost);
    expect(second.positions.map((x) => [x.id, x.nominalVN, x.avgCostPrice])).toEqual([["mio", 500, undefined], ["cocos-AL30-mep", 1000, 58]]);
    expect(second.assets.positions.map((x) => [x.id, x.quantity, x.avgCost, x.costFxMep])).toEqual([
      ["m1", 7, undefined, undefined],
      ["cocos-stock-ggal-ARS", 900, 6000, 1400],
    ]);

    const replaced = applyCocosImport(holdings(["SPY;300;21.000;6.300.000"], withCost, { replaceManual: true }), withCost);
    expect(replaced.assets.positions.map((x) => [x.id, x.quantity])).toEqual([["cocos-cedear-spy-ARS", 300]]);
  });

  it("dos filas del mismo papel se suman, porque el libro admite una sola por especie", () => {
    const p = holdings(["AL30D;1.000;62;620", "AL30D;500;62;310", "GGAL;10;100;1.000", "GGAL;5;100;500"]);
    expect(p.output.bondPositions.map((b) => b.nominalVN)).toEqual([1500]);
    expect(p.output.assetPositions.map((a) => a.quantity)).toEqual([15]);
  });

  it("si el papel ya tiene operaciones, no guarda la tenencia y muestra las dos cantidades", () => {
    const trade: PortfolioTrade = { id: "t", date: "2026-01-05", side: "BUY", ticker: "AL30", species: "ars", nominalVN: 800, pricePer100: 90000, feePct: 0, fxMepAtTrade: MEP };
    const p = holdings(["AL30D;1.000;62;620"], { ...EMPTY, trades: [trade] });
    expect(statusOf(p)).toEqual(["covered"]);
    expect(p.covered).toEqual([expect.objectContaining({ label: "AL30", file: 1000, saved: 800 })]);
    expect(p.output.bondPositions).toEqual([]);
  });

  it("si el archivo trae el costo, lo usa", () => {
    const p = preview("ticker;cantidad;precio;total;precio promedio\nAL30D;1.000;62;620;58,5\nGGAL;10;7.000;70.000;6.500", "x.csv");
    expect(p.output.bondPositions[0].avgCostPrice).toBe(58.5);
    expect(p.output.assetPositions[0].avgCost).toBe(6500);
  });
});

describe("movimientos", () => {
  const BUY = "1003;503;20/01/2026;21/01/2026;Compra;GGAL;ARS;BYMA;800;7.600,00;6.080.000,00;30.400,00;3.040,00;7.022,40;0,00;-6.120.462,40";
  const SELL = "1006;507;15/09/2026;16/09/2026;Venta;GGAL;ARS;BYMA;300;6.900,00;2.070.000,00;10.350,00;1.035,00;2.390,85;0,00;2.056.224,15";
  const BOND = "1001;501;12/11/2025;13/11/2025;Compra;AL30;ARS;BYMA;20000;90.250,00;18.050.000,00;45.125,00;0;0;0;-18.095.125,00";
  const DIVIDEND = "1005;506;20/08/2026;20/08/2026;Dividendo;GGAL;ARS;;800;115,00;92.000,00;0;0;0;0;92.000,00";

  it("compra y venta con sus gastos, liquidación y el MEP del día", () => {
    const p = movements([BUY, SELL, BOND]);
    expect(statusOf(p)).toEqual(["ready", "ready", "ready"]);
    expect(p.output.assetTrades[0]).toMatchObject({
      date: "2026-01-20",
      side: "BUY",
      symbol: "GGAL",
      quantity: 800,
      price: 7600,
      feeAmount: 30400 + 3040 + 7022.4,
      fxMepAtTrade: MEP,
      source: "cocos",
    });
    const [bond] = p.output.bondTrades;
    expect(bond).toMatchObject({ species: "ars", nominalVN: 20000, pricePer100: 90250, settlementDate: "2025-11-13", fxMepAtTrade: MEP });
    // 45.125 sobre 18.050.000
    expect(bond.feePct).toBeCloseTo(0.25, 10);
  });

  it("sin columnas de gastos, los saca de la diferencia entre el neto y el bruto", () => {
    const text = "Fecha;Operación;Especie;Cantidad;Precio;Total\n20/01/2026;Compra;GGAL;100;1.000;100.600\n21/01/2026;Venta;GGAL;100;1.000;99.400";
    expect(preview(text, "x.csv").output.assetTrades.map((t) => t.feeAmount)).toEqual([600, 600]);
  });

  it("reimportar no duplica, y dos filas iguales del mismo archivo entran las dos", () => {
    const twice = [BUY, BUY, DIVIDEND];
    const first = applyCocosImport(movements(twice), EMPTY);
    expect(first.assets.trades).toHaveLength(2);
    expect(new Set(first.assets.trades.map((t) => t.id)).size).toBe(2);
    const again = movements([...twice, SELL], first);
    expect(statusOf(again)).toEqual(["duplicate", "duplicate", "duplicate", "ready"]);
    const second = applyCocosImport(again, first);
    expect(second.assets.trades).toHaveLength(3);
    expect(second.assets.incomes).toHaveLength(1);
    // En otro orden y con otro formato de números son las mismas.
    const reordered = movements([SELL, BUY.replaceAll(".", "").replaceAll(",", "."), BUY, DIVIDEND], second);
    expect(statusOf(reordered)).toEqual(["duplicate", "duplicate", "duplicate", "duplicate"]);
  });

  it("sin número de ticket usa el contenido de la fila", () => {
    const rows = ["Fecha;Operación;Especie;Cantidad;Precio;Total", "20/01/2026;Compra;GGAL;100;1.000;100.000", "20/01/2026;Compra;GGAL;100;1.010;101.000"];
    const first = applyCocosImport(preview(rows.join("\n"), "x.csv"), EMPTY);
    expect(first.assets.trades).toHaveLength(2);
    expect(statusOf(preview([rows[0], rows[2], rows[1]].join("\n"), "x.csv", first))).toEqual(["duplicate", "duplicate"]);
  });

  it("reconoce una operación que ya se había cargado a mano", () => {
    const manual = { id: "GGAL-1", date: "2026-01-20", side: "BUY" as const, assetClass: "stock" as const, symbol: "GGAL", currency: "ARS" as const, quantity: 800, price: 7600, feeAmount: 0, fxMepAtTrade: MEP, source: "manual" as const };
    const p = movements([BUY, BUY], { ...EMPTY, assets: { ...EMPTY_ASSETS, trades: [manual] } });
    expect(statusOf(p)).toEqual(["duplicate", "ready"]);
  });

  it("sin MEP de esa fecha no se importa, y el papel queda incompleto", () => {
    const old = "9;9;03/02/2020;05/02/2020;Compra;GGAL;ARS;BYMA;10;100;1.000;0;0;0;0;-1.000";
    const p = movements([old, BUY]);
    expect(p.rows[0]).toMatchObject({ status: "error", reason: expect.stringMatching(/Sin dólar MEP/) });
    expect(p.rows[1].status).toBe("incomplete");
    expect(p.output.assetTrades).toEqual([]);
  });

  it("dividendos, depósitos y gastos entran; cupones del catálogo y cambios de moneda, no", () => {
    const p = movements([
      DIVIDEND,
      "1;1;20/08/2026;;Retención sobre dividendo;GGAL;ARS;;;;;0;0;0;0;9.200,00",
      "2;2;10/01/2026;;Renta y Amortización;AL30;USD;;15000;;;0;0;0;0;1.320,00",
      "3;3;05/01/2026;;Depósito;;ARS;;;;;0;0;0;0;5.000.000,00",
      "4;4;05/01/2026;;Compra;Dólares;ARS;;100;1.500;150.000;0;0;0;0;-150.000",
      "5;5;05/01/2026;;Percepción RG 5617;;ARS;;;;;0;0;0;0;-300",
    ]);
    expect(p.output.incomes.map((i) => [i.kind, i.symbol, i.amount])).toEqual([["DIVIDEND", "GGAL", 92000], ["DIVIDEND", "GGAL", -9200]]);
    expect(p.rows.slice(2).map((r) => r.reason)).toEqual([
      "Cupones y amortizaciones: los calcula la app",
      null,
      "Cambio de moneda: cargalo a mano, con lo que salió y lo que entró",
      null,
    ]);
    expect(p.output.drafts.map((d) => [d.type, "amount" in d ? d.amount : null, d.settlementCurrency])).toEqual([["DEPOSIT", 5_000_000, "ARS"], ["TAX", 300, "ARS"]]);
    // El cobro queda pegado al papel en el libro.
    const { assets } = applyCocosImport(movements([BUY, DIVIDEND]), EMPTY);
    expect(buildAssetLedger(assets, MEP).lots[0]).toMatchObject({ key: "stock:GGAL", quantity: 800, incomeArs: 92000 });
  });

  it("la venta en dólares de un bono comprado en pesos se descarga de los pesos", () => {
    const sellD = "1002;502;13/11/2025;14/11/2025;Venta;AL30D;USD;BYMA;5000;62,40;3.120,00;0;0;0;0;3.120,00";
    const p = movements([sellD, BOND]);
    expect(p.output.bondTrades.map((t) => [t.side, t.species, t.nominalVN, t.pricePer100])).toEqual([
      ["BUY", "ars", 20000, 90250],
      ["SELL", "ars", 5000, 62.4 * MEP],
    ]);
    // Con parte de la tenencia en cada especie, la venta se parte y se reconoce al reimportar.
    const buyD = "1000;500;11/11/2025;12/11/2025;Compra;AL30D;USD;BYMA;2000;60,00;1.200,00;0;0;0;0;-1.200,00";
    const split = applyCocosImport(movements([buyD, BOND, sellD]), EMPTY);
    expect(split.trades.filter((t) => t.side === "SELL").map((t) => [t.species, t.nominalVN])).toEqual([["mep", 2000], ["ars", 3000]]);
    expect(statusOf(movements([buyD, BOND, sellD], split))).toEqual(["duplicate", "duplicate", "duplicate"]);
  });

  it("deja afuera el papel que se vende sin haberse comprado, salvo que se pida", () => {
    const p = movements([SELL, BOND]);
    expect(statusOf(p)).toEqual(["incomplete", "ready"]);
    expect(p.incomplete[0]).toMatchObject({ label: "GGAL", reason: "Se venden 300 que no figuran compradas" });
    expect(movements([SELL], EMPTY, { includeIncomplete: true }).output.assetTrades).toHaveLength(1);
  });

  it("si coincide con la tenencia la reemplaza; si no, la deja", () => {
    const saved = applyCocosImport(holdings(["GGAL;500;7.000;3.500.000", "AL30D;25.000;62;15.500"]), EMPTY);
    const p = movements([BUY, SELL, BOND], saved);
    expect(p.removed).toEqual(["GGAL"]);
    expect(p.incomplete).toEqual([expect.objectContaining({ label: "AL30", file: 20000, saved: 25000 })]);
    const next = applyCocosImport(p, saved);
    expect(next.assets.positions).toEqual([]);
    expect(next.positions.map((x) => x.ticker)).toEqual(["AL30"]);
    expect(next.trades).toEqual([]);
  });

  it("con un split en el medio compara en unidades de hoy", () => {
    const saved = applyCocosImport(holdings(["AAPL;600;2.000;1.200.000"]), EMPTY);
    const buy = "1;1;20/01/2026;21/01/2026;Compra;AAPL;ARS;BYMA;60;20.000;1.200.000;0;0;0;0;-1.200.000";
    expect(movements([buy], saved).incomplete).toHaveLength(1);
    const splits = [{ key: "cedears:AAPL" as const, date: "2026-06-01", factor: 0.1 }];
    expect(movements([buy], saved, { splits })).toMatchObject({ incomplete: [], removed: ["AAPL"] });
  });

  it("no toma como faltante lo que se operó el día de la tenencia o después", () => {
    const saved = applyCocosImport(holdings(["GGAL;800;7.000;5.600.000"]), EMPTY);
    const sell = (date: string) => SELL.replace("15/09/2026", date).replace("16/09/2026", date);
    expect(movements([BUY, sell("23/12/2026")], saved).incomplete).toEqual([]);
    expect(movements([BUY, sell("24/12/2026")], saved).incomplete).toEqual([]);
    expect(movements([BUY, sell("22/12/2026")], saved).incomplete).toHaveLength(1);
  });

  it("operaciones parciales no pisan la tenencia, y si se piden igual ganan las operaciones", () => {
    const saved = applyCocosImport(holdings(["GGAL;1.000;7.000;7.000.000"]), EMPTY);
    const p = movements([BUY], saved);
    expect(p.incomplete).toEqual([expect.objectContaining({ label: "GGAL", file: 800, saved: 1000 })]);
    expect(applyCocosImport(p, saved).assets).toEqual(saved.assets);
    const forced = applyCocosImport(movements([BUY], saved, { includeIncomplete: true }), saved);
    expect(buildAssetLedger(forced.assets, MEP).lots.map((l) => [l.key, l.quantity])).toEqual([["stock:GGAL", 800]]);
    // Al volver a importar la tenencia siguen valiendo las operaciones, y se muestran las dos cantidades.
    const again = holdings(["GGAL;1.000;7.000;7.000.000"], forced);
    expect(again.covered).toEqual([expect.objectContaining({ file: 1000, saved: 800, reason: expect.stringMatching(/^No coincide/) })]);
    expect(applyCocosImport(again, forced).assets).toEqual(forced.assets);
  });

  it("una letra vencida no queda abierta, aunque se la elija como otro activo", () => {
    const rows = [
      "1;1;10/03/2025;11/03/2025;Compra;S31O5;ARS;BYMA;100.000;120,00;120.000,00;0;0;0;0;-120.000,00",
      "2;2;31/10/2025;31/10/2025;Renta y Amortización;S31O5;ARS;;100.000;;;0;0;0;0;160.000,00",
    ];
    expect(statusOf(movements(rows))).toEqual(["outside", "outside"]);
    for (const assetClass of ["other", "fci", "stock"] as const) {
      const aliases = { s31o5: { kind: "asset" as const, assetClass, symbol: "S31O5" } };
      const p = movements(rows, EMPTY, { aliases });
      expect(p.rows.map((r) => r.reason)).toEqual(["Venció el 31/10/2025", "Venció el 31/10/2025"]);
      expect(applyCocosImport(p, EMPTY)).toEqual(EMPTY);
      expect(applyCocosImport(holdings(["S31O5;100.000;160;160.000"], EMPTY, { aliases }), EMPTY)).toEqual(EMPTY);
    }
    // Un bono que no está en el catálogo y no se sabe vencido entra solo por la tenencia, que se reemplaza entera.
    const aliases = { ba37d: { kind: "asset" as const, assetClass: "other" as const, symbol: "BA37D" } };
    expect(holdings(["BA37D;1.000;75;75.000"], EMPTY, { aliases }).output.assetPositions).toHaveLength(1);
    expect(statusOf(movements([rows[0].replace("S31O5", "BA37D")], EMPTY, { aliases }))).toEqual(["outside"]);
  });

  it("un fondo que pasa a operaciones conserva el precio del archivo", () => {
    const saved = applyCocosImport(holdings(["COCOS AHORRO;1.000;900;900.000"]), EMPTY);
    const p = movements(["1;1;06/01/2026;;Suscripción FCI;COCOS AHORRO;ARS;;1.000;850;850.000;0;0;0;0;-850.000"], saved);
    const next = applyCocosImport(p, saved).assets;
    expect(p.removed).toEqual(["COCOS AHORRO"]);
    expect(next.trades).toHaveLength(1);
    expect(next.positions[0]).toMatchObject({ refPrice: 900 });
    const refreshed = holdings(["COCOS AHORRO;1.000;950;950.000"], { ...EMPTY, assets: next });
    expect(refreshed.output.assetPositions).toEqual([]);
    expect(applyCocosImport(refreshed, { ...EMPTY, assets: next }).assets.positions.map((x) => x.refPrice)).toEqual([950]);
  });

  it("muestra el tipo de operación que no conoce y acepta la corrección", () => {
    const odd = BUY.replace("Compra", "CPA normal");
    const p = movements([odd]);
    expect(p.unknownOperations).toEqual([{ key: "cpanormal", text: "CPA normal", rows: 1 }]);
    expect(movements([odd], EMPTY, {}, { operations: { cpanormal: "BUY" } }).output.assetTrades).toHaveLength(1);
  });

  it("clasifica los tipos de operación", () => {
    expect(["COMPRA NORMAL", "Suscripción FCI", "C"].map(classifyOperation)).toEqual(["BUY", "BUY", "BUY"]);
    expect(["Venta Paridad", "Rescate FCI", "vta"].map(classifyOperation)).toEqual(["SELL", "SELL", "SELL"]);
    expect(["Dividendo en acciones", "Split", "Anulación de compra"].map(classifyOperation)).toEqual(["EVENT", "EVENT", "EVENT"]);
    expect(["Caución colocadora", "Retención IIBB", "Extracción", "Renta", "???"].map(classifyOperation)).toEqual(["CAUCION", "TAX", "CASH", "INCOME", null]);
  });
});
