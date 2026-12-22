import { describe, expect, it } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import type { BondTrack } from "@/engine/bondTrack";
import {
  backtestRotationRule,
  backtestSpread,
  computeSignalEvidence,
  rollingZScores,
  rotationNetEdgePct,
  roundTripCostPct,
  significantAfterMultipleTests,
  simulateMeanReversion,
  summarizeBacktest,
  type SignalBacktest,
} from "@/engine/signalBacktestEngine";
import { addArgBusinessDays } from "@/lib/calendarAR";
import type { BondCatalogItem } from "@/types/turbonos";

const catalogByTicker = Object.fromEntries(
  (catalogFile as unknown as { bonds: BondCatalogItem[] }).bonds.map((b) => [b.ticker, b])
);
const datesFrom = (start: string, n: number) => Array.from({ length: n }, (_, i) => addArgBusinessDays(start, i));

/** Serie sintética: precio, TIR, duration y cobros dados. */
const track = (dates: string[], f: (i: number) => Partial<BondTrack>): Map<string, BondTrack> =>
  new Map(dates.map((d, i) => [d, { price: 60, yieldPct: 10, duration: 3, collected: 0, ...f(i) }]));

describe("z-score causal", () => {
  it("coincide con la cuenta directa y no usa la rueda actual ni las siguientes", () => {
    const xs = Array.from({ length: 200 }, (_, i) => 500 + Math.sin(i / 7) * 30 + ((i * 37) % 11));
    const z = rollingZScores(xs, 60);
    const direct = (i: number) => {
      const w = xs.slice(i - 60, i);
      const m = w.reduce((a, x) => a + x, 0) / 60;
      return (xs[i] - m) / Math.sqrt(w.reduce((a, x) => a + (x - m) ** 2, 0) / 59);
    };
    for (const i of [60, 61, 120, 199]) expect(z[i]).toBeCloseTo(direct(i), 8);
    const future = [...xs.slice(0, 121), ...xs.slice(121).map((x) => x + 900)];
    expect(rollingZScores(future, 60).slice(0, 121)).toEqual(z.slice(0, 121));
    expect(z.slice(0, 30).every((v) => v === null)).toBe(true);
  });
  it("una serie constante no da señal", () => {
    expect(rollingZScores(Array(80).fill(5), 60).every((v) => v === null)).toBe(true);
  });
});

describe("reglas de entrada y salida", () => {
  it("opera en la rueda siguiente a la señal y sale en la siguiente a la reversión", () => {
    const { closed, open } = simulateMeanReversion([0, 2, 1, 0.5, -0.1, 0, 0], 1.5);
    expect(closed).toEqual([{ i: 2, j: 5, side: 1, z: 2, reason: "mean" }]);
    expect(open).toBeNull();
  });
  it("cierra por plazo y deja abierta la que no terminó", () => {
    const { closed, open } = simulateMeanReversion(Array(12).fill(-2), 1.5, 4);
    expect(closed[0]).toMatchObject({ i: 1, j: 5, side: -1, reason: "time" });
    expect(open).not.toBeNull();
  });
});

describe("retorno de las operaciones", () => {
  const dates = datesFrom("2023-01-03", 400);
  /** Desvíos cada 25 ruedas, para un lado y para el otro, que se deshacen: la señal tiene que ganar. */
  const wave = (i: number) =>
    (Math.floor(i / 25) % 2 === 0 ? 1 : -1) * Math.exp(-(((i % 25) - 12) ** 2) / 8) + ((i * 7919) % 13) / 200;
  const tracks = {
    ARG: track(dates, (i) => ({ yieldPct: 10 + wave(i), price: 60 * (1 - (3 * wave(i)) / 100) })),
    NY: track(dates, () => ({})),
  };
  const run = (over: Partial<Parameters<typeof backtestSpread>[0]> = {}) =>
    backtestSpread({
      points: dates.map((date, i) => ({ date, value: 100 * wave(i) })),
      legs: [
        { ticker: "NY", yieldCoef: -1 },
        { ticker: "ARG", yieldCoef: 1 },
      ],
      tracks,
      windowDays: 60,
      isSwitch: true,
      ...over,
    })!;

  it("compra el bono barato y vende el caro por igual monto", () => {
    const bt = run();
    expect(bt.trades.length).toBeGreaterThan(5);
    for (const t of bt.trades) {
      expect(t.weights.ARG).toBe(t.entryZ > 0 ? 1 : -1);
      expect(t.weights.NY).toBe(-t.weights.ARG);
    }
    expect(bt.pValue).toBeLessThan(0.05);
    expect(Math.abs(bt.placeboAvgPct!)).toBeLessThan(0.3);
  });
  it("cuenta cupones y amortizaciones: un corte no es una pérdida", () => {
    const cut = 200;
    const withCut = {
      ...tracks,
      NY: track(dates, (i) => (i >= cut ? { price: 52, collected: 8 } : {})),
    };
    // El corte solo cambia la base de los retornos posteriores: ninguna operación pierde 13%.
    for (const t of run({ tracks: withCut }).trades) expect(Math.abs(t.grossPct)).toBeLessThan(5);
  });
  it("el sorteo es reproducible", () => {
    expect(run().pValue).toBe(run().pValue);
  });
  it("con más de dos patas pesa por la inversa de la duration", () => {
    const bt = run({
      isSwitch: false,
      tracks: { ...tracks, NY: track(dates, () => ({ duration: 6 })) },
    });
    const t = bt.trades.find((x) => x.weights.ARG > 0)!;
    expect(t.weights.ARG).toBeCloseTo(1, 10);
    expect(t.weights.NY).toBeCloseTo(-0.5, 10);
  });
  it("sin precios de una pata no hay prueba", () => {
    expect(backtestSpread({ points: [], legs: [{ ticker: "X", yieldCoef: 1 }], tracks: {}, windowDays: 60, isSwitch: true })).toBeNull();
  });
});

