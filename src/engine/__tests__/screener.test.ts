import { describe, expect, it } from "vitest";
import { SCREENER_COLUMNS } from "@/components/equity/screenerSpec";
import { buildCapitalStructure } from "@/engine/equity/capitalStructure";
import { buildEquityRows } from "@/engine/equity/equityRows";
import { buildFreeCashFlow, buildRoic } from "@/engine/equity/freeCashFlow";
import { returnOnEquityPct } from "@/engine/equity/bankMetrics";
import {
  activeMetrics,
  buildScreenerRows,
  crossedMetrics,
  NO_BALANCE,
  NO_FILTERS,
  screen,
  SCREENER_METRICS,
  sortScreener,
  type ScreenerInput,
  type ScreenerMetric,
  type ScreenerRow,
} from "@/engine/equity/screener";
import type { YearDividends } from "@/engine/equity/totalReturn";
import { stockListing } from "@/lib/equity/catalog";
import { usCompanyOf } from "@/lib/equity/companies";
import { companyDataOf } from "@/lib/equity/companyData";
import { fundamentalsOf } from "@/lib/equity/fundamentals";
import { screenerResponse } from "@/lib/equity/screener";
import type { EquityList } from "@/types/equity";
import { panelOf, quoteOf } from "./equityFixtures";

const SESSION = "2026-12-23";
const CCL = 1757;
const data = screenerResponse();
const papersOf = (list: EquityList, symbols: string[], pctChange = 1) =>
  buildEquityRows({
    list,
    panel: panelOf(symbols.map((s) => quoteOf(s, { last: 5000, volume: 1000, pctChange })), { list }),
    history: null,
    currency: "ARS",
    fx: { mep: CCL, ccl: CCL },
    sessionISO: SESSION,
    isOpen: false,
    elapsed: 1,
  });
const NONE: YearDividends = { count: 0, paid: 0, leftOut: 0 };
const build = (extra: Partial<ScreenerInput> = {}) =>
  buildScreenerRows({
    papers: [...papersOf("stocks", ["GGAL", "YPFD", "MOLI"]), ...papersOf("cedears", ["AAPL", "SPY"])],
    data,
    quotes: {},
    newYork: { AAPL: { symbol: "AAPL", last: 250, pctChange: null } },
    ccl: CCL,
    sessionISO: SESSION,
    dividendsOf: () => NONE,
    ...extra,
  });
const rows = build();
const row = (symbol: string, from: readonly ScreenerRow[] = rows) => from.find((r) => r.paper.symbol === symbol)!;

describe("los datos que manda el servidor", () => {
  it("cada empresa va una vez, con dos cierres como mucho, y lo que falta dice por qué", () => {
    expect(new Set(data.companies.map((c) => `${c.list}:${c.symbol}`)).size).toBe(data.companies.length);
    expect(data.companies.length).toBeGreaterThan(300);
    for (const { symbol, accounts, freeCashFlow, roic } of data.companies) {
      expect([symbol, accounts.points.length <= 2, accounts.latest !== null]).toEqual([symbol, true, true]);
      for (const { value, why } of [freeCashFlow, roic]) expect([symbol, (value === null) === (why !== null)]).toEqual([symbol, true]);
    }
  });
});

describe("los números son los de la ficha", () => {
  it.each(["GGAL", "YPFD"])("%s", (symbol) => {
    const { model, nominalValue } = stockListing(symbol)!;
    const full = fundamentalsOf(symbol)!;
    const { priceDate } = row(symbol).paper;
    const structure = buildCapitalStructure(full, { model, nominalValue: nominalValue! }, { priceArs: 5000, priceISO: priceDate, ccl: CCL })!;
    const { metrics } = row(symbol);
    expect([metrics.pe.value, metrics.pb.value, metrics.evEbitda.value]).toEqual([structure.multiples.pe.value, structure.multiples.pb.value, structure.multiples.evEbitda.value]);
    expect(metrics.roe.value).toBe(returnOnEquityPct(full));
    expect(metrics.roic.value).toBe(buildRoic(full, model)?.now.roicPct ?? null);
  });

  it("el flujo libre de un CEDEAR va sobre el valor de mercado en Nueva York", () => {
    const accounts = companyDataOf({ list: "cedears", symbol: "AAPL" }).us!;
    const { model } = usCompanyOf("cedears", "AAPL")!;
    const { structure, metrics } = row("AAPL");
    expect(metrics.fcfYield.value).toBeCloseTo((buildFreeCashFlow(accounts, model)!.now.value! / structure!.marketCap!) * 100, 8);
  });

  it("todo lo que falta dice por qué, y los ETF no están", () => {
    for (const { paper, metrics } of rows) {
      for (const key of SCREENER_METRICS) expect([paper.symbol, key, (metrics[key].value === null) === (metrics[key].why !== null)]).toEqual([paper.symbol, key, true]);
    }
    expect(row("SPY")).toBeUndefined();
    expect(row("MOLI").metrics.pe).toEqual({ value: null, why: NO_BALANCE });
    expect(SCREENER_COLUMNS.map((c) => c.key).sort()).toEqual([...SCREENER_METRICS].sort());
  });
});

