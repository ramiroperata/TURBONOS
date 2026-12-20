import { describe, expect, it } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import remJson from "@/data/rem_defaults.json";
import { curveSamplePrice } from "@/engine/curveEngine";
import { fitNelsonSiegelZeroCurve, type ZeroCurveBond } from "@/engine/zeroCurve";
import {
  createGlobalFromRem,
  resolveTamarHistoricalAverage,
  valuateBond,
} from "@/engine/dcfEngine";
import { computeHistoricalBondStats, paymentDatesForHistory } from "@/engine/historyEngine";
import { projectedIndexGrowth } from "@/engine/bondCalculator";
import { blackPutPV, margrabeMax } from "@/engine/optionMath";
import type { BondCatalogItem, HistoricalPoint, RemDefaults } from "@/types/turbonos";

const CATALOG = (catalogFile as { bonds: BondCatalogItem[] }).bonds;
const REM = remJson as RemDefaults;
const bond = (tk: string) => CATALOG.find((b) => b.ticker === tk)!;

describe("Ola 3 · muestras de curva", () => {
  it("descarta un último sin operaciones ni puntas (cierre de otra rueda)", () => {
    expect(curveSamplePrice({ ticker: "X", bid: null, ask: null, last: 98, mid: null, volume: 0 }, "mid")).toBeNull();
  });
  it("acepta el último si operó hoy y usa el mid con libro sano", () => {
    expect(curveSamplePrice({ ticker: "X", bid: null, ask: null, last: 98, mid: null, volume: 1000 }, "mid")?.price).toBe(98);
    expect(curveSamplePrice({ ticker: "X", bid: 97, ask: 99, last: 90, mid: 98, volume: 0 }, "mid")?.price).toBe(98);
  });
  it("ignora un libro cruzado", () => {
    expect(curveSamplePrice({ ticker: "X", bid: 99, ask: 97, last: null, mid: 98, volume: 0 }, "mid")).toBeNull();
  });
  it("el peso es el monto operado crudo (VN × precio / 100), sin logaritmo previo", () => {
    const a = curveSamplePrice({ ticker: "A", bid: 99, ask: 101, last: 100, mid: 100, volume: 1_000_000 }, "mid")!;
    const b = curveSamplePrice({ ticker: "B", bid: 99, ask: 101, last: 100, mid: 100, volume: 10_000 }, "mid")!;
    expect(a.weight).toBe(1_000_000);
    expect(a.weight / b.weight).toBe(100);
  });
});

describe("Ola 3 · curva cero cupón Nelson-Siegel", () => {
  it("recupera la curva con la que se generaron los precios", () => {
    const truth = { b0: 0.11, b1: -0.05, b2: 0.04, tau: 2 };
    const spot = (t: number) => {
      const x = t / truth.tau;
      const l1 = (1 - Math.exp(-x)) / x;
      return truth.b0 + truth.b1 * l1 + truth.b2 * (l1 - Math.exp(-x));
    };
    const bonds: ZeroCurveBond[] = [2, 4, 6, 9, 13, 20].map((mat, i) => {
      const flows = Array.from({ length: mat * 2 }, (_, k) => ({
        t: (k + 1) / 2,
        cf: (k + 1 === mat * 2 ? 100 : 0) + 3,
      }));
      const price = flows.reduce((a, f) => a + f.cf * Math.exp(-spot(f.t) * f.t), 0);
      return { ticker: `B${i}`, price, flows, duration: mat * 0.6 };
    });
    const fit = fitNelsonSiegelZeroCurve(bonds)!;
    expect(fit).not.toBeNull();
    expect(fit.rmseBps).toBeLessThan(1);
    for (const t of [1, 3, 5, 10, 15]) {
      expect(fit.spotTeaPct(t)).toBeCloseTo((Math.exp(spot(t)) - 1) * 100, 1);
    }
  });
  it("con menos de 3 bonos no ajusta", () => {
    expect(fitNelsonSiegelZeroCurve([])).toBeNull();
  });
});

