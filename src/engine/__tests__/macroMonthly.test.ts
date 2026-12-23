import { describe, expect, it } from "vitest";
import { getMacroSeriesDef, type MacroSeriesId } from "@/data/macro/catalog";
import { buildAgenda } from "@/engine/macro/agenda";
import { assessFreshness } from "@/engine/macro/freshness";
import { annualizedPace, buildInflationRows, changeOverMonths, rankDivisions } from "@/engine/macro/inflation";
import { endOfMonthISO, monthNumber, shiftMonth } from "@/engine/macro/months";
import { averageMiss, listSurprises, readSurprises } from "@/engine/macro/surprise";
import { buildTradeRows, readTrade, rollingBalance, sumOfTwelveMonths, yearAgo } from "@/engine/macro/trade";
import type { MacroPoint, ReleaseEvent } from "@/types/macro";
import { loadMacroSeries } from "./helpers/macroFixture";

const series = loadMacroSeries();
const TODAY = "2026-12-22";
const NOV = "2026-11-30";

describe("meses", () => {
  it("suma meses cruzando el año", () => {
    expect([shiftMonth("2026-12", 1), shiftMonth("2027-01", -2), shiftMonth("2026-01", -13)]).toEqual(["2027-01", "2026-11", "2024-12"]);
  });

  it("encuentra el último día, también en febrero bisiesto", () => {
    expect(["2026-11", "2026-12", "2027-02", "2028-02"].map(endOfMonthISO)).toEqual(["2026-11-30", "2026-12-31", "2027-02-28", "2028-02-29"]);
  });

  it("reconoce el nombre del mes como lo escribe cada organismo", () => {
    expect([" Enero ", "Septiembre", "setiembre", "DICIEMBRE"].map(monthNumber)).toEqual([1, 9, 9, 12]);
    expect([monthNumber("Total"), monthNumber("")]).toEqual([null, null]);
  });
});

describe("sorpresas contra el REM", () => {
  const { inflacion, nucleo, exportaciones, importaciones } = readSurprises(series);

  it("la inflación de noviembre de 2026 salió 2,0 desvíos debajo de lo esperado", () => {
    const last = inflacion.at(-1)!;
    expect(last).toMatchObject({ date: NOV, actual: 1.5, expected: 1.8, difference: -0.3 });
    // La encuesta de noviembre: mediana 1,8 y desvío 0,1478.
    expect(last.deviations).toBeCloseTo(-0.3 / 0.1478, 10);
    expect(last.deviations!.toFixed(1)).toBe("-2.0");
  });

  it("las sorpresas de los últimos catorce meses", () => {
    expect(inflacion.slice(-14).map((s) => [s.date.slice(0, 7), Number(s.deviations!.toFixed(2))])).toEqual([
      ["2025-10", 0.27],
      ["2025-11", 0.96],
      ["2025-12", 2.97],
      ["2026-01", 3.1],
      ["2026-02", 0.97],
      ["2026-03", 2.16],
      ["2026-04", 0],
      ["2026-05", -1.11],
      ["2026-06", -0.47],
      ["2026-07", 1.24],
      ["2026-08", -0.13],
      ["2026-09", 0],
      ["2026-10", 2.88],
      ["2026-11", -2.03],
    ]);
  });

  it("los meses pronosticados que todavía no tienen dato no son una sorpresa", () => {
    expect(series["rem-inflacion"].at(-1)![0]).toBe("2027-05-31");
    for (const list of [inflacion, nucleo, exportaciones, importaciones]) expect(list.at(-1)!.date).toBe(NOV);
  });

  it("mide cuánto se equivoca el REM sin compensar los errores para cada lado", () => {
    expect(averageMiss(inflacion.slice(-12))).toBeCloseTo(0.23, 2);
    const miss = (difference: number) => ({ date: NOV, actual: 0, expected: 0, difference, deviations: null });
    expect(averageMiss([miss(0.4), miss(-0.2)])).toBeCloseTo(0.3, 10);
    expect(averageMiss([])).toBeNull();
  });

  it("también para núcleo y comercio exterior", () => {
    expect(nucleo.at(-1)!.deviations).toBeCloseTo((1.4 - 1.75) / 0.207, 6);
    expect(exportaciones.at(-1)!.deviations).toBeCloseTo((9201.86 - 9046.5) / 453.4869, 3);
    expect(importaciones.at(-1)!.deviations).toBeCloseTo((5943.01 - 6202.2877) / 604.1695, 3);
  });

  it("sin encuesta ese mes no hay sorpresa, y sin desvío queda la diferencia", () => {
    const actual: MacroPoint[] = [["2026-09-30", 2], ["2026-10-31", 3], [NOV, 1.5]];
    const median: MacroPoint[] = [["2026-10-31", 2.5], [NOV, 1.8]];
    expect(listSurprises(actual, median, [["2026-10-31", 0.25]])).toEqual([
      { date: "2026-10-31", actual: 3, expected: 2.5, difference: 0.5, deviations: 2 },
      { date: NOV, actual: 1.5, expected: 1.8, difference: -0.3, deviations: null },
    ]);
    // Una encuesta en la que todos dijeron lo mismo no sirve para medir en desvíos.
    expect(listSurprises([[NOV, 1.5]], [[NOV, 1.8]], [[NOV, 0]])[0].deviations).toBeNull();
    expect(listSurprises([], median, [])).toEqual([]);
  });
});

