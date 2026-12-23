import { describe, expect, it } from "vitest";
import type { Drawable } from "@/engine/macro/desk";
import { buildDeskChart, chartRowsOf, priceTags, readChartAt } from "@/engine/macro/deskChart";
import { PRICE, RATE, WHOLE } from "@/engine/macro/overview";
import type { MacroPoint } from "@/types/macro";
import { loadMacroSeries, plain } from "./helpers/macroFixture";

const series = loadMacroSeries();
const base = { ahead: null, limit: null, source: "BCRA", seriesId: null };
const daily = (id: Drawable["id"], label: string, points: readonly MacroPoint[], extra: Partial<Drawable> = {}): Drawable => ({
  ...base,
  id,
  label,
  unit: "ARS_PER_USD",
  frequency: "D",
  measure: PRICE,
  points,
  ...extra,
});
const official = daily("dolar", "Oficial", series["dolar-oficial"].filter(([d]) => d <= "2026-12-22"));
const risk = daily("riesgo", "Riesgo país", series["riesgo-pais"], { unit: "BPS", measure: WHOLE });
const inflation: Drawable = {
  ...base,
  id: "inflacion",
  label: "Inflación mensual",
  unit: "PCT",
  frequency: "M",
  measure: RATE,
  points: series["inflacion-mensual"],
  ahead: { label: "REM", points: series["rem-inflacion"].filter(([d]) => d > "2026-11-30") },
};

describe("gráfico de la pantalla de mesa", () => {
  it("dibuja el período pedido y mide el cambio entre sus puntas", () => {
    const model = buildDeskChart(official, null, 3)!;
    expect(model).toMatchObject({ fromISO: "2026-09-22", untilISO: "2026-12-22" });
    const [line] = model.panes[0].lines;
    const [first, last] = [line.points[0], line.points.at(-1)!];
    expect(first[0] >= "2026-09-22").toBe(true);
    expect(model.stats.fromISO).toBe(first[0]);
    expect(parseFloat(model.stats.change!.replace(",", "."))).toBeCloseTo((last[1] / first[1] - 1) * 100, 1);
  });

  it("de un día 31 a un mes más corto va al último día, y un dato mensual a fin de mes", () => {
    const end = daily("dolar", "Oficial", [["2026-02-28", 1], ["2026-05-31", 2]]);
    expect(buildDeskChart(end, null, 3)!.fromISO).toBe("2026-02-28");
    expect(buildDeskChart(inflation, null, 12)!.fromISO).toBe("2025-11-30");
  });

  it("con la misma unidad comparte el eje, y con otra va en un cuadro aparte", () => {
    const ccl = daily("ccl", "CCL", official.points.map(([d, v]) => [d, v * 1.08]));
    expect(buildDeskChart(ccl, official, 12)!.panes.map((p) => p.lines.map((l) => l.role))).toEqual([["main", "versus"]]);
    const split = buildDeskChart(ccl, risk, 12)!;
    expect(split.panes.map((p) => p.rowId)).toEqual(["ccl", "riesgo"]);
    // Los dos cuadros comparten las fechas: el cursor marca el mismo día.
    const rows = chartRowsOf(split);
    expect(rows.every((r, i) => i === 0 || r.ts > rows[i - 1].ts)).toBe(true);
    expect(rows.some((r) => r.main !== null && r.versus !== null)).toBe(true);
  });

  it("el REM sale del último dato y estira el eje, sin contar en el cambio ni en los extremos", () => {
    const model = buildDeskChart(inflation, null, 12)!;
    const [main, ahead] = model.panes[0].lines;
    expect(ahead.points[0]).toEqual(main.points.at(-1));
    expect(model.untilISO).toBe(inflation.ahead!.points.at(-1)![0]);
    expect(model.stats.max).toBe(`${Math.max(...main.points.map(([, v]) => v)).toFixed(1).replace(".", ",")}%`);
  });

  it("al pasar el mouse lee cada línea en esa fecha, con el dato anterior si ese día no hubo", () => {
    const model = buildDeskChart(inflation, official, 12)!;
    const read = (date: string) => readChartAt(model, date).map((r) => [r.line.role, r.date]);
    expect(read("2026-11-30").map(([role]) => role)).toEqual(["main", "versus"]);
    expect(read("2026-11-15")[0]).toEqual(["main", "2026-10-31"]);
    // Pasado el último dato queda lo que se espera, y no el dato viejo.
    expect(read("2026-12-31")[0]).toEqual(["ahead", "2026-12-31"]);
    const published = readChartAt(buildDeskChart(risk, null, 12)!, risk.points.at(-1)![0])[0];
    expect(plain(published.value)).toBe(String(risk.points.at(-1)![1]));
  });

  it("los pesos se dibujan en billones y se leen igual", () => {
    const pesos = daily("pesos", "Pesos en el BCRA", series["repo-saldo"], { unit: "ARS_M", measure: { ...WHOLE, value: (v) => String(v), divisor: 1e6 } });
    const model = buildDeskChart(pesos, null, 12)!;
    const last = pesos.points.at(-1)!;
    expect(model.panes[0].lines[0].points.at(-1)![1]).toBeCloseTo(last[1] / 1e6, 10);
    expect(Number(readChartAt(model, last[0])[0].value)).toBeCloseTo(last[1], 3);
  });

  it("con menos de dos datos no hay gráfico, y sin lo que se compara va solo", () => {
    expect(buildDeskChart(daily("caucion", "Caución", [["2026-12-23", 23.9]]), official, 12)).toBeNull();
    expect(buildDeskChart(official, daily("riesgo", "Riesgo país", []), 12)!.panes[0].lines).toHaveLength(1);
  });

  it("los valores del borde no se pisan ni se salen del cuadro", () => {
    const near = daily("ccl", "CCL", official.points.map(([d, v]) => [d, v * 1.0001]));
    const model = buildDeskChart(official, near, 12)!;
    const [pane] = model.panes;
    const [lo, hi] = pane.axis.domain;
    const heights = priceTags(pane, 0.05).map((t) => (t.labelAt - lo) / (hi - lo));
    expect(heights[1] - heights[0]).toBeGreaterThanOrEqual(0.05 - 1e-9);
    expect(Math.max(...heights)).toBeLessThanOrEqual(1);
  });
});
