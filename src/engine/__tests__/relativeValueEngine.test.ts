import { describe, expect, it } from "vitest";
import {
  buildRelativeValueSeries,
  computeMeanReversionHalfLife,
  computeRelativeValueUniverse,
} from "@/engine/relativeValueEngine";

describe("relativeValueEngine", () => {
  it("computes causal rolling z-scores and flags rich/cheap signals without premature backtest", () => {
    const raw = [];
    for (let i = 0; i < 60; i++) {
      const date = `2026-${String(Math.floor(i / 28) + 1).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}`;
      // Oscillate tightly around 10, then jump to 18 on the final day
      const val = i === 59 ? 18 : 10 + Math.sin(i * 0.5) * 0.8;
      raw.push({ date, value: val });
    }

    const res = buildRelativeValueSeries({
      id: "test-spread",
      label: "GD30 vs AL30",
      category: "legislation",
      unit: "%",
      description: "Test",
      legs: ["GD30", "AL30"],
      rawPoints: raw,
      windowDays: 30,
    });

    expect(res.zScore).toBeGreaterThan(2);
    expect(res.signal).toBe("rich");
    expect(res.percentile).toBeGreaterThan(95);
    expect("backtest" in res).toBe(false);
  });

  it("estimates positive mean-reversion half-life for an oscillating OU series", () => {
    const series: number[] = [];
    let x = 0;
    for (let i = 0; i < 120; i++) {
      // Strong mean reversion with slight deterministic perturbation
      x = 0.7 * x + Math.sin(i * 0.9) * 0.5;
      series.push(x);
    }
    const hl = computeMeanReversionHalfLife(series);
    expect(hl).not.toBeNull();
    expect(hl!).toBeGreaterThan(0);
    expect(hl!).toBeLessThan(20);
  });

  it("builds full relative value universe from aligned ticker closes", () => {
    const mk = (base: number) =>
      Array.from({ length: 40 }, (_, i) => ({
        date: `2026-${String(Math.floor(i / 28) + 1).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}`,
        close: base + Math.sin(i * 0.4) * 0.5,
      }));

    const universe = computeRelativeValueUniverse({
      pricesByTicker: {
        GD30D: mk(55),
        AL30D: mk(52),
        AL30C: mk(50),
        GD35D: mk(50),
        GD41D: mk(56),
      },
      embiSeries: Array.from({ length: 40 }, (_, i) => ({
        date: `2026-${String(Math.floor(i / 28) + 1).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}`,
        value: 700 + i,
      })),
      windowDays: 30,
    });

    const ids = universe.map((u) => u.id);
    expect(ids).toContain("leg-GD30-AL30");
    expect(ids).toContain("fx-canje-al30");
    expect(ids).toContain("fly-GD30-GD35-GD41");
    expect(ids).toContain("macro-embi");
  });
});
