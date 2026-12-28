import { describe, expect, it } from "vitest";
import { buildFuturesCurve } from "@/engine/futures/curve";
import catalogFile from "@/data/bonds_catalog.json";
import { ELECTION } from "@/data/macro/election";
import remFile from "@/data/rem_defaults.json";
import { NEXT_GOVERNMENT_DATE } from "@/engine/argLawCurve";
import { buildDiscountTermStructure } from "@/engine/curveEngine";
import { createGlobalFromRem, diffCalendarDays, valuateCatalog } from "@/engine/dcfEngine";
import { forwardRates, readElection, THIN_USD, type ElectionMarketId } from "@/engine/macro/election";
import { getSessionElapsedAR } from "@/lib/calendarAR";
import { buildQuoteQualityMap } from "@/lib/quoteMid";
import type { BondCatalogItem, MarketQuote, RemDefaults, RofexFutureQuote } from "@/types/turbonos";
import close from "./fixtures/close_2026-12-18.json";

const catalog = (catalogFile as unknown as { bonds: BondCatalogItem[] }).bonds;
const rem = remFile as unknown as RemDefaults;
const DATE = close.date;
const SETTLEMENT = "2026-12-21";
const SPOT = 1628;
type Table = Record<string, [price: number, published: number]>;
const tables = close as unknown as Record<"fixed" | "cer" | "dl" | "usd", Table>;

/** Cierres del 18/12/2026 publicados por 1816 (vía Petrini Valores), con puntas de 0,1% a cada lado. */
const HALF_SPREAD = 0.001;
const quote = (ticker: string, p: number): MarketQuote =>
  ({ ticker, bid: p * (1 - HALF_SPREAD), ask: p * (1 + HALF_SPREAD), last: p, mid: p, volume: 1e10, pctChange: 0 }) as MarketQuote;
const QUOTES: Record<string, MarketQuote> = {};
for (const k of ["fixed", "cer", "dl"] as const) for (const [tk, [p]] of Object.entries(tables[k])) QUOTES[tk] = quote(tk, p);
for (const [tk, [p]] of Object.entries(tables.usd)) {
  const mep = catalog.find((b) => b.ticker === tk)?.tickerMEP;
  if (mep) QUOTES[mep] = quote(mep, p);
}

const scenario = { ...createGlobalFromRem(rem), discountCurveMode: "market_curve" as const };
const familyByTicker = Object.fromEntries(catalog.flatMap((b) => [b.ticker, b.tickerMEP, b.tickerCCL].flatMap((tk) => (tk ? [[tk, b.type]] : []))));
const valuate = (quotes: Record<string, MarketQuote>) =>
  valuateCatalog({
    // Con la rueda cerrada: si no, el resultado depende de la hora en que corren los tests.
    quoteQualityByTicker: buildQuoteQualityMap({ quotes, familyByTicker, marketSession: "CLOSED" }),
    catalog,
    rem,
    globalScenario: scenario,
    overridesByTicker: {},
    quotes,
    priceMode: "mid",
    valuationDateISO: DATE,
    usdPriceBasis: "mep",
    discountCurve: buildDiscountTermStructure({ catalog, quotes, rem, scenario, valuationDateISO: DATE, usdPriceBasis: "mep" }),
  });
const VALUATIONS = valuate(QUOTES);

/** Contratos de prueba: 2% por mes hasta septiembre de 2027 y 4% por mes después. */
const MONTH = 365 / 12;
const LAST_BEFORE = diffCalendarDays(SETTLEMENT, "2027-09-30");
const FUTURES: RofexFutureQuote[] = ["2027-06-30", "2027-09-30", "2027-10-29", "2027-11-30"].map((maturityDate) => {
  const days = diffCalendarDays(SETTLEMENT, maturityDate);
  const price = SPOT * Math.pow(1.02, Math.min(days, LAST_BEFORE) / MONTH) * Math.pow(1.04, Math.max(0, days - LAST_BEFORE) / MONTH);
  return { symbol: maturityDate, maturityDate, settlement: price, bid: null, ask: null, last: price };
});

const read = (overrides: Partial<Parameters<typeof readElection>[0]> = {}) =>
  readElection({ todayISO: DATE, valuations: VALUATIONS, quotes: QUOTES, futures: buildFuturesCurve({ futures: FUTURES, spot: SPOT, priceDateISO: SETTLEMENT }), spot: SPOT, settlementISO: SETTLEMENT, ...overrides });