describe("inflación", () => {
  const rounded = (value: number | null) => Math.round(value! * 10) / 10;

  it("la variación que sale del índice es la que publica el INDEC", () => {
    const months = series["inflacion-mensual"].slice(1);
    expect(months).toHaveLength(25);
    for (const [date, published] of months) expect(rounded(changeOverMonths(series["ipc-indice"], date, 1)), date).toBe(published);
    for (const [date, published] of series["ipc-nucleo"].slice(1)) {
      expect(rounded(changeOverMonths(series["ipc-nucleo-indice"], date, 1)), date).toBe(published);
    }
    for (const [date, published] of series["inflacion-interanual"].slice(12)) {
      expect(rounded(changeOverMonths(series["ipc-indice"], date, 12)), date).toBe(published);
    }
  });

  it("lleva a un año el ritmo de los últimos tres meses", () => {
    // Índice de agosto y de noviembre de 2026, copiados del archivo del INDEC.
    expect(annualizedPace(series["ipc-indice"], 3)).toBeCloseTo((Math.pow(12980.678 / 12276.766, 4) - 1) * 100, 10);
    expect(annualizedPace(series["ipc-indice"], 3)).toBeCloseTo(24.98, 2);
    expect(annualizedPace(series["ipc-nucleo-indice"], 3)).toBeCloseTo(20.16, 2);
    // 1% por mes son 12,68% en un año.
    const steady: MacroPoint[] = ["2026-08-31", "2026-09-30", "2026-10-31", NOV].map((d, i) => [d, 100 * 1.01 ** i]);
    expect(annualizedPace(steady, 3)).toBeCloseTo(12.6825, 4);
  });

  it("sin el mes de comparación no hay variación", () => {
    expect(changeOverMonths(series["ipc-indice"], "2026-12-31", 1)).toBeNull();
    expect(annualizedPace(series["ipc-indice"].slice(-3), 3)).toBeNull();
    expect(annualizedPace([], 3)).toBeNull();
  });

  it("ordena los doce rubros de noviembre del que más subió al que menos", () => {
    const { date, rows } = rankDivisions(series)!;
    expect(date).toBe(NOV);
    expect(rows).toHaveLength(12);
    expect(rows.map((r) => r.month)).toEqual([...rows.map((r) => r.month)].sort((a, b) => b - a));
    expect(rows[0]).toMatchObject({ id: "ipc-vivienda", label: "Vivienda, agua, luz y gas" });
    expect(rounded(rows[0].month)).toBe(3.5);
    expect(rows.at(-1)).toMatchObject({ id: "ipc-alimentos", label: "Alimentos y bebidas" });
    expect(rounded(rows.at(-1)!.month)).toBe(0.1);
    expect(rounded(rows[0].year)).toBe(rounded((15448.4684 / 10213.7353 - 1) * 100));
  });

  it("un rubro sin el último mes no aparece, y sin un año de historia no dice los 12 meses", () => {
    const partial = { ...series, "ipc-salud": series["ipc-salud"].slice(0, -1), "ipc-hogar": series["ipc-hogar"].slice(-3) };
    const { rows } = rankDivisions(partial)!;
    expect(rows).toHaveLength(11);
    expect(rows.some((r) => r.id === "ipc-salud")).toBe(false);
    expect(rows.find((r) => r.id === "ipc-hogar")!.year).toBeNull();
  });

  it("el pronóstico arranca en el último dato y sigue hasta donde llega la encuesta", () => {
    const rows = buildInflationRows(series, 24);
    expect(rows).toHaveLength(24 + 6);
    expect(rows[0].date).toBe("2024-12-31");
    expect(rows[23]).toEqual({ date: NOV, headline: 1.5, core: 1.4, expected: 1.5 });
    expect(rows[22].expected).toBeNull();
    expect(rows.slice(24).map((r) => [r.date.slice(0, 7), r.headline, r.expected])).toEqual([
      ["2026-12", null, 1.9429],
      ["2027-01", null, 1.8],
      ["2027-02", null, 1.7],
      ["2027-03", null, 1.8],
      ["2027-04", null, 1.7],
      ["2027-05", null, 1.6],
    ]);
    expect(buildInflationRows({ ...series, "inflacion-mensual": [] }, 24)).toEqual([]);
    expect(buildInflationRows({ ...series, "rem-inflacion": [] }, 24)).toHaveLength(24);
  });
});

