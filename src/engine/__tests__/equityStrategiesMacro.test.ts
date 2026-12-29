import { describe, expect, it } from "vitest";
import {
  buildMacroFactorDashboard,
  fitOlsHc1,
  projectMacroScenario,
} from "@/engine/equity/strategiesMacro";

function weekdayDates(startISO: string, count: number): string[] {
  const out: string[] = [];
  const d = new Date(`${startISO}T12:00:00Z`);
  while (out.length < count) {
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

function makeNormal(seed: number) {
  let a = seed >>> 0;
  const u = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return () => Math.sqrt(-2 * Math.log(Math.max(1e-12, u()))) * Math.cos(2 * Math.PI * u());
}

describe("strategiesMacro (EMBI + SPY)", () => {
  it("fitOlsHc1 recupera coeficientes exactos y errores estándar HC1 positivos", () => {
    const rand = makeNormal(123);
    const n = 80;
    const X: number[][] = [];
    const y: number[] = [];
    for (let i = 0; i < n; i++) {
      const x1 = 0.04 * rand();
      const x2 = 0.02 * rand();
      X.push([1, x1, x2]);
      y.push(0.002 - 1.5 * x1 + 0.9 * x2 + 0.005 * rand());
    }

    const fit = fitOlsHc1(X, y);
    expect(fit).not.toBeNull();
    expect(fit!.betas[1]).toBeCloseTo(-1.5, 1);
    expect(fit!.betas[2]).toBeCloseTo(0.9, 1);
    expect(fit!.rSquared).toBeGreaterThan(0.9);
    expect(fit!.stdErrors.every((se) => se > 0 && Number.isFinite(se))).toBe(true);
  });

  it("detecta elasticidad EMBI, beta SPY, residuo negativo (rezago) y escenario de compresión", () => {
    // 230 ruedas hábiles (~46 semanas cerradas > MIN_WEEKS = 30)
    const dates = weekdayDates("2025-01-06", 230);
    const rand = makeNormal(314);

    let embiLvl = 900;
    let spyLvl = 500;
    let ggalLvl = 50;

    const embi = [{ date: dates[0], value: embiLvl }];
    const spy = [{ date: dates[0], value: spyLvl }];
    const ggal = [{ date: dates[0], value: ggalLvl }];

    for (let i = 1; i < dates.length; i++) {
      // En las últimas 20 ruedas el EMBI comprime fuerte, pero GGAL se queda rezagada
      const rEmbi = i >= dates.length - 20 ? -0.006 : 0.012 * rand();
      const rSpy = 0.007 * rand();
      const lagShock = i >= dates.length - 20 ? -0.008 : 0.004 * rand();
      const rGgal = -1.4 * rEmbi + 0.8 * rSpy + lagShock;

      embiLvl *= 1 + rEmbi;
      spyLvl *= 1 + rSpy;
      ggalLvl *= 1 + rGgal;

      embi.push({ date: dates[i], value: embiLvl });
      spy.push({ date: dates[i], value: spyLvl });
      ggal.push({ date: dates[i], value: ggalLvl });
    }

    const dash = buildMacroFactorDashboard({
      items: [
        {
          symbol: "GGAL",
          name: "Grupo Financiero Galicia",
          sector: "Bancos",
          isMerval: true,
          isThin: false,
          seriesUsdCcl: ggal,
        },
      ],
      embi,
      spy,
      targetEmbi: 450,
      spyShockPct: 0,
      horizonWeeks: 4,
    });

    expect(dash.embiSpot).toBeCloseTo(embiLvl, 4);
    expect(dash.rows).toHaveLength(1);
    const row = dash.rows[0];
    expect(row.isReliable).toBe(true);
    // Elasticidad por +10% EMBI ≈ -14% (con algo de atenuación por el shock de rezago)
    expect(row.embiElasticityPct!).toBeLessThan(-8);
    expect(row.spyBeta!).toBeGreaterThan(0.3);
    expect(row.rSquared!).toBeGreaterThan(0.5);
    // GGAL quedó rezagada frente a la compresión de EMBI → residuo y Z negativos
    expect(row.residualPct!).toBeLessThan(0);
    expect(row.residualZ!).toBeLessThan(-1);
    // Escenario compresión EMBI hacia 450 pb → retorno proyectado positivo y banda ordenada
    expect(row.scenarioReturnPct!).toBeGreaterThan(0);
    expect(row.scenarioLowPct!).toBeLessThanOrEqual(row.scenarioReturnPct!);
    expect(row.scenarioHighPct!).toBeGreaterThanOrEqual(row.scenarioReturnPct!);
  });

  it("projectMacroScenario usa extrapolación log-proporcional y nunca cae por debajo de -100%", () => {
    const res = projectMacroScenario({
      embiBeta: -1.8,
      embiSe: 0.3,
      spyBeta: 1.0,
      embiSpot: 700,
      targetEmbi: 2100, // triplica riesgo país
      spyShockPct: -20,
    });
    expect(res).not.toBeNull();
    expect(res!.centralPct).toBeLessThan(0);
    expect(res!.lowPct).toBeGreaterThan(-100);
    expect(res!.lowPct).toBeLessThan(res!.centralPct);
    expect(res!.highPct).toBeGreaterThan(res!.centralPct);
  });
});
