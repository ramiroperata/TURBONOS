import { describe, expect, it } from "vitest";
import bondsCatalogData from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import { createGlobalFromRem, valuateBond } from "@/engine/dcfEngine";
import { buildPortfolioBook } from "@/engine/portfolio/book";
import { closeRounded, contribute, type ContributionLeg } from "@/engine/portfolio/contribution";
import {
  compareReturns,
  feedKeyOf,
  MIN_COMMON_SESSIONS,
  oddTrades,
  periodStartISO,
  readBenchmark,
  sinceBuyLegs,
  trackActual,
  trackToday,
} from "@/engine/portfolio/performance";
import { assetReturns, benchmarkReturns, buildReturnPanel, nativeReturns, zeroWhenQuiet } from "@/engine/portfolio/returnPanel";
import { computePortfolioLedgerAnalytics } from "@/engine/portfolioEngine";
import { DEFAULT_BENCHMARK_ID, parseBenchmarks } from "@/lib/portfolio/benchmarksStorage";
import type { AssetPosition, AssetQuote, AssetTrade, Benchmark, PortfolioAssets, PortfolioBook, PortfolioHistoryResponse } from "@/types/portfolio";
import type { BondsCatalogFile, LiveFxSnapshot, MarketQuote, PortfolioTrade, RemDefaults } from "@/types/turbonos";

const catalog = (bondsCatalogData as BondsCatalogFile).bonds;
const rem = remDefaultsData as RemDefaults;
type Closes = Array<number | null>;

/** Ruedas seguidas de lunes a viernes desde el 2 de noviembre de 2026. */
function sessions(n: number): string[] {
  const dates: string[] = [];
  for (let t = Date.UTC(2026, 10, 2); dates.length < n; t += 86_400_000) {
    const day = new Date(t);
    if (day.getUTCDay() % 6 !== 0) dates.push(day.toISOString().slice(0, 10));
  }
  return dates;
}

function history(p: Partial<Omit<PortfolioHistoryResponse, "fx">> & { dates: string[]; mep?: Closes; ccl?: Closes; official?: Closes }): PortfolioHistoryResponse {
  const flat = (v: number) => p.dates.map(() => v);
  return {
    updatedAt: "",
    prices: {},
    currency: {},
    payments: {},
    adjustments: [],
    missing: [],
    cer: flat(700),
    rates: { plazoFijo: flat(30), tamar: flat(35) },
    lastTrades: {},
    ...p,
    fx: { mep: p.mep ?? flat(1500), ccl: p.ccl ?? flat(1500), official: p.official ?? flat(1450) },
  };
}
const panelOf = (h: PortfolioHistoryResponse) => buildReturnPanel(h);

const quote = (symbol: string, last: number, assetClass: "stock" | "cedear" = "stock"): AssetQuote => ({
  symbol, assetClass, currency: "ARS", last, bid: null, ask: null, pctChange: null, volume: null,
});
const trade = (id: string, date: string, side: "BUY" | "SELL", symbol: string, quantity: number, price: number, over: Partial<AssetTrade> = {}): AssetTrade => ({
  id, date, side, assetClass: "stock", symbol, currency: "ARS", quantity, price, feeAmount: 0, fxMepAtTrade: 1500, source: "manual", ...over,
});
const held = (symbol: string, quantity: number, over: Partial<AssetPosition> = {}): AssetPosition => ({
  id: symbol, assetClass: "stock", symbol, currency: "ARS", quantity, source: "cocos", ...over,
});

