import { describe, expect, it } from "vitest";
import { buildQuotesPayload, fundCurrency, matchFund, parseAssetQuotes, parseFundRows, pesoSymbols } from "@/lib/portfolio/quotes";

const row = (symbol: string, c: number, v = 10, pct_change = 1) => ({ symbol, c, v, pct_change, px_bid: c * 0.99, px_ask: 0 });

describe("pesoSymbols", () => {
  it("separa las especies D y C de los papeles que terminan en esas letras", () => {
    const rows = [
      row("AAPL", 30_000), row("AAPLD", 18), row("AAPLC", 17),
      row("AMD", 84_225), row("AMDD", 50.7),
      row("BA", 25_000), row("BAC", 14.2), row("BAD", 15.1),
      row("BA.C", 20_880), row("BA.CD", 12.6), row("BA.CC", 11.8),
      row("BB", 9_000), row("BB.D", 5.4), row("BBD", 4_420), row("BBDD", 2.66),
      row("C", 65_600), row("C.D", 39.5), row("CC", 37.2),
      row("GOOGL", 8_900), row("GOGLD", 5.38), row("AKO.B", 51_000), row("AKOBD", 31),
    ];
    expect(pesoSymbols(rows)).toEqual(["AAPL", "AKO.B", "AMD", "BA", "BA.C", "BB", "BBD", "C", "GOOGL"]);
  });

  it("acciones: YPFD y CARC son papeles; YPFDD, TGN4D y TECOD no", () => {
    const rows = [
      row("YPFD", 6650), row("YPFDD", 4.01), row("CARC", 17), row("TGNO4", 3000), row("TGN4D", 1.815),
      row("TECO2", 4290), row("TECOD", 2.59), row("BMA", 13_000), row("BMA.D", 7.8),
    ];
    expect(pesoSymbols(rows)).toEqual(["BMA", "CARC", "TECO2", "TGNO4", "YPFD"]);
  });

  it("sin operaciones no hay variación del día", () => {
    const quotes = parseAssetQuotes([row("GGAL", 5605), row("LONG", 16.35, 0, -2.38)], "stock");
    expect(quotes.GGAL).toMatchObject({ last: 5605, ask: null, pctChange: 1, assetClass: "stock", currency: "ARS" });
    expect(quotes.LONG).toMatchObject({ last: 16.35, pctChange: null, volume: 0 });
  });

  it("con el mercado cerrado la fuente borra el volumen de todos: no se sabe cuál operó", () => {
    const quotes = parseAssetQuotes([row("GGAL", 5605, 0, -0.53), row("INTR", 284, 0, 2.53)], "stock");
    expect(quotes.GGAL).toMatchObject({ last: 5605, pctChange: -0.53, volume: null });
    expect(quotes.INTR).toMatchObject({ last: 284, pctChange: 2.53, volume: null });
  });
});

describe("fondos", () => {
  const fund = (fondo: string, vcp: number, fecha = "2026-12-23", patrimonio = vcp * 1000) => ({ fondo, vcp, fecha, ccp: 1_000_000, patrimonio });
  const rows = parseFundRows(
    [
      fund("Cocos Ahorro - Clase A", 2508.324),
      fund("Cocos Ahorro - Clase B", 2545.602),
      fund("Cocos Dólares Plus - Clase Ley N° 27.743", 1049.963),
      fund("1810 Ahorro", 251_024.254),
      fund("Viejo - Clase A", 100, "2026-12-01"),
      fund("Raro - Clase A", 100, "2026-12-23", 100_000_000),
      fund("Doble - Clase A", 100),
      fund("Doble\t- Clase A", 200),
      fund("Solo Institucional - Clase B", 100),
      fund("Dos Clases - Clase B", 100),
      fund("Dos Clases - Clase C", 101),
    ],
    true
  );
  const find = (name: string) => matchFund(name, rows, "2026-12-14");

  it("el valor de la CNV es por 1.000 cuotapartes", () => {
    expect(find("Cocos Ahorro - Clase A")?.price).toBeCloseTo(2.508324, 9);
    // Patrimonio sobre cuotapartes da 100 y el valor, 0,1: no se sabe la unidad.
    expect(find("Raro - Clase A")).toBeNull();
  });

  it("empareja sin mirar mayúsculas, tildes, guiones ni FCI", () => {
    expect(find("COCOS AHORRO CLASE B")?.price).toBeCloseTo(2.545602, 9);
    expect(find("Cocos Ahorro FCI")?.name).toBe("Cocos Ahorro - Clase A");
    expect(find("cocos dolares plus clase ley nº 27743")?.price).toBeCloseTo(1.049963, 9);
    expect(find("1810 AHORRO")?.price).toBeCloseTo(251.024254, 9);
    expect(find("Solo Institucional")?.price).toBeCloseTo(0.1, 9);
  });

  it("no elige entre dos candidatos, ni otra clase, ni un valor viejo", () => {
    for (const name of ["Doble - Clase A", "Dos Clases", "Cocos Ahorro - Clase Z", "Cocos", "Viejo - Clase A", ""]) expect(find(name)).toBeNull();
  });

  it("la moneda sale del nombre solo si lo dice", () => {
    expect(["Cocos Dólar Money Market - Clase A", "Balanz Money Market USD", "Super Ahorro U$S", "Delta Ahorro Dolares"].map(fundCurrency)).toEqual(["USD", "USD", "USD", "USD"]);
    expect(["Zofingen Dollar Linked - Clase A", "Adcap Cobertura", "Cocos Rendimiento"].map(fundCurrency)).toEqual(["ARS", "ARS", "ARS"]);
  });

  it("la respuesta va por el nombre pedido y dice qué faltó", () => {
    const payload = buildQuotesPayload({
      symbols: ["GGAL", "AAPL", "NADA"],
      funds: ["COCOS AHORRO", "Otro"],
      stocks: [row("GGAL", 5605)],
      cedears: [row("AAPL", 30_000), row("AAPLD", 18)],
      fundRows: rows,
      todayISO: "2026-12-24",
      updatedAt: "2026-12-24T20:00:00Z",
    });
    expect(Object.keys(payload.quotes)).toEqual(["GGAL", "AAPL"]);
    expect(payload.funds["COCOS AHORRO"]).toMatchObject({ name: "Cocos Ahorro - Clase A", currency: "ARS", date: "2026-12-23", isMoneyMarket: true });
    expect(payload.universe).toEqual({ stocks: ["GGAL"], cedears: ["AAPL"] });
    expect(payload.missing).toEqual(["NADA", "Otro"]);
  });
});
