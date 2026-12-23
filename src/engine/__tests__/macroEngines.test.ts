import { describe, expect, it } from "vitest";
import remDefaults from "@/data/rem_defaults.json";
import { getMacroSeriesDef, MACRO_CATALOG, type MacroSeriesId } from "@/data/macro/catalog";
import {
  buildInflationPath,
  compareFuturesWithBand,
  createBandProjector,
  inflationBehindBand,
} from "@/engine/macro/bandProjection";
import { assessFreshness, currentSession } from "@/engine/macro/freshness";
import {
  convertToUsd,
  movingAverage,
  readPesoLiquidity,
  readPurchases,
} from "@/engine/macro/liquidity";
import { buildOverview, OVERVIEW_SERIES } from "@/engine/macro/overview";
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
});

describe("pesos y compras", () => {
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

describe("monitoreo general", () => {
  const series = loadMacroSeries();
  const empty = Object.fromEntries(MACRO_CATALOG.map(({ id }) => [id, []])) as unknown as typeof series;
  const build = (overrides: Partial<Parameters<typeof buildOverview>[0]> = {}) =>
    buildOverview({ series, todayISO: TODAY, caucion: { days: 1, tna: 21, when: "22/12, IOL" }, liveCountryRiskBps: null, ...overrides });
  const IDS = [
    "dolar",
    "techo",
    "riesgo",
    "caucion",
    "inflacion",
    "inflacion-12m",
    "reservas",
    "compras",
    "pesos",
    "baibar",
    "comercio",
    "actividad",
  ];

  it("sin caución a 1 día, nombra el plazo que sí cotiza", () => {
    const tile = build({ caucion: { days: 7, tna: 20, when: "22/12, ArgentinaDatos" } }).find((t) => t.id === "caucion")!;
    expect([tile.label, tile.value, tile.detail]).toEqual(["Caución a 7 días", "20,0", "Sin cotización a 1 día"]);
  });

  it("muestra los doce indicadores del 22 de diciembre de 2026", () => {
    expect(build().map((t) => [t.id, plain(t.value!), t.unit, plain(t.detail), t.when])).toEqual([
      ["dolar", "$ 1.627,71", "", "+4,1% en 20 ruedas", "22/12"],
      ["techo", "24,1", "%", "Techo: $ 2.020,08", "22/12"],
      ["riesgo", "785", "puntos", "-186 en 5 ruedas", "21/12"],
      ["caucion", "21,0", "% TNA", "BAIBAR: 22,6%", "22/12, IOL"],
      ["inflacion", "1,5", "%", "El REM esperaba 1,8%", "Nov 26"],
      ["inflacion-12m", "31,9", "%", "REM, próximos 12: 23,5%", "Nov 26"],
      ["reservas", "US$ 51.833", "M", "+2.092 en 20 ruedas", "18/12"],
      ["compras", "US$ 38,4", "M", "Promedio de 20 ruedas. En 12 meses: 71,4", "17/12"],
      ["pesos", "$ 1,81", "billones", "3,5% de la base monetaria", "21/12"],
      ["baibar", "22,6", "% TNA", "TAMAR: 24,9%", "21/12"],
      ["comercio", "US$ 3.259", "M", "Un año antes: 2.535", "Nov 26"],
      ["actividad", "-1,8", "%", "Contra el mes anterior: 0,0%", "Oct 26"],
    ]);
    expect(build().every((t) => !t.delayed)).toBe(true);
  });

  it("con la estimación en vivo, el riesgo país la muestra al lado del dato publicado", () => {
    const risk = build({ liveCountryRiskBps: 771.6 }).find((t) => t.id === "riesgo")!;
    expect(risk).toMatchObject({ value: "785", detail: "En vivo, estimado: 772", when: "21/12" });
  });

  it("un saldo negativo lleva el signo adelante del símbolo", () => {
    const upToDate = (id: MacroSeriesId) => upTo(series[id], "2026-12-04");
    const cut = { ...series, "repo-saldo": upToDate("repo-saldo"), "base-monetaria": upToDate("base-monetaria") };
    const deficit = { ...cut, "saldo-comercial": [["2026-11-30", -412.3]] as MacroPoint[] };
    const at = (id: string) => build({ series: deficit }).find((t) => t.id === id)!;
    expect(plain(at("pesos").value!)).toBe("-$ 1,65");
    expect(plain(at("comercio").value!)).toBe("-US$ 412");
    // El símbolo y el número van siempre en el mismo renglón.
    for (const t of build()) expect(t.value, t.id).not.toContain(" ");
  });

  it("sin datos quedan los doce, en el mismo orden y diciendo que falta el dato", () => {
    const tiles = build({ series: empty, caucion: null });
    expect(tiles.map((t) => t.id)).toEqual(IDS);
    for (const t of tiles) expect(t, t.id).toMatchObject({ value: null, detail: "", when: "Sin dato", delayed: false, spark: [] });
    expect(build().map((t) => t.id)).toEqual(IDS);
  });

  it("si se cae una serie, sólo falta su indicador", () => {
    const tiles = build({ series: { ...series, "compras-bcra": [], "repo-saldo": [], "riesgo-pais": [] }, caucion: null });
    expect(tiles.filter((t) => t.value === null).map((t) => t.id)).toEqual(["riesgo", "caucion", "compras", "pesos"]);
  });

  it("declara todas las series que usa, para avisar si falla alguna", () => {
    const used = new Set<MacroSeriesId>(OVERVIEW_SERIES);
    const rest = Object.fromEntries(MACRO_CATALOG.map(({ id }) => [id, used.has(id) ? series[id] : []])) as unknown as typeof series;
    expect(build({ series: rest })).toEqual(build());
    for (const id of OVERVIEW_SERIES) expect(build({ series: { ...series, [id]: [] } }), id).not.toEqual(build());
  });

  it("marca el indicador que se apoya en un dato demorado", () => {
    const late = build({ todayISO: "2026-12-30" }).filter((t) => t.delayed);
    expect(late.map((t) => t.id)).toContain("compras");
    // Las mensuales todavía tienen plazo.
    expect(late.map((t) => t.id)).not.toContain("inflacion");
    const calendar = [{ release: "ipc", date: "2026-12-29", time: "16:00", period: "2026-12" } as const];
    expect(build({ todayISO: "2026-12-30", calendar }).filter((t) => t.delayed).map((t) => t.id)).toEqual(
      expect.arrayContaining(["inflacion", "inflacion-12m"])
    );
  });

  it("da datos y no opiniones", () => {
    const text = build({ liveCountryRiskBps: 772 }).flatMap((t) => [t.label, t.detail, t.when]).join(" ");
    expect(text).not.toMatch(/holgad|cerca|tens[ao]|tranquil|margen|sobran|faltan|just[ao]|lentas|rápidas|estable|buen|mal[ao]?\b|preocup/i);
  });
});