describe("balanza comercial", () => {
  const { date, rows } = readTrade(series)!;
  const row = (key: string) => rows.find((r) => r.key === key)!;

  it("lee noviembre de 2026 contra el año anterior y contra el REM", () => {
    expect(date).toBe(NOV);
    expect(rows.map((r) => [r.key, r.value, r.yearAgo])).toEqual([
      ["exportaciones", 9201.86, 8132.73],
      ["importaciones", 5943.01, 5597.99],
      ["saldo", 3258.85, 2534.74],
    ]);
    expect(row("exportaciones").expected).toBe(9046.5);
    expect(row("importaciones").expected).toBe(6202.2877);
    expect(row("saldo").expected).toBeCloseTo(9046.5 - 6202.2877, 6);
  });

  it("el saldo es lo exportado menos lo importado, en cada mes y en 12 meses", () => {
    for (const { date: month, exports, imports, balance } of buildTradeRows(series, 26)) {
      expect(Math.abs(exports! - imports! - balance!), month).toBeLessThan(0.02);
    }
    expect(row("saldo").twelve).toBeCloseTo(29802.89, 2);
    expect(row("saldo").twelveBefore).toBeCloseTo(11075.18, 2);
    expect(row("exportaciones").twelve! - row("importaciones").twelve!).toBeCloseTo(row("saldo").twelve!, 0);
  });

  it("la suma móvil arranca con doce meses y un hueco deja afuera a los que lo tocan", () => {
    const rolling = rollingBalance(series["saldo-comercial"]);
    // De octubre de 2024 a noviembre de 2026 hay 26 meses: la primera suma completa es la de septiembre de 2025.
    expect(rolling).toHaveLength(15);
    expect(rolling[0][0]).toBe("2025-09-30");
    expect(rolling.at(-1)![0]).toBe(NOV);
    expect(rolling.at(-1)![1]).toBeCloseTo(29802.89, 2);
    expect(Math.round(rolling.at(-1)![1])).toBe(29803);

    const holed = rollingBalance(series["saldo-comercial"].filter(([d]) => d !== "2025-10-31"));
    // Octubre de 2025 entra en las sumas de octubre de 2025 a septiembre de 2026.
    expect(holed.map(([d]) => d.slice(0, 7))).toEqual(["2025-09", "2026-10", "2026-11"]);
    expect(holed.at(-1)).toEqual(rolling.at(-1));
    expect(rollingBalance([])).toEqual([]);
  });

  it("con un mes faltante no suma doce, y sin encuesta no hay esperado", () => {
    const holed = series.exportaciones.filter(([d]) => d !== "2026-05-31");
    expect(sumOfTwelveMonths(holed, NOV)).toBeNull();
    expect(yearAgo(series.exportaciones.slice(-5), NOV)).toBeNull();
    const noSurvey = readTrade({ ...series, "rem-importaciones": [] })!;
    expect(noSurvey.rows.map((r) => r.expected)).toEqual([9046.5, null, null]);
    expect(readTrade({ ...series, "saldo-comercial": [] })).toBeNull();
  });

  it("si falta el último mes de una parte, no muestra uno viejo en su lugar", () => {
    const late = readTrade({ ...series, importaciones: series.importaciones.slice(0, -1) })!;
    expect(late.rows.map((r) => r.key)).toEqual(["exportaciones", "saldo"]);
    expect(buildTradeRows({ ...series, importaciones: series.importaciones.slice(0, -1) }, 2).at(-1)!.imports).toBeNull();
  });
});