function makeBook(p: {
  assets?: Partial<PortfolioAssets>;
  quotes?: AssetQuote[];
  bondTrades?: PortfolioTrade[];
  bondQuotes?: MarketQuote[];
  mep?: number;
  dateISO: string;
}): PortfolioBook {
  const mep = p.mep ?? 1500;
  const liveFx: LiveFxSnapshot = { mep, ccl: mep, canjePct: 0, brechaMepPct: null, brechaCclPct: null, mepPctChange: 0, cclPctChange: 0, sourceTicker: "AL30" };
  const trades = p.bondTrades ?? [];
  const quotes = Object.fromEntries((p.bondQuotes ?? []).map((q) => [q.ticker, q]));
  const valuations = [...new Set(trades.map((t) => t.ticker))].map((ticker) => {
    const bond = catalog.find((b) => b.ticker === ticker)!;
    return valuateBond({
      bond, rem, globalScenario: createGlobalFromRem(rem), quote: quotes[bond.tickerMEP ?? ticker], priceMode: "mid", valuationDateISO: p.dateISO, usdPriceBasis: "mep",
    });
  });
  return buildPortfolioBook({
    ledger: computePortfolioLedgerAnalytics({ trades, legacyPositions: [], valuations, quotes, liveFx, valuationDateISO: p.dateISO }),
    trades,
    valuations,
    quotes,
    assets: { positions: [], trades: [], incomes: [], ...p.assets },
    assetQuotes: Object.fromEntries((p.quotes ?? []).map((q) => [q.symbol, q])),
    funds: {},
    liveFx,
    officialFx: 1450,
    dateISO: p.dateISO,
  });
}

/** La suma de los aportes tiene que dar el total, y cada uno, su peso por su retorno. */
function expectCloses(legs: ContributionLeg[]) {
  for (const by of ["asset", "family"] as const) {
    const read = contribute(legs, by)!;
    expect(read.rows.reduce((s, r) => s + r.points, 0)).toBeCloseTo(read.totalPct, 10);
    expect(read.rows.reduce((s, r) => s + r.amount, 0)).toBeCloseTo(read.amount, 6);
    for (const r of read.rows) if (r.ownPct !== null) expect((r.weightPct * r.ownPct) / 100).toBeCloseTo(r.points, 10);
    for (const { split, amount } of read.rows) if (split) expect(split.price + (split.income ?? 0) + (split.fx ?? 0)).toBeCloseTo(amount, 6);
  }
}

describe("feedKeyOf", () => {
  it("saca la historia de la clave y la especie, también de una posición cerrada", () => {
    expect(feedKeyOf("stock:GGAL", catalog)).toBe("stocks:GGAL");
    expect(feedKeyOf("cedear:AAPL", catalog)).toBe("cedears:AAPL");
    expect(feedKeyOf("bond:AL30:mep", catalog)).toBe("bonds:AL30D");
    expect(feedKeyOf("bond:AL30:ccl", catalog)).toBe("bonds:AL30C");
    expect(feedKeyOf("bond:AL30:ars", catalog)).toBe("bonds:AL30");
    // Un bono en pesos cotiza en pesos aunque se haya guardado con otra especie.
    expect(feedKeyOf("bond:TX28:mep", catalog)).toBe("bonds:TX28");
    expect(feedKeyOf("cash:USD", catalog)).toBeNull();
    expect(feedKeyOf("fci:COCOS AHORRO", catalog)).toBeNull();
    expect(feedKeyOf("bond:NOEXISTE:ars", catalog)).toBeNull();
  });
});

describe("periodStartISO", () => {
  it("cuenta meses calendario y el año desde el último cierre del anterior", () => {
    expect(periodStartISO("1M", "2026-12-24")).toBe("2026-11-24");
    expect(periodStartISO("1M", "2026-03-31")).toBe("2026-02-28");
    expect(periodStartISO("1Y", "2026-12-24")).toBe("2025-12-24");
    expect(periodStartISO("YTD", "2026-12-24")).toBe("2025-12-31");
  });
});

