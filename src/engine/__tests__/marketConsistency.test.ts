import { describe, expect, it } from "vitest";
import { buildFairMarket, CATALOG, FAIR_DATE, FAIR_REM, runModel, type MarketTruth } from "@/engine/__tests__/helpers/fairMarket";
import { computeNetExecutionMetrics, findTopIntraFamilySwitches } from "@/engine/executionEngine";
import { createGlobalFromRem, valuateBond, type DiscountCurveResolver } from "@/engine/dcfEngine";
import { DEFAULT_EXECUTION_COSTS } from "@/lib/storage";
import type { BondValuation } from "@/types/turbonos";

/**
 * Autoconsistencia: en un mercado sin nada barato ni caro el modelo no puede mostrar
 * oportunidades. Las verdades se apartan a propósito del REM (de donde parte la
 * calibración) para que el test no se cumpla solo.
 */
const TRUTHS: Record<string, MarketTruth["shift"]> = {
  "igual al REM": undefined,
  "inflación 0,5 pp más alta": (i) => ({ inflationMonthlyPct: i === "LT" ? 0.6 : 0.5 }),
  "pico de inflación de 4 meses y largo más bajo": (i) => ({
    inflationMonthlyPct: i === "LT" ? -0.4 : i < 4 ? 1 : 0,
  }),
  "desinflación con baja de tasas": (i) => ({
    inflationMonthlyPct: i === "LT" ? -0.6 : -0.05 * i,
    tamarTNA: i === "LT" ? -8 : -0.6 * i,
  }),
  "estrés de inflación, tasas y dólar": (i) => ({
    inflationMonthlyPct: i === "LT" ? 1 : 0.08 * i,
    tamarTNA: i === "LT" ? 10 : 0.8 * i,
    devalMonthlyPct: i === "LT" ? 1.2 : 0.1 * i,
  }),
};
/** Tolerancia de upside (%): 0,5; en CER con más de 10 años, 2 (≈ 20 pb de TIR en CUAP). */
const tolerance = (v: BondValuation) => (v.bond.type === "CER" && v.daysToMaturity > 3650 ? 2 : 0.5);
const upside = (v: BondValuation | undefined) => v?.upsidePct ?? NaN;

describe("mercado justo: ningún bono en pesos aparece barato ni caro", () => {
  for (const [name, shift] of Object.entries(TRUTHS)) {
    it.each([0, 200, 400])(`${name}, prima verdadera %i pb`, (spreadBps) => {
      const { mids, truth } = buildFairMarket({ spreadBps, shift });
      const { byTicker, curve, implied } = runModel(mids);
      const off = Object.values(byTicker)
        .filter((v) => !(Math.abs(upside(v)) < tolerance(v)))
        .map((v) => `${v.bond.ticker} ${upside(v).toFixed(2)}`);
      expect(off).toEqual([]);
      expect(Object.keys(byTicker).length).toBeGreaterThan(60);
      // La prima sale del mercado, no de un número fijo.
      expect(Math.abs((curve.summary.marketLongEndSpreadBps ?? NaN) - spreadBps)).toBeLessThan(20);
      expect(Math.abs(implied.longTerm.inflationMonthlyPct - truth.longTerm.inflationMonthlyPct)).toBeLessThan(0.2);
      // Con +10 pp de TAMAR y 400 pb de prima, el reparto entre camino y largo plazo se corre
      // hasta 2 pp. No mueve ningún precio ni la prima, que se controlan arriba.
      expect(Math.abs(implied.longTerm.tamarTNA - truth.longTerm.tamarTNA)).toBeLessThan(2.5);
    });
  }

  // Lo que mostró el cierre real del 21/12/2026: los TAMAR largos pagan una prima muy alta y
  // los duales que vencen después, otra más baja. Con tope en 1.500 pb y un solo escalón, los
  // duales largos salían hasta 9% caros.
  it.each([
    [1700, 1100],
    [1800, 600],
    [300, 900],
  ])("prima de %i pb hasta el último TAMAR y %i después", (near, far) => {
    const from = "2028-08-31";
    const { mids } = buildFairMarket({ spreadBps: near, far: { from, spreadBps: far } });
    const { byTicker, curve } = runModel(mids);
    const off = Object.values(byTicker)
      .filter((v) => !(Math.abs(upside(v)) < 2 * tolerance(v)))
      .map((v) => `${v.bond.ticker} ${upside(v).toFixed(2)}`);
    expect(off).toEqual([]);
    expect(curve.summary.longEndFarFrom).toBe(from);
    expect(Math.abs((curve.summary.marketLongEndSpreadBps ?? NaN) - near)).toBeLessThan(40);
    expect(Math.abs((curve.summary.longEndFarSpreadBps ?? NaN) - far)).toBeLessThan(80);
  });

  it("un CER con su CER ya publicado vale lo que diga la curva a tasa fija", () => {
    const { mids } = buildFairMarket({ spreadBps: 200, shift: TRUTHS["pico de inflación de 4 meses y largo más bajo"] });
    expect(Math.abs(upside(runModel(mids).byTicker.X29E7))).toBeLessThan(0.05);
  });
});

