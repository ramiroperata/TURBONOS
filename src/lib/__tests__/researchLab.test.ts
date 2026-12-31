import { describe, expect, it } from "vitest";
import { RESEARCH_ASSETS, RESEARCH_PORTFOLIOS } from "@/data/research/presets";
import { runBacktest } from "@/engine/research/backtest";
import { alignSeries } from "@/engine/research/alignSeries";
import { buildStrategyComparison, DEFAULT_STRATEGY_CONFIG } from "@/engine/research/strategies";
import { buildResearchWorkbookSheets, buildStrategyWorkbookSheets } from "@/lib/research/exportResearch";
import { writeXlsx } from "@/lib/xlsxWriter";
import {
  addsUp,
  alignActivePortfolio,
  assetsOf,
  dollarSessions,
  dollarYields,
  equalWeights,
  freeSlot,
  groupOf,
  initialLab,
  labelOf,
  mapHoldings,
  pickAssets,
  putPortfolio,
  rangeStart,
  resolveRangeBounds,
  roomFor,
  sampleIndexes,
  slotFor,
  specOf,
  toHundred,
  totalPct,
  type LabPortfolio,
} from "@/lib/research/lab";
import { MAX_RESEARCH_ASSETS, type ResearchAssetId } from "@/types/research";
import type { BondValuation } from "@/types/turbonos";

const w = (id: string, pct: number) => ({ id: id as ResearchAssetId, pct });
const always = () => true;
const longHistory = () => 500;
type Holding = Parameters<typeof mapHoldings>[0][number];
const holding = (symbol: string, valueUsd: number | null, over: Partial<Holding> = {}): Holding => ({
  holdingClass: "bond",
  symbol,
  priceSource: "live",
  valueUsd,
  feedKey: `bonds:${symbol}`,
  ...over,
});

describe("pesos", () => {
  it("lleva a 100% exacto aunque el redondeo no cierre", () => {
    const thirds = equalWeights([w("yahoo:A", 0), w("yahoo:B", 0), w("yahoo:C", 0)]);
    expect(thirds.map((x) => x.pct)).toEqual([33.34, 33.33, 33.33]);
    expect(addsUp(thirds)).toBe(true);
    const scaled = toHundred([w("yahoo:A", 30), w("yahoo:B", 10)]);
    expect(scaled.map((x) => x.pct)).toEqual([75, 25]);
  });

  it("todos en cero se reparten en partes iguales y una lista vacía queda vacía", () => {
    expect(toHundred([w("yahoo:A", 0), w("yahoo:B", 0)]).map((x) => x.pct)).toEqual([50, 50]);
    expect(toHundred([])).toEqual([]);
  });

  it("los modelos entran sumando 100% y la simulación los recibe en fracción", () => {
    const lab = initialLab();
    for (const p of lab.portfolios) expect(totalPct(p.weights)).toBeCloseTo(100, 9);
    expect(specOf(lab.portfolios[0], lab.settings).weights).toEqual(RESEARCH_PORTFOLIOS[0].weights);
    // Sin frecuencia, un monto que quedó cargado no se aporta.
    expect(specOf(lab.portfolios[0], { ...lab.settings, periodicContribution: 500 }).periodicContribution).toBe(0);
    expect(specOf(lab.portfolios[0], { ...lab.settings, annualFeeBps: 25 }).annualFeeBps).toBe(25);
  });
});

describe("lugares y máximo de activos", () => {
  const portfolio = (slot: number, origin: LabPortfolio["origin"] = "manual", weights: LabPortfolio["weights"] = []): LabPortfolio => ({
    slot,
    origin,
    weights,
    name: "",
    rebalance: "none",
  });

  it("una cartera calculada pisa a la calculada anterior y nunca a una hecha a mano", () => {
    expect(slotFor([portfolio(0), portfolio(2)], "optimizer")).toBe(1);
    expect(slotFor([portfolio(0), portfolio(1), portfolio(2, "optimizer")], "optimizer")).toBe(2);
    expect(slotFor([portfolio(0), portfolio(1), portfolio(2, "optimizer")], "cartera")).toBeNull();
    expect(freeSlot(putPortfolio([portfolio(0), portfolio(2)], portfolio(1)))).toBeNull();
  });

  it("cuenta los activos de todas las carteras y el benchmark, sin repetir", () => {
    const many = RESEARCH_ASSETS.slice(1, MAX_RESEARCH_ASSETS).map((a) => w(a.id, 1));
    const lab = { ...initialLab(), portfolios: [portfolio(0, "manual", many), portfolio(1)] };
    expect(assetsOf(lab)).toHaveLength(MAX_RESEARCH_ASSETS);
    const hasRoom = roomFor(lab, 1);
    expect(hasRoom("yahoo:OTRO", new Set())).toBe(false);
    expect(hasRoom(many[0].id, new Set())).toBe(true);
  });
});

