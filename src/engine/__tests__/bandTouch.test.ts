import { describe, expect, it } from "vitest";
import remJson from "@/data/rem_defaults.json";
import rofexJson from "@/data/rofex_defaults.json";
import { ELECTION, PREVIOUS_ELECTION } from "@/data/macro/election";
import { buildInflationPath, createBandProjector } from "@/engine/macro/bandProjection";
import { readBandTouch, touchProbabilities, varianceUntil, type TouchNode } from "@/engine/macro/bandTouch";
import { annualVolatilityPct } from "@/engine/macro/riskCarry";
import type { MacroPoint } from "@/types/macro";
import { loadMacroSeries } from "./helpers/macroFixture";

const series = loadMacroSeries();
const REM = remJson.monthly;
const band = createBandProjector({
  floor: series["banda-piso"],
  ceiling: series["banda-techo"],
  inflationFor: buildInflationPath({ published: series["inflacion-mensual"], market: null, rem: REM }),
})!;

/** Distribución normal acumulada (Abramowitz y Stegun 26.2.17, error menor a 1e-7). */
function normal(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const tail =
    (Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI)) *
    t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x > 0 ? 1 - tail : tail;
}

/** Fórmula cerrada del primer toque con tendencia pareja: N((−b+m)/s) + e^(2mb/s²)·N((−b−m)/s). */
function closedForm(distance: number, approach: number, variance: number): number {
  const s = Math.sqrt(variance);
  return normal((approach - distance) / s) + Math.exp((2 * approach * distance) / variance) * normal((-distance - approach) / s);
}

/** Futuros y barrera que crecen parejo, en `count` tramos iguales. */
function steady(input: { spot: number; barrier: number; forward: number; end: number; variance: number; count: number }): TouchNode[] {
  const { spot, barrier, forward, end, variance, count } = input;
  return Array.from({ length: count }, (_, i) => {
    const share = (i + 1) / count;
    return { date: String(i), forward: spot * Math.pow(forward / spot, share), barrier: barrier * Math.pow(end / barrier, share), variance: variance * share };
  });
}

describe("probabilidad de tocar una barrera", () => {
  const base = { spot: 1600, barrier: 2000, forward: 2000, end: 2300, variance: 0.04 };
  // Lo que el dólar se acerca al techo en promedio, en logaritmos.
  const approach = Math.log(2000 / 1600) - 0.02 - Math.log(2300 / 2000);

  it("coincide con la fórmula cerrada, con un tramo o con doce", () => {
    const exact = closedForm(Math.log(2000 / 1600), approach, 0.04);
    for (const count of [1, 3, 12]) {
      expect(touchProbabilities({ ...base, side: "techo", nodes: steady({ ...base, count }) }).at(-1), String(count)).toBeCloseTo(exact, 4);
    }
  });

  it("sin tendencia, tocar es el doble de terminar del otro lado", () => {
    const variance = 0.04;
    // Con el futuro en spot·e^(σ²t/2) el logaritmo no sube ni baja.
    const nodes = [{ date: "", forward: 1600 * Math.exp(variance / 2), barrier: 2000, variance }];
    const ends = normal(-Math.log(2000 / 1600) / 0.2);
    expect(touchProbabilities({ spot: 1600, barrier: 2000, side: "techo", nodes })[0]).toBeCloseTo(2 * ends, 4);
  });

  it("el piso es la misma cuenta del otro lado", () => {
    const nodes = [{ date: "", forward: 1600, barrier: 1300, variance: 0.04 }];
    expect(touchProbabilities({ spot: 1600, barrier: 1300, side: "piso", nodes })[0]).toBeCloseTo(closedForm(Math.log(1600 / 1300), 0.02, 0.04), 4);
  });

  it("nunca baja con el plazo, aunque el techo se aleje", () => {
    const nodes = [0.01, 0.02, 0.03].map((variance, i) => ({ date: String(i), forward: 1600, barrier: 1800 + 300 * i, variance }));
    const [a, b, c] = touchProbabilities({ spot: 1600, barrier: 1750, side: "techo", nodes });
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThanOrEqual(a);
    expect(c).toBeGreaterThanOrEqual(b);
  });

  it("con el dólar en el techo ya lo tocó", () => {
    expect(touchProbabilities({ spot: 2000, barrier: 2000, side: "techo", nodes: steady({ ...base, count: 2 }) })).toEqual([1, 1]);
  });
});

