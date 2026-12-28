import { describe, expect, it } from "vitest";
import bondsCatalogData from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import { createGlobalFromRem, valuateBond } from "@/engine/dcfEngine";
import { buildAssetLedger, countOpenAssets } from "@/engine/portfolio/assetLedger";
import { buildPortfolioBook, sessionVolumes } from "@/engine/portfolio/book";
import { computePortfolioLedgerAnalytics } from "@/engine/portfolioEngine";
import { buildBookCsv } from "@/lib/exportCsv";
import type { AssetPosition, AssetQuote, AssetTrade, PortfolioAssets } from "@/types/portfolio";
import type { BondsCatalogFile, LiveFxSnapshot, MarketQuote, PortfolioTrade, RemDefaults } from "@/types/turbonos";

const VAL_DATE = "2026-12-18";
const rem = remDefaultsData as RemDefaults;
const fx: LiveFxSnapshot = {
  mep: 1500,
  ccl: 1560,
  canjePct: 4,
  brechaMepPct: null,
  brechaCclPct: null,
  mepPctChange: 1,
  cclPctChange: 1,
  sourceTicker: "AL30",
};
const al30Quote: MarketQuote = {
  ticker: "AL30D",
  bid: 65,
  ask: 65,
  last: 65,
  mid: 65,
  bidSize: 1,
  askSize: 1,
  volume: 1,
  pctChange: 0.5,
  operationsCount: 1,
};
const al30 = valuateBond({
  bond: (bondsCatalogData as BondsCatalogFile).bonds.find((b) => b.ticker === "AL30")!,
  rem,
  globalScenario: createGlobalFromRem(rem),
  quote: al30Quote,
  priceMode: "mid",
  valuationDateISO: VAL_DATE,
  usdPriceBasis: "mep",
});

const bondTrade: PortfolioTrade = {
  id: "b1",
  date: "2026-11-03",
  side: "BUY",
  ticker: "AL30",
  species: "mep",
  nominalVN: 10_000,
  pricePer100: 60,
  feePct: 0,
  fxMepAtTrade: 1400,
};
const aapl = { assetClass: "cedear" as const, symbol: "AAPL", currency: "ARS" as const, source: "manual" as const };
const buy: AssetTrade = { ...aapl, id: "a1", date: "2026-06-01", side: "BUY", quantity: 100, price: 20_000, feeAmount: 2_000, fxMepAtTrade: 1400 };
const sell: AssetTrade = { ...aapl, id: "a2", date: "2026-10-01", side: "SELL", quantity: 50, price: 12_000, feeAmount: 600, fxMepAtTrade: 1450 };
const position = (p: Partial<AssetPosition> & Pick<AssetPosition, "assetClass" | "symbol" | "quantity">): AssetPosition => ({
  id: `${p.assetClass}-${p.symbol}`,
  currency: "ARS",
  source: "cocos",
  ...p,
});
/** El CEDEAR se dividió 2 a 1 entre la compra y la venta. */
const split = [{ key: "cedears:AAPL" as const, date: "2026-08-03", factor: 0.5 }];

const assets: PortfolioAssets = {
  positions: [
    position({ assetClass: "fci", symbol: "COCOS AHORRO", quantity: 1_000, refPrice: 1_200, refPriceDate: "2026-12-01" }),
    position({ assetClass: "cash", symbol: "ARS", quantity: 500_000 }),
    position({ assetClass: "cash", symbol: "USD", currency: "USD", quantity: 1_000 }),
  ],
  trades: [buy, sell],
  incomes: [{ id: "i1", date: "2026-11-15", kind: "DIVIDEND", assetClass: "cedear", symbol: "AAPL", currency: "USD", amount: 10, fxMepAtDate: 1480 }],
};
const aaplQuote: AssetQuote = { symbol: "AAPL", assetClass: "cedear", currency: "ARS", last: 12_500, bid: null, ask: null, pctChange: 2, volume: 100 };

