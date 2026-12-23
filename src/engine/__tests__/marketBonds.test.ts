import { describe, expect, it } from "vitest";
import close from "./fixtures/close_2026-12-18.json";
import { ELECTION } from "@/data/macro/election";
import { readElection } from "@/engine/macro/election";
import { buildBondRows, previousClose, withPaidCoupons, type BondRowId } from "@/engine/macro/marketBonds";
import { usdYieldAtDate } from "@/engine/relativeValueEngine";
import { valuateCatalog } from "@/engine/dcfEngine";
import { subArgSessions } from "@/lib/calendarAR";
import { buildQuoteQualityMap } from "@/lib/quoteMid";
import type { HistoricalPoint, MarketQuote } from "@/types/turbonos";
import { CATALOG, FAIR_DATE, FAIR_REM, buildFairMarket, runModel } from "./helpers/fairMarket";
import { plain } from "./helpers/macroFixture";

type Input = Parameters<typeof buildBondRows>[0];
type Table = Record<string, [price: number, published: number]>;

const { mids, truth } = buildFairMarket({ spreadBps: 200 });
const familyByTicker = Object.fromEntries(CATALOG.flatMap((b) => [b.ticker, b.tickerMEP, b.tickerCCL].flatMap((tk) => (tk ? [[tk, b.type]] : []))));
const bondOf = (ticker: string) => CATALOG.find((b) => b.ticker === ticker)!;

function inputFor(prices: Record<string, number>, edits: Record<string, Partial<MarketQuote>> = {}, date = FAIR_DATE): Input {
  const quotes: Record<string, MarketQuote> = {};
  for (const [ticker, p] of Object.entries(prices)) {
    quotes[ticker] = { ticker, bid: p * 0.9995, ask: p * 1.0005, mid: p, last: p, volume: 1e9, operationsCount: 500, pctChange: 0, ...edits[ticker] };
  }
  const quality = buildQuoteQualityMap({ quotes, familyByTicker, marketSession: "OPEN" });
  const scenario = { ...truth, discountCurveMode: "market_curve" as const };
  return {
    todayISO: date,
    session: { date, open: true },
    quotes,
    quality,
    rem: FAIR_REM,
    scenario,
    history: {},
    valuations: valuateCatalog({
      catalog: CATALOG, rem: FAIR_REM, globalScenario: scenario, overridesByTicker: {}, quotes, priceMode: "mid",
      valuationDateISO: date, usdPriceBasis: "ccl", quoteQualityByTicker: quality,
    }).filter((v) => v.projectedFlows.length > 0),
  };
}
const rowsOf = (input: Input) => new Map(buildBondRows(input).map((r) => [r.id, r]));
const base = inputFor(mids);
const rows = rowsOf(base);
const row = (id: BondRowId, input = base) => rowsOf(input).get(id)!;
const stored = (date: string, price: number, yieldPct: number | null = null): HistoricalPoint => ({ date, price, yieldPct, spreadVsCurveBps: null, volumeArsM: null, isReal: true });

describe("qué bonos van", () => {
  it("los extremos de la tasa fija, un CER de cada lado del voto, dos Globales y la forward", () => {
    expect([...rows.values()].map((r) => [r.id, r.label])).toEqual([
      ["fija-corta", "S29E7"],
      ["fija-larga", "S31G7"],
      ["cer-corto", "TZXS7"],
      ["cer-largo", "TZXD7"],
      ["gd30", "GD30"],
      ["gd35", "GD35"],
      ["forward-eleccion", "AO27 a AO28"],
    ]);
  });

  it("una Lecap que está por vencer deja su lugar a la que sigue", () => {
    const later = inputFor(mids, {}, "2027-01-04");
    expect(row("fija-corta", later).label).not.toBe("S29E7");
    expect(later.valuations.find((v) => v.bond.ticker === row("fija-corta", later).label)!.daysToMaturity).toBeGreaterThanOrEqual(30);
  });

  it("después del balotaje no hay forward, y los CER pasan a ser el corto y el largo", () => {
    const after = rowsOf({ ...base, todayISO: "2027-11-22" });
    expect(after.has("forward-eleccion")).toBe(false);
    expect([after.get("cer-corto")!.note, after.get("cer-largo")!.note]).toEqual(["CER corto", "CER largo"]);
    expect(ELECTION.runoff < "2027-11-22").toBe(true);
  });

  it("si no llegó ningún precio, van los mismos bonos con el último cierre guardado y su fecha", () => {
    const none = rowsOf({ ...inputFor({}), history: { S29E7: [stored("2026-12-21", 109, 2.05)] } });
    expect([...none.values()].map((r) => r.id)).toEqual([...rows.keys()]);
    expect(none.get("fija-corta")).toMatchObject({ label: "S29E7", value: "2,05%", when: "21/12" });
    expect(none.get("cer-corto")).toMatchObject({ value: null, when: "Sin dato" });
  });

  it("un bono que no cotiza no reemplaza a los que sí", () => {
    const rest = Object.fromEntries(Object.entries(mids).filter(([ticker]) => ticker !== "S31G7"));
    expect(row("fija-larga", inputFor(rest)).label).not.toBe("S31G7");
  });
});