describe("returnPanel", () => {
  const dates = sessions(4);

  it("suma el pago al retorno del día en que el precio deja de incluirlo", () => {
    const panel = panelOf(
      history({
        dates,
        prices: { "bonds:AL30D": [100, 96, 96, null] },
        currency: { "bonds:AL30D": "USD" },
        payments: { "bonds:AL30D": [{ date: dates[1], amount: 5 }] },
      })
    );
    expect(nativeReturns(panel, "bonds:AL30D")).toEqual([null, expect.closeTo(0.01, 12), 0, null]);
  });

  it("deja sin dato la rueda de un pago de monto desconocido y sigue desde ahí", () => {
    const panel = panelOf(
      history({ dates, prices: { "bonds:AL30D": [100, 90, 99, 99] }, currency: { "bonds:AL30D": "USD" }, payments: { "bonds:AL30D": [{ date: dates[1], amount: null }] } })
    );
    expect(nativeReturns(panel, "bonds:AL30D")).toEqual([null, null, expect.closeTo(0.1, 12), 0]);
  });

  it("junta los días sin precio y mide el dólar en el mismo tramo", () => {
    const panel = panelOf(
      history({ dates, prices: { "stocks:GGAL": [100, null, 121, 121] }, currency: { "stocks:GGAL": "ARS" }, mep: [1000, 1050, 1100, 1210] })
    );
    expect(assetReturns(panel, "stocks:GGAL", "ARS")).toEqual([null, null, expect.closeTo(0.21, 12), 0]);
    const inMep = assetReturns(panel, "stocks:GGAL", "MEP");
    expect(inMep[1]).toBeNull();
    expect(inMep[2]).toBeCloseTo(0.1, 12);
    expect(inMep[3]).toBeCloseTo(1 / 1.1 - 1, 12);
    expect(zeroWhenQuiet([null, 0.1, null, 0.2])).toEqual([null, 0.1, 0, 0.2]);
  });

  it("pasa a pesos la especie D por el MEP y la C por el CCL", () => {
    const panel = panelOf(
      history({
        dates,
        prices: { "bonds:AL30D": [60, 60, 60, 60], "bonds:AL30C": [58, 58, 58, 58] },
        currency: { "bonds:AL30D": "USD", "bonds:AL30C": "USD" },
        mep: [1000, 1100, 1100, 1100],
        ccl: [1000, 1200, 1200, 1200],
      })
    );
    expect(assetReturns(panel, "bonds:AL30D", "ARS")[1]).toBeCloseTo(0.1, 12);
    expect(assetReturns(panel, "bonds:AL30C", "ARS")[1]).toBeCloseTo(0.2, 12);
    expect(assetReturns(panel, "bonds:AL30D", "MEP")[1]).toBeCloseTo(0, 12);
  });

  it("devenga una tasa por los días corridos, fin de semana incluido", () => {
    const week = sessions(6);
    const panel = panelOf(history({ dates: week }));
    const fixed: Benchmark = { id: "pf", name: "", components: [{ ref: { kind: "rate", rate: "plazoFijo" }, weightPct: 1 }] };
    const r = benchmarkReturns(panel, fixed, "ARS");
    expect(r[0]).toBeNull();
    expect(r[1]).toBeCloseTo(0.3 / 365, 12);
    // Del viernes 6 al lunes 9.
    expect(r[5]).toBeCloseTo((0.3 * 3) / 365, 12);
  });

  it("lleva los pesos de una canasta a 100 y arranca cuando están todos", () => {
    const panel = panelOf(
      history({ dates, prices: { "stocks:A": [100, 110, 110, 110], "stocks:B": [null, 100, 100, 120] }, currency: { "stocks:A": "ARS", "stocks:B": "ARS" } })
    );
    const basket: Benchmark = {
      id: "c",
      name: "",
      components: [
        { ref: { kind: "feed", key: "stocks:A" }, weightPct: 30 },
        { ref: { kind: "feed", key: "stocks:B" }, weightPct: 30 },
      ],
    };
    const r = benchmarkReturns(panel, basket, "ARS");
    expect(r.slice(0, 2)).toEqual([null, null]);
    expect(r[2]).toBeCloseTo(0, 12);
    expect(r[3]).toBeCloseTo(0.1, 12);
  });
});

