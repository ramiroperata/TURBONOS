import { describe, expect, it } from "vitest";
import remDefaults from "@/data/rem_defaults.json";
import { MACRO_CATALOG, type MacroSeriesId } from "@/data/macro/catalog";
import { buildInflationPath, compareFuturesWithBand, createBandProjector } from "@/engine/macro/bandProjection";
import { readCaucion } from "@/engine/macro/caucionQuote";
import { buildExpectations } from "@/engine/macro/expectations";
import { buildFxGaps } from "@/engine/macro/fxGaps";
import { buildMarketRows, OVERVIEW_SERIES } from "@/engine/macro/overview";
import { buildPanels } from "@/engine/macro/panels";
import { changeOverSessions, sessionChanges } from "@/engine/macro/points";
import { expectedInflationPct, realRatePct } from "@/engine/macro/realRate";
import { latestSurprises } from "@/engine/macro/surprise";
import { getLatestSessionISO } from "@/lib/calendarAR";
import type { MacroPoint } from "@/types/macro";
import type { MarketHistoryPoint, RofexFutureQuote } from "@/types/turbonos";
import { loadMacroSeries, plain } from "./helpers/macroFixture";

const TODAY = "2026-12-22";
const series = loadMacroSeries();
const empty = Object.fromEntries(MACRO_CATALOG.map(({ id }) => [id, []])) as unknown as typeof series;
const without = (...ids: MacroSeriesId[]) => ({ ...series, ...Object.fromEntries(ids.map((id) => [id, []])) }) as typeof series;
const NO_FX = { mep: null, ccl: null, mepPctChange: null, cclPctChange: null };

/** Cierres reales del MEP y el CCL con AL30 (Data912). La caución es inventada: no hay historia. */
const HISTORY: MarketHistoryPoint[] = [
  { date: "2026-12-18", mep: 1662.9063, ccl: 1746.3855, caucion1dTna: 22 },
  { date: "2026-12-21", mep: 1670.9482, ccl: 1763.9083, caucion1dTna: null },
  { date: "2026-12-22", mep: 1664.2185, ccl: 1753.0252, caucion1dTna: 21.5 },
];

