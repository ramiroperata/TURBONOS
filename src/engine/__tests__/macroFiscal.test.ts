import { describe, expect, it } from "vitest";
import { FISCAL_TARGET, type FiscalMark } from "@/data/macro/fiscalTarget";
import { buildEconomyRows, deskEconomy } from "@/engine/macro/desk";
import { readFiscalMonths, readFiscalTarget, readRealGrowth } from "@/engine/macro/fiscal";
import type { MacroPoint } from "@/types/macro";
import { loadMacroSeries } from "./helpers/macroFixture";

const series = loadMacroSeries();
/** Las series fiscales como estaban después de publicarse `month`. */
const upTo = (month: string): typeof series => ({
  ...series,
  ...Object.fromEntries(
    Object.entries(series).flatMap(([id, points]) => (/^(fiscal|rem-primario)/.test(id) ? [[id, points.filter(([date]) => date.slice(0, 7) <= month)]] : []))
  ),
});
const read = (from = series, marks: readonly FiscalMark[] = FISCAL_TARGET.marks) => readFiscalTarget(from, marks)!;

describe("resultado primario contra la meta del FMI", () => {
  it("hasta junio de 2026 descuenta solo los recursos extraordinarios, y da lo que publicó el FMI", () => {
    // Tercera revisión, cuadro 2: $4.426,8 miles de millones a marzo y $6.287,1 a junio. En 2025, $11.769,2.
    const [march, june] = read().checks;
    expect(march.counted / 1000).toBeCloseTo(4426.8, 1);
    expect(march.gap).toBeCloseTo(140_357.8, 0);
    expect(june.counted / 1000).toBeCloseTo(6287.1, 1);
    expect(june.gap).toBeCloseTo(-573_974.1, 0);
    expect([march.court, june.court]).toEqual([null, null]);
    expect(read().months.at(-1)!.before! / 1000).toBeCloseTo(11_769.2, 1);
  });

  it("para diciembre tampoco cuenta los pagos a la Ciudad, y llega al resultado según programa de Hacienda", () => {
    const { year, last, counted, next, checks, rem, unadjusted, later, courtExcluded, courtInBefore } = read();
    expect({ year, last, unadjusted, courtExcluded, courtInBefore }).toEqual({ year: "2026", last: "2026-11", unadjusted: [], courtExcluded: true, courtInBefore: true });
    expect(counted).toBeCloseTo(series["fiscal-programa"].reduce((sum, [, v]) => sum + v, 0), 3);
    expect(counted).toBeCloseTo(17_080_100, 0);
    const december = checks.at(-1)!;
    expect(december.court).toBeCloseTo(701_557.1, 0);
    expect(december.primary - december.extraordinary + december.court!).toBeCloseTo(counted, 6);
    expect(next).toMatchObject({ months: ["2026-12"] });
    expect(next!.needed).toBeCloseTo(16_259_900 - counted, 6);
    expect(next!.sameMonthsBefore).toBeCloseTo(-2_876_449.6, 1);
    expect(checks.map((c) => [c.mark.month, c.until])).toEqual([["2026-03", "2026-03"], ["2026-06", "2026-06"], ["2026-12", "2026-11"]]);
    // El REM pregunta por el resultado de Hacienda, sin los ajustes.
    expect(rem!.rest).toBeCloseTo(15_220_000 - 17_661_883.6, 0);
    expect(rem!.following).toBe(18_479_000.8);
    expect(later).toMatchObject({ month: "2027-06", amountM: 7_691_500 });
  });

  it("a mitad de año compara con la meta que viene, no con la última", () => {
    const { next, checks, courtExcluded } = read(upTo("2026-04"));
    expect(next!.check.mark.month).toBe("2026-06");
    expect(next!.months).toEqual(["2026-05", "2026-06"]);
    expect(checks).toHaveLength(2);
    expect(courtExcluded).toBe(false);
  });

  it("con el año cerrado no falta nada, y en enero mide contra la meta de junio de 2027", () => {
    const [primary, zero, program]: MacroPoint[] = [["2026-12-31", -2_000_000], ["2026-12-31", 0], ["2026-12-31", -1_900_000]];
    const whole = {
      ...series,
      "fiscal-primario": [...series["fiscal-primario"], primary],
      "fiscal-extraordinarios": [...series["fiscal-extraordinarios"], zero],
      "fiscal-programa": [...series["fiscal-programa"], program],
    };
    const closed = read(whole);
    expect(closed).toMatchObject({ next: null, rem: null, unadjusted: [] });
    expect(closed.checks.at(-1)!.gap).toBeCloseTo(17_080_100 - 1_900_000 - 16_259_900, 0);

    const january = read({
      ...whole,
      "fiscal-primario": [...whole["fiscal-primario"], ["2027-01-31", 1_000_000]],
      "fiscal-extraordinarios": [...whole["fiscal-extraordinarios"], ["2027-01-31", 0]],
      "fiscal-programa": [...whole["fiscal-programa"], ["2027-01-31", 1_050_000]],
    });
    expect(january).toMatchObject({ year: "2027", rem: null, unadjusted: [], later: null, courtExcluded: true, courtInBefore: false });
    expect(january.counted).toBeCloseTo(1_050_000, 6);
    expect(january.checks.map((c) => [c.mark.month, c.until])).toEqual([["2027-06", "2027-01"]]);
    expect(january.next!.months).toEqual(["2027-02", "2027-03", "2027-04", "2027-05", "2027-06"]);
    expect(january.next!.needed).toBeCloseTo(7_691_500 - 1_050_000, 6);
    // 2026 se compara con la misma definición, aunque a junio el FMI lo haya medido con la anterior.
    expect(january.months[5].before! / 1e6).toBeCloseTo(6.47, 2);
  });

  it("en un año sin metas no inventa una, y sigue la última definición", () => {
    const later: MacroPoint[] = Array.from({ length: 14 }, (_, i) => [`${2027 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}-28`, 100]);
    const { year, checks, next, later: following, courtExcluded } = read({ ...series, "fiscal-primario": later, "fiscal-extraordinarios": [], "fiscal-programa": [] });
    expect({ year, checks, next, following, courtExcluded }).toEqual({ year: "2028", checks: [], next: null, following: null, courtExcluded: true });
  });

  it("si falta un mes del año, no hay acumulado", () => {
    expect(readFiscalTarget({ ...series, "fiscal-primario": series["fiscal-primario"].filter(([d]) => d !== "2026-05-31") }, FISCAL_TARGET.marks)).toBeNull();
    expect(readFiscalTarget({ ...series, "fiscal-primario": [] }, FISCAL_TARGET.marks)).toBeNull();
  });

  it("si Hacienda no informa un ajuste de un mes, lo dice y no lo completa", () => {
    const last = <T,>(points: readonly T[]) => points.slice(0, -1);
    const { unadjusted, counted } = read({ ...series, "fiscal-extraordinarios": last(series["fiscal-extraordinarios"]), "fiscal-programa": last(series["fiscal-programa"]) });
    expect(unadjusted).toEqual(["2026-11"]);
    expect(counted).toBeCloseTo(17_080_100 - 93_978.3, 0);
    expect(read({ ...series, "fiscal-programa": [] }).unadjusted).toHaveLength(11);
  });
});