describe("Ola 3 · VaR sin cortes de cupón", () => {
  const pt = (date: string, price: number): HistoricalPoint => ({
    date, price, yieldPct: null, spreadVsCurveBps: null, volumeArsM: null, isReal: true,
  });
  it("la caída por pago de renta/amortización no cuenta como pérdida de mercado", () => {
    const PAYS = ["2026-06-10", "2026-06-24", "2026-07-09"];
    const series: HistoricalPoint[] = [];
    const start = new Date(Date.UTC(2026, 5, 1, 12));
    let px = 60;
    for (let i = 0; i < 60; i++) {
      const d = new Date(start);
      d.setUTCDate(d.getUTCDate() + i);
      if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue;
      const iso = d.toISOString().slice(0, 10);
      if (PAYS.includes(iso)) px -= 4; // corte de cupón + amortización (bono mensual)
      px *= 1 + (i % 2 === 0 ? 0.002 : -0.002);
      series.push(pt(iso, px));
    }
    const base = { ticker: "AL30", series, currentYield: null, currentVolumeArsM: null, ggalVar95DailyPct: 3, source: "local_store" as const };
    const naive = computeHistoricalBondStats(base);
    const fixed = computeHistoricalBondStats({ ...base, paymentDates: PAYS });
    expect(naive.var95DailyPct!).toBeLessThan(-0.5);
    expect(fixed.var95DailyPct!).toBeGreaterThan(-0.5);
  });
  it("infiere los pagos vencidos que el catálogo no trae", () => {
    const dates = paymentDatesForHistory(bond("AL30"), "2026-01-01");
    expect(dates).toContain("2026-07-09");
    expect(dates).toContain("2026-01-09");
  });
});

describe("Ola 3 · promedio TAMAR con serie en vivo", () => {
  it("extiende el promedio estático del catálogo con las observaciones posteriores", () => {
    const b = bond("TMF27");
    const extra = [
      { date: "2026-12-18", value: 30 },
      { date: "2026-12-21", value: 30 },
    ];
    const res = resolveTamarHistoricalAverage(b, extra, "2026-12-31")!;
    expect(res.obsDays).toBe(b.historicalTamarObsDays! + 2);
    expect(res.avgTna).toBeGreaterThan(b.historicalTamarAvgTNA!);
    expect(res.asOf).toBe("2026-12-21");
  });
  it("no usa observaciones posteriores a la fecha de fijación", () => {
    const b = bond("TMF27");
    const res = resolveTamarHistoricalAverage(b, [{ date: "2027-03-01", value: 99 }], "2026-12-31")!;
    expect(res.avgTna).toBe(b.historicalTamarAvgTNA);
  });
});

describe("Ola 3 · opciones embebidas en el VP", () => {
  it("dual: VP = flujos (intrínseco) + valor temporal de Margrabe", () => {
    const v = valuateBond({
      bond: bond("TXMJ9"),
      rem: REM,
      globalScenario: createGlobalFromRem(REM),
      quote: null,
      priceMode: "mid",
      valuationDateISO: "2026-12-21",
    });
    expect(v.embeddedOptionKind).toBe("dual_time_value");
    expect(v.embeddedOptionValuePV!).toBeGreaterThan(0);
    expect(v.presentValue).toBeCloseTo(v.straightPresentValue! + v.embeddedOptionValuePV!, 8);
    const m = margrabeMax(v.dualPayoff!.legA.presentValue, v.dualPayoff!.legB.presentValue, v.projectedFlows.at(-1)!.daysFromSettlement / 365, 0.14, 0.1, 0.65);
    expect(v.embeddedOptionValuePV!).toBeCloseTo(m.timeValuePV, 8);
  });
  it("Black put: paridad put-call y piso intrínseco", () => {
    const { totalPV, intrinsicPV } = blackPutPV(90, 100, 0.8, 1, 0.15);
    expect(intrinsicPV).toBeCloseTo(8, 8);
    expect(totalPV).toBeGreaterThan(intrinsicPV);
    expect(blackPutPV(150, 100, 0.8, 1, 0).totalPV).toBe(0);
  });
});

describe("Ola 3 · TIR de salida en CER/DL en la misma unidad que la de entrada", () => {
  it("interpola el crecimiento del índice entre flujos", () => {
    const flow = (d: number, amount: number) => ({
      date: "", paymentDate: "", daysFromSettlement: d, amount, principal: amount, coupon: 0, label: "",
    });
    const nominal = [flow(180, 110), flow(360, 121)];
    const real = [flow(180, 100), flow(360, 100)];
    expect(projectedIndexGrowth(nominal, real, 180)).toBeCloseTo(1.1, 10);
    expect(projectedIndexGrowth(nominal, real, 90)).toBeCloseTo(Math.sqrt(1.1), 10);
    expect(projectedIndexGrowth(nominal, real, 270)).toBeCloseTo(Math.sqrt(1.1 * 1.21), 10);
  });
});