const market = (id: ElectionMarketId, overrides: Parameters<typeof read>[0] = {}) => read(overrides)!.markets.find((m) => m.id === id)!;
const ends = (id: ElectionMarketId, overrides: Parameters<typeof read>[0] = {}) => {
  const { before, crossing, after } = market(id, overrides);
  return [before, crossing, after].map((s) => (s ? [s.from?.label ?? "hoy", s.to.label] : null));
};

describe("tasa de cada tramo", () => {
  const zero = (days: number, tea: number) => ({ days, flows: [{ daysFromSettlement: days, nominalAmount: 100 }], price: 100 * Math.pow(1 + tea / 100, -days / 365) });

  it("sin cupones es la forward de siempre", () => {
    const [first, second] = forwardRates([zero(280, 7), zero(360, 10)]);
    expect(first).toBeCloseTo(7, 8);
    expect(second).toBeCloseTo((Math.pow(Math.pow(1.1, 360 / 365) / Math.pow(1.07, 280 / 365), 365 / 80) - 1) * 100, 8);
  });

  it("con la misma tasa a todos los plazos, todos los tramos pagan eso", () => {
    const coupons = [180, 360, 540, 720].map((d) => ({ daysFromSettlement: d, nominalAmount: d === 720 ? 103 : 3 }));
    const price = coupons.reduce((pv, f) => pv + f.nominalAmount * Math.pow(1.12, -f.daysFromSettlement / 365), 0);
    for (const rate of forwardRates([zero(200, 12), zero(400, 12), { days: 720, flows: coupons, price }])) expect(rate).toBeCloseTo(12, 5);
  });

  it("si no se puede medir un tramo, tampoco los que siguen", () => {
    expect(forwardRates([zero(280, 7), { ...zero(360, 10), price: 0 }, zero(720, 12)])).toEqual([expect.closeTo(7, 8), null, null]);
  });
});