describe("resultado de cada mes", () => {
  it("noviembre de 2026 contra un año antes y en 12 meses", () => {
    const { date, primary, interest, financial, rows } = readFiscalMonths(series)!;
    expect(date).toBe("2026-11-30");
    expect(primary).toMatchObject({ value: 2_025_403.6, yearAgo: 2_128_009.4 });
    expect(interest).toMatchObject({ value: 1_992_256, yearAgo: 1_528_055.6 });
    expect(financial).toMatchObject({ value: 33_147.6, yearAgo: 599_953.8 });
    expect(primary.twelve).toBeCloseTo(14_785_434, 0);
    expect(financial!.twelve).toBeCloseTo(1_635_265.7, 0);
    expect(rows).toHaveLength(24);
    for (const r of rows) expect(r.primary - r.interest!, r.date).toBeCloseTo(r.financial!, 0);
    expect(readFiscalMonths({ ...series, "fiscal-primario": [] })).toBeNull();
  });

  it("los ingresos y el gasto se comparan a precios de cada mes", () => {
    const ipc: MacroPoint[] = [["2025-01-31", 100], ["2025-02-28", 110], ["2026-01-31", 150], ["2026-02-28", 165]];
    const pesos: MacroPoint[] = [["2025-01-31", 1000], ["2025-02-28", 1100], ["2026-01-31", 1500], ["2026-02-28", 1980]];
    const { points, yearToDate } = readRealGrowth(pesos, ipc);
    expect(points.map(([d, v]) => [d, Number(v.toFixed(6))])).toEqual([["2026-01-31", 0], ["2026-02-28", 20]]);
    expect(yearToDate).toBeCloseTo(10, 6);
    // Sin el IPC de un mes, ese mes no se calcula ni entra en el acumulado.
    const short = readRealGrowth(pesos, ipc.filter(([d]) => d !== "2026-01-31"));
    expect(short).toMatchObject({ yearToDate: null });
    expect(short.points).toHaveLength(1);
    expect(readRealGrowth([], ipc)).toEqual({ points: [], yearToDate: null });
  });

  it("noviembre de 2026 sin inflación", () => {
    const [revenue, spending] = (["fiscal-ingresos", "fiscal-gasto"] as const).map((id) => readRealGrowth(series[id], series["ipc-indice"]));
    expect([revenue.points.at(-1)![1], revenue.yearToDate!].map((v) => v.toFixed(1))).toEqual(["0.7", "-2.9"]);
    expect([spending.points.at(-1)![1], spending.yearToDate!].map((v) => v.toFixed(1))).toEqual(["7.3", "-2.0"]);
  });
});

describe("resultado fiscal en el monitoreo general", () => {
  it("va en billones de pesos, y no en la pantalla de mesa, donde no entra", () => {
    const rows = buildEconomyRows(series, "2026-12-22");
    expect(rows.find((r) => r.id === "fiscal-primario")).toMatchObject({ value: "2,03", previous: "1,93", yearAgo: "2,13", expected: null, when: "Nov 26", delayed: false });
    expect(rows.find((r) => r.id === "fiscal-financiero")).toMatchObject({ value: "0,03", previous: "1,58" });
    expect(deskEconomy(rows).map((r) => r.id)).toEqual(rows.map((r) => r.id).filter((id) => !id.startsWith("fiscal")));
    expect(deskEconomy(rows)).toHaveLength(8);
  });
});