describe("tasa de cada bono", () => {
  it("con los cierres del 18/12/2026, son las que publica 1816", () => {
    const tables = close as unknown as Record<"fixed" | "cer" | "usd", Table>;
    const prices: Record<string, number> = {};
    for (const [tk, [p]] of [...Object.entries(tables.fixed), ...Object.entries(tables.cer)]) prices[tk] = p;
    for (const [tk, [p]] of Object.entries(tables.usd)) if (bondOf(tk)?.tickerMEP) prices[bondOf(tk).tickerMEP!] = p;
    const at = rowsOf(inputFor(prices, {}, close.date));
    const published: Array<[BondRowId, number]> = [
      ["fija-corta", tables.fixed.S29E7[1]],
      ["fija-larga", tables.fixed.S31G7[1]],
      ["gd30", tables.usd.GD30[1]],
      ["gd35", tables.usd.GD35[1]],
    ];
    for (const [id, theirs] of published) expect(Math.abs(at.get(id)!.numbers.value! - theirs) * 100, id).toBeLessThan(1);
  });

  it("los Globales van en MEP aunque la app esté mirando el cable, con la misma TIR que Monitoreo en MEP", () => {
    const moved = inputFor({ ...mids, GD30C: mids.GD30C * 0.95 });
    const mep = valuateCatalog({
      catalog: [bondOf("GD30")], rem: base.rem, globalScenario: base.scenario, overridesByTicker: {}, quotes: moved.quotes, priceMode: "mid",
      valuationDateISO: FAIR_DATE, usdPriceBasis: "mep",
    })[0];
    expect(row("gd30", moved).numbers.value).toBeCloseTo(mep.impliedTEA!, 6);
  });

  it("la forward es la del panel de la elección", () => {
    const { byTicker } = runModel(mids);
    const reading = readElection({ todayISO: FAIR_DATE, valuations: Object.values(byTicker), quotes: base.quotes, futures: [], spot: 1628, settlementISO: "2026-12-23" })!;
    expect(rows.get("forward-eleccion")!.numbers.value).toBeCloseTo(reading.markets.find((m) => m.id === "mep")!.crossing!.ratePct, 6);
  });

  it("un precio que no sirve para la curva no se muestra", () => {
    const wide = inputFor(mids, { GD30D: { bid: mids.GD30D * 0.8, ask: mids.GD30D * 1.2 } });
    expect(row("gd30", wide)).toMatchObject({ value: null, when: "Sin dato" });
    expect(row("gd30", { ...wide, history: { GD30: [stored("2026-12-21", 54.87)] } })).toMatchObject({ when: "21/12" });
  });
});