describe("tabla de mercado", () => {
  const build = (overrides: Partial<Parameters<typeof buildMarketRows>[0]> = {}) =>
    buildMarketRows({
      series,
      todayISO: TODAY,
      session: { date: TODAY, open: false },
      fx: { mep: 1664.2185, ccl: 1753.0252, mepPctChange: -0.4, cclPctChange: -0.62 },
      history: HISTORY,
      caucion: { days: 1, tna: 21, when: "22/12, IOL", date: TODAY },
      liveRisk: null,
      ...overrides,
    });
  const row = (id: string, overrides: Parameters<typeof build>[0] = {}) => build(overrides).find((r) => r.id === id)!;

  it("muestra nivel y cambios del 22 de diciembre de 2026", () => {
    const moves = (r: ReturnType<typeof row>) => ([1, 5, 20] as const).map((n) => (r.moves[n] ? plain(r.moves[n].text) : null));
    expect(build().map((r) => [r.id, r.value, ...moves(r), r.when])).toEqual([
      ["dolar", "1.627,71", "-0,01%", "-0,02%", "+4,14%", "22/12"],
      ["techo", "24,1%", "+0,1 pp", "+0,6 pp", "-2,3 pp", "22/12"],
      ["mep", "1.664,22", "-0,40%", null, null, "22/12"],
      ["ccl", "1.753,03", "-0,62%", null, null, "22/12"],
      ["brecha-mep", "2,2%", "-0,4 pp", null, null, "22/12"],
      ["brecha", "7,7%", "-0,7 pp", null, null, "22/12"],
      ["canje", "5,3%", "-0,2 pp", null, null, "22/12"],
      ["caucion", "21,0%", "-1,0 pp", null, null, "22/12"],
      ["baibar", "22,6%", "+0,3 pp", "-1,5 pp", "+2,1 pp", "21/12"],
      ["tamar", "24,9%", "+0,4 pp", "-0,4 pp", "+1,5 pp", "21/12"],
      ["riesgo", "785", "-20", "-186", "-63", "21/12"],
      ["reservas", "51.833", "+256", "+2.145", "+2.092", "18/12"],
    ]);
  });

  it("mide el riesgo país en las mismas ruedas que el dólar, aunque salga en los feriados argentinos", () => {
    // El EMBI del 22/12 fue 793. El 23/11, el 7/12 y el 8/12 no hubo rueda acá, y salió igual.
    const risk: MacroPoint[] = [...series["riesgo-pais"], ["2026-12-22", 793]];
    const dollar = changeOverSessions(series["dolar-oficial"].filter(([date]) => date <= TODAY), 20)!;
    const country = changeOverSessions(risk, 20)!;
    expect([dollar.from[0], country.from[0]]).toEqual(["2026-11-19", "2026-11-19"]);
    expect(country.change).toBe(793 - 931);
    // Contando datos se llegaba al 24/11, el máximo del año: −301.
    expect(risk.at(-21)).toEqual(["2026-11-24", 1094]);
    expect(changeOverSessions(risk.slice(-5), 20)).toBeNull();
  });

  it("ubica cada nivel en su rango de 12 meses, y sin historia no inventa uno", () => {
    expect(row("riesgo").range).toMatchObject({ min: "402", max: "1.094" });
    expect(row("reservas").range!.percentile).toBe(100);
    expect(row("mep").range).toBeNull();
  });

  it("un salto aislado no hace parecer baja a una tasa alta", () => {
    // La BAIBAR tuvo un solo día de 77,6%: en distancia, 22,6% queda al 6% del rango.
    const { min, max, percentile } = row("baibar").range!;
    expect([min, max]).toEqual(["19,3", "77,6"]);
    const year = series.baibar.filter(([date]) => date >= "2025-12-21").map(([, v]) => v);
    expect(percentile).toBeCloseTo((year.filter((v) => v < year[year.length - 1]).length / (year.length - 1)) * 100, 8);
    expect(Math.round(percentile)).toBe(69);
  });

  it("resalta un cambio sólo si supera al 95% de los del último año", () => {
    const unusual = build().flatMap((r) => ([1, 5, 20] as const).filter((n) => r.moves[n]?.unusual).map((n) => `${r.id} ${n}`));
    expect(unusual).toEqual(["riesgo 5", "reservas 5"]);
    // Contado a mano: cuántos cambios de 5 ruedas del último año fueron más grandes que el de ahora.
    const year = series["riesgo-pais"].filter(([date]) => date >= "2025-12-21");
    const sizes = sessionChanges(year, 5).map(({ change }) => Math.abs(change));
    expect(sizes.length).toBeGreaterThan(200);
    expect(sizes.filter((s) => s >= 186).length / sizes.length).toBeLessThan(0.05);
  });

  it("con medio año de cierres da los cambios, pero no lo presenta como el rango de 12 meses", () => {
    const history = series["riesgo-pais"].slice(-117).map(([date], i) => ({ date, mep: 1500 + i, ccl: 1600 + i, caucion1dTna: null }));
    const mep = row("mep", { history, fx: NO_FX });
    expect(mep.moves[20]).not.toBeNull();
    expect(mep.range).toBeNull();
  });

  it("en rueda, el precio en vivo reemplaza al cierre guardado de ese día y se compara con el anterior", () => {
    const live = { fx: { ...NO_FX, mep: 1700, mepPctChange: null }, session: { date: TODAY, open: true } };
    expect(row("mep", live)).toMatchObject({ value: "1.700,00", when: "En vivo" });
    expect(row("mep", live).moves[1]!.text).toBe("+1,74%");
    // Sin precio en vivo queda el último cierre guardado, con su fecha.
    expect(row("mep", { fx: NO_FX })).toMatchObject({ value: "1.664,22", when: "22/12" });
  });

  it("las brechas se miden contra el oficial de cada rueda, y el canje es el CCL sobre el MEP", () => {
    // A3500 del BCRA: 1.622,943 el 18/12, 1.627,8935 el 21/12 y 1.627,707 el 22/12.
    const official = [1622.943, 1627.8935, 1627.707];
    const expected = (key: "mep" | "ccl") => HISTORY.map((h, i) => [h.date, (h[key]! / official[i] - 1) * 100]);
    for (const [id, key] of [["brecha-mep", "mep"], ["brecha", "ccl"]] as const) {
      expect(row(id).points.map(([date]) => date)).toEqual(HISTORY.map((h) => h.date));
      row(id).points.forEach(([, v], i) => expect(v).toBeCloseTo(expected(key)[i][1] as number, 3));
      expect(row(id).note).toBe("");
    }
    const [mep, ccl, swap] = ["brecha-mep", "brecha", "canje"].map((id) => 1 + row(id).numbers.value! / 100);
    expect(ccl).toBeCloseTo(mep * swap, 10);
  });

  it("con el oficial de hoy sin publicar, la brecha usa el anterior y dice de cuándo es", () => {
    const pending = { ...series, "dolar-oficial": series["dolar-oficial"].filter(([date]) => date < TODAY) } as typeof series;
    const live = { series: pending, session: { date: TODAY, open: true } };
    for (const id of ["brecha-mep", "brecha"]) expect(row(id, live)).toMatchObject({ note: "Oficial del 21/12", when: "En vivo" });
    expect(row("brecha", live).numbers.value).toBeCloseTo((1753.0252 / 1627.8935 - 1) * 100, 3);
    // El canje no usa el oficial.
    expect(row("canje", live)).toMatchObject({ note: "", when: "En vivo", value: "5,3%" });
  });

  it("si falta una de las dos puntas en vivo, el canje es el del último cierre, con su fecha", () => {
    const live = { fx: { ...NO_FX, ccl: 1760 }, session: { date: "2026-12-23", open: true } };
    expect(row("brecha", live).when).toBe("En vivo");
    expect(row("brecha-mep", live).when).toBe("22/12");
    expect(row("canje", live)).toMatchObject({ value: "5,3%", when: "22/12" });
  });

  it("la tarjeta de brechas dibuja los mismos números que la tabla", () => {
    const { rows, extremes } = buildFxGaps(build());
    expect(rows.map((r) => r.date)).toEqual(HISTORY.map((h) => h.date));
    expect(rows.at(-1)).toMatchObject({
      official: [TODAY, row("dolar").numbers.value],
      mepGap: row("brecha-mep").numbers.value,
      cclGap: row("brecha").numbers.value,
      swap: row("canje").numbers.value,
    });
    expect(extremes.brecha!.max[0]).toBe("2026-12-21");
    // Sin el oficial queda el canje, y las brechas no se inventan.
    const alone = buildFxGaps(build({ series: empty }));
    expect(alone.rows.at(-1)).toMatchObject({ official: null, mepGap: null, cclGap: null, swap: row("canje").numbers.value });
    expect(buildFxGaps(build({ series: empty, fx: NO_FX, history: [] }))).toMatchObject({ rows: [], extremes: { canje: null } });
  });

  it("sin caución a 1 día nombra el plazo que cotiza y no la compara con cierres de otro plazo", () => {
    const caucion = row("caucion", { caucion: { days: 7, tna: 20, when: "ArgentinaDatos", date: null } });
    expect(caucion).toMatchObject({ label: "Caución a 7 días", value: "20,0%", note: "No hay a 1 día", when: "Sin fecha", range: null });
    expect(Object.values(caucion.moves)).toEqual([null, null, null]);
  });

  it("un cierre guardado de la caución va con su fecha, y se compara con el anterior a esa rueda", () => {
    const saved = readCaucion(null, [...HISTORY.slice(0, 2), { date: "2026-12-22", mep: null, ccl: null, caucion1dTna: 21.5 }]);
    const caucion = row("caucion", { caucion: saved, session: { date: "2026-12-23", open: false } });
    expect(caucion).toMatchObject({ value: "21,5%", when: "22/12", note: "" });
    expect(plain(caucion.moves[1]!.text)).toBe("-0,5 pp");
  });

  it("la estimación en vivo del riesgo país va al lado del dato publicado, sin mezclarse", () => {
    const liveRisk = { bps: 793, changeBps: 8, from: { date: "2026-12-21", bps: 785 }, members: [] };
    expect(row("riesgo", { liveRisk })).toMatchObject({ value: "785", note: "Estimado: 793 (+8)", when: "21/12" });
  });

  it("sin datos quedan los mismos renglones, y cada uno dice que falta", () => {
    const rows = build({ series: empty, fx: NO_FX, history: [], caucion: null });
    expect(rows.map((r) => r.id)).toEqual(build().map((r) => r.id));
    for (const r of rows) expect(r, r.id).toMatchObject({ value: null, range: null, when: "Sin dato", delayed: false });
  });

  it("marca el renglón que se apoya en un dato demorado", () => {
    expect(build({ todayISO: "2026-12-30" }).filter((r) => r.delayed).map((r) => r.id)).toContain("reservas");
    expect(build().every((r) => !r.delayed)).toBe(true);
  });
});