describe("Lo que rindió", () => {
  const dates = sessions(5);
  const prices = { "stocks:A": [100, 110, 110, 121, 121], "stocks:B": [50, 50, 50, 50, 60] };
  const currency = { "stocks:A": "ARS", "stocks:B": "ARS" } as const;
  const panel = panelOf(history({ dates, prices, currency }));

  it("una compra no parece ganancia: 100 → 110, se suman 1.100 y el retorno sigue siendo el del precio", () => {
    const book = makeBook({
      assets: { trades: [trade("1", dates[0], "BUY", "A", 10, 100), trade("2", dates[2], "BUY", "A", 10, 110)] },
      quotes: [quote("A", 121)],
      dateISO: dates[4],
    });
    const read = trackActual(book, panel, catalog, "ARS").read("MAX")!;
    expect(read.levels.map((l) => +l.toFixed(10))).toEqual([0, 0.1, 0.1, 0.21, 0.21]);
    const [leg] = read.legs;
    // 20 × 121 − 1.000 − 1.100 = 320; capital: una rueda con 1.000 y tres con 2.100.
    expect(leg.pnl).toBeCloseTo(320, 8);
    expect(leg.capital).toEqual([1000, 2100, 2100, 2100]);
    expectCloses(read.legs);
  });

  it("una venta y una posición cerrada en el período aportan igual, y los aportes cierran", () => {
    const book = makeBook({
      assets: {
        trades: [
          trade("1", dates[0], "BUY", "A", 10, 100),
          trade("2", dates[0], "BUY", "B", 20, 50),
          trade("3", dates[1], "SELL", "A", 10, 110, { feeAmount: 10 }),
        ],
        incomes: [{ id: "i", date: dates[2], kind: "DIVIDEND", assetClass: "stock", symbol: "B", currency: "ARS", amount: 40, fxMepAtDate: 1500 }],
      },
      quotes: [quote("B", 60)],
      dateISO: dates[4],
    });
    const read = trackActual(book, panel, catalog, "ARS").read("MAX")!;
    const by = Object.fromEntries(read.legs.map((l) => [l.symbol, l]));
    expect(by.A.pnl).toBeCloseTo(90, 8);
    expect(by.A.isOpen).toBe(false);
    expect(by.B.pnl).toBeCloseTo(240, 8);
    expect(by.B.split).toEqual({ price: expect.closeTo(200, 8), income: 40, fx: null });
    // (2.090 / 2.000) × (1.040 / 1.000) × 1 × (1.200 / 1.000) − 1
    expect(read.total).toBeCloseTo((2090 / 2000) * 1.04 * 1.2 - 1, 10);
    expectCloses(read.legs);
  });

  it("sin compras ni ventas, el retorno sobre el capital medio es el de la curva", () => {
    const book = makeBook({
      assets: { trades: [trade("1", "2026-01-05", "BUY", "A", 7, 80), trade("2", "2026-01-05", "BUY", "B", 3, 40)] },
      quotes: [quote("A", 121), quote("B", 60)],
      dateISO: dates[4],
    });
    // La compra es anterior a la historia: se mide desde el primer cierre.
    const read = trackActual(book, panel, catalog, "ARS").read("MAX")!;
    expect(read.baseIndex).toBe(0);
    expect(contribute(read.legs, "asset")!.totalPct).toBeCloseTo(read.total! * 100, 10);
    expectCloses(read.legs);
  });

  it("el retorno sobre el capital medio no se rompe al retirar casi todo con ganancia", () => {
    const up = panelOf(history({ dates, prices: { "stocks:A": [100, 200, 200, 200, 200] }, currency }));
    const book = makeBook({
      assets: { trades: [trade("1", dates[0], "BUY", "A", 10, 100), trade("2", dates[1], "SELL", "A", 9, 200)] },
      quotes: [quote("A", 200)],
      dateISO: dates[4],
    });
    const read = trackActual(book, up, catalog, "ARS").read("MAX")!;
    // Queda 1 de 10: el capital baja de 1.000 a 100, no a 1.000 − 1.800.
    expect(read.legs[0].capital.map((c) => +c.toFixed(8))).toEqual([1000, 100, 100, 100]);
    expect(read.legs[0].pnl).toBeCloseTo(1000, 8);
  });

  it("el día de la compra sin cierre vale el precio de la operación", () => {
    const gaps = panelOf(history({ dates, prices: { "stocks:A": [80, null, null, 110, 110] }, currency }));
    const book = makeBook({ assets: { trades: [trade("1", dates[1], "BUY", "A", 10, 100)] }, quotes: [quote("A", 110)], dateISO: dates[4] });
    const read = trackActual(book, gaps, catalog, "ARS").read("MAX")!;
    expect(read.baseIndex).toBe(0);
    expect(read.levels.map((l) => +l.toFixed(10))).toEqual([0, 0, 0, 0.1, 0.1]);
  });

  it("mide la compra en dólares al MEP de ese día", () => {
    const fxPanel = panelOf(history({ dates, prices: { "stocks:A": [100, 100, 100, 100, 100] }, currency, mep: [1000, 1000, 1000, 1250, 1250] }));
    const book = makeBook({ assets: { trades: [trade("1", dates[1], "BUY", "A", 10, 100, { fxMepAtTrade: 1000 })] }, quotes: [quote("A", 100)], mep: 1250, dateISO: dates[4] });
    expect(trackActual(book, fxPanel, catalog, "ARS").read("MAX")!.total).toBeCloseTo(0, 12);
    const inMep = trackActual(book, fxPanel, catalog, "MEP").read("MAX")!;
    expect(inMep.total).toBeCloseTo(-0.2, 10);
    // Una acción en pesos: en dólares, toda la pérdida es del tipo de cambio.
    expect(inMep.legs[0].split!.fx).toBeCloseTo(-0.2, 10);
    expect(inMep.legs[0].split!.price).toBeCloseTo(0, 10);
  });

  it("un activo sin historia queda fuera de la curva, y aporta si se compró dentro del período", () => {
    const book = makeBook({
      assets: { trades: [trade("1", dates[0], "BUY", "A", 10, 100), trade("2", dates[2], "BUY", "X", 5, 200)] },
      quotes: [quote("A", 121), quote("X", 220)],
      dateISO: dates[4],
    });
    const read = trackActual(book, panel, catalog, "ARS").read("MAX")!;
    expect(read.total).toBeCloseTo(0.21, 10);
    expect(read.leftOut).toMatchObject([{ symbol: "X", reason: "noHistory" }]);
    expect(read.coveragePct).toBeCloseTo((1210 / 2310) * 100, 8);
    expect(read.legsLeftOut).toEqual([]);
    expect(read.legs.find((l) => l.symbol === "X")).toMatchObject({ pnl: expect.closeTo(100, 8), capital: [0, 1000, 1000, 1000] });
    expectCloses(read.legs);
  });

  it("no dibuja plano un activo que pasa más de diez ruedas sin precio, y lo vuelve a usar cuando lo tiene", () => {
    const long = sessions(45);
    const gappy = long.map((_, i): number | null => (i < 2 || i >= 14 ? 100 + i : null));
    const h = panelOf(history({ dates: long, prices: { "stocks:A": long.map(() => 100), "stocks:B": gappy }, currency }));
    const book = makeBook({
      assets: { trades: [trade("1", long[0], "BUY", "A", 10, 100), trade("2", long[1], "BUY", "B", 10, 100)] },
      quotes: [quote("A", 100), quote("B", 144)],
      dateISO: long[44],
    });
    const track = trackActual(book, h, catalog, "ARS");
    const all = track.read("MAX")!;
    expect(all.total).toBeCloseTo(0, 12);
    expect(all.leftOut).toMatchObject([{ symbol: "B", reason: "gaps" }]);
    // En la contribución entra igual: se compró dentro del período.
    expect(all.legs.find((l) => l.symbol === "B")!.pnl).toBeCloseTo(440, 8);
    // El último mes ya tiene precios todas las ruedas.
    const month = track.read("1M")!;
    expect(month.leftOut).toEqual([]);
    expect(month.total).toBeCloseTo((1000 + 1440) / (1000 + 10 * gappy[month.baseIndex]!) - 1, 10);
    expectCloses(month.legs);
    expect(trackToday(book, h, catalog, "ARS").read("MAX")!.leftOut).toMatchObject([{ symbol: "B", reason: "gaps" }]);
  });

  it("avisa cuando el precio cargado no se parece al cierre: un split mal contado", () => {
    const book = makeBook({
      assets: { trades: [trade("1", dates[0], "BUY", "A", 30, 100 / 3), trade("2", dates[1], "BUY", "B", 1, 52)] },
      quotes: [quote("A", 121), quote("B", 60)],
      dateISO: dates[4],
    });
    expect(oddTrades(book, panel, catalog)).toEqual([{ key: "stock:A", date: dates[0], side: "BUY", ratio: expect.closeTo(1 / 3, 10) }]);
  });

  it("no hace historia con una foto del broker", () => {
    const book = makeBook({ assets: { positions: [held("A", 10, { avgCost: 90 })] }, quotes: [quote("A", 121)], dateISO: dates[4] });
    const read = trackActual(book, panel, catalog, "ARS").read("MAX")!;
    expect(read).toMatchObject({ total: null, levels: [], legs: [], leftOut: [{ symbol: "A", reason: "undated" }] });
  });

  /** AL30 pagó 8 de capital y 0,27 de renta el 9 de julio de 2026, y se cobró el hábil siguiente. */
  const july = ["2026-07-06", "2026-07-07", "2026-07-08", "2026-07-13", "2026-07-14"];
  const al30 = panelOf(
    history({
      dates: july,
      prices: { "bonds:AL30D": [60, 60, 52, 52, 52] },
      currency: { "bonds:AL30D": "USD" },
      payments: { "bonds:AL30D": [{ date: july[2], amount: 8.27 }] },
    })
  );
  const al30Book = makeBook({
    bondTrades: [{ id: "b", date: july[0], side: "BUY", ticker: "AL30", species: "mep", nominalVN: 10_000, pricePer100: 60, feePct: 0, fxMepAtTrade: 1500 }],
    bondQuotes: [{ ticker: "AL30D", bid: 52, ask: 52, last: 52, mid: 52, bidSize: 1, askSize: 1, volume: 1, pctChange: 0, operationsCount: 1 }],
    dateISO: july[4],
  });

  it("anota el cobro el día en que el precio deja de incluirlo, una sola vez, y separa la renta del capital", () => {
    expect(al30Book.moves.filter((m) => m.kind === "INCOME")).toMatchObject([{ amountUsd: expect.closeTo(827, 6) }]);
    const read = trackActual(al30Book, al30, catalog, "MEP").read("MAX")!;
    expect(read.levels.map((l) => +l.toFixed(10))).toEqual([0, 0, 0.0045, 0.0045, 0.0045]);
    expect(read.legs[0].pnl).toBeCloseTo(27, 6);
    expect(read.legs[0].split).toEqual({ price: expect.closeTo(0, 6), income: expect.closeTo(27, 6), fx: null });
    expect(sinceBuyLegs(al30Book, al30, catalog, "MEP").legs[0]).toMatchObject({ pnl: expect.closeTo(27, 6), split: { income: expect.closeTo(27, 6) } });
  });

  it("un pago que el libro no pudo calcular no parece una pérdida", () => {
    const pending = [{ date: "2026-07-09", ticker: "AL30", nominalHeld: 10_000, reason: "sin el monto" }];
    const unknown = { ...al30Book, moves: al30Book.moves.filter((m) => m.kind !== "INCOME"), ledger: { ...al30Book.ledger, pendingIndexCashflows: pending } };
    expect(trackActual(unknown, al30, catalog, "MEP").read("MAX")!.total).toBeCloseTo(0, 12);
  });

  it("nombra lo que no tiene precio de hoy, sin contarlo en cero", () => {
    const book = makeBook({
      assets: { trades: [trade("1", dates[0], "BUY", "A", 10, 100), trade("2", dates[0], "BUY", "B", 10, 50)] },
      quotes: [quote("A", 121)],
      dateISO: dates[4],
    });
    expect(book.withoutPrice).toEqual(["B"]);
    const noPrice = [{ symbol: "B", reason: "noPrice" }];
    const read = trackActual(book, panel, catalog, "ARS").read("MAX")!;
    expect(read.leftOut).toMatchObject(noPrice);
    expect(read.legs.map((l) => l.symbol)).toEqual(["A"]);
    expect(sinceBuyLegs(book, panel, catalog, "ARS")).toMatchObject({ legs: [{ symbol: "A" }], leftOut: noPrice });
    expect(trackToday(book, panel, catalog, "ARS").read("MAX")!).toMatchObject({ legs: [{ symbol: "A" }], leftOut: noPrice });
  });
});

