import { describe, expect, it } from "vitest";
import catalogData from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import { curveSamplePrice } from "@/engine/curveNodes";
import { createGlobalFromRem, valuateBond } from "@/engine/dcfEngine";
import type { MarketSessionAR } from "@/lib/calendarAR";
import { normalizeIolRow } from "@/lib/iolQuotes";
import { normalizeBymaQuote, normalizeData912Quote, normalizePrimaryQuote } from "@/lib/priceProviders";
import { assessQuoteQuality, CLOSED_BOOK_MAX_SPREAD, computeQuoteMid, isMidFromLast } from "@/lib/quoteMid";
import type { BondsCatalogFile, RemDefaults } from "@/types/turbonos";

const REM = remDefaultsData as RemDefaults;

/** Data912, 23/12/2026 18:59, con la rueda cerrada: puntas, último y el precio de las 15:06, en rueda. */
const CLOSE_23_12 = [
  { ticker: "AL29C", bid: 51, ask: 63.5, last: 51.05, duringSession: 51.075 },
  { ticker: "GD35C", bid: 68.41, ask: 76.23, last: 68.55, duringSession: 68.425 },
  { ticker: "AE38C", bid: 67.65, ask: 71.95, last: 67.9, duringSession: 67.68 },
  { ticker: "AL35C", bid: 63.31, ask: 65.55, last: 65.4, duringSession: 65.385 },
];

const data912 = (r: { ticker: string; bid: number; ask: number; last: number }, session: MarketSessionAR) =>
  normalizeData912Quote({ symbol: r.ticker, px_bid: r.bid, px_ask: r.ask, c: r.last, v: 100_000, q_op: 50 }, session)!;

describe("precio con la rueda cerrada", () => {
  it("con puntas a más de 2% usa el último operado, y queda a menos de 0,5% del precio en rueda", () => {
    for (const row of CLOSE_23_12) {
      const quote = data912(row, "CLOSED");
      expect(quote.mid, row.ticker).toBe(row.last);
      expect(Math.abs(quote.mid! / row.duringSession - 1), row.ticker).toBeLessThan(0.005);
      // Las puntas no se tocan: siguen siendo las que se ven y contra las que se opera.
      expect([quote.bid, quote.ask]).toEqual([row.bid, row.ask]);
    }
  });

  it("en rueda sigue siendo el promedio de puntas, por abiertas que estén", () => {
    expect(computeQuoteMid(51, 63.5, 51.05, "OPEN")).toBe(57.25);
  });

  it("con puntas hasta 2% sigue siendo el promedio, también al cierre", () => {
    expect(computeQuoteMid(53.18, 53.2, 53.18, "CLOSED")).toBe(53.19);
    expect(computeQuoteMid(55, 56, 56, "CLOSED")).toBe(55.5);
    expect(computeQuoteMid(99, 101, 99, "CLOSED")).toBe(100);
    expect(computeQuoteMid(98.99, 101.01, 99, "CLOSED")).toBe(99);
    expect(CLOSED_BOOK_MAX_SPREAD).toBe(0.02);
  });

  it("si el último quedó fuera de las puntas, vale la más cercana; sin último, el promedio", () => {
    expect(computeQuoteMid(94, 97, 97.99, "CLOSED")).toBe(97);
    expect(computeQuoteMid(98_000, 159_500, 96_700, "CLOSED")).toBe(98_000);
    expect(computeQuoteMid(90, 100, null, "CLOSED")).toBe(95);
  });

  it("libro cruzado o una sola punta: igual que en rueda", () => {
    for (const session of ["OPEN", "CLOSED"] as const) {
      expect(computeQuoteMid(101, 95, 98, session)).toBe(98);
      expect(computeQuoteMid(null, 101, 100.2, session)).toBe(100.2);
    }
  });

  it("vale para todas las fuentes", () => {
    const book = { bid: { price: 51, size: 1 }, ask: { price: 63.5, size: 1 } };
    const from = (session: MarketSessionAR) => [
      normalizeBymaQuote({ symbol: "AL29C", bidPrice: 51, offerPrice: 63.5, trade: 51.05 }, session)?.mid,
      normalizePrimaryQuote(
        "AL29C",
        { marketData: { BI: [{ price: 51, size: 1 }], OF: [{ price: 63.5, size: 1 }], LA: { price: 51.05 } } },
        session
      )?.mid,
      normalizeIolRow({ instrument: { symbol: "AL29C" }, quotes: { last: 51.05 }, book }, session)?.mid,
    ];
    expect(from("CLOSED")).toEqual([51.05, 51.05, 51.05]);
    expect(from("OPEN")).toEqual([57.25, 57.25, 57.25]);
  });

  it("las curvas toman ese mismo precio, y las puntas pedidas no cambian", () => {
    const quote = data912(CLOSE_23_12[0], "CLOSED");
    expect(curveSamplePrice(quote, "mid")?.price).toBe(51.05);
    expect(curveSamplePrice(quote, "bid")?.price).toBe(51);
    expect(curveSamplePrice(quote, "ask")?.price).toBe(63.5);
  });

  it("AL29 en cable: la TIR vuelve de 5% a más de 15%", () => {
    const bond = (catalogData as BondsCatalogFile).bonds.find((b) => b.ticker === "AL29")!;
    const tir = (session: MarketSessionAR) =>
      valuateBond({
        bond,
        rem: REM,
        globalScenario: createGlobalFromRem(REM),
        quote: data912(CLOSE_23_12[0], session),
        priceMode: "mid",
        usdPriceBasis: "ccl",
        valuationDateISO: "2026-12-23",
        marketSession: session,
      }).impliedTEA!;
    expect(tir("OPEN")).toBeLessThan(6);
    expect(tir("CLOSED")).toBeGreaterThan(15);
  });

  it("la calidad y la pantalla dicen que el precio es el último operado", () => {
    const wide = data912(CLOSE_23_12[0], "CLOSED");
    expect(isMidFromLast(wide)).toBe(true);
    expect(assessQuoteQuality(wide, "HARD_DOLLAR", "CLOSED").reason).toContain("se usa el último operado");

    const tight = data912({ ticker: "AL30D", bid: 53.18, ask: 53.2, last: 53.18 }, "CLOSED");
    expect(isMidFromLast(tight)).toBe(false);
    expect(assessQuoteQuality(tight, "HARD_DOLLAR", "CLOSED").reason).toContain("precio de cierre");
    // El redondeo a cuatro decimales no alcanza para confundirlos.
    expect(isMidFromLast({ bid: 0.0811, ask: 0.0814, mid: 0.0813 })).toBe(false);
  });
});
