import { describe, expect, it } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import { MARKET_EPISODES } from "@/data/portfolio/episodes";
import remFile from "@/data/rem_defaults.json";
import { createBondShocker, NO_SHOCK, type ShockContext } from "@/engine/bondShocks";
import { buildDiscountTermStructure } from "@/engine/curveEngine";
import { createGlobalFromRem, valuateCatalog } from "@/engine/dcfEngine";
import { buildPortfolioBook } from "@/engine/portfolio/book";
import { buildReturnPanel, type ReturnPanel } from "@/engine/portfolio/returnPanel";
import {
  buildRiskSample,
  correlationMatrix,
  quantile,
  returnHistogram,
  readBeta,
  readDollarBeta,
  readDrawdown,
  riskContributions,
  rollingReturns,
  tailRisk,
  trailingVolPct,
} from "@/engine/portfolio/risk";
import { beta, correlation, covariance, mean, pairs, stdev } from "@/engine/portfolio/stats";
import {
  buildStressBetas,
  dollarSensitivity,
  episodeImpact,
  episodeReturn,
  nextIpcMonth,
  runCustomScenario,
  runPresetScenarios,
  sovereignBasketMove,
  type StressBetas,
} from "@/engine/portfolio/stress";
import { computePortfolioLedgerAnalytics } from "@/engine/portfolioEngine";
import { computePortfolioRiskAnalysis } from "@/engine/portfolioRiskEngine";
import { isArgTradingDay, subArgSessions } from "@/lib/calendarAR";
import type { CleanHistory } from "@/lib/portfolio/priceHistory";
import { NO_MOVES, parseScenarios, sanitizeScenarios } from "@/lib/portfolio/scenariosStorage";
import type { BookHolding, FeedKey, PortfolioBook, PortfolioHistoryResponse } from "@/types/portfolio";
import type { BondCatalogItem, LiveFxSnapshot, MarketQuote, PortfolioTrade, RemDefaults } from "@/types/turbonos";
import close from "./fixtures/close_2026-12-18.json";

// ---------------------------------------------------------------------------
// Armado
// ---------------------------------------------------------------------------

const dayISO = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);

/** Precio que parte de 100 y sigue los retornos dados. null: rueda sin precio. */
const priced = (returns: ReadonlyArray<number | null>, start = 100): Array<number | null> => {
  let level = start;
  return [start, ...returns.map((r) => (r === null ? null : (level *= 1 + r)))];
};

function panelOf(prices: Record<string, Array<number | null>>, mep?: number[]): ReturnPanel {
  const n = Object.values(prices)[0].length;
  const flat = Array.from({ length: n }, () => 1000);
  const history: PortfolioHistoryResponse = {
    updatedAt: "",
    dates: flat.map((_, i) => dayISO(i)),
    prices,
    currency: Object.fromEntries(Object.keys(prices).map((k) => [k, "ARS" as const])),
    payments: {},
    adjustments: [],
    missing: [],
    fx: { mep: mep ?? flat, ccl: mep ?? flat, official: flat },
    cer: flat,
    rates: { plazoFijo: flat, tamar: flat },
    lastTrades: {},
  };
  return buildReturnPanel(history);
}

function holding(symbol: string, valueArs: number, over: Partial<BookHolding> = {}): BookHolding {
  const holdingClass = over.holdingClass ?? "stock";
  return {
    key: `${holdingClass}:${symbol}`, holdingClass, symbol, name: symbol, familyLabel: "", species: null, currency: "ARS",
    quantity: 1, priceUnit: 1, price: valueArs, priceSource: "live", priceDate: null, dayChangePct: null, dayPnlArs: null,
    dayPnlUsd: null, valueArs, valueUsd: valueArs / 1000, weightPct: 0, avgCost: null, costArs: null, costUsd: null, pnlArs: null,
    pnlArsPct: null, pnlUsd: null, pnlUsdPct: null, firstBuyDate: null, modifiedDuration: null, dv01Usd: null, maturityDate: null,
    yieldPct: null, yieldLabel: null, tradedArs: null, feedKey: holdingClass === "stock" ? `stocks:${symbol}` : null,
    fromTrades: false, positionId: null, ...over,
  };
}

