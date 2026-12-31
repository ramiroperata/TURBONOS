import { describe, expect, it } from "vitest";
import { shiftMonth } from "@/engine/macro/months";
import {
  buildMacroRegimeSeries,
  classifyMacroRegime,
  evaluatePerformanceByRegime,
  monthlyReturnsFromDaily,
  yoyFromMonthlyIndex,
} from "@/engine/research/macroRegimes";
import type { MacroPoint } from "@/types/macro";

function monthsFrom(start: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => shiftMonth(start, i));
}

describe("macroRegimes", () => {
  it("clasifica los cuatro cuadrantes del Investment Clock", () => {
    expect(classifyMacroRegime(0.4, -0.3)).toBe("recuperacion");
    expect(classifyMacroRegime(0.4, 0.2)).toBe("sobrecalentamiento");
    expect(classifyMacroRegime(-0.2, 0.5)).toBe("estanflacion");
    expect(classifyMacroRegime(-0.2, -0.1)).toBe("desaceleracion");
  });

  it("yoyFromMonthlyIndex calcula variaciones interanuales exactas sin interpolar huecos", () => {
    const ms = monthsFrom("2024-01", 15);
    const levels: MacroPoint[] = ms
      .map((m, i): MacroPoint => [`${m}-01`, 100 + i * 2])
      .filter(([d]) => !d.startsWith("2024-02")); // hueco en feb-2024
    const yoy = yoyFromMonthlyIndex(levels);
    // 2025-01 tiene base 2024-01 (100 -> 124 = +24%); 2025-02 NO tiene base y no debe aparecer.
    expect(yoy.some(([d]) => d === "2025-02-01")).toBe(false);
    expect(yoy.find(([d]) => d === "2025-01-01")?.[1]).toBeCloseTo(24, 6);
  });

  it("buildMacroRegimeSeries respeta continuidad de 6 meses y calcula racha y conteos", () => {
    const ms = monthsFrom("2025-01", 10);
    // Actividad acelera de forma sostenida; inflación baja de forma sostenida -> Recuperación.
    const growthYoY: MacroPoint[] = ms.map((m, i) => [`${m}-01`, 1 + i * 0.5]);
    const inflationYoY: MacroPoint[] = ms.map((m, i) => [`${m}-01`, 6 - i * 0.4]);
    const res = buildMacroRegimeSeries({
      region: "us",
      label: "Estados Unidos",
      growthLabel: "INDPRO",
      inflationLabel: "CPI",
      sources: [],
      growthYoY,
      inflationYoY,
    });
    // Con 10 meses contiguos hay 5 ventanas completas (índices 5..9).
    expect(res.months).toHaveLength(5);
    expect(res.current?.regime).toBe("recuperacion");
    expect(res.streakMonths).toBe(5);
    expect(res.counts.recuperacion).toBe(5);

    // Con un hueco en el medio se pierden los meses cuya ventana de 6 no es contigua.
    const gapped = buildMacroRegimeSeries({
      region: "ar",
      label: "Argentina",
      growthLabel: "EMAE",
      inflationLabel: "IPC",
      sources: [],
      growthYoY: growthYoY.filter(([d]) => !d.startsWith("2025-05")),
      inflationYoY,
    });
    expect(gapped.months.length).toBeLessThan(res.months.length);
  });

  it("monthlyReturnsFromDaily compone ruedas y descarta meses incompletos (<10 ruedas)", () => {
    const dates = [
      ...Array.from({ length: 12 }, (_, i) => `2026-01-${String(i + 2).padStart(2, "0")}`),
      ...Array.from({ length: 5 }, (_, i) => `2026-02-${String(i + 2).padStart(2, "0")}`),
    ];
    const daily = dates.map(() => 0.01);
    const monthly = monthlyReturnsFromDaily(dates, daily);
    expect(monthly.has("2026-02")).toBe(false);
    expect(monthly.get("2026-01")).toBeCloseTo(1.01 ** 12 - 1, 10);
  });

  it("evaluatePerformanceByRegime devuelve null en anualizado y volatilidad con menos de 3 meses", () => {
    const ms = monthsFrom("2026-01", 6);
    const regimes = [
      { month: ms[0], growthYoY: 2, inflationYoY: 3, growthMa3: 2, inflationMa3: 3, growthDelta: 0.5, inflationDelta: -0.5, regime: "recuperacion" as const },
      { month: ms[1], growthYoY: 2, inflationYoY: 3, growthMa3: 2, inflationMa3: 3, growthDelta: 0.5, inflationDelta: -0.5, regime: "recuperacion" as const },
      { month: ms[2], growthYoY: 2, inflationYoY: 3, growthMa3: 2, inflationMa3: 3, growthDelta: 0.5, inflationDelta: -0.5, regime: "recuperacion" as const },
      { month: ms[3], growthYoY: 1, inflationYoY: 4, growthMa3: 1, inflationMa3: 4, growthDelta: -0.3, inflationDelta: 0.4, regime: "estanflacion" as const },
      { month: ms[4], growthYoY: 1, inflationYoY: 4, growthMa3: 1, inflationMa3: 4, growthDelta: -0.3, inflationDelta: 0.4, regime: "estanflacion" as const },
    ];
    const monthly = new Map<string, number>([
      [ms[0], 0.02],
      [ms[1], 0.03],
      [ms[2], -0.01],
      [ms[3], -0.02],
      [ms[4], -0.04],
    ]);
    const perf = evaluatePerformanceByRegime(monthly, regimes);
    expect(perf.totalMatchedMonths).toBe(5);
    expect(perf.byRegime.recuperacion.months).toBe(3);
    expect(perf.byRegime.recuperacion.annualizedReturn).not.toBeNull();
    expect(perf.byRegime.recuperacion.volatility).not.toBeNull();
    expect(perf.byRegime.recuperacion.positivePct).toBeCloseTo(2 / 3, 10);
    // Solo 2 meses en estanflación -> no anualiza ni calcula volatilidad.
    expect(perf.byRegime.estanflacion.months).toBe(2);
    expect(perf.byRegime.estanflacion.avgMonthlyReturn).toBeCloseTo(-0.03, 10);
    expect(perf.byRegime.estanflacion.annualizedReturn).toBeNull();
    expect(perf.byRegime.estanflacion.volatility).toBeNull();
    expect(perf.byRegime.desaceleracion.months).toBe(0);
    expect(perf.byRegime.desaceleracion.bestMonth).toBeNull();
  });
});