describe("mapHoldings", () => {
  it("pesa por valor en dólares, ordena de mayor a menor y deja afuera el efectivo sin contarlo", () => {
    const out = mapHoldings([holding("GD35D", 1000), holding("AL30D", 3000), holding("USD", 9999, { holdingClass: "cash", feedKey: null })], always, longHistory);
    expect(out).toEqual({ weights: [w("turbonos:bonds:AL30D", 75), w("turbonos:bonds:GD35D", 25)], leftOut: [], coveragePct: 100, mappedNotes: [] });
  });

  it("dice qué quedó afuera y por qué, y cuánto del valor entró", () => {
    const out = mapHoldings(
      [
        holding("AL30D", 600),
        holding("Cocos Ahorro", 400, { holdingClass: "fci", feedKey: null }),
        holding("GGAL", null, { holdingClass: "stock", feedKey: "stocks:GGAL", priceSource: "missing" }),
      ],
      always,
      longHistory
    );
    expect(out.coveragePct).toBeCloseTo(60, 9);
    expect(out.leftOut).toEqual([
      { symbol: "Cocos Ahorro", reason: "los fondos no tienen historia acá" },
      { symbol: "GGAL", reason: "sin precio en dólares" },
    ]);
  });

  it("al llegar al máximo entran los que más pesan", () => {
    const out = mapHoldings([holding("A", 1), holding("B", 3), holding("C", 2)], (_, own) => own.size < 2, longHistory);
    expect(out.weights.map((x) => labelOf(x.id))).toEqual(["B", "C"]);
    expect(out.leftOut).toEqual([{ symbol: "A", reason: `se llegó a ${MAX_RESEARCH_ASSETS} activos` }]);
    expect(out.coveragePct).toBeCloseTo((5 / 6) * 100, 9);
  });

  it("el que no tiene historia no entra ni ocupa un lugar, y el que no se pudo averiguar entra", () => {
    const sessions: Record<string, number | null> = { "bonds:A": 0, "bonds:B": 2, "bonds:C": 60, "bonds:D": null };
    const out = mapHoldings(
      [holding("A", 40), holding("B", 30), holding("C", 20), holding("D", 10)],
      (_, own) => own.size < 2,
      (key) => sessions[key]
    );
    expect(out.weights.map((x) => labelOf(x.id))).toEqual(["C", "D"]);
    expect(out.leftOut).toEqual([
      { symbol: "A", reason: "sin historia de precios" },
      { symbol: "B", reason: "solo 2 ruedas de historia" },
    ]);
    expect(out.coveragePct).toBeCloseTo(30, 9);
  });

  it("mapea CEDEARs y ADRs a Yahoo USD y unifica especies del mismo bono en MEP", () => {
    const sessions: Record<string, number> = { "bonds:AL30D": 500, "bonds:AL30": 500, "bonds:GD35D": 500, "bonds:GD35": 0 };
    const bondUsd: Record<string, `bonds:${string}`> = { AL30: "bonds:AL30D", AL30D: "bonds:AL30D", GD35: "bonds:GD35D" };
    const out = mapHoldings(
      [
        holding("AL30D", 300),
        holding("AL30", 100),
        holding("GD35", 100),
        holding("SPY", 250, { holdingClass: "cedear", feedKey: "cedears:SPY" }),
        holding("TEN", 50, { holdingClass: "cedear", feedKey: "cedears:TEN" }),
        holding("GGAL", 200, { holdingClass: "stock", feedKey: "stocks:GGAL" }),
      ],
      always,
      (k) => sessions[k] ?? 0,
      {
        preferForeignUsd: true,
        resolveBondUsdKey: (sym, fk) => bondUsd[sym] ?? fk,
        resolveYahooSymbol: (cls, sym) => (cls === "cedear" ? (sym === "TEN" ? "TS" : sym) : cls === "stock" && sym === "GGAL" ? "GGAL" : null),
      }
    );
    expect(out.leftOut).toEqual([]);
    expect(out.coveragePct).toBeCloseTo(100, 9);
    expect(out.weights).toEqual([
      w("turbonos:bonds:AL30D", 40),
      w("yahoo:SPY", 25),
      w("yahoo:GGAL", 20),
      w("turbonos:bonds:GD35D", 10),
      w("yahoo:TS", 5),
    ]);
    expect(out.mappedNotes).toEqual([
      "SPY, GGAL y TEN → TS se trajeron desde EE.UU. (Yahoo, con dividendos) para tener historia más larga.",
      "AL30D y AL30 se unificaron en AL30D.",
      "GD35 se mapeó a su especie en dólares GD35D.",
    ]);
  });

  it("permite mantener CEDEARs y acciones en series locales cuando preferForeignUsd es false", () => {
    const out = mapHoldings(
      [holding("SPY", 500, { holdingClass: "cedear", feedKey: "cedears:SPY" }), holding("GGAL", 500, { holdingClass: "stock", feedKey: "stocks:GGAL" })],
      always,
      longHistory,
      { preferForeignUsd: false, resolveYahooSymbol: () => "IGNORED" }
    );
    expect(out.weights).toEqual([w("turbonos:cedears:SPY", 50), w("turbonos:stocks:GGAL", 50)]);
    expect(out.mappedNotes).toEqual([]);
  });

  it("cuenta solo las ruedas con precio y con el dólar que hace falta", () => {
    const history = {
      prices: { "bonds:AL30D": [1, null, 3], "bonds:GD35C": [1, 2, 3], "cedears:C": [1, 2, 3] },
      currency: { "bonds:AL30D": "USD" as const, "bonds:GD35C": "USD" as const, "cedears:C": "ARS" as const },
      fx: { mep: [1000, 1000, 1000], ccl: [null, null, 1100], official: [null, null, null] },
    };
    expect(dollarSessions(history)).toEqual({ "bonds:AL30D": 2, "bonds:GD35C": 1, "cedears:C": 3 });
  });

  it("sin títulos no inventa una cartera", () => {
    expect(mapHoldings([], always, longHistory)).toEqual({ weights: [], leftOut: [], coveragePct: 0, mappedNotes: [] });
  });
});

