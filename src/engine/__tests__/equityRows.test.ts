import { describe, expect, it } from "vitest";
import { buildEquityRows, equityBreadth, filterEquityRows, sortEquityRows, type EquityRowsInput } from "@/engine/equity/equityRows";
import { fxGapPct, impliedFx, readImpliedFx } from "@/engine/equity/impliedFx";
import { isThinPaper, normalTurnover, relativeVolume, spreadPct } from "@/engine/equity/liquidity";
import { historyOf, panelOf, quoteOf, sessionsUntil } from "./equityFixtures";

const SESSION = "2026-12-23";
const PREVIOUS = "2026-12-22";
const dates = sessionsUntil(PREVIOUS, 280);
const steady = dates.map(() => 100);
const NORMAL = { medianArs: 100_000_000, sessions: 20, traded: 20 };

const rowsOf = (input: Partial<EquityRowsInput>) =>
  buildEquityRows({
    list: "stocks",
    panel: null,
    history: null,
    currency: "ARS",
    fx: { mep: 1000, ccl: 1000 },
    sessionISO: SESSION,
    isOpen: true,
    elapsed: 0.5,
    ...input,
  });
const rowOf = (input: Partial<EquityRowsInput>, symbol = "GGAL") => rowsOf(input).find((r) => r.symbol === symbol)!;

describe("renglones con la rueda abierta", () => {
  const history = historyOf(dates, { "stocks:GGAL": steady }, { normal: { "stocks:GGAL": NORMAL }, lastTrades: { "stocks:GGAL": { date: PREVIOUS, volume: 5 } } });

  it("un papel que operó lleva la fecha de hoy, lo operado y las puntas", () => {
    const row = rowOf({ history, panel: panelOf([quoteOf("GGAL", { last: 104, pctChange: 4, volume: 500_000, bid: 103, ask: 105 })]) });
    expect(row).toMatchObject({ priceDate: SESSION, source: "data912", turnoverArs: 52_000_000, turnoverUsd: 52_000, normalUsd: 100_000, isLeader: true, isThin: false });
    expect(row.volumeRatio).toBeCloseTo(1.04, 8);
    expect(row.spreadPct).toBeCloseTo((2 / 104) * 100, 8);
    expect(row.returns.DAY.pct).toBe(4);
    expect(row.returns.M1.pct).toBeCloseTo(4, 8);
  });

  it("uno que todavía no operó muestra la fecha de su último precio y ninguna variación", () => {
    const row = rowOf({ history, panel: panelOf([quoteOf("GGAL", { last: 100, pctChange: 1.5, volume: 0 })]) });
    expect(row).toMatchObject({ priceDate: PREVIOUS, turnoverArs: 0 });
    expect(row.returns.DAY).toMatchObject({ pct: null, missing: "notTraded" });
  });

  it("el dólar implícito sale del precio local, el ratio y el ADR", () => {
    const panel = panelOf([quoteOf("GGAL", { last: 5605, volume: 1 })], { newYork: { GGAL: { symbol: "GGAL", last: 31.945, pctChange: null } } });
    const row = rowOf({ panel, fx: { mep: null, ccl: 1761.14 } });
    expect(row.implied!.implied).toBeCloseTo(1754.58, 2);
    expect(row.implied!.isOff).toBe(false);
  });

  it("el de un CEDEAR usa el ratio publicado y el símbolo de allá, y uno de otro mercado no tiene", () => {
    const newYork = { TS: { symbol: "TS", last: 50, pctChange: null }, AAPL: { symbol: "AAPL", last: 250, pctChange: null } };
    const quotes = [quoteOf("AAPL", { last: 22_000, volume: 1 }), quoteOf("TEN", { last: 88_000, volume: 1 }), quoteOf("ADS", { last: 20_000, volume: 1 })];
    const rows = rowsOf({ list: "cedears", panel: panelOf(quotes, { list: "cedears", newYork }), fx: { mep: null, ccl: 1760 } });
    expect(rows.map((r) => [r.symbol, r.implied?.implied ?? null, r.implied?.gapPct ?? null])).toEqual([["AAPL", 1760, 0], ["TEN", 1760, 0], ["ADS", null, null]]);
    expect(filterEquityRows(rows, { group: "all", query: "ts", sector: null }).map((r) => r.symbol)).toContain("TEN");
  });

  it("el día antes de un cambio de ratio la cuenta va con el de antes", () => {
    const newYork = { HWM: { symbol: "HWM", last: 260, pctChange: null } };
    const at = (sessionISO: string, last: number) =>
      rowOf({ list: "cedears", sessionISO, panel: panelOf([quoteOf("HWM", { last, volume: 1 })], { list: "cedears", newYork }), fx: { mep: null, ccl: 1500 } }, "HWM").implied!.implied;
    expect(at("2026-10-22", 390_000)).toBeCloseTo(1500, 8);
    expect(at("2026-10-23", 7_500)).toBeCloseTo(1500, 8);
  });
});

