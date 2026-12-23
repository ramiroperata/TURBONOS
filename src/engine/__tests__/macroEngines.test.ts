import { describe, expect, it } from "vitest";
import remDefaults from "@/data/rem_defaults.json";
import { getMacroSeriesDef, MACRO_CATALOG, type MacroSeriesId } from "@/data/macro/catalog";
import {
  buildInflationPath,
  compareFuturesWithBand,
  createBandProjector,
  inflationBehindBand,
  shiftMonth,
} from "@/engine/macro/bandProjection";
import { buildDayReading, READING_SERIES } from "@/engine/macro/dayReading";
import { assessFreshness, currentSession } from "@/engine/macro/freshness";
import {
  convertToUsd,
  movingAverage,
  readPesoLiquidity,
  readPurchases,
  readShortRate,
  readTrend,
} from "@/engine/macro/liquidity";
import { lastOnOrBefore } from "@/engine/macro/points";
import {
  BRIDGE_PARTS,
  buildPeriodBridge,
  buildReservesBridge,
  describeBridge,
  lastBridgeDate,
  listMonthlyBridges,
} from "@/engine/macro/reservesBridge";
import type { MacroPoint } from "@/types/macro";
import { loadMacroSeries, plain } from "./helpers/macroFixture";

const TODAY = "2026-12-22";
const upTo = (points: MacroPoint[], date: string) => points.filter(([d]) => d <= date);

describe("puente de reservas", () => {
  const series = loadMacroSeries();
  const tell = (bridge: Parameters<typeof describeBridge>[0]) => plain(describeBridge(bridge));

  it("cierra en cada mes de 2026 con menos de US$ 2 M de diferencia", () => {
    const months = listMonthlyBridges(series, 12);
    expect(months.map((m) => m.month)).toEqual(Array.from({ length: 12 }, (_, i) => `2026-${String(12 - i).padStart(2, "0")}`));
    for (const { month, bridge } of months) {
      expect(Math.abs(bridge.unexplained), month).toBeLessThan(2);
      expect(bridge.closes, month).toBe(true);
    }
  });

  it("los meses encadenan: cada uno arranca donde cerró el anterior", () => {
    const months = listMonthlyBridges(series, 12).reverse();
    for (let i = 1; i < months.length; i++) expect(months[i].bridge.opening).toEqual(months[i - 1].bridge.closing);
  });

  it("el año coincide con la planilla oficial del BCRA", () => {
    const year = buildPeriodBridge(series, "año")!;
    expect(year.opening).toEqual(["2025-12-30", 41095]);
    // El saldo ya tiene el 18/12, pero las partes llegan hasta el 17.
    expect(series.reservas.at(-1)![0]).toBe("2026-12-18");
    expect(year.closing).toEqual(["2026-12-17", 51577]);
    expect(year.change).toBe(10482);
    const official = { compras: 17002.367, organismos: -4888.56, sectorPublico: -3095.765, encajes: 2387.024, otras: -922.548 };
    for (const { key } of BRIDGE_PARTS) expect(year.parts[key], key).toBeCloseTo(official[key], 0);
  });

  it("los tres períodos salen del último dato completo, no de hoy", () => {
    expect(buildPeriodBridge(series, "mes")!.opening[0]).toBe("2026-11-30");
    expect(buildPeriodBridge(series, "12 meses")!.opening[0]).toBe("2025-12-17");
  });

  it("cuenta en una frase qué pasó", () => {
    expect(tell(buildPeriodBridge(series, "año")!)).toBe(
      "De cada US$ 100 que compró el BCRA, **US$ 62 quedaron en las reservas**. El resto se fue sobre todo en pagos a organismos y pagos del sector público."
    );
    expect(tell(buildPeriodBridge(series, "mes")!)).toBe(
      "Las reservas subieron US$ 4.143 M, pero **sólo US$ 507 M son compras**: US$ 2.332 M son encajes de los bancos y US$ 1.189 M entraron de organismos."
    );
    expect(tell(buildReservesBridge(series, "2026-11-01", "2026-11-30")!)).toBe(
      "El BCRA compró US$ 518 M y aun así **las reservas bajaron US$ 1.131 M**: salieron US$ 1.150 M en pagos a organismos y US$ 602 M por otras operaciones."
    );
  });

  it("también cuando el BCRA vende o no compra", () => {
    const base = buildPeriodBridge(series, "mes")!;
    const parts = { compras: 0, organismos: 0, sectorPublico: -300, encajes: 20, otras: 0 };
    expect(tell({ ...base, change: -280, parts })).toBe(
      "El BCRA no compró dólares y **las reservas bajaron US$ 280 M**: salieron US$ 300 M en pagos del sector público."
    );
    expect(tell({ ...base, change: -400, parts: { ...parts, compras: -400 } })).toBe(
      "El BCRA vendió US$ 400 M y **las reservas bajaron US$ 400 M**."
    );
  });

  it("la frase queda entera aunque ninguna otra parte pese", () => {
    const base = buildPeriodBridge(series, "mes")!;
    const only = (compras: number) => ({ compras, organismos: 0, sectorPublico: 0.2, encajes: -0.3, otras: 0 });
    // Primeros días del mes: el saldo se redondea y puede quedar apenas arriba o abajo de las compras.
    expect(tell({ ...base, change: 100, parts: only(100) })).toBe(
      "De cada US$ 100 que compró el BCRA, **US$ 100 quedaron en las reservas**."
    );
    // Lo que salió por un lado entró por otro: no hay resto que explicar.
    expect(tell({ ...base, change: 100, parts: { ...only(100), organismos: -50, encajes: 50 } })).toBe(
      "De cada US$ 100 que compró el BCRA, **US$ 100 quedaron en las reservas**."
    );
    expect(tell({ ...base, change: 101, parts: only(100.4) })).toBe("Las reservas subieron US$ 101 M: **US$ 100 M son compras**.");
    expect(tell({ ...base, change: 0, parts: only(0) })).toBe("El BCRA no compró dólares y **las reservas no cambiaron**.");
  });

  it("avisa si falta un día de alguna parte", () => {
    const holed = { ...series, "reservas-encajes": series["reservas-encajes"].filter(([d]) => d !== "2026-12-15") };
    const missing = lastOnOrBefore(series["reservas-encajes"], "2026-12-15")![1];
    const month = buildPeriodBridge(holed, "mes")!;
    expect(month.unexplained).toBeCloseTo(missing, -1);
    expect(month.closes).toBe(false);
  });

  it("sin una de las partes no hay puente", () => {
    const empty = { ...series, "compras-bcra": [] };
    expect(lastBridgeDate(empty)).toBeNull();
    expect(buildPeriodBridge(empty, "año")).toBeNull();
    expect(listMonthlyBridges(empty)).toEqual([]);
  });
});

