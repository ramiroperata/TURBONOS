import { describe, expect, it } from "vitest";
import { theoreticalFuture, roundTripCostPct } from "@/engine/futures/fairValue";
import { buildFuturesCurve, futureAt, futurePriceFor, hasFutureBook, resolveFuture } from "@/engine/futures/curve";
import { buildFuturesBoard, buildPreviousCurve, listConsecutivePasses } from "@/engine/futures/board";
import { buildPass, buildPassMatrix } from "@/engine/futures/passes";
import { comparePrices } from "@/engine/futures/priceReference";
import { ratesFromRatio } from "@/engine/futures/rateConversion";
import { buildSyntheticBoard } from "@/engine/futures/syntheticBoard";
import { readFuturesSection, redirectSynthetics } from "@/components/futures/futuresLocation";
import { relationAt, relationByDays, relationStats, type ContractSeries } from "@/engine/futures/relations";
import {
  buildDollarLinkedBenchmarkCurve,
  buildFixedBenchmarkCurve,
  computeSyntheticDollarLinkedOpportunities,
  computeSyntheticFixedOpportunities,
} from "@/engine/syntheticsEngine";
import { buildFuturesBand } from "@/engine/macro/bandProjection";
import { dollarLinkedFixingISO } from "@/engine/dcfEngine";
import { getLastArgBusinessDayOfMonth, isoToDayNum } from "@/lib/calendarAR";
import type { BondCatalogItem, MarketQuote, RofexFutureQuote } from "@/types/turbonos";

const contract = (maturityDate: string, settlement: number, book: { bid?: number; ask?: number } = {}): RofexFutureQuote => ({
  symbol: `DLR/${maturityDate.slice(0, 7)}`,
  maturityDate,
  bid: book.bid ?? null,
  ask: book.ask ?? null,
  last: settlement,
  settlement,
});

/** [vencimiento, ajuste, tasa que publica A3] de la rueda del 30/9/2026, con el A3500 de ese día: 1517,5209. */
const A3_SEPTEMBER = [
  ["2026-10-30", 1546.5, 23.2339],
  ["2026-11-30", 1575.5, 22.8612],
  ["2026-12-30", 1604.5, 22.9896],
  ["2027-01-29", 1633.5, 23.0543],
  ["2027-02-26", 1661.5, 23.2419],
  ["2027-03-31", 1695, 23.4549],
  ["2027-04-30", 1725.5, 23.5962],
  ["2027-05-31", 1760, 24.0008],
  ["2027-06-30", 1792, 24.1827],
  ["2027-07-30", 1822.5, 24.2095],
  ["2027-08-31", 1862, 24.733],
] as const;

describe("curva de futuros", () => {
  it("da la tasa implícita que publica A3, contrato por contrato", () => {
    const curve = buildFuturesCurve({ futures: A3_SEPTEMBER.map(([date, price]) => contract(date, price)), spot: 1517.5209, priceDateISO: "2026-09-30" })!;
    expect(curve.points).toHaveLength(A3_SEPTEMBER.length);
    curve.points.forEach((p, i) => expect(p.impliedTnaPct, p.maturityDate).toBeCloseTo(A3_SEPTEMBER[i][2], 3));
  });

  it("cuenta los días desde la rueda del precio: ENE27 al 23/12 son 37 días y no los 32 de la liquidación", () => {
    const [ene] = buildFuturesCurve({ futures: [contract("2027-01-29", 1665)], spot: 1629.2208, priceDateISO: "2026-12-23" })!.points;
    expect(ene.days).toBe(37);
    expect(ene.impliedTnaPct).toBeCloseTo(21.66, 2);
  });

  it("a menos de 10 días no anualiza, y el contrato igual queda como nodo", () => {
    const curve = buildFuturesCurve({ futures: [contract("2026-12-30", 1630), contract("2027-01-29", 1665)], spot: 1629.2208, priceDateISO: "2026-12-23" })!;
    expect(curve.points[0]).toMatchObject({ days: 7, impliedTnaPct: null, impliedTeaPct: null, impliedTemPct: null, monthlyForwardPassPct: null });
    expect(curve.points[1].monthlyForwardPassPct).toBeCloseTo((Math.pow(1665 / 1630, 365 / 12 / 30) - 1) * 100, 10);
    expect(ratesFromRatio(1.01, 9)).toBeNull();
    expect(ratesFromRatio(0, 30)).toBeNull();
  });

  it("sin A3500 no hay curva, y un contrato vencido o sin precio no entra", () => {
    expect(buildFuturesCurve({ futures: [contract("2027-01-29", 1665)], spot: null, priceDateISO: "2026-12-23" })).toBeNull();
    const curve = buildFuturesCurve({ futures: [contract("2026-12-23", 1629), contract("2027-01-29", 0)], spot: 1629, priceDateISO: "2026-12-23" })!;
    expect(curve.points).toEqual([]);
    expect(resolveFuture({ curve, targetDateISO: "2027-01-10", matchMode: "interpolated", side: "buy", priceBasis: "mid" })).toBeNull();
  });
});