describe("renglones con la rueda cerrada", () => {
  const closed = { isOpen: false, elapsed: 1 };
  const withToday = historyOf([...dates, SESSION], { "stocks:GGAL": [...steady, 104] }, { lastTrades: { "stocks:GGAL": { date: SESSION, volume: 500_000 } } });

  it("la fuente borra el volumen: la fecha y lo operado salen de la historia, y no hay puntas", () => {
    const row = rowOf({ ...closed, history: withToday, panel: panelOf([quoteOf("GGAL", { last: 104, pctChange: 3.9, bid: 103, ask: 105 })]) });
    expect(row).toMatchObject({ priceDate: SESSION, turnoverArs: 52_000_000, bid: null, ask: null, spreadPct: null });
    expect(row.returns.DAY.pct).toBe(3.9);
  });

  it("si la historia no llegó a la rueda, un precio nuevo es de hoy y uno repetido no se sabe", () => {
    const history = historyOf(dates, { "stocks:GGAL": steady });
    const at = (last: number, pctChange: number) => rowOf({ ...closed, history, panel: panelOf([quoteOf("GGAL", { last, pctChange })]) });
    expect(at(104, 4).priceDate).toBe(SESSION);
    expect(at(100, 0.5).priceDate).toBeNull();
  });

  it("sin historia no se inventa la fecha, la variación ni los retornos", () => {
    const row = rowOf({ ...closed, history: withToday, panel: panelOf([quoteOf("ECOG", { last: 2570, pctChange: 1.2, operations: 90 })]) }, "ECOG");
    expect(row).toMatchObject({ last: 2570, priceDate: null, turnoverArs: null, volumeRatio: null });
    expect(Object.values(row.returns).every((r) => r.pct === null && r.missing !== null)).toBe(true);
  });

  it("con las fuentes caídas quedan los cierres guardados, con su fecha", () => {
    expect(rowOf({ ...closed, history: withToday, panel: null })).toMatchObject({ last: 104, priceDate: SESSION, source: "history" });
    expect(rowsOf({ ...closed })).toEqual([]);
  });

  it("un split de hoy que la historia todavía no ajustó no aparece como una caída", () => {
    const history = historyOf(dates, { "stocks:GGAL": steady });
    const row = rowOf({ history, panel: panelOf([quoteOf("GGAL", { last: 10.1, pctChange: 1, volume: 5 })]) });
    expect(row.returns.DAY.pct).toBe(1);
    expect(row.returns.M1.pct).toBeNull();
  });
});