describe("banda cambiaria", () => {
  const series = loadMacroSeries();
  const published = { floor: series["banda-piso"], ceiling: series["banda-techo"] };
  const ipcOnly = buildInflationPath({ published: series["inflacion-mensual"], market: null, rem: [] });

  it("con el IPC publicado repite un año entero de bandas", () => {
    // Se le muestra sólo enero y tiene que llegar solo hasta el 29/1/2027.
    const band = createBandProjector({
      floor: upTo(published.floor, "2026-01-30"),
      ceiling: upTo(published.ceiling, "2026-01-30"),
      inflationFor: ipcOnly,
    })!;
    const rest = published.ceiling.filter(([d]) => d > "2026-01-30");
    expect(rest.length).toBeGreaterThan(230);
    for (const [date, ceiling] of rest) {
      const at = band.at(date)!;
      expect(at.projected).toBe(true);
      expect(Math.abs(at.ceiling - ceiling), date).toBeLessThan(0.02);
      expect(Math.abs(at.floor - lastOnOrBefore(published.floor, date)![1]), date).toBeLessThan(0.02);
    }
  });

  it("empalma aunque lo publicado termine a mitad de mes", () => {
    const band = createBandProjector({
      floor: upTo(published.floor, "2026-12-10"),
      ceiling: upTo(published.ceiling, "2026-12-10"),
      inflationFor: ipcOnly,
    })!;
    expect(band.at("2026-12-10")).toMatchObject({ projected: false });
    expect(band.at("2026-12-31")!.ceiling).toBeCloseTo(lastOnOrBefore(published.ceiling, "2026-12-31")![1], 1);
    expect(band.at("2027-01-29")!.ceiling).toBeCloseTo(2061.39, 1);
  });

  it("sin inflación para un mes no inventa la banda", () => {
    const band = createBandProjector({ ...published, inflationFor: ipcOnly })!;
    expect(band.lastPublished).toBe("2027-01-29");
    // Diciembre todavía no salió: febrero no se puede estimar.
    expect(band.at("2027-02-26")).toBeNull();
    expect(band.assumptions("2027-06-30")).toEqual([]);
  });

  it("usa el IPC donde salió, después el mercado y al final el REM", () => {
    const path = buildInflationPath({
      published: series["inflacion-mensual"],
      market: [{ month: "2026-11", inflationMonthlyPct: 9 }, { month: "2026-12", inflationMonthlyPct: 1.64 }],
      rem: remDefaults.monthly,
    });
    expect(path("2026-11")).toEqual({ month: "2026-11", pct: 1.5, source: "IPC" });
    expect(path("2026-12")).toEqual({ month: "2026-12", pct: 1.64, source: "mercado" });
    expect(path("2027-01")).toEqual({ month: "2027-01", pct: 1.8, source: "REM" });
    expect(path("2030-01")).toBeNull();
    const band = createBandProjector({ ...published, inflationFor: path })!;
    expect(band.assumptions("2027-03-31").map((a) => [a.month, a.source])).toEqual([["2026-12", "mercado"], ["2027-01", "REM"]]);
    // Febrero: lo que falta de enero al 1,5% y después 1,64% en 28 días.
    expect(band.at("2027-02-28")!.ceiling).toBeCloseTo(2061.39 * Math.pow(1.015, 2 / 31) * 1.0164, 2);
  });

  it("compara cada futuro con la banda del día en que vence", () => {
    const band = createBandProjector({
      ...published,
      inflationFor: buildInflationPath({ published: series["inflacion-mensual"], market: null, rem: remDefaults.monthly }),
    })!;
    const rows = compareFuturesWithBand(
      [
        { symbol: "DLR/ENE27", maturityDate: "2027-01-29", settlement: 1680.5 },
        { symbol: "DLR/FEB27", maturityDate: "2027-02-26", settlement: 2500 },
        { symbol: "DLR/DIC35", maturityDate: "2035-12-31", settlement: 3000 },
        { symbol: "SIN/PRECIO", maturityDate: "2027-01-29", settlement: 0 },
      ],
      band
    );
    expect(rows.map((r) => r.symbol)).toEqual(["DLR/ENE27", "DLR/FEB27"]);
    expect(rows[0]).toMatchObject({ projected: false, ceiling: 2061.39 });
    expect(rows[0].roomPct).toBeCloseTo((2061.39 / 1680.5 - 1) * 100, 6);
    expect(rows[1].projected).toBe(true);
    expect(rows[1].roomPct).toBeLessThan(0);
  });

  it("dice qué inflación fijó la banda publicada, aunque no sea la última", () => {
    const ipc = series["inflacion-mensual"];
    expect(inflationBehindBand(ipc, "2027-01-29")).toEqual(["2026-11-30", 1.5]);
    expect(inflationBehindBand(ipc, "2026-12-30")![0]).toBe("2026-10-31");
    expect(inflationBehindBand(upTo(ipc, "2026-10-31"), "2027-01-29")).toBeNull();
  });

  it("suma meses cruzando el año", () => {
    expect([shiftMonth("2026-12", 1), shiftMonth("2027-01", -2), shiftMonth("2026-01", -13)]).toEqual(["2027-01", "2026-11", "2024-12"]);
  });
});