describe("La cartera de hoy hacia atrás", () => {
  const dates = sessions(5);
  const panel = panelOf(
    history({
      dates,
      prices: { "stocks:A": [100, 110, 110, 121, 121], "stocks:N": [null, null, null, 10, 10] },
      currency: { "stocks:A": "ARS", "stocks:N": "ARS" },
      mep: [1000, 1000, 1100, 1100, 1100],
    })
  );
  const book = makeBook({
    assets: { positions: [held("A", 10), held("N", 100), held("ARS", 500, { assetClass: "cash" }), held("USD", 1, { assetClass: "cash", currency: "USD" })] },
    quotes: [quote("A", 121), quote("N", 10)],
    mep: 1100,
    dateISO: dates[4],
  });

  it("el aporte es el cambio de valor sobre el valor inicial, y suma el total de la curva", () => {
    const read = trackToday(book, panel, catalog, "ARS").read("MAX")!;
    // Hace cinco ruedas: 1.000 en A, 500 en pesos y 1 dólar a 1.000. Hoy: 1.210, 500 y 1.100.
    expect(read.total).toBeCloseTo(2810 / 2500 - 1, 10);
    expect(contribute(read.legs, "asset")!.totalPct).toBeCloseTo(read.total! * 100, 10);
    const points = Object.fromEntries(contribute(read.legs, "asset")!.rows.map((r) => [r.label, +r.points.toFixed(10)]));
    expect(points).toEqual({ A: 8.4, Dólares: 4, Pesos: 0 });
    expect(read.legs.find((l) => l.symbol === "Dólares")!.split).toEqual({ price: expect.closeTo(0, 8), income: null, fx: expect.closeTo(100, 8) });
    expect(read.leftOut).toMatchObject([{ symbol: "N", reason: "late" }]);
    expectCloses(read.legs);
  });

  it("en dólares, los pesos en efectivo pierden lo que sube el dólar", () => {
    const read = trackToday(book, panel, catalog, "MEP").read("MAX")!;
    const cash = read.legs.find((l) => l.symbol === "Pesos")!;
    expect(cash.pnl / cash.capital[0]).toBeCloseTo(1000 / 1100 - 1, 10);
    expectCloses(read.legs);
  });
});