describe("orden, filtro y resumen", () => {
  const history = historyOf(dates, Object.fromEntries(["YPFD", "GGAL", "ALUA", "BMA"].map((s) => [`stocks:${s}`, steady])));
  const rows = rowsOf({
    history,
    panel: panelOf([
      quoteOf("GGAL", { pctChange: 2, volume: 10 }),
      quoteOf("YPFD", { pctChange: -1, volume: 30 }),
      quoteOf("BMA", { pctChange: 0, volume: 30 }),
      quoteOf("ALUA", { volume: 0 }),
    ]),
  });
  const symbols = (list: typeof rows) => list.map((r) => r.symbol);

  it("lo que no tiene dato va al final en los dos sentidos y los empates, por código", () => {
    expect(symbols(sortEquityRows(rows, { key: "DAY", desc: true }))).toEqual(["GGAL", "BMA", "YPFD", "ALUA"]);
    expect(symbols(sortEquityRows(rows, { key: "DAY", desc: false }))).toEqual(["YPFD", "BMA", "GGAL", "ALUA"]);
    expect(symbols(sortEquityRows(rows, { key: "turnover", desc: true }))).toEqual(["BMA", "YPFD", "GGAL", "ALUA"]);
  });

  it("busca por código, empresa o ADR, sin tildes ni mayúsculas", () => {
    const find = (query: string) => symbols(filterEquityRows(rows, { group: "all", query, sector: null }));
    expect(find("ypf")).toEqual(["YPFD"]);
    expect(find("BANCO macro")).toEqual(["BMA"]);
    expect(find("zzz")).toEqual([]);
  });

  it("solo cuenta los que operaron", () => {
    expect(equityBreadth(rows)).toMatchObject({ up: 1, down: 1, flat: 1, unknown: 1, medianDayPct: 0 });
    expect(equityBreadth([])).toMatchObject({ up: 0, turnoverUsd: null, medianDayPct: null });
  });
});

describe("dólar implícito", () => {
  it("coincide con la cuenta a mano y se marca a más de 2%", () => {
    expect(impliedFx({ localArs: 6650, ratio: 10, usd: 37.92 })).toBeCloseTo(1753.69, 2);
    expect(fxGapPct(1020, 1000)).toBeCloseTo(2, 8);
    expect(readImpliedFx({ localArs: 1030, ratio: 1, usd: 1 }, 1000)).toMatchObject({ isOff: true });
    expect(readImpliedFx({ localArs: 1010, ratio: 1, usd: 1 }, 1000)).toMatchObject({ isOff: false });
  });

  it("sin un precio, un ratio o una referencia no hay número", () => {
    for (const input of [{ localArs: null, ratio: 10, usd: 3 }, { localArs: 5, ratio: 10, usd: 0 }, { localArs: 5, ratio: null, usd: 3 }]) {
      expect(readImpliedFx(input, 1000)).toBeNull();
    }
    expect(readImpliedFx({ localArs: 1030, ratio: 1, usd: 1 }, null)).toMatchObject({ gapPct: null, isOff: false });
  });
});

describe("liquidez", () => {
  const sessions = dates.slice(-25);
  it("lo normal es la mediana de 20 ruedas, con cero en las que no operó", () => {
    const byDate = new Map(sessions.slice(5).flatMap((d, i): Array<[string, number]> => (i % 2 === 0 ? [[d, 100 + i]] : [])));
    byDate.set(sessions[0], 1);
    expect(normalTurnover(byDate, sessions)).toEqual({ medianArs: 50, sessions: 20, traded: 10 });
    expect(normalTurnover(new Map([[sessions[22], 5]]), sessions)).toBeNull();
    expect(normalTurnover(new Map(), sessions)).toBeNull();
  });

  it("no compara recién empezada la rueda", () => {
    expect(relativeVolume(50, 100, 0.5)).toBe(1);
    expect(relativeVolume(50, 100, 0.05)).toBeNull();
    expect(relativeVolume(50, 0, 1)).toBeNull();
  });

  it("puntas cruzadas o incompletas no dan spread", () => {
    expect(spreadPct(99, 101)).toBeCloseTo(2, 8);
    expect([spreadPct(101, 99), spreadPct(null, 99), spreadPct(99, null), spreadPct(0, 99)]).toEqual([null, null, null, null]);
  });

  it("opera poco por monto, por ruedas o, sin historia, por operaciones", () => {
    const thin = (normalUsd: number | null, traded: number | null, operations: number | null) =>
      isThinPaper({ normalUsd, normal: traded === null ? null : { ...NORMAL, traded }, operations });
    expect([thin(19_999, 20, 500), thin(20_000, 20, 1), thin(1e6, 14, 500), thin(null, null, 19), thin(null, null, 20), thin(null, null, null)]).toEqual([true, false, true, true, false, false]);
  });
});