describe("volatilidad", () => {
  /** A3500 (BCRA, serie 5) del 30/07/2025 al 24/10/2025. */
  const BEFORE_2025 = [
    1294.1667, 1351.8333, 1361.3333, 1361.8333, 1351.1667, 1333.6667, 1331.0833, 1329.4167, 1330.5, 1321.5, 1318.0, 1308.3333, 1298.8333,
    1292.3333, 1298.5, 1309.25, 1321.5833, 1344.1667, 1352.3333, 1359.4167, 1343.6667, 1323.8333, 1371.1667, 1368.25, 1360.1667, 1362.3333,
    1365.4167, 1422.1667, 1418.6667, 1419.9167, 1427.5833, 1447.1667, 1462.0, 1464.6667, 1471.4167, 1474.25, 1474.75, 1425.6667, 1354.1667,
    1343.3333, 1325.0833, 1332.0, 1341.0, 1366.5833, 1423.8333, 1424.75, 1424.75, 1429.75, 1429.75, 1429.75, 1451.75, 1347.6667, 1359.8333,
    1373.5, 1387.1667, 1439.5, 1462.8333, 1484.75, 1487.0833, 1484.0, 1485.9167,
  ].map((value, i): MacroPoint => [String(i), value]);

  it("la de la previa electoral de 2025 sale de sus 60 ruedas", () => {
    const { pct, sessions } = PREVIOUS_ELECTION.volatility;
    expect(BEFORE_2025).toHaveLength(sessions + 1);
    expect(annualVolatilityPct(BEFORE_2025, sessions)).toBeCloseTo(pct, 1);
  });

  it("la varianza suma cada escalón por los días que rige", () => {
    const steps = [{ fromISO: "2026-01-01", pct: 10 }, { fromISO: "2026-07-02", pct: 30 }];
    expect(varianceUntil(steps, "2026-01-01", "2026-07-02")).toBeCloseTo((0.01 * 182) / 365, 10);
    expect(varianceUntil(steps, "2026-01-01", "2027-01-01")).toBeCloseTo((0.01 * 182 + 0.09 * 183) / 365, 10);
    expect(varianceUntil(steps, "2026-10-01", "2026-10-02")).toBeCloseTo(0.09 / 365, 10);
  });
});

describe("lectura con datos reales del 22/12/2026", () => {
  const input = { dollar: series["dolar-oficial"], band, futures: rofexJson.futures, remPath: REM };
  const reading = readBandTouch(input)!;
  const at = (month: string) => reading.rows.find((r) => r.date.startsWith(month))!;

  it("un renglón por futuro, con las dos volatilidades", () => {
    expect(reading.rows.map((r) => r.date)).toEqual(rofexJson.futures.map((f) => f.maturityDate));
    expect(reading.volatilityPct).toBeCloseTo(7.1, 1);
    expect(reading.electionFromISO).toBe("2027-07-29");
    expect(reading.electionFromISO < ELECTION.firstRound).toBe(true);
  });

  it("coincide con una simulación aparte", () => {
    // Python, 400.000 caminos con un paso por día: el error de muestreo no llega a 0,15 puntos.
    for (const [month, calm, election] of [["2027-08", 0.07, 5.15], ["2027-09", 0.26, 14.62], ["2027-10", 0.93, 24.1], ["2027-11", 3.14, 33.58]] as const) {
      expect(Math.abs(at(month).calm - calm), month).toBeLessThan(0.2);
      expect(Math.abs(at(month).election - election), month).toBeLessThan(0.2);
    }
  });

  it("antes de la previa electoral los dos casos son iguales, y después el de 2025 da más", () => {
    expect(at("2027-06").election).toBeCloseTo(at("2027-06").calm, 4);
    expect(at("2027-10").election).toBeGreaterThan(at("2027-10").calm);
  });

  it("futuro contra REM: el promedio ponderado devuelve el futuro", () => {
    const { date, twoOutcomes } = at("2027-11");
    const [spotDate, spot] = reading.spot;
    expect([spotDate, date]).toEqual(["2026-12-22", "2027-11-30"]);
    // El REM desde el 22/12: los nueve días que quedan de diciembre y once meses enteros.
    const rem = REM.reduce((value, m) => value * Math.pow(1 + m.devalMonthlyPct / 100, m.month === "2026-12" ? 9 / 31 : 1), spot);
    const share = twoOutcomes! / 100;
    const future = rofexJson.futures.at(-1)!.settlement;
    expect(Math.abs(share * band.at(date)!.ceiling + (1 - share) * rem - future)).toBeLessThan(5);
  });

  it("el piso queda demasiado lejos", () => {
    expect(reading.floorPct).toBeLessThan(0.01);
  });

  it("sin datos no inventa", () => {
    expect(readBandTouch({ ...input, band: null })).toBeNull();
    expect(readBandTouch({ ...input, futures: [] })).toBeNull();
    expect(readBandTouch({ ...input, dollar: series["dolar-oficial"].slice(-100) })).toBeNull();
    expect(readBandTouch({ ...input, remPath: [] })!.rows.every((r) => r.twoOutcomes === null)).toBe(true);
  });
});