describe("el dólar de los futuros a una fecha", () => {
  const curve = buildFuturesCurve({ futures: [contract("2027-01-29", 1665), contract("2027-02-26", 1695)], spot: 1629, priceDateISO: "2026-12-23" })!;

  it("pasa por el A3500 y por cada contrato, con un ritmo parejo en el medio", () => {
    expect(futureAt(curve, "2026-12-23")!.price).toBe(1629);
    expect(futureAt(curve, "2027-01-29")!.price).toBe(1665);
    expect(futureAt(curve, "2027-02-12")!.price).toBeCloseTo(Math.sqrt(1665 * 1695), 8);
    // El primer tramo sale del dólar de hoy: no se extiende la tasa del primer contrato.
    expect(futureAt(curve, "2026-12-28")!.price).toBeCloseTo(1629 * Math.pow(1665 / 1629, 5 / 37), 8);
  });

  it("después del último contrato no inventa un precio", () => {
    expect(futureAt(curve, "2027-02-27")).toBeNull();
    for (const matchMode of ["nearest", "interpolated"] as const) {
      expect(resolveFuture({ curve, targetDateISO: "2027-03-05", matchMode, side: "buy", priceBasis: "mid" })).toBeNull();
    }
  });

  it("dice qué contratos lo forman", () => {
    const at = (targetDateISO: string) => resolveFuture({ curve, targetDateISO, matchMode: "interpolated", side: "sell", priceBasis: "mid" })!;
    expect(at("2027-01-12")).toMatchObject({ isInterpolated: true, label: "Interp. A3500–2027-01", mismatchDays: 17 });
    expect(at("2027-02-10").label).toBe("Interp. 2027-01–2027-02");
    expect(at("2027-01-29")).toMatchObject({ isInterpolated: false, price: 1665, mismatchDays: 0 });
  });

  it("en ejecutable vende al bid y compra al ask, y sin la punta no hay precio", () => {
    const booked = contract("2027-01-29", 1665, { bid: 1664, ask: 1666.5 });
    expect(futurePriceFor(booked, "sell", "executable")).toEqual({ price: 1664, field: "bid" });
    expect(futurePriceFor(booked, "buy", "executable")).toEqual({ price: 1666.5, field: "ask" });
    expect(futurePriceFor(booked, "buy", "mid")).toEqual({ price: 1665.25, field: "mid" });
    const oneSided = contract("2027-01-29", 1665, { bid: 1664 });
    expect(futurePriceFor(oneSided, "buy", "executable")).toBeNull();
    expect(futurePriceFor(oneSided, "buy", "mid")).toEqual({ price: 1665, field: "settlement" });
    // Si a uno de los dos contratos le falta la punta, el interpolado tampoco es ejecutable.
    const mixed = buildFuturesCurve({ futures: [booked, contract("2027-02-26", 1695)], spot: 1629, priceDateISO: "2026-12-23" })!;
    expect(futureAt(mixed, "2027-02-10", "buy", "executable")).toBeNull();
    expect(hasFutureBook(mixed.points)).toBe(true);
    expect(hasFutureBook(curve.points)).toBe(false);
  });
});