function bookOf(holdings: BookHolding[]): PortfolioBook {
  const totalArs = holdings.reduce((s, h) => s + h.valueArs, 0);
  return {
    dateISO: "2026-12-18",
    fx: { mep: 1000, ccl: 1000, official: 1000 },
    holdings: holdings.map((h) => ({ ...h, weightPct: (h.valueArs / totalArs) * 100 })),
    totalArs,
    ownedArs: totalArs,
    ledger: { holdings: [] },
  } as unknown as PortfolioBook;
}

/** Ruido repetible, sin azar entre corridas. */
const noise = (seed: number, scale: number) => (i: number) => Math.sin(i * seed + seed) * scale;

// ---------------------------------------------------------------------------

describe("estadística", () => {
  it("coincide con la cuenta a mano", () => {
    const a = [1, 2, 3, 4];
    const b = [2, 4, 6, 9];
    expect(mean(a)).toBe(2.5);
    // Desvíos −1,5 −0,5 0,5 1,5: suma de cuadrados 5, dividido 3.
    expect(stdev(a)).toBeCloseTo(Math.sqrt(5 / 3), 12);
    // Media de b 5,25: productos 4,875 + 0,625 + 0,375 + 5,625 = 11,5, dividido 3.
    expect(covariance(a, b)).toBeCloseTo(11.5 / 3, 12);
    expect(beta(b, a)).toBeCloseTo(11.5 / 5, 12);
    expect(correlation(a, a)).toBeCloseTo(1, 12);
    expect(correlation(a, a.map((x) => -x))).toBeCloseTo(-1, 12);
  });

  it("sin datos o sin movimiento no hay número", () => {
    expect(mean([])).toBeNull();
    expect(stdev([1])).toBeNull();
    expect(covariance([1, 2], [1])).toBeNull();
    expect(correlation([1, 2, 3], [5, 5, 5])).toBeNull();
    expect(beta([1, 2, 3], [5, 5, 5])).toBeNull();
  });

  it("junta solo las ruedas con los dos datos", () => {
    expect(pairs([1, null, 3, 4], [null, 2, 30, 40])).toEqual([[3, 4], [30, 40]]);
  });
});