describe("datos para las solapas", () => {
  it("resolveRangeBounds respeta fechas elegidas y rangos relativos", () => {
    const dates = ["2025-12-16", "2026-12-17"];
    expect(resolveRangeBounds({ range: "all", customFrom: "2026-01-01", customTo: "2026-06-01" }, dates)).toEqual({});
    expect(resolveRangeBounds({ range: "custom", customFrom: "2026-01-01", customTo: "2026-06-01" }, dates)).toEqual({
      from: "2026-01-01",
      to: "2026-06-01",
    });
    expect(resolveRangeBounds({ range: "1", customFrom: "", customTo: "" }, dates)).toEqual({ from: "2025-12-16" });
  });
  it("un año va entero: arranca en la rueda de esa fecha o en la anterior", () => {
    const dates = ["2025-12-12", "2025-12-16", "2025-12-18", "2026-12-17"];
    expect(rangeStart("all", dates)).toBeUndefined();
    expect(rangeStart("1", dates)).toBe("2025-12-16");
    // Con menos historia que la pedida va toda.
    expect(rangeStart("5", dates)).toBeUndefined();
    expect(rangeStart("1", [])).toBeUndefined();
    expect(rangeStart("1", ["2027-02-26", "2027-03-01", "2028-02-29"])).toBe("2027-02-26");
  });

  it("toma las mismas ruedas con otros activos y no simula si falta uno", () => {
    const s = (id: string, values: number[]) => ({ id: id as ResearchAssetId, dates: ["2026-01-05", "2026-01-06", "2026-01-07"], values });
    const dataset = alignSeries([s("yahoo:A", [1, 2, 3]), s("yahoo:B", [4, 5, 6])]);
    expect(pickAssets(dataset, ["yahoo:B"])).toMatchObject({ assetIds: ["yahoo:B"], returns: [dataset.returns[1]], dates: dataset.dates });
    expect(pickAssets(dataset, ["yahoo:C"])).toBeNull();
    const lab = initialLab();
    expect(runBacktest(dataset, specOf(lab.portfolios[0], lab.settings), { riskFreeAnnual: 0.04 })).toBeNull();
  });

  it("la TIR en dólares va en fracción y por cada especie; la de un bono en pesos no va", () => {
    const v = (ticker: string, displayCurrency: "ARS" | "USD", impliedTEA: number | null) =>
      ({ bond: { ticker, tickerMEP: `${ticker}D`, tickerCCL: `${ticker}C` }, displayCurrency, impliedTEA }) as BondValuation;
    expect(dollarYields([v("AL30", "USD", 9), v("T30J7", "ARS", 30), v("GD35", "USD", null)])).toEqual({
      "turbonos:bonds:AL30": 0.09,
      "turbonos:bonds:AL30D": 0.09,
      "turbonos:bonds:AL30C": 0.09,
    });
  });

  it("agrupa para los topes y no adivina un símbolo que no conoce", () => {
    expect(groupOf("yahoo:SPY")).toBe("equity");
    expect(groupOf("yahoo:TLT")).toBe("bonds");
    expect(groupOf("yahoo:GLD")).toBe("commodity");
    expect(groupOf("yahoo:YPF")).toBe("argentina");
    expect(groupOf("turbonos:cedears:AAPL")).toBe("equity");
    expect(groupOf("yahoo:RARO")).toBeNull();
  });

  it("el gráfico conserva la primera y la última rueda", () => {
    expect(sampleIndexes(3)).toEqual([0, 1, 2]);
    const at = sampleIndexes(6000);
    expect(at.length).toBeLessThanOrEqual(502);
    expect([at[0], at.at(-1)]).toEqual([0, 5999]);
  });

  it("etiqueta cash:USD como efectivo al 0%", () => {
    expect(labelOf("cash:USD")).toBe("Efectivo US$ (0%)");
  });

  it("arma libros Excel multi-hoja válidos con porcentajes en puntos", () => {
    const dates = Array.from({ length: 120 }, (_, i) => {
      const d = new Date(Date.UTC(2025, 0, 1 + i * 2));
      return d.toISOString().slice(0, 10);
    });
    const dataset = alignSeries([
      { id: "yahoo:SPY", dates, values: dates.map((_, i) => 100 * 1.001 ** i) },
      { id: "yahoo:AGG", dates, values: dates.map((_, i) => 100 * 1.0002 ** i) },
    ]);
    const lab = initialLab();
    const spec = specOf(lab.portfolios[0], lab.settings);
    const bt = runBacktest(dataset, spec, { riskFreeAnnual: 0.04 })!;
    const resSheets = buildResearchWorkbookSheets({
      runs: [{ name: "60/40", result: bt }],
      activeName: "60/40",
      activeResult: bt,
      benchmark: null,
      settings: lab.settings,
      riskFree: { annualRate: 0.04, label: "UST 3M", asOfDate: "2026-12-24", source: "US_TREASURY_OFFICIAL" },
      dataset,
    });
    expect(resSheets.map((s) => s.name)).toEqual(["Resumen", "Pesos y atribución", "Evolución", "Retornos mensuales", "Crisis"]);
    const rfCell = resSheets[0].rows[8][1];
    expect(rfCell).toEqual({ value: 4, format: "pct" });
    const resZip = writeXlsx(resSheets);
    expect([resZip[0], resZip[1], resZip[2], resZip[3]]).toEqual([0x50, 0x4b, 0x03, 0x04]);

    const cmp = buildStrategyComparison({
      dataset,
      config: { ...DEFAULT_STRATEGY_CONFIG, kind: "momentum", momentumLookback: 20, momentumTopK: 1, rebalanceFreq: "monthly" },
      capital: { initialCapital: 10_000, periodicContribution: 0, contributionFreq: "none", transactionCostBps: 10, annualFeeBps: 0 },
      riskFreeAnnual: 0.04,
      activeSpec: spec,
    })!;
    const stratSheets = buildStrategyWorkbookSheets({
      comparison: cmp,
      strategyLabel: "Momentum",
      activeName: "60/40",
      benchmarkLabel: null,
      settings: lab.settings,
      riskFree: { annualRate: 0.04, label: "UST 3M", asOfDate: "2026-12-24", source: "US_TREASURY_OFFICIAL" },
    });
    expect(stratSheets.map((s) => s.name)).toEqual(["Resumen OOS", "Evolución OOS", "Atribución", "Rebalanceos"]);
    const stratZip = writeXlsx(stratSheets);
    expect([stratZip[0], stratZip[1], stratZip[2], stratZip[3]]).toEqual([0x50, 0x4b, 0x03, 0x04]);
  });
});