describe("un desarbitraje real se sigue viendo, y en el bono que corresponde", () => {
  const { mids } = buildFairMarket({ spreadBps: 200, shift: TRUTHS["inflación 0,5 pp más alta"] });
  const fair = runModel(mids).byTicker;

  // CUAP (19 años) no tiene vecinos: 25 pb de TIR en la punta de la curva son 2,5% de precio.
  it.each(["T30J7", "TZX27", "TZXD8", "TX28", "TX31", "DICP", "PARP", "CUAP", "TML27", "TXMJ9", "TZV28"])(
    "%s 2 % más barato aparece barato",
    (ticker) => {
      const res = runModel({ ...mids, [ticker]: mids[ticker] * 0.98 }).byTicker;
      expect(upside(res[ticker]) - upside(fair[ticker])).toBeGreaterThan(1.1);
      const spill = Object.values(res)
        .filter((v) => v.bond.ticker !== ticker)
        .filter((v) => Math.abs(upside(v) - upside(fair[v.bond.ticker])) > (tolerance(v) > 1 ? 2.5 : 1.3))
        .map((v) => `${v.bond.ticker} ${upside(v).toFixed(2)}`);
      expect(spill).toEqual([]);
    }
  );
});

describe("bonos sin referencia a su plazo", () => {
  const { mids } = buildFairMarket({ spreadBps: 200 });
  const rich = { ...mids, CUAP: mids.CUAP * 1.25 };
  const thin = { CUAP: { volume: 2e4, operationsCount: 5 } };
  const costs = DEFAULT_EXECUTION_COSTS;
  const switches = (res: ReturnType<typeof runModel>) =>
    findTopIntraFamilySwitches(Object.values(res.byTicker), costs, { mep: 1600, ccl: 1700, a3500: 1600 } as never, 50)
      .map((s) => JSON.stringify(s))
      .filter((s) => s.includes("CUAP")).length;

  it("CUAP sin volumen y caro contra la extrapolación se informa, pero no como operación", () => {
    const res = runModel(rich, undefined, thin);
    const v = res.byTicker.CUAP;
    expect(v.shortEdgePct).toBeGreaterThan(5);
    expect(v.isExtrapolatedValue).toBe(true);
    expect(v.isExecutableShort).toBe(false);
    const net = computeNetExecutionMetrics(v, costs);
    expect([net.isNetRotateExecutable, net.isNetShortExecutable]).toEqual([false, false]);
    expect(switches(res)).toBe(0);
    // Control: sin la marca, el ranking de rotaciones sí lo proponía.
    const unmarked = { ...res, byTicker: { ...res.byTicker, CUAP: { ...v, isExtrapolatedValue: false } } };
    expect(switches(unmarked)).toBeGreaterThan(0);
    // Los que sí tienen referencia no cambian.
    expect(res.byTicker.PARP.isExtrapolatedValue).toBe(false);
  });

  it("si CUAP opera bien, él mismo define la punta y se puede operar", () => {
    const v = runModel({ ...mids, CUAP: mids.CUAP * 1.04 }).byTicker.CUAP;
    expect(v.isExtrapolatedValue).toBe(false);
    expect(v.isExecutableShort).toBe(true);
  });
});