describe("Desde la compra", () => {
  const dates = sessions(3);
  it("incluye lo cerrado y lo que no tiene historia, y coincide con el resultado del libro", () => {
    const book = makeBook({
      assets: {
        trades: [trade("1", "2026-03-02", "BUY", "A", 10, 100), trade("2", "2026-03-02", "BUY", "X", 10, 300), trade("3", "2026-06-01", "SELL", "X", 10, 240)],
        positions: [held("Z", 1, { avgCost: 1000 })],
      },
      quotes: [quote("A", 150), quote("Z", 900)],
      dateISO: dates[2],
    });
    const { legs, leftOut } = sinceBuyLegs(book, null, catalog, "ARS");
    const read = contribute(legs, "asset")!;
    // +500, −600 y −100 sobre 5.000 invertidos.
    expect(read.totalPct).toBeCloseTo(-4, 10);
    expect(read.totalPct).toBeCloseTo(book.returnArsPct!, 10);
    expect(read.rows.map((r) => [r.label, +r.points.toFixed(8)])).toEqual([["A", 10], ["Z", -2], ["X", -12]]);
    expect(leftOut).toEqual([]);
    expectCloses(legs);
  });

  it("separa el dólar de la ganancia de un CEDEAR, también en lo vendido", () => {
    const cedear = { assetClass: "cedear" as const };
    const book = makeBook({
      assets: {
        trades: [
          // 10 dólares cada uno. Se vende la mitad a 12 dólares y queda la otra a 15.
          trade("1", "2026-03-02", "BUY", "KO", 10, 10_000, { ...cedear, fxMepAtTrade: 1000 }),
          trade("2", "2026-06-01", "SELL", "KO", 5, 14_400, { ...cedear, fxMepAtTrade: 1200 }),
        ],
      },
      quotes: [quote("KO", 22_500, "cedear")],
      mep: 1500,
      dateISO: dates[2],
    });
    const [ars] = sinceBuyLegs(book, null, catalog, "ARS").legs;
    // Precio: 5 × 2 × 1.200 + 5 × 5 × 1.500. Dólar: 50 × 200 + 50 × 500.
    expect(ars.split).toEqual({ price: expect.closeTo(49_500, 6), income: 0, fx: expect.closeTo(35_000, 6) });
    expect(ars.pnl).toBeCloseTo(84_500, 6);
    expect(sinceBuyLegs(book, null, catalog, "MEP").legs[0].split).toEqual({ price: expect.closeTo(35, 8), income: 0, fx: null });
  });

  it("en CCL usa el tipo de cambio de cada fecha y deja afuera lo que no la tiene", () => {
    const h = history({ dates, ccl: [1000, 1000, 1250] });
    const book = makeBook({
      assets: { trades: [trade("1", dates[0], "BUY", "A", 10, 100), trade("2", "2020-01-02", "BUY", "O", 1, 10)], positions: [held("Z", 1, { avgCost: 1000 })] },
      quotes: [quote("A", 150), quote("O", 20), quote("Z", 900)],
      mep: 1250,
      dateISO: dates[2],
    });
    const { legs, leftOut } = sinceBuyLegs(book, panelOf(h), catalog, "CCL");
    // Se pusieron 1.000 / 1.000 = 1 dólar y valen 1.500 / 1.250 = 1,2.
    expect(legs).toMatchObject([{ symbol: "A", pnl: expect.closeTo(0.2, 10), capital: [1] }]);
    expect(leftOut.map((l) => [l.symbol, l.reason])).toEqual([["O", "noFx"], ["Z", "undated"]]);
  });
});

