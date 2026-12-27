import { describe, expect, it } from "vitest";
import { parseBymaCedears, parseCajaCedears } from "@/lib/equity/cedearLists";

const HEAD = "CEDEARs negociables Actualizado 22/12/2026 Denominación Código Mercado Ratio (*) ";
const FOOT = " Bolsas y Mercados Argentinos S.A. 25 de Mayo 359";

describe("lista de BYMA", () => {
  it("lee código, mercado y ratio, con los nombres largos partidos en dos renglones", () => {
    const pages = [
      `${HEAD}Apple Inc. AAPL NASDAQ GS 20:1 Bioceres Crop\nSolutions Corp. BIOX Nasdaq CM 1 : 2${FOOT}`,
      `${HEAD}Barrick Mining B NYSE 2:1 HSBC Holdings HSBA London Stock\nExchange 2:1${FOOT}`,
    ];
    const { listISO, rows } = parseBymaCedears(pages);
    expect(listISO).toBe("2026-12-22");
    expect(rows).toEqual([
      { symbol: "AAPL", name: "Apple Inc.", market: "NASDAQ GS", cedears: 20, shares: 1 },
      { symbol: "BIOX", name: "Bioceres Crop Solutions Corp.", market: "NASDAQ CM", cedears: 1, shares: 2 },
      { symbol: "B", name: "Barrick Mining", market: "NYSE", cedears: 2, shares: 1 },
      { symbol: "HSBA", name: "HSBC Holdings", market: "London Stock Exchange", cedears: 2, shares: 1 },
    ]);
  });

  it("un renglón que no entiende corta la carga: no se pierde ni se pega al siguiente", () => {
    expect(() => parseBymaCedears([`${HEAD}Toyota TM Tokio 15:1 Apple Inc. AAPL NASDAQ GS 20:1${FOOT}`])).toThrow(/Toyota/);
    expect(() => parseBymaCedears([`${HEAD}Apple Inc. AAPL NASDAQ GS 20:1 Toyota TM Tokio 15:1${FOOT}`])).toThrow(/Toyota/);
    expect(() => parseBymaCedears([`${HEAD}Apple AAPL NASDAQ GS 20:1 Apple AAPL NASDAQ GS 10:1${FOOT}`])).toThrow(/dos veces/);
    expect(() => parseBymaCedears(["Apple AAPL NASDAQ GS 20:1"])).toThrow(/fecha/);
  });
});

describe("planilla de Caja de Valores", () => {
  it("lee las dos tablas, y el símbolo de afuera aunque sea otro", () => {
    const titles = (first: string) => [first, "Símbolo BYMA", "Ticker en mercado de origen", "Mercado de origen", "Ratio Cedear/valor"];
    const rows = parseCajaCedears([
      ["Actualizado", null],
      titles("ETF"),
      ["SPDR S&P 500", "SPY", "SPY", "NYSE Arca", "60:1"],
      [null, null, null, null, null],
      titles("Acciones"),
      ["Tenaris  S.A.", "TEN", "TS", "NYSE", "1 : 1"],
    ]);
    expect(rows.map(({ symbol, underlying, kind, cedears, name }) => [symbol, underlying, kind, cedears, name])).toEqual([
      ["SPY", "SPY", "etf", 60, "SPDR S&P 500"],
      ["TEN", "TS", "accion", 1, "Tenaris S.A."],
    ]);
    expect(() => parseCajaCedears([["nada"]])).toThrow(/ningún ratio/);
  });
});