function book(over: Partial<Parameters<typeof buildPortfolioBook>[0]> = {}) {
  const trades = over.trades ?? [bondTrade];
  const quotes = { AL30D: al30Quote };
  return buildPortfolioBook({
    ledger: computePortfolioLedgerAnalytics({ trades, legacyPositions: [], valuations: [al30], quotes, liveFx: fx, valuationDateISO: VAL_DATE }),
    trades,
    valuations: [al30],
    quotes,
    assets,
    assetQuotes: { AAPL: aaplQuote },
    funds: { "COCOS AHORRO": { name: "Cocos Ahorro - Clase A", price: 1_250, currency: "ARS", date: "2026-12-17", isMoneyMarket: true } },
    adjustments: split,
    liveFx: fx,
    officialFx: 1_450,
    dateISO: VAL_DATE,
    ...over,
  });
}

describe("libro de acciones, CEDEARs, fondos y efectivo", () => {
  it("lleva la compra vieja a unidades de hoy y reparte el costo en la venta", () => {
    const [lot] = buildAssetLedger(assets, 1500, split).lots;
    // 100 compradas antes del split son 200; se venden 50, la cuarta parte.
    expect(lot.quantity).toBeCloseTo(150, 9);
    expect(lot.costArs).toBeCloseTo(2_002_000 * 0.75, 6);
    expect(lot.realizedArs).toBeCloseTo(50 * 12_000 - 600 - 2_002_000 * 0.25, 6);
    expect(lot.realizedUsd).toBeCloseTo(599_400 / 1450 - 1_430 * 0.25, 6);
    expect(lot.incomeArs).toBeCloseTo(14_800, 6);
  });

  it("avisa una venta por más de lo que había y no cuenta el excedente", () => {
    const over = buildAssetLedger({ positions: [], incomes: [], trades: [buy, { ...sell, quantity: 130 }] }, 1500);
    expect(over.oversold).toEqual([{ date: sell.date, ticker: "AAPL", excessVN: 30 }]);
    expect(over.lots[0].quantity).toBe(0);
    // Solo se vende lo que había: 100 a 12.000, con los gastos en la misma proporción.
    expect(over.lots[0].realizedArs).toBeCloseTo(1_200_000 - 600 * (100 / 130) - 2_002_000, 4);
  });

  it("una foto del broker no se suma a un papel que ya tiene operaciones", () => {
    const both = { ...assets, positions: [position({ assetClass: "cedear", symbol: "AAPL", quantity: 999 })] };
    expect(buildAssetLedger(both, 1500, split).lots[0].quantity).toBeCloseTo(150, 9);
  });

  it("una foto anterior a un split pasa a unidades de hoy, sin cambiar lo que costó", () => {
    const snap = position({ assetClass: "cedear", symbol: "AAPL", quantity: 100, avgCost: 20_000, refPrice: 24_000, refPriceDate: "2026-07-31" });
    const [lot] = buildAssetLedger({ positions: [snap], trades: [], incomes: [] }, 1500, split).lots;
    expect([lot.quantity, lot.costArs, lot.savedPrice]).toEqual([200, 2_000_000, { price: 12_000, date: "2026-07-31" }]);
    const after = { ...snap, refPriceDate: "2026-08-03" };
    expect(buildAssetLedger({ positions: [after], trades: [], incomes: [] }, 1500, split).lots[0].quantity).toBe(100);
  });

  it("cuenta los activos abiertos sin el efectivo ni lo ya vendido", () => {
    expect(countOpenAssets(assets)).toBe(2);
    expect(countOpenAssets({ positions: [], incomes: [], trades: [buy, { ...sell, quantity: 100 }] })).toBe(0);
  });
});