describe("muestra", () => {
  const n = 120;
  const a = Array.from({ length: n }, (_, i) => noise(1.3, 0.02)(i));
  const b = Array.from({ length: n }, (_, i) => noise(2.1, 0.01)(i));
  const late = [...Array<null>(20).fill(null), ...b.slice(20)];
  /** Sin precio hasta la rueda 20. */
  const latePrices = [null, ...priced(late).slice(1)];

  it("usa los pesos de hoy sobre la parte con historia, y dice qué quedó afuera", () => {
    const panel = panelOf({ "stocks:A": priced(a), "stocks:B": priced(b) });
    const book = bookOf([holding("A", 600), holding("B", 200), holding("LECAP", 200, { holdingClass: "bond", feedKey: "bonds:LECAP" })]);
    const s = buildRiskSample(panel, book, "ARS", 252)!;
    expect(s.coveragePct).toBeCloseTo(80, 10);
    expect(s.excluded).toEqual([{ key: "bond:LECAP", symbol: "LECAP", weightPct: 20, reason: "sin-historia" }]);
    expect(s.assets.map((x) => x.weight)).toEqual([0.75, 0.25]);
    expect(s.portfolio).toHaveLength(n);
    expect(s.portfolio[7]).toBeCloseTo(0.75 * a[7] + 0.25 * b[7], 12);
    expect(s.shortenedBy).toBeNull();
  });

  it("el efectivo entra: los pesos quietos en pesos, los dólares con el MEP", () => {
    const mep = priced(b, 1000) as number[];
    const panel = panelOf({ "stocks:A": priced(a) }, mep);
    const cash = (c: "ARS" | "USD") => holding(c, 500, { holdingClass: "cash", currency: c });
    const inArs = buildRiskSample(panel, bookOf([cash("ARS"), cash("USD")]), "ARS", 252)!;
    expect(inArs.coveragePct).toBe(100);
    expect(inArs.portfolio[10]).toBeCloseTo(0.5 * b[10], 12);
    const inUsd = buildRiskSample(panel, bookOf([cash("ARS"), cash("USD")]), "MEP", 252)!;
    expect(inUsd.portfolio[10]).toBeCloseTo(0.5 * (1 / (1 + b[10]) - 1), 12);
  });

  it("un activo nuevo que pesa acorta la ventana; uno chico queda afuera", () => {
    const panel = panelOf({ "stocks:A": priced(a), "stocks:N": latePrices });
    const heavy = buildRiskSample(panel, bookOf([holding("A", 900), holding("N", 100)]), "ARS", 252)!;
    expect(heavy.shortenedBy).toBe("N");
    expect(heavy.assets).toHaveLength(2);
    expect(heavy.portfolio).toHaveLength(n - 21);
    const light = buildRiskSample(panel, bookOf([holding("A", 980), holding("N", 20)]), "ARS", 252)!;
    expect(light.shortenedBy).toBeNull();
    expect(light.portfolio).toHaveLength(n);
    expect(light.excluded[0]).toMatchObject({ symbol: "N", reason: "nuevo" });
  });

  it("deja afuera al que casi no opera y al que dejó de operar", () => {
    const rare = priced(a).map((p, i) => (i % 2 === 0 ? p : null));
    const gone = priced(a).map((p, i) => (i < n - 20 ? p : null));
    const panel = panelOf({ "stocks:A": priced(a), "stocks:R": rare, "stocks:G": gone });
    const s = buildRiskSample(panel, bookOf([holding("A", 500), holding("R", 300), holding("G", 200)]), "ARS", 252)!;
    expect(s.excluded.map((e) => [e.symbol, e.reason])).toEqual([["R", "opera-poco"], ["G", "cortada"]]);
  });

  it("sin ningún activo con historia no hay cuenta", () => {
    const panel = panelOf({ "stocks:A": priced(a) });
    expect(buildRiskSample(panel, bookOf([holding("X", 100)]), "ARS", 252)).toBeNull();
  });

  it("los aportes a la volatilidad y a la cola suman 100%", () => {
    const panel = panelOf({ "stocks:A": priced(a), "stocks:B": priced(b) });
    const s = buildRiskSample(panel, bookOf([holding("A", 600), holding("B", 400)]), "ARS", 252)!;
    const rows = riskContributions(s);
    expect(rows.reduce((t, r) => t + r.volSharePct!, 0)).toBeCloseTo(100, 8);
    expect(rows.reduce((t, r) => t + r.tailSharePct!, 0)).toBeCloseTo(100, 8);
    // Con dos activos: w·(w·var + (1−w)·cov) / var de la cartera.
    const [va, vb, cov] = [covariance(a, a)!, covariance(b, b)!, covariance(a, b)!];
    const total = 0.36 * va + 0.16 * vb + 0.48 * cov;
    expect(rows.find((r) => r.symbol === "A")!.volSharePct).toBeCloseTo(((0.36 * va + 0.24 * cov) / total) * 100, 8);
  });

  it("la beta contra el dólar recupera la que tiene la cartera", () => {
    const fx = Array.from({ length: n }, (_, i) => noise(0.7, 0.01)(i));
    const asset = fx.map((r) => 0.6 * r);
    const panel = panelOf({ "stocks:A": priced(asset) }, priced(fx, 1000) as number[]);
    const { daily, weekly } = readDollarBeta(panel, buildRiskSample(panel, bookOf([holding("A", 1)]), "ARS", 252)!);
    expect(daily).toMatchObject({ sessions: n });
    expect(daily.beta).toBeCloseTo(0.6, 8);
    expect(daily.r2).toBeCloseTo(1, 8);
    expect(weekly.beta).toBeCloseTo(0.6, 2);
    expect(weekly.sessions).toBe(n - 4);
  });
});

