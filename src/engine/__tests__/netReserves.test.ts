import { describe, expect, it } from "vitest";
import { estimateAfter, listTemplates, measureCarryError, readNetReserves, splitTemplate } from "@/engine/macro/netReserves";
import { loadMacroSeries } from "./helpers/macroFixture";

const series = loadMacroSeries();
const reading = readNetReserves(series)!;
const template = (month: string) => reading.templates.find((t) => t.date.startsWith(month))!;

describe("reservas netas y supernetas", () => {
  it("la cuenta de octubre de 2026, renglón por renglón", () => {
    const october = template("2026-10");
    expect(october).toMatchObject({
      date: "2026-10-31",
      brutas: 48565.45,
      parts: { encajes: 14939.46, swap: 19535.65, repo: 2522.27, otras: 89.86, tesoro: 830.03, bopreal: 4221.53 },
      netas: 11478.21,
      supernetas: 6426.65,
    });
    expect(reading.official).toBe(october);
  });

  it("las supernetas son el total de la planilla a 12 meses", () => {
    // Brutas más los tres renglones de la sección II, sin repartir nada.
    const total = 48565.45 - 20080.88 - 19535.65 - 2522.27;
    expect(template("2026-10").supernetas).toBeCloseTo(total, 2);
  });

  it("contra lo publicado: PPI, enero de 2025; BCRA, fin de 2024", () => {
    // PPI calcula −10.042 con la misma planilla. El IPOM del BCRA da −2,4 miles de millones, sin el Tesoro ni el BOPREAL.
    expect(Math.round(template("2025-01").supernetas)).toBe(-10042);
    expect(template("2024-12").netas / 1000).toBeCloseTo(-2.5, 1);
  });

  it("una nota que suma más que su renglón no se reparte", () => {
    const row = { brutas: 100, prestamosYDepositos: 10, swaps: 0, otros: 0, encajes: 12, tesoro: 0, organismos: 0, otrasCuentas: 0 };
    expect(() => splitTemplate(row)).toThrow("suma más");
    expect(splitTemplate({ ...row, encajes: 10.4 }).parts.bopreal).toBe(0);
  });

  it("un mes al que le falta una parte no se calcula", () => {
    const partial = { ...series, "planilla-swap": series["planilla-swap"].slice(0, -1) };
    expect(listTemplates(partial).at(-1)!.date).toBe("2026-09-30");
    expect(readNetReserves({ ...series, "planilla-brutas": [] })).toBeNull();
  });
});

describe("estimación después de la última planilla", () => {
  it("usa los datos diarios y arrastra el resto, con el swap al yuan del día", () => {
    const { estimate } = reading;
    expect(estimate!.date).toBe("2026-12-18");
    expect(estimate!.brutas).toBe(51833);
    expect(estimate!.parts.repo).toBe(reading.official.parts.repo);
    // 130.000 M de yuanes: el dólar pasó de 6,65 a 6,70 yuanes y el swap vale menos.
    const yuan = (date: string) => series.yuan.filter(([d]) => d <= date).at(-1)![1];
    expect((estimate!.parts.swap * yuan("2026-12-18")) / 1000).toBeCloseTo(130, 0);
    expect(estimate!.netas).toBeCloseTo(12251, -1);
    expect(estimate!.supernetas).toBeCloseTo(6399, -1);
    expect(reading.daily[0].date > "2026-10-31").toBe(true);
  });

  it("sin el yuan arrastra el swap, y sin datos diarios no estima", () => {
    const noYuan = readNetReserves({ ...series, yuan: [] })!;
    expect(noYuan.estimate!.parts.swap).toBe(reading.official.parts.swap);
    expect(readNetReserves({ ...series, "encajes-dolares": [] })).toMatchObject({ estimate: null, daily: [], error: null });
  });

  it("probada con planillas viejas, se equivoca en lo que cambió lo arrastrado", () => {
    // Desde agosto de 2026 se estima octubre, que ya se conoce.
    const october = estimateAfter(template("2026-08"), { ...series, yuan: [] }).find((d) => d.date === "2026-10-30")!;
    const carried = (["swap", "repo", "otras"] as const).reduce((sum, k) => sum + template("2026-10").parts[k] - template("2026-08").parts[k], 0);
    expect(Math.abs(october.netas - template("2026-10").netas - carried)).toBeLessThan(2);
  });

  it("el margen sale de comparar planillas con la misma cantidad de meses de atraso", () => {
    const { error } = reading;
    expect(error).toEqual(measureCarryError(reading.templates, 2));
    expect(error!.cases).toBe(reading.templates.length - 2);
    expect(error!.netas.typical).toBeGreaterThan(0);
    expect(error!.netas.typical).toBeLessThan(error!.netas.max);
    expect(measureCarryError(reading.templates.slice(-5), 1)).toBeNull();
  });
});