const EVENTS: ReleaseEvent[] = [
  { release: "ica", date: "2026-12-18", time: "16:00", period: "2026-11" },
  { release: "planilla-reservas", date: "2026-12-23", time: null, period: "2026-11" },
  { release: "cambios", date: "2026-12-30", time: null, period: "2026-11" },
  { release: "ipc", date: "2027-01-14", time: "16:00", period: "2026-12" },
  { release: "ica", date: "2027-01-20", time: "16:00", period: "2026-12" },
  { release: "emae", date: "2027-01-21", time: "16:00", period: "2026-11" },
  { release: "ipc", date: "2027-02-12", time: "16:00", period: "2027-01" },
];

describe("próximos datos", () => {
  const market = [{ month: "2026-12", inflationMonthlyPct: 1.64 }, { month: "2027-01", inflationMonthlyPct: Number.NaN }];
  const agenda = (from: string, until: string, input: Partial<Parameters<typeof buildAgenda>[0]> = {}) =>
    buildAgenda({ events: EVENTS, series, marketInflation: market, fromISO: from, untilISO: until, ...input });
  const find = (items: ReturnType<typeof agenda>, release: string) => items.find((i) => i.event.release === release)!;

  it("lista lo que sale entre las dos fechas, incluidas", () => {
    expect(agenda(TODAY, "2027-01-20").map((i) => [i.event.date, i.event.release])).toEqual([
      ["2026-12-23", "planilla-reservas"],
      ["2026-12-30", "cambios"],
      ["2027-01-14", "ipc"],
      ["2027-01-20", "ica"],
    ]);
    expect(agenda("2027-03-01", "2027-03-31")).toEqual([]);
  });

  it("el IPC del 14 de enero trae el REM, los bonos y el dato anterior", () => {
    const ipc = find(agenda(TODAY, "2027-01-31"), "ipc");
    expect(ipc).toMatchObject({
      event: { date: "2027-01-14", time: "16:00" },
      def: { label: "Inflación (IPC)" },
      expected: { value: 1.9429, unit: "PCT" },
      market: { value: 1.64, unit: "PCT" },
      previous: { value: 1.5, unit: "PCT", date: NOV },
      actual: null,
    });
  });

  it("sin precios, o con un número que no es, los bonos quedan sin dato", () => {
    expect(find(agenda(TODAY, "2027-01-31", { marketInflation: null }), "ipc").market).toBeNull();
    expect(find(agenda("2027-02-01", "2027-02-28"), "ipc")).toMatchObject({ market: null, expected: { value: 1.8 }, previous: null });
  });

  it("en la balanza se espera la mediana de lo exportado menos la de lo importado", () => {
    const ica = find(agenda("2027-01-15", "2027-01-31"), "ica");
    expect(ica.expected!.value).toBeCloseTo(8777.3086 - 6058.7, 6);
    expect(ica).toMatchObject({ expected: { unit: "USD_M" }, previous: { value: 3258.85, date: NOV }, market: null, actual: null });
    expect(find(agenda(TODAY, "2027-01-31", { series: { ...series, "rem-importaciones": [] } }), "ica").expected).toBeNull();
  });

  it("la actividad no tiene pronóstico y lo que la vista no sigue va sin números", () => {
    expect(find(agenda(TODAY, "2027-01-31"), "emae")).toMatchObject({ expected: null, market: null, previous: { value: -0.04, unit: "PCT" } });
    expect(find(agenda(TODAY, "2027-01-31"), "cambios")).toMatchObject({ expected: null, market: null, previous: null, actual: null });
  });

  it("si el dato de hoy ya salió, lo muestra al lado de lo que se esperaba", () => {
    const [ica] = agenda("2026-12-18", "2026-12-18");
    expect(ica.actual).toEqual({ value: 3258.85, unit: "USD_M" });
    expect(ica.expected!.value).toBeCloseTo(9046.5 - 6202.2877, 6);
    expect(ica.previous).toEqual({ value: 3443.29, unit: "USD_M", date: "2026-10-31" });
  });
});