describe("pesos, compras y tendencias", () => {
  const series = loadMacroSeries();

  it("mide el ritmo de compras contra los últimos 12 meses", () => {
    const r = readPurchases(series["compras-bcra"])!;
    expect(r.last).toEqual(["2026-12-17", 36.05]);
    expect(r.avgRecent).toBeCloseTo(38.44, 2);
    expect(r.avgYear).toBeCloseTo(71.4, 0);
    expect(r.state).toBe("más lentas");
    const flat = (value: number): MacroPoint[] => series["compras-bcra"].map(([d]) => [d, value]);
    expect(readPurchases(flat(50))!.state).toBe("parejas");
    expect(readPurchases(flat(0))!.state).toBe("no compra");
    expect(readPurchases(flat(-20))!).toMatchObject({ state: "vende", soldDays: 20, zeroDays: 0 });
    expect(r).toMatchObject({ zeroDays: 8, soldDays: 0 });
    expect(readPurchases(series["compras-bcra"].slice(-10))).toBeNull();
  });

  it("lee el saldo de REPO contra la base monetaria, con signo", () => {
    const at = (date: string) => readPesoLiquidity(upTo(series["repo-saldo"], date), upTo(series["base-monetaria"], date))!;
    expect(at("2026-12-21")).toMatchObject({ state: "con margen", negativeDays: 3 });
    expect(at("2026-12-21").pctOfBase).toBeCloseTo(3.53, 2);
    expect(at("2026-12-15").state).toBe("justo");
    expect(at("2026-12-04")).toMatchObject({ state: "faltan pesos", balance: ["2026-12-04", -1649948.6914] });
  });

  it("la tasa está tensa cuando BAIBAR supera a TAMAR", () => {
    const now = readShortRate(series.baibar, series.tamar)!;
    expect(now.gapPp).toBeCloseTo(22.61 - 24.9375, 6);
    expect(now.state).toBe("tranquila");
    expect(readShortRate([["2026-12-21", 30]], series.tamar)!.state).toBe("tensa");
  });

  it("las tendencias usan el umbral en % o en unidades", () => {
    expect(readTrend(series.reservas, 20, { pct: 1 })).toMatchObject({ change: 2092, state: "sube" });
    expect(readTrend(series["riesgo-pais"], 5, { units: 25 })).toMatchObject({ change: -186, state: "baja" });
    expect(readTrend(series["riesgo-pais"], 5, { units: 200 })!.state).toBe("estable");
    expect(readTrend(series.reservas.slice(-5), 20, { pct: 1 })).toBeNull();
  });

  it("lleva a dólares los depósitos del Tesoro con el A3500 del mismo día", () => {
    const usd = new Map(convertToUsd(series["tesoro-dolares"], series["dolar-oficial"]));
    // Tres días sin movimientos: en pesos cambia todos los días, en dólares es el mismo saldo.
    expect(usd.get("2026-11-24")).toBeCloseTo(134.906, 2);
    expect(usd.get("2026-11-25")).toBeCloseTo(134.906, 2);
    expect(usd.get("2026-11-26")).toBeCloseTo(134.906, 2);
    expect(usd.get("2026-12-18")).toBeCloseTo(1631, 0);
  });

  it("el promedio móvil arranca con la ventana completa", () => {
    expect(movingAverage([["a", 1], ["b", 2], ["c", 6]], 2)).toEqual([["b", 1.5], ["c", 4]]);
  });
});