describe("Benchmark", () => {
  it("no compara contra un tramo más corto", () => {
    const dates = sessions(4);
    const panel = panelOf(history({ dates, prices: { "cedears:SPY": [null, 100, 110, 110] }, currency: { "cedears:SPY": "ARS" } }));
    const spy: Benchmark = { id: "spy", name: "", components: [{ ref: { kind: "feed", key: "cedears:SPY" }, weightPct: 100 }] };
    expect(readBenchmark(panel, spy, "ARS", 0)).toBeNull();
    expect(readBenchmark(panel, spy, "ARS", 1)!.total).toBeCloseTo(0.1, 12);
  });

  it("con pocas ruedas en común no informa números", () => {
    const wave = (n: number) => Array.from({ length: n }, (_, i) => (i % 2 ? 0.01 : -0.01));
    expect(compareReturns([null, ...wave(MIN_COMMON_SESSIONS - 1)], wave(MIN_COMMON_SESSIONS))).toMatchObject({ sessions: MIN_COMMON_SESSIONS - 1, beta: null });
    const base = wave(MIN_COMMON_SESSIONS);
    const double = compareReturns(base.map((r) => 2 * r), base);
    expect(double.beta).toBeCloseTo(2, 10);
    expect(double.correlation).toBeCloseTo(1, 10);
    expect(double.aheadPct).toBe(50);
    // La diferencia es ±1%: desvío muestral 0,01 × √(40/39).
    expect(double.trackingErrorPct).toBeCloseTo(Math.sqrt(252) * Math.sqrt(40 / 39), 10);
  });
});

