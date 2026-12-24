import { describe, expect, it } from "vitest";
import planilla from "@/data/macro/planilla_reservas.json";
import { FUND_FLOWS, RESERVES_TARGET } from "@/data/macro/reservesTarget";
import { changeOnFundBasis, readReservesTarget } from "@/engine/macro/reservesTarget";
import type { MacroPoint } from "@/types/macro";
import { loadMacroSeries } from "./helpers/macroFixture";

const series = loadMacroSeries();
const read = (from = series) => readReservesTarget(from, RESERVES_TARGET, FUND_FLOWS);
/** Reservas y encajes que publicó el BCRA en las fechas que midió el FMI. */
const withDays = (reservas: MacroPoint[], encajes: MacroPoint[]) => ({ ...series, reservas, "encajes-dolares": encajes });

describe("meta de reservas del FMI", () => {
  it("las metas cierran con lo que dice el informe", () => {
    const { marks } = RESERVES_TARGET;
    const at = (date: string) => marks.find((m) => m.date === date)!;
    // "Exceeded by US$3.9 billion" a junio, y "at least US$8 billion" en 2026.
    expect(at("2026-06-30").actualM! - at("2026-06-30").adjustedM!).toBe(3_900);
    expect(at("2026-12-31").targetM - at("2025-12-31").actualM!).toBe(8_000);
    expect(marks.map((m) => m.date)).toEqual([...marks.map((m) => m.date)].sort());
    expect(FUND_FLOWS.flows.map(([d]) => d)).toEqual([...FUND_FLOWS.flows.map(([d]) => d)].sort());
  });

  it("los préstamos que separan el piso del techo son los que suma la planilla de noviembre", () => {
    const { months } = planilla as { months: Record<string, { organismos: number }> };
    expect(RESERVES_TARGET.loansM).toBe(Math.round(months["2026-11"].organismos - months["2026-10"].organismos));
  });

  it("entre dos mediciones del FMI, la cuenta se aparta lo que dice la tarjeta", () => {
    // De junio a septiembre el FMI midió +1.200 (de 7,4 a 8,6 en el año) y de septiembre al 27/11, −1.300.
    const days = withDays(
      [["2026-06-30", 44870], ["2026-09-30", 46092], ["2026-11-27", 48706]],
      [["2026-06-30", 12335.2124], ["2026-09-30", 13293.2218], ["2026-11-27", 17321.5362]]
    );
    const measured = new Map(read().measured.map((p) => [p.date, p.changeM]));
    for (const [from, to] of [["2026-06-30", "2026-09-30"], ["2026-09-30", "2026-11-27"]]) {
      const own = changeOnFundBasis(days, from, to, FUND_FLOWS)!;
      expect(Math.abs(own - (measured.get(to)! - measured.get(from)!)), `${from} a ${to}`).toBeLessThanOrEqual(RESERVES_TARGET.checkedErrorM);
    }
  });

  it("estima desde la última medición sin contar el desembolso del FMI", () => {
    const { last, estimate, next, following, projectionM, yearStartM } = read(
      withDays([["2026-11-27", 48706], ["2026-12-21", 52131], ["2026-12-22", 52115], ["2026-12-23", 52200]], [["2026-11-27", 17321.5362], ["2026-12-21", 17708.5105], ["2026-12-22", 17767.4737]])
    );
    expect(last).toEqual({ date: "2026-11-27", changeM: -4_800 });
    expect([next?.date, following?.date, projectionM, yearStartM]).toEqual(["2026-12-31", "2027-06-30", -1_100, -12_100]);
    // El 23 todavía no tiene encajes: vale el 22. 52.115 − 17.767,5 − (48.706 − 17.321,5) = 2.963,1, menos 636 M de DEG.
    expect(estimate!.date).toBe("2026-12-22");
    expect(estimate!.highM).toBeCloseTo(-4_800 + 2_963.06 - 868.36, 0);
    expect(estimate!.highM - estimate!.lowM).toBe(RESERVES_TARGET.loansM);
  });

  it("devolverle capital al FMI baja las reservas y no la cuenta", () => {
    const paid = 250 * FUND_FLOWS.usdPerSdr;
    const days = withDays([["2026-12-23", 52_000], ["2026-12-24", 52_000 - paid]], [["2026-12-23", 17_000], ["2026-12-24", 17_000]]);
    expect(changeOnFundBasis(days, "2026-12-23", "2026-12-24", FUND_FLOWS)).toBeCloseTo(0, 6);
  });

  it("no pasa de la fecha de la meta, y sin datos diarios no estima", () => {
    const encajes: MacroPoint[] = [["2026-11-27", 17_000], ["2026-12-30", 17_000], ["2027-01-15", 17_000]];
    expect(read(withDays([["2026-11-27", 48_000], ["2026-12-30", 50_000], ["2027-01-15", 45_000]], encajes)).estimate!.date).toBe("2026-12-30");
    expect(read(withDays([["2026-12-30", 50_000]], encajes)).estimate).toBeNull();
    expect(read(withDays([], [])).estimate).toBeNull();
  });
});