describe("frescura", () => {
  const series = loadMacroSeries();
  const check = (id: MacroSeriesId, today: string) => assessFreshness(getMacroSeriesDef(id)!, series[id], today);

  it("todas las series estaban al día cuando se bajaron", () => {
    for (const { id, onBoard } of MACRO_CATALOG) {
      if (onBoard) expect(check(id, TODAY).state, id).toBe("al día");
    }
  });

  it("marca la demora recién cuando pasa el plazo de esa serie", () => {
    // Reservas al viernes 18: el lunes 21 sale el miércoles 23.
    expect(check("reservas", "2026-12-23")).toMatchObject({ state: "al día", nextDue: "2026-12-23", lateBy: 0 });
    const late = check("reservas", "2026-12-29");
    expect(late.state).toBe("demorado");
    expect(late.lateBy).toBeGreaterThan(0);
  });

  it("la banda se publica por adelantado", () => {
    expect(check("banda-techo", "2027-01-20")).toMatchObject({ state: "al día", publishedUntil: "2027-01-29" });
    expect(check("banda-techo", "2027-02-03").state).toBe("demorado");
  });

  it("la inflación de noviembre está al día hasta que tenga que salir la de diciembre", () => {
    expect(check("inflacion-mensual", "2027-01-14").state).toBe("al día");
    expect(check("inflacion-mensual", "2027-01-20").state).toBe("demorado");
  });

  it("los precios de un sábado o un feriado son de la rueda anterior", () => {
    expect(currentSession("2026-12-22")).toBe("2026-12-22");
    expect(currentSession("2026-12-19")).toBe("2026-12-18");
    // El 31/12 es asueto bancario.
    expect(currentSession("2027-01-01")).toBe("2026-12-30");
  });

  it("sin puntos no dice que está al día", () => {
    expect(assessFreshness(getMacroSeriesDef("tamar")!, [], TODAY)).toMatchObject({ state: "sin datos", latest: null });
  });
});