describe("pases, teórico y costo", () => {
  const points = buildFuturesCurve({
    futures: [contract("2027-01-29", 1665, { bid: 1664, ask: 1666 }), contract("2027-02-26", 1695, { bid: 1693, ask: 1697 }), contract("2027-03-31", 1730.5)],
    spot: 1629,
    priceDateISO: "2026-12-23",
  })!.points;

  it("cada pata va a la punta que le toca", () => {
    expect(buildPass(points[0], points[1], "buy", "executable")).toMatchObject({ days: 28, points: 1697 - 1664 });
    expect(buildPass(points[0], points[1], "sell", "executable")!.points).toBe(1693 - 1666);
    expect(buildPass(points[1], points[2], "buy", "executable")).toBeNull();
    expect(buildPass(points[0], points[1])!.rates!.tnaPct).toBeCloseTo((1695 / 1665 - 1) * (365 / 28) * 100, 10);
    expect(buildPass(points[1], points[0])).toBeNull();
  });

  it("los pases consecutivos encadenados dan el largo", () => {
    const matrix = buildPassMatrix(points);
    expect(matrix).toHaveLength(3);
    const growth = (i: number) => Math.pow(1 + matrix[i].rates!.teaPct / 100, matrix[i].days / 365);
    expect(growth(0) * growth(2)).toBeCloseTo(growth(1), 12);
  });

  it("la diferencia contra el teórico es la tasa en dólares cubierta", () => {
    const fair = theoreticalFuture({ spot: 1629, days: 90, arsTeaPct: 30 });
    expect(fair).toBeCloseTo(1629 * Math.pow(1.3, 90 / 365), 10);
    expect(theoreticalFuture({ spot: 1629, days: 90, arsTeaPct: 30, usdTeaPct: 30 })).toBeCloseTo(1629, 10);
  });

  it("el costo suma puntas y comisiones, y sin puntas o a pocos días no hay", () => {
    expect(roundTripCostPct({ spot: 1629.2208, days: 37, bid: 1664.5, ask: 1665, feesPct: 0.27 })).toBeCloseTo(2.97, 2);
    expect(roundTripCostPct({ spot: 1629, days: 37, bid: null, ask: 1665, feesPct: 0 })).toBeNull();
    expect(roundTripCostPct({ spot: 1629, days: 7, bid: 1664, ask: 1665, feesPct: 0 })).toBeNull();
  });
});

describe("en un mercado sin arbitrajes los sintéticos no muestran ganancia", () => {
  const PRICE_DATE = "2026-12-23";
  const SETTLEMENT = "2026-12-28";
  const SPOT = 1629;
  const days = (fromISO: string, toISO: string) => isoToDayNum(toISO) - isoToDayNum(fromISO);
  /** Una devaluación distinta cada mes, para que un error de fechas no se compense. */
  const futures = Array.from({ length: 11 }, (_, i) => {
    const maturityDate = getLastArgBusinessDayOfMonth(2027, i + 1);
    return contract(maturityDate, SPOT * Math.exp((0.2 + 0.02 * i) * (days(PRICE_DATE, maturityDate) / 365)));
  });
  const curve = buildFuturesCurve({ futures, spot: SPOT, priceDateISO: PRICE_DATE })!;
  const dollarAt = (iso: string) => futureAt(curve, iso)!.price;
  /** Pesos hoy por cada peso de esa fecha: rinde lo que sube el dólar más 4% anual. */
  const discount = (iso: string) => (dollarAt(SETTLEMENT) / dollarAt(iso)) * Math.exp(-0.04 * (days(SETTLEMENT, iso) / 365));

  const MATURITIES = ["2027-01-15", "2027-01-29", "2027-03-31", "2027-05-10", "2027-06-30", "2027-08-31", "2027-11-30"];
  const bond = (ticker: string, type: "FIXED" | "DOLLAR_LINKED", date: string): BondCatalogItem => ({
    ticker,
    name: ticker,
    type,
    currency: type === "FIXED" ? "ARS" : "USD_LINKED_ARS",
    maturityDate: date,
    priceUnit: 100,
    cashflows: [type === "FIXED" ? { date, amount: 130 } : { date, usdAmount: 100 }],
  });
  const catalog = MATURITIES.flatMap((date) => [bond(`F${date}`, "FIXED", date), bond(`D${date}`, "DOLLAR_LINKED", date)]);
  const quotes = Object.fromEntries(
    catalog.map(({ ticker, type, maturityDate }) => {
      const price = type === "FIXED" ? 130 * discount(maturityDate) : 100 * dollarAt(dollarLinkedFixingISO(maturityDate)) * discount(maturityDate);
      return [ticker, { ticker, bid: price, ask: price, last: price, mid: price } as MarketQuote];
    })
  );
  const common = { catalog, quotes, curve, spotA3500: SPOT, settlementDateISO: SETTLEMENT, priceBasis: "mid", commissionBps: 0, matchMode: "interpolated" } as const;

  it("dólar linked con futuro vendido rinde lo mismo que la letra", () => {
    const rows = computeSyntheticFixedOpportunities({ ...common, fixedBenchmark: buildFixedBenchmarkCurve(common) });
    expect(rows).toHaveLength(MATURITIES.length);
    for (const r of rows) {
      expect(r.teaGrossPct, r.bondTicker).toBeCloseTo(r.benchmarkTeaPct!, 6);
      expect(r.spreadBps, r.bondTicker).toBeCloseTo(0, 8);
    }
  });

  it("la letra con futuro comprado rinde lo mismo que el dólar linked, y es la tasa en dólares del mercado", () => {
    const rows = computeSyntheticDollarLinkedOpportunities({ ...common, dlBenchmark: buildDollarLinkedBenchmarkCurve(common) });
    expect(rows).toHaveLength(MATURITIES.length);
    for (const r of rows) {
      expect(r.teaGrossPct, r.bondTicker).toBeCloseTo((Math.exp(0.04) - 1) * 100, 6);
      expect(r.spreadBps, r.bondTicker).toBeCloseTo(0, 8);
    }
  });

  it("un bono que fija su dólar después del último futuro queda afuera", () => {
    const late = bond("DLATE", "DOLLAR_LINKED", "2028-06-30");
    const rows = computeSyntheticFixedOpportunities({ ...common, catalog: [late], quotes: { DLATE: { ticker: "DLATE", mid: 170000 } as MarketQuote }, fixedBenchmark: [] });
    expect(rows).toEqual([]);
  });

  it("en ejecutable, sin puntas de futuros no hay resultado; con el futuro al ajuste, sí y lo dice", () => {
    const executable = { ...common, priceBasis: "executable" as const, fixedBenchmark: [] };
    expect(computeSyntheticFixedOpportunities(executable)).toEqual([]);
    const rows = computeSyntheticFixedOpportunities({ ...executable, futurePriceBasis: "mid" });
    expect(rows[0]).toMatchObject({ bondPriceField: "ask", futurePriceField: "settlement" });
  });
});