describe("correlaciones, beta y volatilidad", () => {
  const long = Array.from({ length: 60 }, (_, i) => noise(1.7, 0.01)(i));

  it("con menos de 40 ruedas en común no informa", () => {
    const short = long.map((r, i) => (i < 25 ? null : r));
    const cells = correlationMatrix([
      { id: "a", label: "A", returns: long },
      { id: "b", label: "B", returns: short },
      { id: "c", label: "C", returns: long.map((r) => -r) },
      { id: "d", label: "D", returns: long.map(() => 0) },
    ]);
    expect(cells[0][1]).toEqual({ value: null, sessions: 35 });
    expect(cells[0][2].value).toBeCloseTo(-1, 10);
    expect(cells[2][0]).toBe(cells[0][2]);
    expect(cells[0][3].value).toBeNull();
    expect(readBeta(short, long)).toEqual({ beta: null, r2: null, sessions: 35 });
  });

  it("anualiza con √252 y no completa una ventana con pocos datos", () => {
    const steps = Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? 0.01 : -0.01));
    // Media 0, suma de cuadrados 20 × 0,0001, dividido 19.
    expect(trailingVolPct(steps, 20)).toBeCloseTo(Math.sqrt(0.002 / 19) * Math.sqrt(252) * 100, 10);
    expect(trailingVolPct(steps, 60)).toBeNull();
  });
});

describe("caída máxima", () => {
  it("dice cuánto, desde cuándo y cuándo se recuperó", () => {
    // 100 → 110 → 88 → 99 → 110 → 104,5
    const d = readDrawdown("2026-01-01", ["2026-01-02", "2026-01-05", "2026-01-06", "2026-01-07", "2026-01-08"], [0.1, -0.2, 0.125, 1 / 9 + 1e-12, -0.05]);
    expect(d.maxPct).toBeCloseTo(-20, 10);
    expect([d.peakDate, d.troughDate, d.recoveryDate]).toEqual(["2026-01-02", "2026-01-05", "2026-01-07"]);
    expect(d.currentPct).toBeCloseTo(-5, 10);
    expect(d.curve).toHaveLength(6);
  });

  it("si arranca cayendo, el máximo es la rueda base y puede no haberse recuperado", () => {
    const d = readDrawdown("2026-01-01", ["2026-01-02", "2026-01-05"], [-0.1, 0.05]);
    expect(d).toMatchObject({ peakDate: "2026-01-01", troughDate: "2026-01-02", recoveryDate: null });
    expect(readDrawdown("2026-01-01", ["2026-01-02"], [0.1])).toMatchObject({ maxPct: 0, peakDate: null, troughDate: null });
  });
});

