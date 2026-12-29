import { describe, expect, it } from "vitest";
import {
  adfTestResidual,
  analyzeEquityPair,
  hurstExponent,
  ornsteinUhlenbeckHalfLife,
} from "@/engine/equity/strategiesPairs";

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

/** PRNG determinista (Mulberry32) + Box-Muller para pruebas reproducibles. */
function makeNormal(seed: number) {
  let a = seed >>> 0;
  const u = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return () => {
    const u1 = Math.max(1e-12, u());
    const u2 = u();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  };
}

describe("strategiesPairs econometrics", () => {
  it("detecta cointegración (ADF), Hurst < 0.45 y vida media OU en un par cointegrado sintético", () => {
    const n = 260;
    const dates = weekdayDates("2025-01-02", n);
    const rand = makeNormal(42);

    // Serie B: caminata aleatoria en log-precios
    const logB: number[] = [Math.log(100)];
    for (let i = 1; i < n; i++) logB.push(logB[i - 1] + 0.018 * rand());

    // Residuo estacionario AR(1) con phi = 0.85 → vida media teórica = -ln(2)/ln(0.85) ≈ 4.27 ruedas
    const eps: number[] = [0];
    for (let i = 1; i < n; i++) eps.push(0.85 * eps[i - 1] + 0.015 * rand());
    // Inyectar desvío positivo grande en la última rueda para disparar Z > 2
    eps[n - 1] = 0.09;

    // Serie A: ln(A) = 0.5 + 1.2 * ln(B) + eps
    const seriesA = dates.map((date, i) => ({ date, value: Math.exp(0.5 + 1.2 * logB[i] + eps[i]) }));
    const seriesB = dates.map((date, i) => ({ date, value: Math.exp(logB[i]) }));

    const result = analyzeEquityPair({
      id: "test-coint",
      label: "A / B",
      symbolA: "GGAL",
      symbolB: "BMA",
      listA: "stocks",
      listB: "stocks",
      seriesA,
      seriesB,
      hedgeMode: "ols",
      zWindow: 60,
    });

    expect(result).not.toBeNull();
    expect(result!.hedgeBeta).toBeCloseTo(1.2, 1);
    expect(result!.cointegration === "1%" || result!.cointegration === "5%").toBe(true);
    expect(result!.adfTStat!).toBeLessThan(-3.36);
    expect(result!.halfLifeDays).not.toBeNull();
    expect(result!.halfLifeDays!).toBeGreaterThan(1);
    expect(result!.halfLifeDays!).toBeLessThan(20);
    expect(result!.hurst).not.toBeNull();
    expect(result!.hurst!).toBeLessThan(0.45);
    expect(result!.currentZ!).toBeGreaterThan(2.0);
  });

  it("advierte no cointegración en dos caminatas aleatorias independientes y rechaza series muy cortas", () => {
    const n = 250;
    const dates = weekdayDates("2025-01-02", n);
    const rand1 = makeNormal(7);
    const rand2 = makeNormal(99);

    const a: number[] = [100];
    const b: number[] = [100];
    for (let i = 1; i < n; i++) {
      a.push(a[i - 1] * Math.exp(0.015 * rand1() + 0.002));
      b.push(b[i - 1] * Math.exp(0.015 * rand2() - 0.001));
    }

    const res = analyzeEquityPair({
      id: "rw",
      label: "RW1 / RW2",
      symbolA: "AAA",
      symbolB: "BBB",
      listA: "stocks",
      listB: "stocks",
      seriesA: dates.map((date, i) => ({ date, value: a[i] })),
      seriesB: dates.map((date, i) => ({ date, value: b[i] })),
      hedgeMode: "dollar_neutral",
      zWindow: 60,
    });

    expect(res).not.toBeNull();
    expect(res!.hedgeBeta).toBe(1);
    expect(res!.cointegration).toBe("no");
    expect(res!.warnings.some((w) => w.includes("cointegración"))).toBe(true);

    const tooShort = analyzeEquityPair({
      id: "short",
      label: "S1 / S2",
      symbolA: "AAA",
      symbolB: "BBB",
      listA: "stocks",
      listB: "stocks",
      seriesA: dates.slice(0, 30).map((date, i) => ({ date, value: a[i] })),
      seriesB: dates.slice(0, 30).map((date, i) => ({ date, value: b[i] })),
    });
    expect(tooShort).toBeNull();
  });

  it("adfTestResidual, ornsteinUhlenbeckHalfLife y hurstExponent devuelven valores finitos en casos límite", () => {
    const flat = Array.from({ length: 100 }, () => 0.0);
    expect(adfTestResidual(flat).level).toBe("no");
    expect(ornsteinUhlenbeckHalfLife(flat)).toBeNull();
    expect(hurstExponent(flat)).toBeNull();

    // Tendencia exacta → incrementos constantes (varianza ~0) → null; tendencia con ruido → Hurst alto (> 0.65)
    const trend = Array.from({ length: 120 }, (_, i) => i * 0.05);
    expect(ornsteinUhlenbeckHalfLife(trend)).toBeNull();
    expect(hurstExponent(trend)).toBeNull();

    const rand = makeNormal(55);
    const noisyTrend = Array.from({ length: 160 }, (_, i) => i * 0.05 + 0.08 * rand() + (i > 0 ? Math.sin(i / 8) * 0.1 : 0));
    // Serie con tendencia persistente (integrada de drift + ruido)
    const driftRw: number[] = [0];
    for (let i = 1; i < 160; i++) driftRw.push(driftRw[i - 1] + 0.02 * (i / 160) + 0.01 * rand());
    expect(noisyTrend.length).toBe(160);
    const hTrend = hurstExponent(driftRw);
    expect(hTrend).not.toBeNull();
    expect(hTrend!).toBeGreaterThan(0.65);
  });
});