describe("alignActivePortfolio", () => {
  const makeDates = (startYear: number, count: number) =>
    Array.from({ length: count }, (_, i) => new Date(Date.UTC(startYear, 0, 1 + i)).toISOString().slice(0, 10));
  const seriesOf = (id: ResearchAssetId, dates: string[], growth = 1.001) => ({
    id,
    dates,
    values: dates.map((_, i) => 100 * growth ** i),
  });
  const portfolio = (weights: LabPortfolio["weights"]): LabPortfolio => ({
    slot: 0,
    name: "Activa",
    weights,
    rebalance: "quarterly",
    origin: "manual",
  });

  it("no se deja recortar por un activo corto de otra cartera", () => {
    const longDates = makeDates(2020, 400);
    const shortDates = longDates.slice(-50);
    const seriesById = {
      "yahoo:SPY": seriesOf("yahoo:SPY", longDates),
      "yahoo:IEF": seriesOf("yahoo:IEF", longDates, 1.0002),
      "yahoo:DBC": seriesOf("yahoo:DBC", shortDates, 1.0003),
    };
    const out = alignActivePortfolio(
      portfolio([w("yahoo:SPY", 60), w("yahoo:IEF", 40)]),
      { benchmark: "yahoo:SPY", range: "all", customFrom: "", customTo: "" },
      seriesById
    )!;
    expect(out.activeDataset.effectiveStartDate).toBe(longDates[0]);
    expect(out.activeDataset.tradingDays).toBe(400);
    expect(out.activeDataset.assetIds).toEqual(["yahoo:SPY", "yahoo:IEF"]);
  });

  it("aplica range sobre las fechas propias de la cartera activa", () => {
    const dates = makeDates(2022, 900);
    const seriesById = {
      "yahoo:SPY": seriesOf("yahoo:SPY", dates),
      "yahoo:AGG": seriesOf("yahoo:AGG", dates, 1.0001),
    };
    const oneYear = alignActivePortfolio(
      portfolio([w("yahoo:SPY", 50), w("yahoo:AGG", 50)]),
      { benchmark: null, range: "1", customFrom: "", customTo: "" },
      seriesById
    )!;
    const custom = alignActivePortfolio(
      portfolio([w("yahoo:SPY", 50), w("yahoo:AGG", 50)]),
      { benchmark: null, range: "custom", customFrom: dates[100], customTo: dates[150] },
      seriesById
    )!;
    expect(oneYear.activeDataset.tradingDays).toBeLessThan(dates.length);
    expect(oneYear.activeDataset.effectiveStartDate! >= dates[dates.length - 367]).toBe(true);
    expect(custom.activeDataset.effectiveStartDate).toBe(dates[100]);
    expect(custom.activeDataset.effectiveEndDate).toBe(dates[150]);
  });

  it("alinea el benchmark en las mismas ruedas o devuelve null si falta", () => {
    const dates = makeDates(2021, 300);
    const benchDates = dates.slice(20);
    const seriesById = {
      "yahoo:IEF": seriesOf("yahoo:IEF", dates, 1.0002),
      "yahoo:GLD": seriesOf("yahoo:GLD", dates, 1.0004),
      "yahoo:SPY": seriesOf("yahoo:SPY", benchDates, 1.0006),
    };
    const withBench = alignActivePortfolio(
      portfolio([w("yahoo:IEF", 50), w("yahoo:GLD", 50)]),
      { benchmark: "yahoo:SPY", range: "all", customFrom: "", customTo: "" },
      seriesById
    )!;
    expect(withBench.benchmarkDataset).not.toBeNull();
    expect(withBench.benchmarkDataset!.dates).toEqual(withBench.activeDataset.dates);
    expect(withBench.activeDataset.effectiveStartDate).toBe(benchDates[0]);

    const withoutBench = alignActivePortfolio(
      portfolio([w("yahoo:IEF", 50), w("yahoo:GLD", 50)]),
      { benchmark: null, range: "all", customFrom: "", customTo: "" },
      seriesById
    )!;
    expect(withoutBench.benchmarkDataset).toBeNull();
    expect(withoutBench.activeDataset.effectiveStartDate).toBe(dates[0]);
  });

  it("incluye candidatos en 0% con historia y devuelve null si falta un activo con peso", () => {
    const dates = makeDates(2023, 120);
    const seriesById = {
      "yahoo:SPY": seriesOf("yahoo:SPY", dates),
      "yahoo:GLD": seriesOf("yahoo:GLD", dates, 1.0003),
    };
    const withCandidate = alignActivePortfolio(
      portfolio([w("yahoo:SPY", 100), w("yahoo:GLD", 0)]),
      { benchmark: null, range: "all", customFrom: "", customTo: "" },
      seriesById
    )!;
    expect(withCandidate.activeDataset.assetIds).toEqual(["yahoo:SPY", "yahoo:GLD"]);

    const missingHeld = alignActivePortfolio(
      portfolio([w("yahoo:SPY", 60), w("yahoo:MISSING", 40)]),
      { benchmark: null, range: "all", customFrom: "", customTo: "" },
      seriesById
    );
    expect(missingHeld).toBeNull();
  });
});