describe("antes y después de la elección, con los cierres del 18/12/2026", () => {
  it("las fechas son las de la ley", () => {
    const firstRound = new Date(`${ELECTION.firstRound}T12:00:00Z`);
    // Cuarto domingo de octubre: cae siempre entre el 22 y el 28.
    expect([firstRound.getUTCDay(), firstRound.getUTCMonth()]).toEqual([0, 9]);
    expect(firstRound.getUTCDate()).toBeGreaterThanOrEqual(22);
    expect(firstRound.getUTCDate()).toBeLessThanOrEqual(28);
    // El balotaje, dentro de los 30 días y en domingo. El gobierno cambia después.
    expect(diffCalendarDays(ELECTION.firstRound, ELECTION.runoff)).toBeLessThanOrEqual(30);
    expect(new Date(`${ELECTION.runoff}T12:00:00Z`).getUTCDay()).toBe(0);
    expect(NEXT_GOVERNMENT_DATE > ELECTION.runoff).toBe(true);
  });

  it("elige lo último que vence antes del voto, lo primero después del balotaje y lo que sigue a 90 días o más", () => {
    expect(ends("futuros")).toEqual([["hoy", "Sep 27"], ["Sep 27", "Nov 27"], null]);
    expect(ends("lecaps")).toEqual([["hoy", "S31G7"], null, null]);
    // TZXO7 vence el 29/10, entre las dos vueltas: no separa nada.
    expect(ends("cer")).toEqual([["hoy", "TZXS7"], ["TZXS7", "TZXD7"], ["TZXD7", "TZXM8"]]);
    expect(ends("linked")).toEqual([["hoy", "TZV27"], ["TZV27", "D30N7"], ["D30N7", "TZV28"]]);
    // Ningún Bonar bullet vence antes del 24/10: arranca en el AO27, que vence el 29/10.
    expect(ends("mep")).toEqual([["hoy", "AO27"], ["AO27", "AO28"], ["AO28", "AO29"]]);
    expect(ends("cable")).toEqual([null, null, null]);
  });

  it("cada tramo dice cuántos días mide: no todos miden el mismo plazo", () => {
    const days = (id: ElectionMarketId) => market(id).crossing!.days;
    expect({ futuros: days("futuros"), cer: days("cer"), linked: days("linked"), mep: days("mep") }).toEqual({ futuros: 61, cer: 76, linked: 153, mep: 368 });
    for (const id of ["futuros", "cer", "linked", "mep"] as const) {
      const { from, to, days: crossing } = market(id).crossing!;
      expect(crossing, id).toBe(diffCalendarDays(from!.date, to.date));
    }
    // El primero arranca en la liquidación.
    expect(market("cer").before!.days).toBe(diffCalendarDays(SETTLEMENT, market("cer").before!.to.date));
  });

  it("los CER y los dólar linked dan la forward que sale de las tasas que publica 1816", () => {
    const byPublished = (table: Table, short: string, long: string) => {
      const days = (tk: string) => diffCalendarDays(SETTLEMENT, catalog.find((b) => b.ticker === tk)!.maturityDate);
      const growth = (tk: string) => Math.pow(1 + table[tk][1] / 100, days(tk) / 365);
      return (Math.pow(growth(long) / growth(short), 365 / (days(long) - days(short))) - 1) * 100;
    };
    // 1816 redondea el precio y la tasa: en un tramo de 76 días eso mueve algunas décimas.
    expect(Math.abs(market("cer").crossing!.ratePct - byPublished(tables.cer, "TZXS7", "TZXD7"))).toBeLessThan(0.2);
    expect(Math.abs(market("cer").after!.ratePct - byPublished(tables.cer, "TZXD7", "TZXM8"))).toBeLessThan(0.2);
    expect(Math.abs(market("linked").crossing!.ratePct - byPublished(tables.dl, "TZV27", "D30N7"))).toBeLessThan(0.2);
    expect(Math.abs(market("linked").after!.ratePct - byPublished(tables.dl, "D30N7", "TZV28"))).toBeLessThan(0.2);
    expect(market("lecaps").before!.ratePct).toBeCloseTo(tables.fixed.S31G7[1], 1);
  });

  it("los futuros dan el ritmo de cada tramo por mes", () => {
    const { before, crossing, points } = market("futuros");
    expect(before!.ratePct).toBeCloseTo(2, 6);
    expect(crossing!.ratePct).toBeCloseTo(4, 6);
    expect(points.map((p) => p.label)).toEqual(["Jun 27", "Sep 27", "Oct 27", "Nov 27"]);
  });

  it("los tres tramos de los Bonares, juntos, vuelven a dar el precio de cada bono con sus cupones", () => {
    const { before, crossing, after } = market("mep");
    const legs = [before!, crossing!, after!].map((s) => ({ rate: s.ratePct, to: VALUATIONS.find((v) => v.bond.ticker === s.to.label)! }));
    const discount = (day: number) => {
      let df = 1;
      let from = 0;
      for (const { rate, to } of legs) {
        if (day > from) df *= Math.pow(1 + rate / 100, -(Math.min(day, to.daysToMaturity) - from) / 365);
        from = to.daysToMaturity;
      }
      return df;
    };
    for (const { to } of legs) {
      const value = to.projectedFlows.reduce((pv, f) => pv + f.nominalAmount * discount(f.daysFromSettlement), 0);
      expect(value, to.bond.ticker).toBeCloseTo(QUOTES[to.bond.tickerMEP!].mid!, 4);
      expect(to.projectedFlows.length, to.bond.ticker).toBeGreaterThan(1);
    }
    // Cada punto del gráfico es la TIR de siempre: 1816 publica 16,79% para el AO28.
    const ao28 = market("mep").points.find((p) => p.label === "AO28")!;
    expect(Math.abs(ao28.ratePct - tables.usd.AO28[1])).toBeLessThan(0.03);
    // El tramo solo paga más que esa TIR, que lo promedia con el año de antes del voto.
    expect(crossing!.ratePct).toBeGreaterThan(ao28.ratePct);
  });

  it("según las puntas: la menor compra el largo al ask y vende el corto al bid", () => {
    for (const id of ["cer", "linked", "mep", "lecaps"] as const) {
      const { before, crossing, after } = market(id);
      for (const s of [before, crossing, after]) {
        if (!s) continue;
        expect(s.range!.min, `${id} ${s.to.label}`).toBeLessThan(s.ratePct);
        expect(s.range!.max, `${id} ${s.to.label}`).toBeGreaterThan(s.ratePct);
      }
    }
    const [short, long] = ["TZXS7", "TZXD7"].map((tk) => VALUATIONS.find((v) => v.bond.ticker === tk)!);
    const days = long.daysToMaturity - short.daysToMaturity;
    const mid = 1 + market("cer").crossing!.ratePct / 100;
    const spread = Math.pow((1 + HALF_SPREAD) / (1 - HALF_SPREAD), 365 / days);
    expect(market("cer").crossing!.range!.min).toBeCloseTo((mid / spread - 1) * 100, 6);
    expect(market("cer").crossing!.range!.max).toBeCloseTo((mid * spread - 1) * 100, 6);
  });

  it("sin las dos puntas queda la tasa, sin rango", () => {
    const TZXD7 = { ...QUOTES.TZXD7, bid: null, ask: null } as MarketQuote;
    const quotes = { ...QUOTES, TZXD7 };
    const cer = market("cer", { quotes, valuations: valuate(quotes) });
    expect(cer.crossing).toMatchObject({ to: { label: "TZXD7" }, range: null });
    expect(cer.crossing!.ratePct).toBeCloseTo(market("cer").crossing!.ratePct, 6);
    expect(cer.before!.range).not.toBeNull();
  });

  it("marca lo que operó menos de US$ 100.000 en la rueda, o lo que no informa monto", () => {
    const traded = (usd: number) => (usd * SPOT * 100) / QUOTES.TZV27.last!;
    const withVolume = (volume: number | null, sessionElapsed = 1) => {
      const quotes = { ...QUOTES, TZV27: { ...QUOTES.TZV27, volume } as MarketQuote };
      return market("linked", { quotes, valuations: valuate(quotes), sessionElapsed }).before!.to.thin;
    };
    expect([withVolume(traded(THIN_USD * 0.9)), withVolume(traded(THIN_USD * 1.1)), withVolume(null), withVolume(0)]).toEqual([true, false, true, true]);
    // A las 11:15 pasaron 45 de los 390 minutos de la rueda: alcanza con esa parte del monto.
    const early = getSessionElapsedAR(new Date("2026-12-23T14:15:00Z"));
    expect(early).toBeCloseTo(45 / 390, 10);
    expect([withVolume(traded(THIN_USD * 0.15), early), withVolume(traded(THIN_USD * 0.1), early), withVolume(0, 0)]).toEqual([false, true, true]);
    // El 24/12 cierra a las 15: a las 12:45 va la mitad.
    expect(getSessionElapsedAR(new Date("2026-12-24T15:45:00Z"))).toBeCloseTo(1 / 2, 10);
    // Cerrado, el monto es el de una rueda completa: a la noche, antes de abrir y el fin de semana.
    for (const at of ["2026-12-23T04:00:00Z", "2026-12-23T13:29:00Z", "2026-12-23T20:00:00Z", "2026-12-26T15:00:00Z"]) expect(getSessionElapsedAR(new Date(at)), at).toBe(1);
  });

  it("un precio que quedó afuera de la curva se reemplaza por el bono que sigue", () => {
    const valuations = VALUATIONS.map((v) => (v.bond.ticker === "TZXD7" ? { ...v, isAnomalousQuote: true } : v));
    expect(ends("cer", { valuations })).toEqual([["hoy", "TZXS7"], ["TZXS7", "TZXM8"], ["TZXM8", "TZX28"]]);
  });

  it("un cable calculado con el canje no cuenta como precio de cable", () => {
    const cable = (isDerived: boolean) =>
      Object.fromEntries(["AO27", "AO28", "AO29"].map((tk) => [catalog.find((b) => b.ticker === tk)!.tickerCCL!, { ...quote(tk, tables.usd[tk][0]), isDerived }]));
    expect(ends("cable", { quotes: { ...QUOTES, ...cable(true) } })).toEqual([null, null, null]);
    expect(market("cable", { quotes: { ...QUOTES, ...cable(false) } }).crossing!.ratePct).toBeCloseTo(market("mep").crossing!.ratePct, 8);
  });

  it("sin precios, sin futuros o sin dólar queda vacío y no en cero", () => {
    for (const m of read({ valuations: [], quotes: {}, futures: null })!.markets) {
      expect([m.points, m.before, m.crossing, m.after], m.id).toEqual([[], null, null, null]);
    }
    expect(market("futuros", { futures: null, spot: null })).toMatchObject({ points: [], before: null, crossing: null });
    expect(market("cer", { spot: null }).crossing!.ratePct).toBeCloseTo(market("cer").crossing!.ratePct, 8);
  });

  it("deja de mostrarse después del balotaje", () => {
    expect(read({ todayISO: ELECTION.runoff })).not.toBeNull();
    expect(read({ todayISO: "2027-11-22" })).toBeNull();
  });

  it("la tasa de un tramo sin cupones es la misma que da el motor de siempre", () => {
    const { before } = market("cer");
    const v = VALUATIONS.find((x) => x.bond.ticker === "TZXS7")!;
    expect(before!.ratePct).toBeCloseTo(v.realTIR!, 8);
  });
});
