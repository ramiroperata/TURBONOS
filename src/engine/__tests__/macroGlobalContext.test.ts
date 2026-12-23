import { describe, expect, it } from "vitest";
import type { MacroSeriesId } from "@/data/macro/catalog";
import { buildGlobalRows, GLOBAL_SERIES, readReal, readTreasury } from "@/engine/macro/globalContext";
import type { MacroPoint } from "@/types/macro";
import { loadMacroSeries, plain } from "./helpers/macroFixture";

const TODAY = "2026-12-22";
const series = loadMacroSeries();
const without = (...ids: MacroSeriesId[]) => ({ ...series, ...Object.fromEntries(ids.map((id) => [id, []])) }) as typeof series;
const build = (from: typeof series, todayISO = TODAY) => buildGlobalRows({ series: from, todayISO });
const cells = (row: ReturnType<typeof build>[number]) => [
  row.id,
  row.value,
  ...([1, 5, 20] as const).map((n) => (row.moves[n] ? plain(row.moves[n].text) : null)),
  row.when,
];

describe("contexto global en la tabla de mercado", () => {
  it("muestra nivel y cambios del 22 de diciembre de 2026, cada uno con su fecha", () => {
    expect(build(series).map(cells)).toEqual([
      ["treasury", "5,02%", "+4 pb", "+16 pb", "-5 pb", "21/12"],
      ["real", "5,67", "-0,01%", "-1,92%", "-3,94%", "22/12"],
      ["agro", "230,1", "-0,04%", "+0,22%", "-1,63%", "21/12"],
      ["hidrocarburos", "488,2", "+0,22%", "+0,93%", "+0,70%", "21/12"],
    ]);
  });

  it("el índice de materias primas repite el viernes en el fin de semana, y el lunes se compara con el viernes", () => {
    const agro = series["materias-primas-agro"];
    const upTo = (date: string) => agro.filter(([d]) => d <= date);
    const [friday, saturday, sunday, monday] = upTo("2026-12-21").slice(-4);
    expect([friday[0], saturday, sunday]).toEqual(["2026-12-18", ["2026-12-19", friday[1]], ["2026-12-20", friday[1]]]);
    const row = build({ ...series, "materias-primas-agro": upTo("2026-12-21") }).find((r) => r.id === "agro")!;
    expect(row.moves[1]!.text).toBe("-0,04%");
    expect((monday[1] / friday[1] - 1) * 100).toBeCloseTo(-0.04, 2);
    // Consultado un domingo, el último precio es el del viernes.
    expect(build({ ...series, "materias-primas-agro": upTo("2026-12-20") }, "2026-12-20").find((r) => r.id === "agro")!.when).toBe("18/12");
  });

  it("sin la fuente la fila queda sin dato, y las demás siguen", () => {
    const rows = build(without("treasury-10"));
    expect(cells(rows[0])).toEqual(["treasury", null, null, null, null, "Sin dato"]);
    expect(rows.slice(1).map(cells)).toEqual(build(series).slice(1).map(cells));
    for (const id of GLOBAL_SERIES) expect(build(without(id)), id).not.toEqual(build(series));
  });
});

describe("tasas del Tesoro de EE.UU.", () => {
  it("lee nivel, cambios y pendiente, hoy y un año antes", () => {
    const { days, ...reading } = readTreasury(series)!;
    // FRED: 5,02% y 4,86% el 21/12/2026; 4,16% y 3,48% el 19/12/2025, la última rueda antes del 21.
    expect(reading).toEqual({
      last: { date: "2026-12-21", ten: 5.02, two: 4.86 },
      monthBps: -5,
      yearBps: 86,
      slopeBps: 16,
      slopeYearAgoBps: 68,
    });
    expect([days[0].date, days.at(-1)!.date]).toEqual(["2025-12-22", "2026-12-21"]);
  });

  it("sin la tasa a 2 años no hay pendiente, y sin la de 10 no hay lectura", () => {
    expect(readTreasury(without("treasury-2"))).toMatchObject({ last: { ten: 5.02, two: null }, slopeBps: null, slopeYearAgoBps: null });
    expect(readTreasury(without("treasury-10"))).toBeNull();
  });

  it("con poca historia no inventa cambios", () => {
    const short = { ...series, "treasury-10": series["treasury-10"].slice(-5) };
    expect(readTreasury(short)).toMatchObject({ monthBps: null, yearBps: null, slopeYearAgoBps: null, slopeBps: 16 });
  });
});

describe("real brasileño", () => {
  it("mide cuántos reales cuesta un dólar y cuántos pesos un real", () => {
    const { days, ...reading } = readReal(series)!;
    expect(reading).toEqual({
      last: ["2026-12-22", 5.6715],
      monthPct: expect.closeTo(-3.94, 2),
      yearPct: expect.closeTo(1.42, 2),
      pesos: { date: "2026-12-22", value: expect.closeTo(1627.707 / 5.6715, 6), yearPct: expect.closeTo(10.65, 2) },
    });
    expect(days[0][0] > "2025-12-22").toBe(true);
    // Un día sin dólar oficial no usa el del día anterior: la cuenta queda en la última fecha con los dos.
    const early: MacroPoint[] = series["dolar-oficial"].filter(([date]) => date <= "2026-12-21");
    expect(readReal({ ...series, "dolar-oficial": early })!.pesos!.date).toBe("2026-12-21");
  });

  it("sin el dólar oficial no hay pesos por real, y sin el real no hay lectura", () => {
    expect(readReal(without("dolar-oficial"))).toMatchObject({ last: ["2026-12-22", 5.6715], pesos: null });
    expect(readReal(without("real"))).toBeNull();
  });
});