describe("cambio de la rueda", () => {
  const previousISO = subArgSessions(FAIR_DATE, 1);

  it("mide el cierre anterior con la liquidación de su rueda: si la tasa no cambia, no hay cambio aunque el precio suba", () => {
    // Las Lecaps valen lo que descuenta la misma tasa un día antes, así que hoy cotizan más caras.
    const v = base.valuations.find((x) => x.bond.ticker === "S31G7")!;
    const daily = Math.pow(1 + v.impliedTEA! / 100, 1 / 365);
    const day = inputFor(mids, { S31G7: { pctChange: (daily - 1) * 100 } });
    expect(Math.abs(row("fija-larga", day).numbers.moves[1]!)).toBeLessThan(0.01);
    expect(Math.abs(row("fija-larga").numbers.moves[1]!)).toBeGreaterThan(0.5);
  });

  it("en los Globales es la TIR de ahora menos la del cierre anterior, en puntos básicos", () => {
    const up = inputFor(mids, { GD30D: { pctChange: 1 } });
    const before = usdYieldAtDate(bondOf("GD30"), previousISO, mids.GD30D / 1.01)!;
    const { numbers, moves } = row("gd30", up);
    expect(numbers.moves[1]).toBeCloseTo((numbers.value! - before) * 100, 6);
    expect(plain(moves[1]!.text)).toBe(`-${Math.abs(Math.round(numbers.moves[1]!))} pb`);
  });

  it("en la forward se mueven los dos bonos: si sube el largo, baja", () => {
    const flat = row("forward-eleccion").numbers.moves[1]!;
    expect(row("forward-eleccion", inputFor(mids, { AO28D: { pctChange: 1 } })).numbers.moves[1]!).toBeLessThan(flat - 50);
    expect(row("forward-eleccion", inputFor(mids, { AO27D: { pctChange: 1 } })).numbers.moves[1]!).toBeGreaterThan(flat + 50);
  });

  it("sin operar en la rueda no hay cambio: la variación que informan es la de otro día", () => {
    expect(previousClose({ last: 100, volume: 0, pctChange: 2 } as MarketQuote)).toBeNull();
    expect(previousClose({ last: 100, volume: 5, pctChange: null } as MarketQuote)).toBeNull();
    expect(previousClose({ last: 102, volume: 5, pctChange: 2 } as MarketQuote)).toBeCloseTo(100, 10);
    const idle = inputFor(mids, { GD30D: { volume: 0, pctChange: 2 }, AO28D: { volume: 0, pctChange: 2 } });
    expect([row("gd30", idle).moves[1], row("forward-eleccion", idle).moves[1]]).toEqual([null, null]);
  });
});

describe("cambios con lo guardado", () => {
  it("5 ruedas contra la tasa guardada, y sin historia no hay nada", () => {
    const from = subArgSessions(FAIR_DATE, 5);
    const now = rows.get("cer-corto")!.numbers.value!;
    const saved = row("cer-corto", { ...base, history: { TZXS7: [stored(from, 100, now + 0.3)] } });
    expect(saved.numbers.moves[5]).toBeCloseTo(-30, 6);
    expect(plain(saved.moves[5]!.text)).toBe("-30 pb");
    expect(saved.range).toBeNull();
    expect([rows.get("cer-corto")!.moves[5], rows.get("cer-corto")!.moves[20]]).toEqual([null, null]);
  });

  it("no usa el punto en vivo del servidor ni el cierre de la misma rueda", () => {
    const history = { TZXS7: [{ ...stored(subArgSessions(FAIR_DATE, 5), 100, 50), isReal: false }, stored(FAIR_DATE, 100, 60)] };
    expect(row("cer-corto", { ...base, history }).points).toHaveLength(1);
  });

  it("en los Globales vuelve a medir la TIR desde el precio, y con un año da rango", () => {
    const dates = Array.from({ length: 230 }, (_, i) => subArgSessions(FAIR_DATE, 230 - i));
    const gd30 = row("gd30", { ...base, history: { GD30: dates.map((d, i) => stored(d, 60 + (i % 7))) } });
    expect(gd30.points).toHaveLength(231);
    expect(gd30.points[3][1]).toBeCloseTo(usdYieldAtDate(bondOf("GD30"), dates[3], 63)!, 8);
    expect(gd30.range).not.toBeNull();
  });
});

describe("cupones ya pagados", () => {
  it("vuelve a poner los que el catálogo todavía tiene", () => {
    for (const ticker of ["AO27", "AO28"]) {
      const bond = bondOf(ticker);
      const cut = { ...bond, cashflows: bond.cashflows.slice(4) };
      const back = withPaidCoupons(cut, bond.cashflows[0].date).cashflows;
      expect(back.map((f) => [f.date, f.amount]), ticker).toEqual(bond.cashflows.map((f) => [f.date, f.amount]));
    }
    expect(withPaidCoupons(bondOf("GD30"), "2020-01-01")).toBe(bondOf("GD30"));
  });

  it("sin ellos, la forward de una rueda anterior al cupón sería otra o no saldría", () => {
    const date = subArgSessions(FAIR_DATE, 20);
    const history = { AO27: [stored(date, 103)], AO28: [stored(date, 85)] };
    const saved = row("forward-eleccion", { ...base, history });
    expect(saved.points).toHaveLength(2);
    expect(saved.moves[20]).not.toBeNull();
  });
});