describe("ruido de precios", () => {
  it("0,1% de ruido no se amplifica en oportunidades falsas en los CER largos", () => {
    const { mids } = buildFairMarket({ spreadBps: 200 });
    let seed = 11;
    const uniform = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const normal = () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
    const samples: Record<string, number[]> = { TX28: [], TX31: [], DICP: [], PARP: [], CUAP: [], TY30P: [], TZVD8: [] };
    const runs = 25;
    for (let k = 0; k < runs; k++) {
      const noisy = Object.fromEntries(Object.entries(mids).map(([tk, p]) => [tk, p * (1 + 0.001 * normal())]));
      const { byTicker } = runModel(noisy);
      for (const tk of Object.keys(samples)) samples[tk].push(upside(byTicker[tk]));
    }
    const rms = (xs: number[]) => Math.sqrt(xs.reduce((a, x) => a + x * x, 0) / xs.length);
    // Con la doble curva anterior: CUAP 12,8; PARP 6,9; DICP 2,6; TX31 1,9.
    for (const tk of ["TX28", "TX31", "DICP", "TY30P", "TZVD8"]) expect(rms(samples[tk])).toBeLessThan(0.3);
    expect(rms(samples.PARP)).toBeLessThan(0.5);
    expect(rms(samples.CUAP)).toBeLessThan(1.2);
  }, 20_000); // 25 calibraciones completas: ~1,3 s sin carga
});

describe("los supuestos del usuario siguen moviendo el valor", () => {
  const { mids } = buildFairMarket({ spreadBps: 200 });
  const base = runModel(mids).byTicker;
  const move = (ticker: string, res: Record<string, BondValuation>) => upside(res[ticker]) - upside(base[ticker]);

  it("más inflación de largo plazo encarece los CER según su plazo y no toca la tasa fija", () => {
    const res = runModel(mids, (s) => ({
      ...s,
      longTerm: { ...s.longTerm, inflationMonthlyPct: s.longTerm.inflationMonthlyPct + 0.1 },
    })).byTicker;
    expect(move("CUAP", res)).toBeGreaterThan(move("TX31", res));
    expect(move("TX31", res)).toBeGreaterThan(0.5);
    expect(move("TY30P", res)).toBe(0);
    expect(move("TZX27", res)).toBe(0);
  });

  it("100 pb más de prima larga abaratan lo que vence después de T_cut", () => {
    const res = runModel(mids, (s) => ({ ...s, longEndSpreadBps: 300 }));
    expect(res.curve.summary.longEndSpreadBps).toBe((res.curve.summary.marketLongEndSpreadBps ?? 0) + 100);
    for (const tk of ["TMG28", "TX31", "TZVD8"]) expect(move(tk, res.byTicker)).toBeLessThan(-0.5);
    expect(move("T30J7", res.byTicker)).toBe(0);
  });

  it("más devaluación encarece los dólar linked", () => {
    const res = runModel(mids, (s) => ({
      ...s,
      monthly: s.monthly.map((m) => ({ ...m, devalMonthlyPct: m.devalMonthlyPct + 0.5 })),
    })).byTicker;
    expect(move("TZV27", res)).toBeGreaterThan(2);
    expect(Math.abs(move("TZX27", res))).toBe(0);
  });
});

