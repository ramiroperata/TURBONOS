import { describe, expect, it } from "vitest";
import { periodReturns, withLiveSession } from "@/engine/equity/periodReturns";
import { priceSeries, yearRange } from "@/engine/equity/priceSeries";
import { chain, periodBase } from "@/engine/portfolio/performance";
import { assetReturns, buildReturnPanel } from "@/engine/portfolio/returnPanel";
import { historyOf, sessionsUntil } from "./equityFixtures";

const KEY = "stocks:GGAL" as const;
const LAST = "2026-12-23";
const dates = sessionsUntil(LAST, 280);
const at = (iso: string) => dates.findLastIndex((d) => d <= iso);
/** 100 siempre, salvo donde se diga. */
const closes = (changes: Record<string, number | null>, base: number | null = 100) => {
  const out: Array<number | null> = dates.map(() => base);
  for (const [iso, value] of Object.entries(changes)) out[at(iso)] = value;
  return out;
};

describe("retornos por período", () => {
  it("cada período se mide contra su cierre, en pesos y en CCL", () => {
    const history = historyOf(dates, { [KEY]: closes({ "2025-12-23": 50, "2025-12-31": 80, "2026-11-23": 110, "2026-12-16": 125, [LAST]: 132 }) });
    history.fx.ccl[at("2026-11-23")] = 1100;
    history.fx.ccl[dates.length - 1] = 1200;
    const panel = buildReturnPanel(history);
    const ars = periodReturns(panel, KEY, "ARS", 32);
    expect(ars.DAY).toEqual({ pct: 32, baseDate: "2026-12-22", missing: null });
    expect(dates.at(-6)).toBe("2026-12-16");
    expect(ars.W1.pct).toBeCloseTo((132 / 125 - 1) * 100, 8);
    expect(ars.M1.pct).toBeCloseTo((132 / 110 - 1) * 100, 8);
    // El 23/11 fue feriado: se mide contra el cierre anterior.
    expect(ars.M1.baseDate).toBe("2026-11-20");
    expect(ars.YTD.pct).toBeCloseTo((132 / 80 - 1) * 100, 8);
    expect(ars.Y1.pct).toBeCloseTo((132 / 50 - 1) * 100, 8);

    const ccl = periodReturns(panel, KEY, "CCL", 32);
    expect(ccl.DAY.pct).toBeCloseTo((1.32 / 1.2 - 1) * 100, 8);
    expect(ccl.M1.pct).toBeCloseTo((132 / 1200 / (110 / 1100) - 1) * 100, 8);
  });

  it("da lo mismo que la cuenta de Cartera", () => {
    const history = historyOf(dates, { [KEY]: dates.map((_, i) => 100 + 7 * Math.sin(i / 5)) });
    history.fx.ccl = dates.map((_, i) => 1000 + i);
    const panel = buildReturnPanel(history);
    const { index } = periodBase(dates, "1M");
    expect(periodReturns(panel, KEY, "CCL", null).M1.pct).toBe(chain(assetReturns(panel, KEY, "CCL"), index).at(-1)! * 100);
  });

  it("dice por qué falta cada número y nunca pone un cero", () => {
    const missing = (series: Array<number | null>, period: "M1" | "YTD" | "Y1" = "M1") => {
      const read = periodReturns(buildReturnPanel(historyOf(dates, { [KEY]: series })), KEY, "ARS", null);
      return [read[period].pct, read[period].missing];
    };
    const since = (iso: string) => dates.map((d) => (d >= iso ? 100 : null));
    expect(missing(dates.map(() => null))).toEqual([null, "noHistory"]);
    expect(missing(since("2026-06-01"), "YTD")).toEqual([null, "late"]);
    expect(missing(dates.map((d) => (d < "2026-11-01" || d > "2026-12-20" ? 100 : null)))).toEqual([null, "gaps"]);
    const withoutFx = historyOf(dates, { [KEY]: closes({}) });
    withoutFx.fx.ccl[dates.length - 1] = null;
    const read = periodReturns(buildReturnPanel(withoutFx), KEY, "CCL", 1);
    expect([read.DAY.missing, read.M1.missing]).toEqual(["noFx", "noFx"]);
    expect(periodReturns(buildReturnPanel(withoutFx), KEY, "ARS", null).DAY).toEqual({ pct: null, baseDate: null, missing: "notTraded" });
  });
});

describe("rueda en curso", () => {
  const history = historyOf(dates, { [KEY]: closes({}) });
  const live = { sessionISO: "2026-12-24", prices: { [KEY]: 110 }, mep: 1010, ccl: 1020, cer: 101 };

  it("suma una fila a todas las series sin tocar la historia", () => {
    const before = structuredClone(history);
    const { dates: withToday, history: out } = withLiveSession(history, live);
    expect(history).toEqual(before);
    expect(withToday.at(-1)).toBe("2026-12-24");
    for (const series of [out.prices[KEY], out.fx.mep, out.fx.ccl, out.fx.official, out.cer, out.rates.tamar]) expect(series).toHaveLength(withToday.length);
    expect([out.prices[KEY].at(-1), out.fx.ccl.at(-1), out.cer.at(-1)]).toEqual([110, 1020, 101]);
  });

  it("si la historia ya la tiene, pisa solo lo que se sabe; una más vieja no cambia nada", () => {
    const same = withLiveSession(history, { ...live, sessionISO: LAST, ccl: null });
    expect(same.dates).toEqual(dates);
    expect([same.history.prices[KEY].at(-1), same.history.fx.ccl.at(-1)]).toEqual([110, 1000]);
    expect(withLiveSession(history, { ...live, sessionISO: "2026-12-22" }).history.prices[KEY]).toEqual(history.prices[KEY]);
  });
});

describe("serie del gráfico", () => {
  it("lleva el precio a la moneda, el operado a dólares y deja vacío lo que falta", () => {
    const history = historyOf(dates.slice(-3), { [KEY]: [100, null, 120] });
    history.fx.ccl = [1000, 1000, 1200];
    history.cer = [100, 105, 110];
    const panel = buildReturnPanel(history);
    expect(priceSeries(panel, KEY, "CCL", [5000, null, 2400]).map((p) => [p.price, p.turnoverUsd])).toEqual([[0.1, 5], [null, null], [0.1, 2]]);
    const real = priceSeries(panel, KEY, "REAL");
    expect(real[0].price).toBeCloseTo(110, 8);
    expect(real[2].price).toBe(120);
  });

  it("el rango de 12 meses no mira más atrás", () => {
    const panel = buildReturnPanel(historyOf(dates, { [KEY]: closes({ [dates[0]]: 500, "2026-03-10": 200, "2026-08-10": 60, [LAST]: 150 }) }));
    const range = yearRange(priceSeries(panel, KEY, "ARS"))!;
    expect([range.low.price, range.high.price, range.high.date]).toEqual([60, 200, "2026-03-10"]);
    expect(range.fromHighPct).toBeCloseTo(-25, 8);
    expect(yearRange([])).toBeNull();
  });
});