describe("lo que muestra la vista Futuros", () => {
  const futures = [contract("2026-12-30", 1630), contract("2027-01-29", 1665), contract("2027-02-26", 1695)];
  const traded = (symbol: string, previousSettlement: number | null, volume: number | null, normalVolume: number | null) => ({
    symbol, previousSettlement, volume, normalVolume, normalSessions: 20, openInterest: 10, openInterestChange: 1,
  });
  const session = {
    previousDate: "2026-12-22",
    previousSpot: { value: 1627.707, date: "2026-12-22" },
    contracts: [traded("DLR/2026-12", 1629, 100, 50), traded("DLR/2027-01", 1664, 0, 40), traded("DLR/2027-02", null, null, 40)],
    daily: [],
  };
  const curve = buildFuturesCurve({ futures, spot: 1629.2208, priceDateISO: "2026-12-23" })!;
  const previous = buildPreviousCurve({ futures, session });
  const build = (input: Partial<Parameters<typeof buildFuturesBoard>[0]> = {}) =>
    buildFuturesBoard({ curve, previous, session, fixedCurve: null, settlementISO: "2026-12-28", ...input }).rows;

  it("compara cada contrato con su rueda anterior, medida contra el A3500 de esa rueda", () => {
    const [dic, ene, feb] = build();
    expect(ene.changePct).toBeCloseTo((1665 / 1664 - 1) * 100, 10);
    expect(ene.previousRates!.tnaPct).toBeCloseTo((1664 / 1627.707 - 1) * (365 / 38) * 100, 10);
    expect([dic.rates, dic.previousRates]).toEqual([null, null]); // a menos de 10 días no se anualiza
    expect([feb.changePct, feb.previousRates]).toEqual([null, null]); // recién listado
    expect([dic.volumeRatio, ene.volumeRatio, feb.volumeRatio]).toEqual([2, 0, null]);
  });

  it("la tasa fija va hasta el mismo día, y más allá del último bono no hay", () => {
    const fixedCurve = { discountAt: (days: number) => 1 / (1 + (0.25 * days) / 365), untilDays: 40 };
    const [, ene, feb] = build({ fixedCurve });
    expect(ene.fixed!.tnaPct).toBeCloseTo(25, 10);
    expect(feb.fixed).toBeNull();
  });

  it("los pases consecutivos traen el de la rueda anterior si están los dos contratos", () => {
    const [first, second] = listConsecutivePasses(curve, previous);
    expect([first.pass.points, first.previous!.points]).toEqual([35, 35]);
    expect(second.previous).toBeNull();
    expect(listConsecutivePasses(curve, null)[0].previous).toBeNull();
  });

  it("con la curva de respaldo no hay rueda anterior ni volumen", () => {
    expect(buildPreviousCurve({ futures })).toBeNull();
    expect(buildPreviousCurve({ futures, session: { ...session, previousSpot: null } })).toBeNull();
    const [, ene] = build({ session: undefined, previous: null });
    expect(ene).toMatchObject({ activity: null, changePct: null, volumeRatio: null, previousRates: null });
    expect(ene.rates!.tnaPct).toBeCloseTo(21.66, 2);
  });
});

