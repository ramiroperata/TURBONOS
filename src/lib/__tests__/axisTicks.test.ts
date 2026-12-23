import { describe, expect, it } from "vitest";
import { buildLinearAxis } from "@/lib/axisTicks";

describe("buildLinearAxis", () => {
  it("las tasas del 23/12/2026: de 1,66% a 2,39% salía solo la marca de 2,0%", () => {
    const { ticks, decimals } = buildLinearAxis([1.66, 2.05, 2.39], { pad: 0.05, targetCount: 5 });
    expect(ticks).toEqual([1.8, 2, 2.2, 2.4]);
    expect(decimals).toBe(1);
  });

  it("siempre deja al menos dos marcas adentro, y no más de doce", () => {
    for (const span of [0.03, 0.4, 0.77, 0.95, 1.3, 2.4, 9, 47, 880, 12_345]) {
      for (let i = 0; i < 40; i++) {
        const lo = (i * span) / 7;
        for (const targetCount of [4, 5, 6, 8]) {
          const { ticks, domain } = buildLinearAxis([lo, lo + span], { pad: 0, targetCount });
          expect(ticks.length, `${lo} + ${span}, ${targetCount}`).toBeGreaterThanOrEqual(2);
          expect(ticks.length).toBeLessThanOrEqual(12);
          expect(ticks[0]).toBeGreaterThanOrEqual(domain[0] - 1e-6);
          expect(ticks.at(-1)!).toBeLessThanOrEqual(domain[1] + 1e-6);
        }
      }
    }
  });

  it("donde ya había dos marcas o más, no cambia nada", () => {
    expect(buildLinearAxis([0, 12], { pad: 0, targetCount: 5 }).ticks).toEqual([0, 5, 10]);
    expect(buildLinearAxis([1.87, 2.65], { pad: 0.05, targetCount: 5 }).ticks).toEqual([2, 2.5]);
  });
});