describe("cartera completa", () => {
  it("suma bonos, CEDEARs, fondos y efectivo al MEP", () => {
    const b = book();
    const value = Object.fromEntries(b.holdings.map((h) => [`${h.holdingClass}:${h.symbol}`, h.valueArs]));
    expect(value).toEqual({
      "bond:AL30": 9_750_000,
      "cedear:AAPL": 1_875_000,
      "cash:USD": 1_500_000,
      "fci:COCOS AHORRO": 1_250_000,
      "cash:ARS": 500_000,
    });
    expect(b.totalArs).toBe(14_875_000);
    expect(b.totalUsd).toBeCloseTo(14_875_000 / 1500, 6);
    expect(b.holdings.reduce((s, h) => s + h.weightPct, 0)).toBeCloseTo(100, 9);
    expect([b.cashArs, b.cashUsd]).toEqual([500_000, 1_000]);
    expect(b.holdings.map((h) => h.valueArs)).toEqual([...b.holdings.map((h) => h.valueArs)].sort((x, y) => y - x));
  });

  it("el resultado total es la suma de los activos, y cada uno la de sus partes", () => {
    const b = book();
    const result = Object.fromEntries(b.results.map((r) => [r.symbol, r]));
    expect(result.AL30.totalArs).toBeCloseTo(9_750_000 - 100 * 60 * 1400, 4);
    expect(result.AL30.totalUsd).toBeCloseTo(500, 6);
    expect(result.AAPL.unrealizedArs).toBeCloseTo(1_875_000 - 1_501_500, 4);
    expect(result.AAPL.totalArs).toBeCloseTo(373_500 + 98_900 + 14_800, 4);
    expect(b.totalPnlArs).toBeCloseTo(result.AL30.totalArs + result.AAPL.totalArs, 4);
    expect(b.unrealizedArs + b.realizedArs + b.incomeArs).toBeCloseTo(b.totalPnlArs, 4);
    expect(b.unrealizedUsd + b.realizedUsd + b.incomeUsd).toBeCloseTo(b.totalPnlUsd, 6);
    expect(b.returnArsPct).toBeCloseTo((b.totalPnlArs / (8_400_000 + 2_002_000)) * 100, 6);
    expect(b.withoutCost).toEqual(["COCOS AHORRO"]);
  });

  it("mide el día en pesos y en dólares, con el movimiento del MEP", () => {
    const b = book();
    const row = (symbol: string) => b.holdings.find((h) => h.symbol === symbol)!;
    expect(row("AAPL").dayPnlArs).toBeCloseTo(1_875_000 * (1 - 1 / 1.02), 4);
    expect(row("AAPL").dayPnlUsd).toBeCloseTo(1_250 * (1 - 1.01 / 1.02), 6);
    // Un bono en dólares gana en pesos lo suyo más lo del dólar.
    expect(row("AL30").dayPnlUsd).toBeCloseTo(6_500 * (1 - 1 / 1.005), 6);
    expect(row("AL30").dayPnlArs).toBeCloseTo(9_750_000 * (1 - 1 / (1.005 * 1.01)), 4);
    expect(row("USD").dayPnlArs).toBeCloseTo(1_500_000 * (1 - 1 / 1.01), 4);
    // El fondo no tiene variación del día: queda fuera y se dice cuánto cubre.
    expect(row("COCOS AHORRO").dayPnlArs).toBeNull();
    expect(b.dayCoveragePct).toBeCloseTo((1 - 1_250_000 / 14_875_000) * 100, 6);
  });

  it("un bono comprado en la rueda gana ese día la diferencia contra su precio", () => {
    const today: PortfolioTrade = { ...bondTrade, id: "b2", date: VAL_DATE, nominalVN: 2_000, pricePer100: 64, fxMepAtTrade: 1500 };
    const al30Row = book({ trades: [bondTrade, today] }).holdings.find((h) => h.symbol === "AL30")!;
    expect(al30Row.quantity).toBe(12_000);
    expect(al30Row.dayPnlUsd).toBeCloseTo(6_500 * (1 - 1 / 1.005) + 20, 6);
    expect(al30Row.dayPnlArs).toBeCloseTo(9_750_000 * (1 - 1 / (1.005 * 1.01)) + 30_000, 4);
  });

  it("con el mercado cerrado, lo operado y la variación salen de lo guardado de esa misma rueda", () => {
    const point = (date: string, volumeArsM: number | null, isReal = true) => ({ date, price: 65, yieldPct: null, spreadVsCurveBps: null, volumeArsM, isReal });
    const read = (lastTradeISO: string, al30: ReturnType<typeof point>[], volume: number | null = null) => {
      const quotes = { AL30D: { ...al30Quote, volume: null } };
      const b = book({
        quotes,
        assetQuotes: { AAPL: { ...aaplQuote, volume } },
        sessionVolumes: sessionVolumes(VAL_DATE, { AL30: al30 }, { "cedears:AAPL": { date: lastTradeISO, volume: 200 } }),
      });
      const row = (symbol: string) => b.holdings.find((h) => h.symbol === symbol)!;
      return [row("AAPL").dayChangePct, row("AAPL").tradedArs, row("AL30").tradedArs];
    };
    expect(read(VAL_DATE, [point("2026-12-17", 9), point(VAL_DATE, 3)])).toEqual([2, 200 * 12_500, 3_000_000]);
    // Si lo último guardado es de otra rueda, esa variación y ese volumen no son de hoy.
    expect(read("2026-12-17", [point("2026-12-17", 9)])).toEqual([null, null, null]);
    expect(read(VAL_DATE, [point(VAL_DATE, 3, false)])[2]).toBeNull();
    // Con la rueda abierta manda la cotización: un cero es que no operó.
    expect(read(VAL_DATE, [], 0)).toEqual([null, null, null]);
    expect(read(VAL_DATE, [], 100)[1]).toBe(100 * 12_500);
  });

  it("sin cotización usa el precio del archivo, con su fecha", () => {
    const b = book({ funds: {}, assetQuotes: {} });
    const fund = b.holdings.find((h) => h.symbol === "COCOS AHORRO")!;
    expect([fund.price, fund.priceSource, fund.priceDate]).toEqual([1_200, "file", "2026-12-01"]);
    const noPrice = b.holdings.find((h) => h.symbol === "AAPL")!;
    expect([noPrice.price, noPrice.pnlArs]).toEqual([null, null]);
    // Y no achica el rendimiento del resto: solo cuenta el AL30.
    expect(b.withoutPrice).toEqual(["AAPL"]);
    expect(b.returnUsdPct).toBeCloseTo((500 / 6_000) * 100, 6);
  });

  it("un fondo sin cotización pública vale lo de su última operación, con su fecha", () => {
    const fund = { assetClass: "fci" as const, symbol: "FONDO X", currency: "ARS" as const, source: "cocos" as const };
    const trade: AssetTrade = { ...fund, id: "f1", date: "2026-11-02", side: "BUY", quantity: 100, price: 50, feeAmount: 0, fxMepAtTrade: 1500 };
    const read = (positions: AssetPosition[]) => {
      const h = book({ assets: { positions, trades: [trade], incomes: [] } }).holdings.find((x) => x.symbol === "FONDO X")!;
      return [h.quantity, h.price, h.priceSource, h.priceDate];
    };
    expect(read([])).toEqual([100, 50, "file", "2026-11-02"]);
    // El precio de una foto más nueva le gana, aunque la cantidad salga de las operaciones.
    expect(read([position({ ...fund, quantity: 7, refPrice: 55, refPriceDate: "2026-12-01" })])).toEqual([100, 55, "file", "2026-12-01"]);
  });

  it("los movimientos llevan la plata que entró y salió", () => {
    const b = book();
    expect(b.moves.map((m) => [m.date, m.kind, Math.round(m.amountArs)])).toEqual([
      ["2026-06-01", "BUY", 2_002_000],
      ["2026-10-01", "SELL", 599_400],
      ["2026-11-03", "BUY", 8_400_000],
      ["2026-11-15", "INCOME", 14_800],
    ]);
  });

  it("baja las tenencias en un CSV que abre Excel", () => {
    const csv = buildBookCsv(book());
    expect(csv.startsWith("\uFEFFActivo,")).toBe(true);
    const lines = csv.split("\r\n");
    expect(lines).toHaveLength(6);
    const columns = lines[0].split(",").length;
    expect(lines.every((l) => l.split(",").length === columns)).toBe(true);
    expect(lines[1]).toContain("AL30");
  });

  it.each(["=", "+", "-", "@"])("un nombre importado que empieza con %s no sale como fórmula, y los números negativos quedan igual", (prefix) => {
    const symbol = `${prefix}HYPERLINK("HTTP://X")`;
    const losing = { ...buy, id: "x", symbol, quantity: 1, price: 20_000 };
    const b = book({ assets: { positions: [], incomes: [], trades: [losing] }, assetQuotes: { [symbol]: { ...aaplQuote, symbol, last: 10 } } });
    const row = buildBookCsv(b).split("\r\n").find((l) => l.includes("HYPERLINK"))!;
    expect(row).toContain(`"'${prefix}HYPERLINK(""HTTP://X"")"`);
    expect(row).toMatch(/,-\d+\.\d\d,/);
    expect(row).not.toMatch(/'-\d/);
  });
});

describe("cobros anteriores a los que lista el catálogo", () => {
  const ledgerOf = (trades: PortfolioTrade[], over: Partial<Parameters<typeof computePortfolioLedgerAnalytics>[0]> = {}) =>
    computePortfolioLedgerAnalytics({
      trades,
      legacyPositions: [],
      valuations: [al30],
      quotes: { AL30D: al30Quote },
      liveFx: fx,
      valuationDateISO: VAL_DATE,
      ...over,
    });

  it("un AL30 de 2025 cobró en enero y en julio de 2026, y su costo baja con cada cuota", () => {
    const ledger = ledgerOf([{ ...bondTrade, date: "2025-11-03", pricePer100: 62 }], {
      mepAt: (d) => (d.startsWith("2026-01") ? 1_480 : d.startsWith("2026-07") ? 1_530 : null),
    });
    // Decreto 701/2020: cuotas de 8% y renta de 0,75% anual sobre 80 y sobre 72 de residual.
    const paid = [...ledger.collectedCashflows].reverse();
    expect(paid.map((c) => c.date)).toEqual(["2026-01-09", "2026-07-09"]);
    expect(paid[0].couponAmount).toBeCloseTo(30, 6);
    expect(paid[1].couponAmount).toBeCloseTo(27, 6);
    expect(paid.map((c) => c.principalAmount)).toEqual([800, 800]);
    expect(paid[0].amountArs).toBeCloseTo(830 * 1_480, 4);
    expect(paid[1].amountArs).toBeCloseTo(827 * 1_530, 4);
    // De 6.200 de costo se van 620 con cada cuota: queda el 64% / 80% del original.
    expect(ledger.holdings[0].costValueUsd).toBeCloseTo(4_960, 6);
    expect(ledger.realizedPnlUsd).toBeCloseTo(1_600 - 1_240, 6);
    expect(ledger.totalPnlUsd).toBeCloseTo(6_500 + 1_657 - 6_200, 6);
  });

  it("uno comprado después del pago de julio no cobró nada", () => {
    expect(ledgerOf([{ ...bondTrade, date: "2026-07-20" }]).collectedCashflows).toEqual([]);
  });

  it("un pago viejo sin monto conocido se avisa y no suma", () => {
    const parp = valuateBond({
      bond: (bondsCatalogData as BondsCatalogFile).bonds.find((b) => b.ticker === "PARP")!,
      rem,
      globalScenario: createGlobalFromRem(rem),
      quote: { ...al30Quote, ticker: "PARP", bid: 25_000, ask: 25_000, last: 25_000, mid: 25_000 },
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
    });
    const ledger = ledgerOf([{ ...bondTrade, ticker: "PARP", species: "ars", date: "2019-01-15", pricePer100: 1_000 }], {
      valuations: [parp],
      quotes: {},
    });
    expect(ledger.collectedCashflows).toEqual([]);
    expect(ledger.pendingIndexCashflows[0]).toMatchObject({ ticker: "PARP", date: "2019-03-31", reason: "Pago anterior al catálogo, sin el monto" });
  });
});

describe("verdad financiera (Fase 0 PR 1)", () => {
  it("un bono sin precio de mercado queda fuera del total aunque tenga presentValue DCF", () => {
    const al30NoPrice80 = { ...al30, marketPrice: null, quote: null, presentValue: 80 };
    const al30NoPrice120 = { ...al30, marketPrice: null, quote: null, presentValue: 120 };
    const trade: PortfolioTrade = { ...bondTrade, date: "2026-11-03", pricePer100: 60, fxMepAtTrade: 1400 };
    const run = (val: typeof al30NoPrice80) =>
      buildPortfolioBook({
        ledger: computePortfolioLedgerAnalytics({
          trades: [trade],
          legacyPositions: [],
          valuations: [val],
          quotes: {},
          liveFx: fx,
          valuationDateISO: VAL_DATE,
        }),
        trades: [trade],
        valuations: [val],
        quotes: {},
        assets: { positions: [], trades: [], incomes: [] },
        assetQuotes: {},
        funds: {},
        liveFx: fx,
        officialFx: 1450,
        dateISO: VAL_DATE,
      });

    const b80 = run(al30NoPrice80);
    const b120 = run(al30NoPrice120);
    expect(b80.totalArs).toBe(0);
    expect(b120.totalArs).toBe(0);
    expect(b80.withoutPrice).toEqual(["AL30"]);
    expect(b80.holdings[0].price).toBeNull();
    expect(b80.holdings[0].priceSource).toBe("missing");
    expect(b80.holdings[0].pnlArs).toBeNull();
    expect(b80.holdings[0].theoreticalValueUsd).toBeCloseTo(8_000, 2);
    expect(b120.holdings[0].theoreticalValueUsd).toBeCloseTo(12_000, 2);
  });

  it("sin MEP ni CCL en vivo no usa 1500: deja null las conversiones y reporta withoutFx", () => {
    const noFx: LiveFxSnapshot = { ...fx, mep: null, ccl: null };
    const ypfdUsd = position({ assetClass: "stock", symbol: "YPFD", currency: "USD", quantity: 10 });
    const ypfdQuote: AssetQuote = { symbol: "YPFD", assetClass: "stock", currency: "ARS", last: 45_000, bid: null, ask: null, pctChange: 1, volume: 100 };
    const b = book({
      liveFx: noFx,
      assets: { ...assets, positions: [...assets.positions, ypfdUsd] },
      assetQuotes: { AAPL: aaplQuote, YPFD: ypfdQuote },
      ledger: computePortfolioLedgerAnalytics({
        trades: [bondTrade],
        legacyPositions: [],
        valuations: [al30],
        quotes: { AL30D: al30Quote },
        liveFx: noFx,
        valuationDateISO: VAL_DATE,
      }),
    });
    expect(b.fx.mep).toBeNull();
    expect(b.fx.ccl).toBeNull();
    expect(b.totalUsd).toBeNull();
    expect(b.dayPnlUsd).toBeNull();
    expect(b.withoutFx).toContain("AL30");
    expect(b.withoutFx).toContain("AAPL");
    expect(b.withoutFx).toContain("YPFD");
    expect(b.withoutPrice).not.toContain("YPFD");
    expect(b.holdings.find((h) => h.symbol === "AAPL")?.valueUsd).toBeNull();
    expect(b.holdings.find((h) => h.symbol === "YPFD")?.valueUsd).toBeNull();
  });

  it("una operación ARS sin fxMepAtTrade conserva su costo en pesos y deja null el resultado USD", () => {
    const tArs: PortfolioTrade = {
      id: "ars-no-fx",
      date: "2026-11-03",
      side: "BUY",
      ticker: "AL30",
      species: "ars",
      nominalVN: 1000,
      pricePer100: 90_000,
      feePct: 0,
      fxMepAtTrade: null,
    };
    const ledger = computePortfolioLedgerAnalytics({
      trades: [tArs],
      legacyPositions: [],
      valuations: [al30],
      quotes: { AL30: { ...al30Quote, ticker: "AL30", bid: 97_500, ask: 97_500, last: 97_500, mid: 97_500 } },
      liveFx: fx,
      valuationDateISO: VAL_DATE,
    });
    expect(ledger.holdings[0].costValueArs).toBeCloseTo(900_000, 2);
    expect(ledger.holdings[0].costValueUsd).toBeNull();
    expect(ledger.holdings[0].unrealizedPnlUsd).toBeNull();
    expect(ledger.missingFxTrades).toEqual([
      { id: "ars-no-fx", date: "2026-11-03", ticker: "AL30", species: "ars", missing: "mep" },
    ]);
  });

  it("simetría especie ccl: usa fxCclAtTrade para ARS y MEP para USD MEP, y reporta faltante", () => {
    const fxSame: LiveFxSnapshot = { ...fx, mep: 1400, ccl: 1470 };
    const al30CQuote: MarketQuote = { ...al30Quote, ticker: "AL30C", bid: 60, ask: 60, last: 60, mid: 60 };
    const buyCcl: PortfolioTrade = {
      id: "ccl-1",
      date: "2026-11-03",
      side: "BUY",
      ticker: "AL30",
      species: "ccl",
      nominalVN: 10_000,
      pricePer100: 60,
      feePct: 0,
      fxMepAtTrade: 1400,
      fxCclAtTrade: 1470,
    };
    const lSame = computePortfolioLedgerAnalytics({
      trades: [buyCcl],
      legacyPositions: [],
      valuations: [al30],
      quotes: { AL30C: al30CQuote },
      liveFx: fxSame,
      valuationDateISO: VAL_DATE,
    });
    expect(lSame.holdings[0].avgCostPriceNative).toBeCloseTo(60, 6);
    expect(lSame.holdings[0].costValueArs).toBeCloseTo(8_820_000, 2);
    expect(lSame.holdings[0].costValueUsd).toBeCloseTo(6_300, 2);
    expect(lSame.holdings[0].unrealizedPnlArs).toBeCloseTo(0, 2);
    expect(lSame.holdings[0].unrealizedPnlUsd).toBeCloseTo(0, 2);

    const lDrop = computePortfolioLedgerAnalytics({
      trades: [buyCcl],
      legacyPositions: [],
      valuations: [al30],
      quotes: { AL30C: al30CQuote },
      liveFx: { ...fxSame, ccl: 1400 },
      valuationDateISO: VAL_DATE,
    });
    expect(lDrop.holdings[0].unrealizedPnlArs).toBeCloseTo(-420_000, 2);
    expect(lDrop.holdings[0].unrealizedPnlUsd).toBeCloseTo(-300, 2);

    const lMissingCcl = computePortfolioLedgerAnalytics({
      trades: [{ ...buyCcl, fxCclAtTrade: null }],
      legacyPositions: [],
      valuations: [al30],
      quotes: { AL30C: al30CQuote },
      liveFx: fxSame,
      valuationDateISO: VAL_DATE,
    });
    expect(lMissingCcl.holdings[0].avgCostPriceNative).toBeCloseTo(60, 6);
    expect(lMissingCcl.holdings[0].costValueArs).toBeNull();
    expect(lMissingCcl.holdings[0].costValueUsd).toBeNull();
    expect(lMissingCcl.missingFxTrades).toEqual([
      { id: "ccl-1", date: "2026-11-03", ticker: "AL30", species: "ccl", missing: "ccl" },
    ]);
  });
});