describe("lectura del día", () => {
  const series = loadMacroSeries();

  it("lee el 22 de diciembre de 2026", () => {
    const { sentences, states } = buildDayReading({ series, todayISO: TODAY, overnightTna: 21, liveCountryRiskBps: 771.6 });
    expect(sentences).toEqual([
      "El BCRA compra menos dólares que en el último año, pero las reservas suben.",
      "A los bancos les sobran pesos y el riesgo país bajó 186 puntos en cinco ruedas.",
    ]);
    expect(states.map((s) => [s.id, s.value, s.label, s.tone, s.date])).toEqual([
      ["techo", "24,1", "Holgada", "pos", "2026-12-22"],
      ["compras", "38,4", "Más lentas", "warn", "2026-12-17"],
      ["reservas", "51.833", "Suben", "pos", "2026-12-18"],
      ["repo", "1,81", "Con margen", "pos", "2026-12-21"],
      ["tasa", "22,6", "Tranquila", "pos", "2026-12-21"],
      ["riesgo", "785", "Baja", "pos", "2026-12-21"],
    ]);
    expect(states.map((s) => plain(s.context))).toEqual([
      "Dólar oficial a $ 1.627,71 y techo a $ 2.020,08.",
      "Promedio de 20 ruedas. En 12 meses, 71,4 M por día.",
      "2.092 M más que hace 20 ruedas.",
      "3,5% de la base monetaria. Negativo en 3 ruedas de las últimas 20.",
      "2,3 puntos debajo de la TAMAR. Caución a 1 día: 21,0%.",
      "186 menos que hace 5 ruedas. En vivo estimamos 772.",
    ]);
    expect(states.every((s) => !s.delayed)).toBe(true);
  });

  it("cambia cuando faltan pesos y el dólar se acerca al techo", () => {
    const cut = Object.fromEntries(
      Object.entries(series).map(([id, points]) => [id, id.startsWith("banda") ? points : upTo(points, "2026-12-04")])
    ) as typeof series;
    const fxNearCeiling = upTo(series["dolar-oficial"], "2026-12-04").map(([d, v]): MacroPoint => [d, d === "2026-12-04" ? 1950 : v]);
    const { sentences, states } = buildDayReading({
      series: { ...cut, "dolar-oficial": fxNearCeiling, baibar: [["2026-12-04", 40]] },
      todayISO: "2026-12-04",
    });
    expect(states.find((s) => s.id === "techo")).toMatchObject({ label: "Cerca", tone: "neg" });
    expect(states.find((s) => s.id === "repo")).toMatchObject({ value: "-1,65", label: "Faltan pesos", tone: "neg" });
    expect(sentences[0]).toMatch(/^El dólar oficial está a \d,\d% del techo de la banda\.$/);
    expect(sentences).toContain("A los bancos les faltan pesos y la tasa entre ellos supera a la TAMAR.");
  });

  it("con una serie caída arma la lectura con lo que hay", () => {
    const { sentences, states } = buildDayReading({
      series: { ...series, "compras-bcra": [], "repo-saldo": [], "riesgo-pais": [] },
      todayISO: TODAY,
    });
    expect(states.map((s) => [s.id, s.value === "—" ? s.label : "con dato"])).toEqual([
      ["techo", "con dato"],
      ["compras", "Sin datos"],
      ["reservas", "con dato"],
      ["repo", "Sin datos"],
      ["tasa", "con dato"],
      ["riesgo", "Sin datos"],
    ]);
    expect(sentences).toEqual(["Las reservas suben."]);
  });

  it("sin datos no dice nada", () => {
    const empty = Object.fromEntries(MACRO_CATALOG.map(({ id }) => [id, []])) as unknown as typeof series;
    const { sentences, states } = buildDayReading({ series: empty, todayISO: TODAY });
    expect(sentences).toEqual([]);
    expect(states).toHaveLength(6);
    expect(states.every((s) => s.value === "—" && s.date === null && s.spark.length === 0)).toBe(true);
  });

  it("declara todas las series que usa, para avisar si falla alguna", () => {
    const used = new Set<MacroSeriesId>(READING_SERIES);
    const rest = Object.fromEntries(MACRO_CATALOG.map(({ id }) => [id, used.has(id) ? series[id] : []])) as unknown as typeof series;
    expect(buildDayReading({ series: rest, todayISO: TODAY })).toEqual(buildDayReading({ series, todayISO: TODAY }));
    for (const id of READING_SERIES) {
      const without = buildDayReading({ series: { ...series, [id]: [] }, todayISO: TODAY });
      expect(without, id).not.toEqual(buildDayReading({ series, todayISO: TODAY }));
    }
  });

  it("marca el estado que se apoya en un dato demorado", () => {
    const { states } = buildDayReading({ series, todayISO: "2026-12-30" });
    expect(states.find((s) => s.id === "compras")!.delayed).toBe(true);
  });
});