describe("resumen con costos", () => {
  it("cobra comisión y media punta, ida y vuelta, en cada pata", () => {
    expect(roundTripCostPct({ A: 1, B: -1 }, 13.1, { A: 10, B: 20 })).toBeCloseTo((2 * (13.1 + 10) + 2 * (13.1 + 20)) / 100, 10);
  });

  const bt = (gross: (i: number) => number, n = 20): SignalBacktest => ({
    from: "2022-01-03", to: "2026-12-18", sessions: 1200, isSwitch: true, openTrade: null, placeboAvgPct: 0, pValue: 0.001, grid: [],
    trades: Array.from({ length: n }, (_, i) => ({
      entryDate: `${2022 + Math.floor((i * 5) / n)}-03-01`, exitDate: `${2022 + Math.floor((i * 5) / n)}-03-31`,
      sessions: 20, weights: { A: 1, B: -1 }, entryZ: 2, grossPct: gross(i), reason: "mean" as const,
    })),
  });
  const verdict = (b: SignalBacktest, sig = true) => summarizeBacktest(b, 13.1, {}, sig).verdict;

  it("distingue los cinco casos", () => {
    expect(verdict(bt(() => 2))).toBe("proven");
    expect(verdict(bt((i) => (i < 12 ? 4 : -1)))).toBe("faded");
    expect(verdict(bt(() => 0.4))).toBe("costs");
    expect(verdict(bt(() => 2), false)).toBe("chance");
    expect(verdict(bt(() => 2, 6))).toBe("few");
    const old = bt(() => 2);
    expect(verdict({ ...old, trades: old.trades.filter((t, i) => t.entryDate < "2025" || i === 19) })).toBe("few");
    expect(summarizeBacktest(null, 13.1, {}, true).verdict).toBe("nodata");
  });
  it("el tramo reciente son las entradas de los últimos dos años", () => {
    const s = summarizeBacktest(bt((i) => (i < 12 ? 4 : -1)), 0, {}, true);
    expect(s.recent).toEqual({ trades: 8, avgNetPct: -1 });
  });
});

describe("corrección por mirar muchos pares", () => {
  it("un p de 0,04 entre doce pares no alcanza; varios bajos sí", () => {
    const many = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`x${i}`, 0.5]));
    expect(significantAfterMultipleTests({ ...many, a: 0.04 }).size).toBe(0);
    expect([...significantAfterMultipleTests({ ...many, a: 0.001, b: 0.01, c: null })]).toEqual(["a", "b"]);
  });
});

describe("regla fija del semáforo", () => {
  const dates = datesFrom("2022-01-04", 700);
  it("rota al tocar cada umbral y opera al cierre siguiente", () => {
    const wide = (i: number) => Math.floor(i / 100) % 2 === 0;
    const arg = track(dates, (i) => (wide(i) ? { yieldPct: 12, price: 57 } : { yieldPct: 10.3, price: 60 }));
    const ny = track(dates, () => ({}));
    const r = backtestRotationRule({ ny, arg })!;
    expect(r.full.switches).toBe(6);
    expect(r.full.rulePct).toBeGreaterThan(Math.max(r.full.nyPct, r.full.argPct));
    // Acá todo el salto ocurre entre dos cierres: llegar tarde no puede mejorar.
    expect(r.late.full.switches).toBe(6);
    expect(r.late.full.rulePct).toBeLessThanOrEqual(r.full.rulePct);
    expect(rotationNetEdgePct(r.full, 0, [0, 0])).toBeCloseTo(r.full.rulePct - Math.max(r.full.nyPct, r.full.argPct), 8);
    expect(rotationNetEdgePct(r.full, 13.1, [10, 10])).toBeLessThan(rotationNetEdgePct(r.full, 0, [0, 0]));
  });
});

describe("evidencia por serie", () => {
  it("ignora ruedas sin operaciones y solo prueba spreads operables", () => {
    const dates = datesFrom("2025-01-20", 200);
    const px = (base: number, k: number) =>
      dates.map((date, i) => ({ date, close: base + Math.sin(i / k) * 1.5, volume: i % 10 === 0 ? 0 : 1000 }));
    const out = computeSignalEvidence({
      series: [
        { id: "leg-GD35-AL35", category: "legislation", legs: ["GD35", "AL35"] },
        { id: "macro-embi", category: "macro", legs: ["EMBI"] },
        { id: "leg-GD41-AL41", category: "legislation", legs: ["GD41", "AL41"] },
      ],
      pricesByTicker: { GD35D: px(70, 6), AL35D: px(68, 9) },
      catalogByTicker,
      windowDays: 60,
    });
    expect(Object.keys(out)).toEqual(["leg-GD35-AL35"]);
    expect(out["leg-GD35-AL35"].zScore.sessions).toBe(180);
    expect(out["leg-GD35-AL35"].rotation).not.toBeNull();
  });
});