describe("relaciones contra los contratos anteriores", () => {
  const series = (symbol: string, maturityDate: string, settlements: Array<[string, number]>): ContractSeries => ({ symbol, maturityDate, settlements });

  it("mide contra el oficial y contra el mes siguiente, a cada distancia del vencimiento", () => {
    const jan = series("ENE", "2027-01-29", [["2026-12-22", 1664], ["2026-12-23", 1665], ["2027-01-22", 1670]]);
    const feb = series("FEB", "2027-02-26", [["2026-12-23", 1695], ["2027-01-22", 1700]]);
    const spot = new Map([["2026-12-23", 1629.2208], ["2027-01-22", 1665]]);
    const official = relationByDays(jan, null, spot);
    expect([...official.keys()]).toEqual([37]); // el 22/12 no tiene A3500 y a 7 días no se anualiza
    expect(official.get(37)).toBeCloseTo(21.66, 2);
    const pass = relationByDays(jan, feb, spot);
    expect([...pass.keys()]).toEqual([37, 7]); // el pase dura 28 días aunque el primero esté por vencer
    expect(pass.get(37)).toBeCloseTo((1695 / 1665 - 1) * (365 / 28) * 100, 10);
  });

  it("un feriado toma el último cierre de hasta 3 días antes; más lejos queda el hueco", () => {
    const values = new Map([[34, 20]]);
    expect(relationAt(values, 31)).toBe(20);
    expect(relationAt(values, 30)).toBeNull();
    expect(relationAt(values, 35)).toBeNull();
  });

  it("con pocos contratos no hay promedio ni bandas, y siempre dice cuántos hay", () => {
    const sample = (n: number) => Array.from({ length: n }, (_, i) => new Map([[30, 20 + i]]));
    expect(relationStats(sample(7), 30)).toEqual({ count: 7, range: null, deviation: null });
    expect(relationStats(sample(8), 30)).toEqual({ count: 8, range: { min: 20, max: 27, average: 23.5 }, deviation: null });
    expect(relationStats(sample(12), 30).deviation).toBeCloseTo(Math.sqrt(13), 10); // varianza muestral de 12 enteros seguidos
    expect(relationStats(sample(12), 60)).toEqual({ count: 0, range: null, deviation: null });
  });
});