describe("VaR", () => {
  /** −50, −49 … +50 milésimas: 101 retornos. */
  const ladder = Array.from({ length: 101 }, (_, i) => (i - 50) / 1000);

  it("es el percentil de la planilla y la pérdida media de la cola", () => {
    const at95 = tailRisk(ladder, 95, 1)!;
    // El percentil 5 de 101 datos es el sexto; la cola son los seis peores.
    expect(at95.varPct).toBeCloseTo(-4.5, 10);
    expect(at95.esPct).toBeCloseTo(-4.75, 10);
    expect(at95).toMatchObject({ observations: 101, tailCount: 6 });
    const at99 = tailRisk(ladder, 99, 1)!;
    expect(at99.varPct).toBeCloseTo(-4.9, 10);
    expect(at99.tailCount).toBe(2);
    expect(at95.normalPct).toBeCloseTo(-1.644854 * stdev(ladder)! * 100, 10);
  });

  it("a 10 ruedas compone retornos de 10 ruedas, no multiplica por √10", () => {
    // Un retorno que se da vuelta cada rueda no acumula: √10 lo exageraría.
    const flip = Array.from({ length: 100 }, (_, i) => (i % 2 === 0 ? 0.02 : 1 / 1.02 - 1));
    const ten = tailRisk(flip, 95, 10)!;
    expect(ten.observations).toBe(91);
    expect(ten.varPct).toBeCloseTo(0, 10);
    expect(ten.normalPct).toBeLessThan(-9);
    expect(rollingReturns([0.1, 0.1, -0.5], 2).map((r) => Number(r.toFixed(6)))).toEqual([0.21, -0.45]);
  });

  it("con pocas ruedas no informa, y el percentil interpola", () => {
    expect(tailRisk(ladder.slice(0, 40), 95, 1)).toBeNull();
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([], 0.5)).toBeNull();
  });

  it("el histograma cuenta cada rueda una vez y separa la cola", () => {
    const returns = [-0.021, -0.012, -0.004, 0, null, 0.003, 0.004, 0.011];
    const bins = returnHistogram(returns, -1);
    expect(bins.reduce((n, b) => n + b.tail + b.rest, 0)).toBe(7);
    expect(bins.reduce((n, b) => n + b.tail, 0)).toBe(2);
    expect(bins[0].from).toBeLessThanOrEqual(-2.1);
    expect(bins.at(-1)!.to).toBeGreaterThan(1.1);
    expect(bins.filter((b) => b.tail > 0).every((b) => b.from <= -1)).toBe(true);
    expect(returnHistogram([null], -1)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Estrés, con los bonos y los precios del 18/12/2026
// ---------------------------------------------------------------------------

const catalog = (catalogFile as unknown as { bonds: BondCatalogItem[] }).bonds;
const rem = remFile as unknown as RemDefaults;
const DATE = close.date;
const quotes: Record<string, MarketQuote> = {};
const addQuote = (ticker: string, p: number) => {
  quotes[ticker] = { ticker, bid: p, ask: p, last: p, mid: p, volume: 1e8, pctChange: 0 } as MarketQuote;
};
type Table = Record<string, [number, number]>;
const tables = close as unknown as Record<"fixed" | "cer" | "tamar" | "dl" | "usd", Table>;
for (const k of ["fixed", "cer", "tamar", "dl"] as const) for (const [tk, [p]] of Object.entries(tables[k])) addQuote(tk, p);
for (const [tk, [p]] of Object.entries(tables.usd)) {
  const mep = catalog.find((b) => b.ticker === tk)?.tickerMEP;
  if (mep) addQuote(mep, p);
}
const globalScenario = { ...createGlobalFromRem(rem), discountCurveMode: "market_curve" as const };
const valuations = valuateCatalog({
  catalog, rem, globalScenario, overridesByTicker: {}, quotes, priceMode: "mid", valuationDateISO: DATE, usdPriceBasis: "mep",
  discountCurve: buildDiscountTermStructure({ catalog, quotes, rem, scenario: globalScenario, valuationDateISO: DATE, usdPriceBasis: "mep" }),
});
const ctx: ShockContext = { rem, globalScenario, valuationDateISO: DATE };
const liveFx: LiveFxSnapshot = {
  mep: 1660, ccl: 1750, canjePct: 5, brechaMepPct: 5, brechaCclPct: 10, mepPctChange: 0, cclPctChange: 0, sourceTicker: "AL30",
};
const DOLLAR_LINKED = Object.keys(tables.dl)[0];
const trade = (ticker: string, species: "ars" | "mep", nominalVN: number, pricePer100: number): PortfolioTrade => ({
  id: ticker, date: "2026-12-01", side: "BUY", ticker, species, nominalVN, pricePer100, feePct: 0, fxMepAtTrade: 1650,
});
const trades = [trade("AL30", "mep", 10_000, 50), trade("S29E7", "ars", 5_000_000, 100), trade("TX28", "ars", 200_000, 1500), trade(DOLLAR_LINKED, "ars", 1_000_000, 150)];
const ledger = computePortfolioLedgerAnalytics({ trades, legacyPositions: [], valuations, quotes, liveFx, valuationDateISO: DATE });
const cashAndStocks = {
  positions: [
    { id: "c1", assetClass: "cash" as const, symbol: "ARS", currency: "ARS" as const, quantity: 1_000_000, source: "manual" as const },
    { id: "c2", assetClass: "cash" as const, symbol: "USD", currency: "USD" as const, quantity: 1_000, source: "manual" as const },
    { id: "s1", assetClass: "stock" as const, symbol: "GGAL", currency: "ARS" as const, quantity: 100, refPrice: 6000, source: "manual" as const },
    { id: "s2", assetClass: "cedear" as const, symbol: "KO", currency: "ARS" as const, quantity: 10, refPrice: 30000, source: "manual" as const },
    { id: "s3", assetClass: "fci" as const, symbol: "FONDO", currency: "ARS" as const, quantity: 10, refPrice: 1000, source: "manual" as const },
  ],
  trades: [],
  incomes: [],
};
const book = (assets = cashAndStocks) =>
  buildPortfolioBook({ ledger, trades, valuations, quotes, assets, assetQuotes: {}, funds: {}, liveFx, officialFx: 1580, dateISO: DATE });
const EMPTY = { positions: [], trades: [], incomes: [] };
const reading = (value: number) => ({ beta: value, r2: 0.5, sessions: 250 });
const BETAS: StressBetas = {
  basketVsDollar: reading(-0.4),
  stockVsSovereigns: { "stock:GGAL": reading(0.8) },
  stockVsBasket: { "stock:GGAL": reading(1.2) },
  cedearVsSpx: { "cedear:KO": reading(0.5) },
};
const NO_BETAS = buildStressBetas(null, []);
const moveOf = (r: { moves: Array<{ symbol: string; move: number | null; pnlArs: number; pnlUsd: number | null; assumedBeta: boolean; rule: string }> }, symbol: string) =>
  r.moves.find((m) => m.symbol === symbol)!;

describe("sensibilidad ante el dólar", () => {
  const up = dollarSensitivity(book(), valuations, ctx, BETAS, 10);

  it("mueve cada tenencia según qué es", () => {
    expect(moveOf(up, "AL30").move).toBeCloseTo(0.1, 12);
    expect(moveOf(up, "KO").move).toBeCloseTo(0.1, 12);
    expect(moveOf(up, "USD").move).toBeCloseTo(0.1, 12);
    expect(moveOf(up, "ARS").move).toBe(0);
    expect(moveOf(up, "S29E7").move).toBe(0);
    expect(moveOf(up, "TX28").move).toBeCloseTo(0, 12);
    expect(moveOf(up, "GGAL")).toMatchObject({ rule: "beta-dolar", assumedBeta: false });
    expect(moveOf(up, "GGAL").move).toBeCloseTo(-0.04, 12);
    expect(moveOf(up, "FONDO").rule).toBe("supuesto-pesos");
    const dl = createBondShocker({ ...NO_SHOCK, fxPct: 10 }, ctx)(valuations.find((v) => v.bond.ticker === DOLLAR_LINKED)!)!;
    expect(moveOf(up, DOLLAR_LINKED).move).toBeCloseTo(dl, 12);
    expect(dl).toBeGreaterThan(0.09);
  });

  it("en dólares, lo que acompaña queda igual y los pesos pierden", () => {
    expect(moveOf(up, "USD").pnlUsd).toBeCloseTo(0, 8);
    // 1.000.000 / 1.660 = 602,41; a 1.826, 547,65.
    expect(moveOf(up, "ARS").pnlUsd).toBeCloseTo(547.645 - 602.41, 2);
    expect(up.coveragePct).toBeCloseTo(100, 8);
    expect(up.pnlArs).toBeCloseTo(up.moves.reduce((s, m) => s + m.pnlArs, 0), 6);
  });

  it("sin historia la beta es 1 y se avisa", () => {
    expect(moveOf(dollarSensitivity(book(), valuations, ctx, NO_BETAS, 10), "GGAL")).toMatchObject({ move: 0.1, assumedBeta: true });
  });
});

describe("escenarios de la mesa", () => {
  it("con solo bonos dan lo mismo que el motor de siempre", () => {
    const only = book(EMPTY);
    const old = computePortfolioRiskAnalysis({ holdings: ledger.holdings, valuations, liveFx, rem, globalScenario, valuationDateISO: DATE });
    const now = runPresetScenarios({ book: only, valuations, liveFx, rem, globalScenario, betas: BETAS });
    expect(now.map((s) => s.id)).toEqual(old.stressScenarios.map((s) => s.id));
    old.stressScenarios.forEach((s, i) => {
      expect(now[i].result.pnlArs, s.id).toBeCloseTo(s.pnlArs, 4);
      expect(now[i].result.pnlUsd, s.id).toBeCloseTo(s.pnlUsd!, 6);
    });
  });

  it("suma acciones por beta y CEDEARs con el dólar", () => {
    const runs = Object.fromEntries(
      runPresetScenarios({ book: book(), valuations, liveFx, rem, globalScenario, betas: BETAS }).map((s) => [s.id, s.result])
    );
    const sovereigns = sovereignBasketMove(valuations, 300)!;
    expect(sovereigns).toBeLessThan(-0.05);
    expect(moveOf(runs.embi_plus_300, "GGAL").move).toBeCloseTo(0.8 * sovereigns, 12);
    expect(moveOf(runs.embi_plus_300, "KO").move).toBe(0);
    expect(moveOf(runs.fx_jump_30, "KO").move).toBeCloseTo(0.3, 12);
    expect(moveOf(runs.fx_jump_30, "GGAL").move).toBeCloseTo(-0.12, 12);
    expect(moveOf(runs.ars_rates_plus_500, "GGAL")).toMatchObject({ move: 0, rule: "sin-cambio" });
  });
});

describe("escenarios del usuario", () => {
  it("el próximo dato de inflación es el que falta en el CER", () => {
    expect(nextIpcMonth(rem)).toBe("2026-12");
  });

  it("aplica el dólar y la beta a cada clase", () => {
    const r = runCustomScenario(book(), valuations, ctx, BETAS, { ...NO_MOVES, fxPct: 20, spxPct: -10, argStocksPct: -30 });
    expect(moveOf(r, "KO").move).toBeCloseTo(1.2 * 0.95 - 1, 12);
    expect(moveOf(r, "GGAL").move).toBeCloseTo(1.2 * 0.64 - 1, 12);
    expect(moveOf(r, "AL30").move).toBeCloseTo(0.2, 12);
    expect(moveOf(r, "S29E7").move).toBe(0);
  });

  it("los bonos salen de la misma cuenta que Macro", () => {
    const moves = { ...NO_MOVES, fxPct: 5, countryRiskBps: 200, arsRateBps: 300, ipcPp: 1, ipcMonths: 2 };
    const r = runCustomScenario(book(), valuations, ctx, BETAS, moves);
    const shocker = createBondShocker({ fxPct: 5, countryRiskBps: 200, arsRateBps: 300, ipcPp: 1, ipcMonths: ["2026-12", "2027-01"] }, ctx);
    for (const tk of ["AL30", "S29E7", "TX28", DOLLAR_LINKED]) {
      expect(moveOf(r, tk).move, tk).toBeCloseTo(shocker(valuations.find((v) => v.bond.ticker === tk)!)!, 12);
    }
  });

  it("sin movimientos no cambia nada, y nadie pierde más que todo", () => {
    const still = runCustomScenario(book(), valuations, ctx, BETAS, NO_MOVES);
    expect(still.pnlArs).toBeCloseTo(0, 6);
    expect(still.pnlUsd).toBeCloseTo(0, 6);
    expect(moveOf(runCustomScenario(book(), valuations, ctx, BETAS, { ...NO_MOVES, argStocksPct: -95 }), "GGAL").move).toBe(-1);
  });
});

describe("betas de los escenarios", () => {
  it("se miden contra la canasta, y sin historia quedan sin dato", () => {
    const basket = Array.from({ length: 80 }, (_, i) => noise(1.1, 0.02)(i));
    const keys = ["GGAL", "YPFD", "PAMP", "BMA", "TGSU2"];
    const panel = panelOf(Object.fromEntries([...keys.map((k) => [`stocks:${k}`, priced(basket)]), ["stocks:X", priced(basket.map((r) => 1.5 * r))]]));
    const b = buildStressBetas(panel, [holding("X", 1), holding("Z", 1)]);
    expect(b.stockVsBasket["stock:X"].beta).toBeCloseTo(1.5, 8);
    expect(b.stockVsBasket["stock:Z"].beta).toBeNull();
    expect(b.stockVsSovereigns["stock:X"].beta).toBeNull();
    // Con el dólar quieto en toda la historia no hay beta contra el dólar.
    expect(b.basketVsDollar!.beta).toBeNull();
  });
});

describe("episodios", () => {
  const EPISODE = { prev: "2025-09-05", from: "2025-09-08", to: "2025-09-19", mep: [1000, 1100], ccl: [1000, 1200] } as const;
  const history = (closes: Array<[string, number]>, over: Partial<CleanHistory> = {}): CleanHistory => ({
    currency: "ARS", closes: closes.map(([date, c]) => ({ date, close: c })), payments: [], adjustments: [], ...over,
  });

  it("mide de la rueda previa a la última de la ventana, con lo que pagó", () => {
    const h = history([["2025-09-04", 90], ["2025-09-05", 100], ["2025-09-19", 60], ["2025-09-22", 80]], { payments: [{ date: "2025-09-10", amount: 6 }] });
    const r = episodeReturn("stocks:GGAL", h, EPISODE);
    expect(r.ars).toBeCloseTo(-0.34, 12);
    expect(r.usdCcl).toBeCloseTo(0.66 / 1.2 - 1, 12);
  });

  it("un precio en dólares se pasa a pesos con el MEP, o con el CCL si es la especie C", () => {
    const h = history([["2025-09-05", 100], ["2025-09-19", 80]], { currency: "USD" });
    expect(episodeReturn("bonds:AL30D", h, EPISODE).ars).toBeCloseTo(0.8 * 1.1 - 1, 12);
    expect(episodeReturn("bonds:AL30C", h, EPISODE).usdCcl).toBeCloseTo(-0.2, 12);
  });

  it("distingue al que no existía del que no tiene dato", () => {
    expect(episodeReturn("stocks:X", history([["2025-09-10", 100]]), EPISODE).status).toBe("no-existia");
    expect(episodeReturn("stocks:X", history([["2025-08-01", 100], ["2025-09-19", 100]]), EPISODE).status).toBe("sin-dato");
    expect(episodeReturn("stocks:X", history([["2025-09-05", 100], ["2025-09-30", 100]]), EPISODE).status).toBe("sin-dato");
    const unknown = history([["2025-09-05", 100], ["2025-09-19", 100]], { payments: [{ date: "2025-09-10", amount: null }] });
    expect(episodeReturn("stocks:X", unknown, EPISODE).status).toBe("sin-dato");
  });

  it("el total va sobre la parte que existía, con su cobertura", () => {
    const b = bookOf([holding("A", 600), holding("B", 300), holding("USD", 100, { holdingClass: "cash", currency: "USD" })]);
    const returns: Partial<Record<FeedKey, ReturnType<typeof episodeReturn>>> = {
      "stocks:A": { status: "ok", ars: -0.5, usdCcl: -0.6 },
      "stocks:B": { status: "no-existia", ars: null, usdCcl: null },
    };
    const r = episodeImpact(b, { ...MARKET_EPISODES[0], ...EPISODE }, returns);
    expect(r.coveragePct).toBeCloseTo(70, 10);
    expect(r.pnlArs).toBeCloseTo(-300 + 10, 8);
    expect(r.arsPct).toBeCloseTo((-290 / 700) * 100, 8);
    expect(r.usdPct).toBeCloseTo(((-360 + 100 * (1.1 / 1.2 - 1)) / 700) * 100, 8);
  });

  it("las fechas son ruedas y las ventanas están en orden", () => {
    for (const e of MARKET_EPISODES) {
      for (const date of [e.prev, e.from, e.to]) expect(isArgTradingDay(date), `${e.id} ${date}`).toBe(true);
      expect(subArgSessions(e.from, 1), e.id).toBe(e.prev);
      expect(e.from <= e.to, e.id).toBe(true);
      expect(e.sources.length, e.id).toBeGreaterThan(0);
      for (const { url } of e.sources) expect(url).toMatch(/^https:\/\//);
      // Los dos dólares cuentan la misma semana: no pueden contradecirse.
      expect(Math.abs(e.ccl[1] / e.ccl[0] - e.mep[1] / e.mep[0]), e.id).toBeLessThan(0.05);
    }
  });
});

describe("escenarios guardados", () => {
  it("descarta lo que no se lee, acota los movimientos y no repite", () => {
    const clean = sanitizeScenarios([
      { id: "1", name: " Crisis ", fxPct: 9999, countryRiskBps: "500", ipcMonths: 2.6 },
      { id: "1", name: "Repetido" },
      { id: "2", name: "" },
      null,
      7,
    ]);
    expect(clean).toEqual([{ ...NO_MOVES, id: "1", name: "Crisis", fxPct: 300, ipcMonths: 3 }]);
    expect(parseScenarios("{roto")).toEqual([]);
    expect(parseScenarios(null)).toEqual([]);
  });
});