describe("closeRounded", () => {
  it("lo que se ve suma el total que se ve", () => {
    expect(closeRounded([3.334, 3.333, 3.333], 2)).toEqual([3.34, 3.33, 3.33]);
    expect(closeRounded([5.126, -2.004, -1.117], 2)).toEqual([5.13, -2, -1.12]);
    expect(closeRounded([], 2)).toEqual([]);
  });
});

describe("Benchmarks guardados", () => {
  const spy = { ref: { kind: "feed", key: "cedears:SPY" }, weightPct: 60 };
  const parse = (custom: unknown[], selectedId = "propio-1") => parseBenchmarks(JSON.stringify({ custom, selectedId }));

  it("conserva los propios, junta un activo repetido y recuerda el elegido", () => {
    const saved = parse([{ id: "propio-1", name: " Mío ", components: [spy, { ref: { kind: "fx", route: "mep" }, weightPct: 30 }, { ...spy, weightPct: 10 }] }]);
    expect(saved).toEqual({
      custom: [{ id: "propio-1", name: "Mío", custom: true, components: [{ ...spy, weightPct: 70 }, { ref: { kind: "fx", route: "mep" }, weightPct: 30 }] }],
      selectedId: "propio-1",
    });
  });

  it("descarta entero el que tiene un componente roto, porque sin él sería otro benchmark", () => {
    for (const bad of [{ ref: { kind: "feed", key: "cedears:" }, weightPct: 1 }, { ref: { kind: "fx", route: "blue" }, weightPct: 1 }, { ...spy, weightPct: -1 }, null]) {
      expect(parse([{ id: "propio-1", name: "Mío", components: [spy, bad] }])).toEqual({ custom: [], selectedId: DEFAULT_BENCHMARK_ID });
    }
    // Uno propio no puede ocupar el lugar de uno de la app.
    expect(parse([{ id: "spy", name: "Otro", components: [spy] }], "mep")).toEqual({ custom: [], selectedId: "mep" });
    expect(parseBenchmarks("{roto")).toEqual({ custom: [], selectedId: DEFAULT_BENCHMARK_ID });
  });
});