describe("qué descuenta el mercado, mes a mes", () => {
  const future = (maturityDate: string, settlement: number): RofexFutureQuote => ({
    symbol: maturityDate,
    maturityDate,
    settlement,
    bid: null,
    ask: null,
    last: settlement,
  });
  /** Curva de prueba: 2% por mes parejo. */
  const flat = { discountAt: (days: number) => Math.pow(1.02, -days / (365 / 12)), untilDays: 120 };
  const build = (overrides: Partial<Parameters<typeof buildExpectations>[0]> = {}) =>
    buildExpectations({
      fromMonth: "2026-12",
      months: 6,
      series,
      marketInflation: [{ month: "2026-12", inflationMonthlyPct: 1.5 }],
      remPath: remDefaults.monthly,
      futures: [future("2026-12-30", 1629), future("2027-01-29", 1663), future("2027-02-26", 1694), future("2027-04-30", 1763)],
      settlementISO: "2026-12-23",
      curve: flat,
      inflationFor: buildInflationPath({ published: series["inflacion-mensual"], market: null, rem: remDefaults.monthly }),
      ...overrides,
    });

  it("mide el dólar entre un vencimiento y el siguiente", () => {
    const months = build();
    expect(months.map((m) => m.month)).toEqual(["2026-12", "2027-01", "2027-02", "2027-03", "2027-04", "2027-05"]);
    // A siete días del vencimiento, llevarlo a un mes no dice nada.
    expect(months[0].dollar).toBeNull();
    expect(months[1].dollar).toBeCloseTo((Math.pow(1663 / 1629, 365 / 12 / 30) - 1) * 100, 8);
    expect(months[2].dollar).toBeCloseTo((Math.pow(1694 / 1663, 365 / 12 / 28) - 1) * 100, 8);
    // Sin contrato de marzo no hay dato de marzo.
    expect(months[3].dollar).toBeNull();
  });

  it("mide la tasa fija en los mismos días que el dólar, y sólo donde llegan las Lecaps", () => {
    const months = build();
    expect(months[1].fixedRate).toBeCloseTo(2, 8);
    expect(months[2].fixedRate).toBeCloseTo(2, 8);
    // El contrato de abril vence a 128 días y la curva llega a 120.
    expect(months[4].dollar).not.toBeNull();
    expect(months[4].fixedRate).toBeNull();
    expect(months[1].dollarRate).toBeCloseTo((1.02 / (1 + months[1].dollar! / 100) - 1) * 100, 8);
    for (const m of build({ curve: null })) expect([m.fixedRate, m.realRate, m.dollarRate]).toEqual([null, null, null]);
  });

  it("la tasa real descuenta el REM de los mismos días que la tasa, y en la misma base", () => {
    const rem = new Map(series["rem-inflacion"].map(([date, v]) => [date.slice(0, 7), v]));
    const [, january, february] = build();
    // Del 29/1 al 26/2 hay 28 días: 2 de enero y 26 de febrero.
    const accrued = Math.pow(1 + rem.get("2027-01")! / 100, 2 / 31) * Math.pow(1 + rem.get("2027-02")! / 100, 26 / 28);
    const perMonth = (Math.pow(accrued, 365 / 12 / 28) - 1) * 100;
    expect(expectedInflationPct("2027-01-29", 28, rem)).toBeCloseTo(perMonth, 8);
    expect(february.realRate!.pct).toBeCloseTo(realRatePct(2, perMonth), 8);
    // Restar el REM del mes entero daba de más en un mes de 28 días.
    expect(february.realRate!.pct).toBeLessThan(realRatePct(2, february.remInflation!.pct));
    expect(january.realRate!.pct).toBeCloseTo(realRatePct(2, expectedInflationPct("2026-12-30", 30, rem)!), 8);
    // Sin el REM de alguno de esos meses no hay tasa real.
    const partial = { ...series, "rem-inflacion": series["rem-inflacion"].filter(([d]) => !d.startsWith("2027-01")) };
    expect(build({ series: partial })[2]).toMatchObject({ realRate: null, fixedRate: february.fixedRate });
  });

  it("el techo sube con la inflación de dos meses antes, y avisa si es estimada", () => {
    expect(build().slice(0, 3).map((m) => m.ceiling)).toEqual([
      { pct: 2.2, estimated: false },
      { pct: 1.5, estimated: false },
      { pct: expect.any(Number), estimated: true },
    ]);
  });

  it("después del último mes que releva el REM va el ritmo que completa los 12 meses, marcado como estimado", () => {
    const months = build({ months: 12 });
    expect(months.at(-1)!.month).toBe("2027-11");
    expect(months.map((m) => m.remInflation!.estimated)).toEqual([...Array(6).fill(false), ...Array(6).fill(true)]);
    expect(months.map((m) => m.remDollar!.estimated)).toEqual([...Array(6).fill(false), ...Array(6).fill(true)]);
    expect(months[5].remInflation!.pct).toBe(1.6);
    expect(months[6].remInflation!.pct).toBe(remDefaults.monthly.find((m) => m.month === "2027-06")!.inflationMonthlyPct);
    // Los doce meses juntos dan el pronóstico a 12 meses del REM: ahí no hay nada agregado.
    const compounded = months.reduce((acc, m) => acc * (1 + m.remInflation!.pct / 100), 1);
    expect(compounded).toBeCloseTo(remDefaults.monthly.reduce((acc, m) => acc * (1 + m.inflationMonthlyPct / 100), 1), 2);
    // Un hueco en el medio de la encuesta es un dato que falta, no uno para completar.
    const holed = { ...series, "rem-inflacion": series["rem-inflacion"].filter(([d]) => !d.startsWith("2027-02")) };
    expect(build({ series: holed })[2].remInflation).toBeNull();
  });

  it("la suba del dólar del REM parte del promedio del mes que ya cerró", () => {
    const november = series["dolar-oficial"].filter(([d]) => d.startsWith("2026-11")).map(([, v]) => v);
    const average = november.reduce((a, b) => a + b, 0) / november.length;
    const levels = new Map(series["rem-dolar"].map(([d, v]) => [d.slice(0, 7), v]));
    const [december, january] = build();
    expect(december.remDollar!.pct).toBeCloseTo((levels.get("2026-12")! / average - 1) * 100, 8);
    expect(january.remDollar!.pct).toBeCloseTo((levels.get("2027-01")! / levels.get("2026-12")! - 1) * 100, 8);
  });

  it("la inflación de los bonos es estimada en los meses que las Lecaps no cubren enteros", () => {
    const marketInflation = ["2027-02", "2027-03", "2027-04", "2027-05"].map((month) => ({ month, inflationMonthlyPct: 1.9 }));
    // 120 días desde el 23/12 son el 22/4: abril ya queda a medias.
    expect(build({ marketInflation }).slice(2).map((m) => m.bondInflation!.estimated)).toEqual([false, false, true, true]);
    expect(build({ marketInflation, curve: null })[2].bondInflation!.estimated).toBe(true);
  });

  it("sin fuentes queda vacío y no en cero", () => {
    const months = build({ series: empty, futures: [], marketInflation: null, curve: null, inflationFor: () => null });
    for (const { month, ...rest } of months) expect(Object.values(rest).every((v) => v === null), month).toBe(true);
  });
});