describe("dividendos de una acción", () => {
  const yieldOf = (year: YearDividends | null, extra: Partial<ScreenerInput> = {}) => row("GGAL", build({ papers: papersOf("stocks", ["GGAL"]), dividendsOf: () => year, ...extra })).metrics.dividendYield;
  const quotes = (pctChange: number) => ({ GGAL: quoteOf("GGAL", { last: 5000, pctChange }) });

  it("es lo pagado sobre el precio, y con un pago sin confirmar no se calcula", () => {
    expect(yieldOf({ count: 1, paid: 250, leftOut: 0 }).value).toBe(5);
    expect(yieldOf({ count: 1, paid: 250, leftOut: 1 }).value).toBeNull();
    expect(yieldOf(null).value).toBeNull();
  });

  it("contra un precio sin fecha que no se mueve no se calcula", () => {
    const papers = papersOf("stocks", ["GGAL"]).map((p) => ({ ...p, priceDate: null }));
    expect(yieldOf({ count: 1, paid: 250, leftOut: 0 }, { papers, quotes: quotes(0) }).value).toBeNull();
    expect(yieldOf({ count: 1, paid: 250, leftOut: 0 }, { papers, quotes: quotes(0.8) }).value).toBe(5);
  });
});

describe("filtros", () => {
  const fake = (symbol: string, values: Partial<Record<ScreenerMetric, number>>, extra: Partial<ScreenerRow> = {}): ScreenerRow => {
    const metrics = Object.fromEntries(SCREENER_METRICS.map((k) => [k, k in values ? { value: values[k]!, why: null } : { value: null, why: "Falta." }])) as ScreenerRow["metrics"];
    return { ...row("GGAL"), key: `stocks:${symbol}`, paper: { ...row("GGAL").paper, symbol }, metrics, ...extra };
  };
  const list = [fake("A", { pe: 5, roe: 20 }), fake("B", { pe: 10 }), fake("C", { pe: 12, roe: 30 }), fake("D", { roe: 40 }), fake("E", {}, { base: null })];
  const symbols = (r: readonly ScreenerRow[]) => r.map((x) => x.paper.symbol);

  it("al que le falta un dato pedido no se lo descarta, salvo que otro ya lo deje afuera", () => {
    const { matches, unknown, excluded } = screen(list, { ...NO_FILTERS, ranges: { pe: { max: 10 }, roe: { min: 10 } } });
    expect([symbols(matches), symbols(unknown), excluded]).toEqual([["A"], ["B", "D", "E"], 1]);
  });

  it("los extremos entran, y sin filtros están todos", () => {
    expect(symbols(screen(list, { ...NO_FILTERS, ranges: { pe: { min: 5, max: 10 } } }).matches)).toEqual(["A", "B"]);
    expect(screen(list, NO_FILTERS)).toMatchObject({ unknown: [], excluded: 0 });
    expect(screen(list, NO_FILTERS).matches).toHaveLength(5);
  });

  it("tipo, sector y moneda del balance", () => {
    expect(screen(rows, { ...NO_FILTERS, list: "cedears" }).matches.map((r) => r.paper.symbol)).toEqual(["AAPL"]);
    expect(symbols(screen(rows, { ...NO_FILTERS, sector: "Energía" }).matches)).toEqual(["YPFD"]);
    const inPesos = screen(rows, { ...NO_FILTERS, base: "ARS" });
    expect([symbols(inPesos.matches), symbols(inPesos.unknown)]).toEqual([["GGAL"], ["MOLI"]]);
  });

  it("avisa un mínimo más alto que el máximo e ignora un filtro vacío", () => {
    const filters = { ...NO_FILTERS, ranges: { pe: { min: 10, max: 5 }, roe: {}, pb: { min: 0 } } };
    expect(crossedMetrics(filters)).toEqual(["pe"]);
    expect(activeMetrics(filters)).toEqual(["pe", "pb"]);
  });

  it("lo que no tiene el dato queda al final en los dos sentidos", () => {
    expect(symbols(sortScreener(list, { key: "pe", desc: true }))).toEqual(["C", "B", "A", "D", "E"]);
    expect(symbols(sortScreener(list, { key: "pe", desc: false }))).toEqual(["A", "B", "C", "D", "E"]);
    expect(symbols(sortScreener(list, { key: "symbol", desc: true }))).toEqual(["E", "D", "C", "B", "A"]);
  });
});