describe("precio de los futuros contra el REM y la banda", () => {
  const curve = buildFuturesCurve({
    futures: [contract("2027-01-29", 1665), contract("2027-02-26", 1696), contract("2027-06-30", 1840)],
    spot: 1630,
    priceDateISO: "2026-12-31",
  })!;
  const futures = curve.points.map((p) => ({ symbol: p.symbol, maturityDate: p.maturityDate, settlement: p.midPrice }));
  const months = (from: number, until: number, pct: number) =>
    Array.from({ length: until - from + 1 }, (_, i) => ({ month: `2027-${String(from + i).padStart(2, "0")}`, devalMonthlyPct: pct, inflationMonthlyPct: pct }));
  const compare = (remPath: Parameters<typeof comparePrices>[0]["remPath"], bandRows: Parameters<typeof comparePrices>[0]["bandRows"] = []) =>
    comparePrices({ points: curve.points, spot: ["2026-12-31", 1630], remPath: [{ month: "2026-12", devalMonthlyPct: 2 }, ...remPath], remSurveyDate: "2026-11-30", bandRows });

  it("sube el A3500 de la rueda al ritmo del REM, y marca lo que la encuesta no releva", () => {
    const [ene, , jun] = compare(months(1, 6, 2));
    expect(ene.rem!.price).toBeCloseTo(1630 * 1.02 ** (29 / 31), 6);
    expect(ene.overRemPct).toBeCloseTo((1665 / (1630 * 1.02 ** (29 / 31)) - 1) * 100, 6);
    expect(jun.rem!.price).toBeCloseTo(1630 * 1.02 ** (1 / 31 + 5 + 29 / 30), 6);
    expect([ene.rem!.estimated, jun.rem!.estimated]).toEqual([false, true]); // la encuesta de noviembre llega a mayo
  });

  it("donde el REM no llega no hay valor, y sin banda tampoco se inventa", () => {
    const [ene, feb] = compare(months(1, 1, 2));
    expect(ene.rem).not.toBeNull();
    expect([feb.rem, feb.overRemPct, feb.band]).toEqual([null, null, null]);
    expect(buildFuturesBand({ floor: [], ceiling: [], published: [], market: null, rem: [], futures })).toBeNull();
  });

  it("el techo sale publicado hasta donde llega el BCRA y estimado después, con el margen del REM aparte", () => {
    const input = {
      floor: [["2027-01-29", 670]] as [string, number][],
      ceiling: [["2027-01-29", 2060]] as [string, number][],
      published: [["2026-11-30", 1.5]] as [string, number][],
      rem: [{ month: "2026-12", inflationMonthlyPct: 2 }, ...months(1, 6, 2)],
      futures,
    };
    const market = input.rem.map((m) => ({ ...m, inflationMonthlyPct: 1 }));
    const result = buildFuturesBand({ ...input, market })!;
    const [ene, , jun] = compare(months(1, 6, 2), result.rows);
    expect(ene.band).toMatchObject({ ceiling: 2060, projected: false });
    expect(ene.band!.roomPct).toBeCloseTo((2060 / 1665 - 1) * 100, 10);
    expect(jun.band!.projected).toBe(true);
    expect(result.alternative!.ceiling).toBeGreaterThan(jun.band!.ceiling);
    expect(buildFuturesBand({ ...input, market: null })!.alternative).toBeNull(); // ya es la del REM
  });
});