describe("demora contra la fecha anunciada", () => {
  const check = (id: MacroSeriesId, today: string, events = EVENTS, points = series[id]) =>
    assessFreshness(getMacroSeriesDef(id)!, points, today, events);

  it("la próxima inflación es la que anunció el INDEC", () => {
    expect(check("inflacion-mensual", TODAY)).toMatchObject({ state: "al día", latest: [NOV, 1.5], nextDue: "2027-01-14", announced: true, lateBy: 0 });
    // Sin calendario queda el plazo habitual, que no es una fecha anunciada.
    const usual = check("inflacion-mensual", TODAY, []);
    expect(usual).toMatchObject({ state: "al día", announced: false });
    expect(usual.nextDue).toBe("2027-01-18");
  });

  it("no está demorada el mismo día, porque sale a las 16, y sí al día siguiente", () => {
    expect(check("inflacion-mensual", "2027-01-14").state).toBe("al día");
    expect(check("inflacion-mensual", "2027-01-15")).toMatchObject({ state: "demorado", lateBy: 1 });
    const arrived: MacroPoint[] = [...series["inflacion-mensual"], ["2026-12-31", 1.7]];
    expect(check("inflacion-mensual", "2027-01-15", EVENTS, arrived)).toMatchObject({ state: "al día", nextDue: "2027-02-12" });
  });

  it("cada serie mira su publicación y no la de otra", () => {
    expect(check("saldo-comercial", TODAY)).toMatchObject({ nextDue: "2027-01-20", announced: true });
    expect(check("emae-indice", TODAY)).toMatchObject({ nextDue: "2027-01-21", announced: true, latest: ["2026-10-31", 152.1512] });
    expect(check("reservas", TODAY).announced).toBe(false);
  });

  it("el REM muestra el pronóstico del mes en curso y espera la próxima encuesta", () => {
    const survey: ReleaseEvent = { release: "rem", date: "2027-01-07", time: null, period: "2026-12" };
    expect(check("rem-inflacion", TODAY, [survey])).toMatchObject({
      state: "al día",
      latest: ["2026-12-31", 1.9429],
      nextDue: "2027-01-07",
      announced: true,
      publishedUntil: "2027-05-31",
    });
    expect(check("rem-inflacion", "2027-01-08", [survey]).state).toBe("demorado");
    expect(check("rem-inflacion-12m", TODAY, [survey])).toMatchObject({ latest: [NOV, 23.5], nextDue: "2027-01-07", announced: true });
  });

  it("si el BCRA no anunció la fecha, vale lo que la encuesta tarda siempre", () => {
    // Nueve días después del 31/12 es sábado: pasa al lunes 11.
    expect(check("rem-inflacion", TODAY)).toMatchObject({ state: "al día", nextDue: "2027-01-11", announced: false });
    expect(check("rem-inflacion", "2027-01-12").state).toBe("demorado");
  });

  it("nada queda demorado por un calendario viejo", () => {
    const old: ReleaseEvent[] = [{ release: "ipc", date: "2026-12-10", time: "16:00", period: "2026-11" }];
    expect(check("inflacion-mensual", TODAY, old)).toMatchObject({ state: "al día", announced: false });
  });
});