describe("mercados incompletos", () => {
  it("sin BONTE ni TAMAR largos usa la prima que LECAP ya paga sobre TAMAR", () => {
    const { mids } = buildFairMarket({ spreadBps: 400 });
    const rest = Object.fromEntries(Object.entries(mids).filter(([tk]) => !["TY30P", "TMF28", "TMG28"].includes(tk)));
    const { byTicker, curve } = runModel(rest);
    expect(Math.abs((curve.summary.marketLongEndSpreadBps ?? NaN) - 400)).toBeLessThan(20);
    expect(curve.summary.longEndFarFrom).toBeNull();
    expect(curve.summary.longEndAnchorTickers).toEqual([]);
    for (const tk of ["TX28", "TX31", "DICP"]) expect(Math.abs(upside(byTicker[tk]))).toBeLessThan(0.5);
  });

  it("sin ningún TAMAR rige la prima por defecto", () => {
    const { mids } = buildFairMarket({ spreadBps: 200 });
    const rest = Object.fromEntries(
      Object.entries(mids).filter(([tk]) => CATALOG.find((b) => b.ticker === tk)?.type !== "TAMAR")
    );
    const { curve } = runModel(rest);
    expect(curve.summary.marketLongEndSpreadBps).toBeNull();
    expect(curve.summary.longEndSpreadBps).toBe(200);
  });

  it("con un solo CER o sin tasa fija no inventa curvas propias ni devuelve NaN", () => {
    const { mids } = buildFairMarket({ spreadBps: 200 });
    const only = (keep: (tk: string) => boolean) =>
      runModel(Object.fromEntries(Object.entries(mids).filter(([tk]) => keep(tk))));
    const oneCer = only((tk) => /^[ST]\d/.test(tk) || tk === "TX28");
    expect(oneCer.implied.meta.inflationSourceUsed).toBe("rem");
    expect(Number.isFinite(upside(oneCer.byTicker.TX28))).toBe(true);
    const noFixed = only((tk) => /^TX|^TZX/.test(tk));
    expect(noFixed.implied.meta.hasLiveMarketData).toBe(false);
    expect(Object.values(noFixed.byTicker).every((v) => Number.isFinite(upside(v)))).toBe(true);
  });

  it("un precio roto (10 veces su valor) no arrastra a los demás CER", () => {
    const { mids } = buildFairMarket({ spreadBps: 200 });
    const { byTicker } = runModel({ ...mids, TX31: mids.TX31 * 10 });
    for (const tk of ["TX28", "DICP", "TZXD8"]) expect(Math.abs(upside(byTicker[tk]))).toBeLessThan(0.3);
  });

  it("con pocos dólar linked, uno con el precio en otra escala no define la curva", () => {
    const { mids } = buildFairMarket({ spreadBps: 200 });
    const few = Object.fromEntries(
      Object.entries(mids).filter(([tk]) => !/^(D\d|TZV)/.test(tk) || ["TZV27", "TZV28", "TZVD8"].includes(tk))
    );
    const { byTicker } = runModel({ ...few, TZVD8: few.TZVD8 * 8 });
    for (const tk of ["TZV27", "TZV28"]) expect(Math.abs(upside(byTicker[tk]))).toBeLessThan(0.3);
  });
});

describe("duales: cada pata se descuenta con su curva", () => {
  const bond = CATALOG.find((b) => b.ticker === "TXMJ9")!;
  const price = (cerDf: number, nominalDf: number) => {
    const curve: DiscountCurveResolver = {
      mode: "market_curve",
      getArsDiscountFactor: (_d, _p, index) => ({ discountFactor: index?.kind === "CER" ? cerDf : nominalDf, spotTeaPct: 0 }),
      getUsdDiscountFactor: () => ({ discountFactor: 1, spotTeaPct: 0 }),
    };
    return valuateBond({
      bond, rem: FAIR_REM, globalScenario: createGlobalFromRem(FAIR_REM), quote: null, priceMode: "mid",
      valuationDateISO: FAIR_DATE, discountCurve: curve, marketSession: "OPEN",
    });
  };

  it.each([
    [0.9, 0.3, "A", 0.9],
    [0.3, 0.9, "B", 0.9],
  ] as const)("CER %d, nominal %d: gana la pata %s", (cerDf, nominalDf, winner, usedDf) => {
    const v = price(cerDf, nominalDf);
    const dual = v.dualPayoff!;
    expect(dual.legA.presentValue).toBeCloseTo(dual.legA.nominalAmount * cerDf, 8);
    expect(dual.legB.presentValue).toBeCloseTo(dual.legB.nominalAmount * nominalDf, 8);
    expect(dual.winner).toBe(winner);
    const flow = v.projectedFlows[v.projectedFlows.length - 1];
    expect(flow.discountFactor).toBe(usedDf);
    expect(flow.presentValue).toBeCloseTo(Math.max(dual.legA.presentValue, dual.legB.presentValue), 8);
  });
});