describe("sintéticos en Futuros", () => {
  const bond = (ticker: string, type: "DOLLAR_LINKED" | "FIXED", maturityDate: string, cashflow: object): BondCatalogItem =>
    ({ ticker, name: ticker, type, currency: "ARS", maturityDate, priceUnit: 100, cashflows: [{ date: maturityDate, ...cashflow }] }) as BondCatalogItem;
  const catalog = [
    bond("DL2", "DOLLAR_LINKED", "2027-04-30", { usdAmount: 100 }),
    bond("DL1", "DOLLAR_LINKED", "2027-02-26", { usdAmount: 100 }),
    bond("L1", "FIXED", "2027-01-29", { amount: 110 }),
    bond("L2", "FIXED", "2027-05-31", { amount: 125 }),
  ];
  const book = (bid: number, ask: number): MarketQuote => ({ ticker: "", bid, ask, last: (bid + ask) / 2, mid: (bid + ask) / 2 });
  const quotes: Record<string, MarketQuote> = { DL1: book(1600, 1610), DL2: { ...book(1600, 1610), ask: null }, L1: book(106, 107), L2: book(106, 107) };
  const months: Array<[string, number]> = [["2027-01-29", 1665], ["2027-02-26", 1696], ["2027-04-30", 1765], ["2027-05-31", 1800]];
  const curveWith = (spread: number | null) =>
    buildFuturesCurve({ futures: months.map(([date, price]) => contract(date, price, spread === null ? {} : { bid: price - spread, ask: price + spread })), spot: 1629.2208, priceDateISO: "2026-12-23" });
  const build = (over: Partial<Parameters<typeof buildSyntheticBoard>[0]> = {}) =>
    buildSyntheticBoard({
      mode: "SYNTHETIC_FIXED",
      catalog,
      quotes,
      curve: curveWith(2),
      spotA3500: 1629.2208,
      settlementDateISO: "2026-12-28",
      matchMode: "nearest",
      priceBasis: "executable",
      commissionBps: 0,
      marginPct: 0,
      collateralTnaPct: 0,
      ...over,
    });

  it("operable es comprar al ask y vender al bid: sin ask, el bono queda afuera y se dice", () => {
    const board = build();
    expect(board.isExecutable).toBe(true);
    expect(board.withoutAsk).toEqual(["DL2"]);
    const [dl1] = board.rows;
    expect([dl1.row.bondPriceUnit, dl1.row.futurePrice]).toEqual([1610, 1694]);
    expect(dl1.net!.tnaPct).toBeCloseTo((1694 / 1610 - 1) * (365 / dl1.row.days) * 100, 8);
    const letters = build({ mode: "SYNTHETIC_DL" });
    expect(letters.rows.map((r) => [r.row.bondPriceUnit, r.row.futurePrice])).toEqual([[107, 1667], [107, 1802]]); // compra las dos patas
  });

  it("sin puntas de futuros nada es operable, y el precio es el ajuste", () => {
    const board = build({ curve: curveWith(null) });
    expect(board.isExecutable).toBe(false);
    expect(board.withoutAsk).toEqual([]);
    expect(board.rows.map((r) => [r.row.bondTicker, r.row.futurePriceField])).toEqual([["DL1", "settlement"], ["DL2", "settlement"]]);
  });

  it("los costos bajan la neta y no tocan la bruta, y con títulos la garantía no cuesta", () => {
    const [free] = build().rows;
    const [fees] = build({ commissionBps: 20 }).rows;
    const [cash] = build({ marginPct: 9, collateralTnaPct: 25 }).rows;
    const [bonds] = build({ marginPct: 9 }).rows;
    expect(free.net!.tnaPct).toBeCloseTo(free.gross!.tnaPct, 8);
    expect(fees.net!.tnaPct).toBeLessThan(free.net!.tnaPct);
    expect(cash.net!.tnaPct).toBeLessThan(free.net!.tnaPct);
    expect(bonds.net!.tnaPct).toBeCloseTo(free.net!.tnaPct, 8);
    expect(cash.gross!.tnaPct).toBeCloseTo(free.gross!.tnaPct, 8);
  });

  it("no compara contra un bono a más de 31 días: la diferencia sería del plazo", () => {
    const only = (maturityDate: string) => build({ priceBasis: "mid", catalog: [catalog[1], bond("L1", "FIXED", maturityDate, { amount: 110 })] }).rows[0];
    expect(only("2027-01-29")).toMatchObject({ directDaysOff: -28 });
    expect(only("2027-01-29").direct).not.toBeNull();
    expect(only("2027-04-30")).toMatchObject({ directDaysOff: 63, direct: null });
  });

  it("sin arbitraje y sin costos, el sintético rinde lo mismo que la letra directa en las tres tasas", () => {
    // El linked vale lo que da vender el futuro del día de fijación, descontado a la tasa de la letra que vence con él.
    const curve = curveWith(null)!;
    const maturity = "2027-02-26";
    const letter = bond("L3", "FIXED", maturity, { amount: 120 });
    const linkedPrice = futureAt(curve, dollarLinkedFixingISO(maturity))!.price * (115 / 120);
    const flat = (price: number): MarketQuote => ({ ticker: "", bid: price, ask: price, last: price, mid: price });
    const { rows } = build({ curve, catalog: [catalog[1], letter], quotes: { DL1: flat(linkedPrice), L3: flat(115) }, matchMode: "interpolated", priceBasis: "mid" });
    expect(rows).toHaveLength(1);
    for (const metric of ["tnaPct", "teaPct", "temPct"] as const) expect(rows[0].net![metric]).toBeCloseTo(rows[0].direct![metric], 8);
  });
});

describe("dirección de Sintéticos", () => {
  it("los enlaces viejos de Estrategias abren la sección de Futuros, y los demás no se tocan", () => {
    const old = new URLSearchParams("view=strategies&strat=synthetics");
    expect(redirectSynthetics(old)).toBe(true);
    expect(old.toString()).toBe("view=futuros&sec=sinteticos");
    expect(readFuturesSection(old)).toBe("sinteticos");
    const other = new URLSearchParams("view=strategies&strat=carry");
    expect(redirectSynthetics(other)).toBe(false);
    expect(other.toString()).toBe("view=strategies&strat=carry");
  });
});