describe("paneles por tema", () => {
  const FUTURES = [
    { symbol: "DLR012027", maturityDate: "2027-01-29", settlement: 1663 },
    { symbol: "DLR022027", maturityDate: "2027-02-26", settlement: 1694 },
  ];
  const panelsOf = (from: typeof series, overrides: Partial<Parameters<typeof buildPanels>[0]> = {}) => {
    const band = createBandProjector({
      floor: from["banda-piso"],
      ceiling: from["banda-techo"],
      inflationFor: buildInflationPath({ published: from["inflacion-mensual"], market: null, rem: remDefaults.monthly }),
    });
    return buildPanels({
      series: from,
      todayISO: TODAY,
      band,
      futures: band ? compareFuturesWithBand(FUTURES, band) : [],
      liveRisk: null,
      ...overrides,
    });
  };
  const text = (panel: ReturnType<typeof panelsOf>["dolar"]) => panel.figures.map((f) => plain(`${f.label}: ${f.value} (${f.hint})`));

  it("da los números del 22 de diciembre de 2026", () => {
    const panels = panelsOf(series);
    expect(text(panels.dolar)).toEqual([
      "Techo: $ 2.020,08 (A 24,1%)",
      "Piso: $ 687,50 (A 57,8%)",
      "Futuro más cerca del techo: Ene 27 (A 24,0%)",
    ]);
    expect(text(panels.inflacion)).toEqual(["General: 1,5% (REM: 1,8%)", "Núcleo: 1,4% (REM: 1,8%)", "En 12 meses: 31,9% (REM a 12 meses: 23,5%)"]);
    expect(text(panels.reservas)).toEqual([
      "Por día, 20 ruedas: US$ 38,4 M (En 12 meses: 71,4)",
      "En dic 26: US$ 507 M (Nov 26, al 17: 331)",
      "En 12 meses: US$ 17.002 M (Reservas: +9.351)",
    ]);
    expect(text(panels.liquidez)).toEqual([
      "Pesos en el BCRA: $ 1,81 bill. (3,5% de la base)",
      "BAIBAR menos TAMAR: -2,3 pp (22,6% y 24,9%)",
      "Depósitos en US$: US$ 44.889 M (+1.950 en 20 ruedas)",
    ]);
    expect(text(panels.comercio)).toEqual([
      "Saldo: US$ 3.259 M (Un año antes: 2.535)",
      "Exportaciones: US$ 9.202 M (+13,1% contra nov 25)",
      "Importaciones: US$ 5.943 M (+6,2% contra nov 25)",
    ]);
    expect(panels.actividad.figures.slice(0, 2).map((f) => f.value)).toEqual(["0,0%", "-1,8%"]);
    expect(text(panels.riesgo)).toEqual(["Último: 785 ()", "Mínimo, 12 meses: 402 (10/07)", "Máximo, 12 meses: 1.094 (24/11)"]);
    expect(Object.values(panels).every((p) => !p.delayed)).toBe(true);
  });

  it("un mes de compras ya cerrado se compara con el anterior entero", () => {
    const upTo = (date: string) => ({ ...series, "compras-bcra": series["compras-bcra"].filter(([d]) => d <= date) });
    expect(text(panelsOf(upTo("2026-11-30")).reservas)[1]).toMatch(/^En nov 26: US\$ 518 M \(Oct 26: [\d.]+\)$/);
  });

  it("si se cae una serie, sólo falta su panel", () => {
    const missing = (from: typeof series) => Object.entries(panelsOf(from)).flatMap(([id, p]) => (p.figures.length === 0 ? [id] : []));
    expect(missing(without("compras-bcra", "riesgo-pais"))).toEqual(["reservas", "riesgo"]);
    expect(missing(without("banda-techo"))).toEqual(["dolar"]);
    expect(missing(empty)).toEqual(["dolar", "inflacion", "reservas", "liquidez", "comercio", "actividad", "riesgo"]);
  });

  it("un saldo negativo lleva el signo adelante del símbolo", () => {
    const deficit = { ...series, "saldo-comercial": [["2026-11-30", -412.3]] as MacroPoint[] };
    expect(plain(panelsOf(deficit).comercio.figures[0].value)).toBe("-US$ 412 M");
  });

  it("avisa si el dato principal tendría que haber salido", () => {
    const late = (calendar: Parameters<typeof buildPanels>[0]["calendar"]) =>
      Object.entries(panelsOf(series, { todayISO: "2026-12-30", calendar })).flatMap(([id, p]) => (p.delayed ? [id] : []));
    expect(late([])).toContain("reservas");
    expect(late([])).not.toContain("inflacion");
    expect(late([{ release: "ipc", date: "2026-12-29", time: "16:00", period: "2026-12" }])).toContain("inflacion");
  });

  it("la lista de series que se controlan cubre todo lo que usa la pantalla general", () => {
    const used = new Set<MacroSeriesId>(OVERVIEW_SERIES);
    const only = Object.fromEntries(MACRO_CATALOG.map(({ id }) => [id, used.has(id) ? series[id] : []])) as unknown as typeof series;
    const rows = (from: typeof series) =>
      buildMarketRows({ series: from, todayISO: TODAY, session: { date: TODAY, open: false }, fx: NO_FX, history: HISTORY, caucion: null, liveRisk: null });
    expect([panelsOf(only), rows(only)]).toEqual([panelsOf(series), rows(series)]);
    for (const id of OVERVIEW_SERIES) expect([panelsOf(without(id)), rows(without(id))], id).not.toEqual([panelsOf(series), rows(series)]);
  });
});

describe("últimos datos contra el REM", () => {
  it("trae el último mes de cada dato, y saltea el que no se puede comparar", () => {
    expect(latestSurprises(series).map((r) => [r.id, r.surprise.actual, r.surprise.expected])).toEqual([
      ["inflacion", 1.5, 1.8],
      ["nucleo", 1.4, 1.75],
      ["exportaciones", 9201.86, 9046.5],
      ["importaciones", 5943.01, 6202.2877],
    ]);
    expect(latestSurprises(without("ipc-nucleo", "rem-importaciones")).map((r) => r.id)).toEqual(["inflacion", "exportaciones"]);
  });
});

describe("rueda de los últimos precios", () => {
  const at = (iso: string) => getLatestSessionISO(new Date(iso));
  it("antes de abrir y en los días sin rueda es la anterior", () => {
    expect(at("2026-12-23T02:30:00Z")).toBe("2026-12-22"); // 23:30 del 22
    expect(at("2026-12-23T13:59:00Z")).toBe("2026-12-22"); // 10:59
    expect(at("2026-12-23T14:00:00Z")).toBe("2026-12-23"); // 11:00
    expect(at("2026-12-23T23:00:00Z")).toBe("2026-12-23"); // cerrado, pero ya hubo rueda
    expect(at("2026-12-27T18:00:00Z")).toBe("2026-12-24"); // domingo: el 24 hay rueda, el 25 no
  });
});
