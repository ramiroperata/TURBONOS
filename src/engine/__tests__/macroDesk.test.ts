import { describe, expect, it } from "vitest";
import { MACRO_CATALOG, type MacroSeriesId } from "@/data/macro/catalog";
import { arrivedToday, buildDeskMarket, buildEconomyRows, latestArrival, periodFor } from "@/engine/macro/desk";
import { readNetReserves } from "@/engine/macro/netReserves";
import { buildMarketRows } from "@/engine/macro/overview";
import { oneYearBefore } from "@/engine/macro/points";
import { subArgSessions } from "@/lib/calendarAR";
import { buildDeskCells, toClipboardTable } from "@/lib/macro/deskTable";
import type { MacroBoardResponse, MacroPoint, MacroSeriesPayload, ReleaseEvent } from "@/types/macro";
import type { MarketHistoryPoint } from "@/types/turbonos";
import { loadMacroSeries, plain } from "./helpers/macroFixture";

const TODAY = "2026-12-22";
const series = loadMacroSeries();
const empty = Object.fromEntries(MACRO_CATALOG.map(({ id }) => [id, []])) as unknown as typeof series;
/** Cierres reales del MEP y el CCL con AL30 (Data912). */
const HISTORY: MarketHistoryPoint[] = [
  { date: "2026-12-18", mep: 1662.9063, ccl: 1746.3855, caucion1dTna: null },
  { date: "2026-12-21", mep: 1670.9482, ccl: 1763.9083, caucion1dTna: null },
  { date: "2026-12-22", mep: 1664.2185, ccl: 1753.0252, caucion1dTna: null },
];
const LIVE_RISK = { bps: 793, changeBps: 8, from: { date: "2026-12-21", bps: 785 }, members: [] };

function build(from = series, { liveRisk = null as typeof LIVE_RISK | null, history = HISTORY } = {}) {
  const market = buildMarketRows({
    series: from,
    todayISO: TODAY,
    session: { date: TODAY, open: false },
    fx: { mep: null, ccl: null, mepPctChange: null, cclPctChange: null },
    history,
    caucion: null,
    liveRisk,
  });
  return { market, desk: buildDeskMarket({ market, series: from, todayISO: TODAY, netReserves: readNetReserves(from), liveRisk, sessionISO: TODAY }) };
}
const { market, desk } = build();
const row = (id: string, rows = desk) => rows.find((r) => r.id === id)!;

describe("mercado de la pantalla de mesa", () => {
  it("lleva los renglones del monitoreo general tal cual, y suma los que ahí van como gráficos", () => {
    expect(desk.map((r) => r.id)).toEqual([
      ...["dolar", "techo", "mep", "ccl", "brecha-mep", "brecha", "canje"],
      ...["caucion", "baibar", "tamar", "pesos"],
      ...["riesgo", "reservas", "netas", "supernetas", "compras", "depositos"],
    ]);
    for (const { id, value, moves, range, when } of market) expect(row(id), id).toMatchObject({ value, moves, range, when });
    // Los de un mismo grupo van seguidos: cada título sale una sola vez.
    const groups = desk.map((r) => r.group);
    expect(groups.filter((g, i) => g !== groups[i - 1])).toEqual([...new Set(groups)]);
  });

  it("el canje es el CCL sobre el MEP de cada rueda", () => {
    expect(row("canje").value).toBe("5,3%");
    expect(row("canje").numbers.value).toBeCloseTo((1753.0252 / 1664.2185 - 1) * 100, 10);
    expect(plain(row("canje").moves[1]!.text)).toBe("-0,2 pp");
    expect(row("canje", build(series, { history: [{ ...HISTORY[0], mep: null }] }).desk)).toMatchObject({ value: null, when: "Sin dato" });
  });

  it("la brecha dice de dónde salen sus dos partes y, si falta el oficial de esa rueda, de cuándo es", () => {
    expect(row("brecha").source).toBe("AL30, con precios de Data912 e IOL, y A3500 del BCRA");
    expect(row("canje").source).toBe("AL30, con precios de Data912 e IOL");
    const pending = { ...series, "dolar-oficial": series["dolar-oficial"].filter(([date]) => date < TODAY) } as typeof series;
    expect(row("brecha-mep", build(pending).desk).note).toBe("oficial 21/12");
  });

  it("las reservas netas son las del tema Reservas, y sus cambios no cruzan la última planilla", () => {
    const reading = readNetReserves(series)!;
    expect(row("netas").numbers.value).toBe(reading.estimate!.netas);
    expect(row("supernetas").numbers.value).toBe(reading.estimate!.supernetas);
    expect(row("netas")).toMatchObject({ note: "est.", when: "18/12", range: null });
    // La historia que se dibuja sí tiene los meses anteriores.
    expect(row("netas").points[0][0]).toBe(reading.templates[0].date);
    // Con cinco ruedas desde la planilla hay cambio de una, y no de veinte.
    const untilISO = series.reservas.filter(([date]) => date > reading.official.date)[4][0];
    const fresh = { ...series, reservas: series.reservas.filter(([date]) => date <= untilISO) } as typeof series;
    const recent = row("netas", build(fresh).desk);
    expect(recent.moves[1]).not.toBeNull();
    expect(recent.moves[20]).toBeNull();
  });

  it("en las compras del BCRA cada columna suma lo comprado en esas ruedas", () => {
    const bought = series["compras-bcra"];
    // Se cuentan ruedas: el 7/12 hubo rueda y el BCRA no operó.
    const sum = (n: number) => bought.filter(([date]) => date > subArgSessions(bought.at(-1)![0], n)).reduce((total, [, v]) => total + v, 0);
    const { numbers, value, range } = row("compras");
    expect(numbers.moves[1]).toBeCloseTo(sum(1), 6);
    expect(numbers.moves[5]).toBeCloseTo(sum(5), 6);
    expect(numbers.moves[20]).toBeCloseTo(sum(20), 6);
    expect(range).toBeNull();
    const year = bought.filter(([date]) => date > oneYearBefore(bought.at(-1)![0])).reduce((total, [, v]) => total + v, 0);
    expect(numbers.value).toBeCloseTo(year, 6);
    expect(value).toBe("17.002");
  });

  it("los pesos en el BCRA van en billones, y para copiar en la unidad de la fuente", () => {
    const [, last] = series["repo-saldo"].at(-1)!;
    expect(row("pesos").value).toBe((last / 1e6).toFixed(2).replace(".", ","));
    expect(row("pesos").numbers.value).toBe(last);
  });

  it("la estimación del riesgo país se dibuja aparte del dato publicado", () => {
    expect(row("riesgo").ahead).toBeNull();
    const live = row("riesgo", build(series, { liveRisk: LIVE_RISK }).desk);
    expect(live.ahead).toEqual({ label: "Estimado en vivo", points: [[TODAY, 793]] });
    expect(live.points.at(-1)).toEqual(["2026-12-21", 785]);
    expect(live.note).toBe("≈793 (+8)");
  });

  it("sin datos quedan los mismos renglones y ninguno inventa un número", () => {
    const rows = build(empty, { history: [] }).desk;
    expect(rows.map((r) => r.id)).toEqual(desk.map((r) => r.id));
    for (const r of rows) {
      expect(r, r.id).toMatchObject({ value: null, range: null, when: "Sin dato", delayed: false, points: [] });
      expect([r.numbers.value, ...Object.values(r.numbers.moves)], r.id).toEqual([null, null, null, null]);
    }
  });
});

describe("economía de la pantalla de mesa", () => {
  const economy = buildEconomyRows(series, TODAY);

  it("compara el último dato con el REM, el mes anterior y un año antes", () => {
    const of = (id: string) => economy.find((r) => r.id === id)!;
    expect(of("inflacion")).toMatchObject({ value: "1,5%", expected: "1,8%", deviations: "-2,0", when: "Nov 26" });
    expect(of("saldo")).toMatchObject({ value: "3.259", yearAgo: "2.535", expected: "2.844", deviations: null, note: "US$ M" });
    expect(of("exportaciones")).toMatchObject({ value: "9.202", expected: "9.047", deviations: "+0,3" });
    expect(of("emae-interanual").value).toBe("-1,8%");
    const points = series["inflacion-mensual"];
    expect(of("inflacion").numbers.previous).toBe(points.at(-2)![1]);
    expect(of("inflacion").numbers.yearAgo).toBe(points.find(([d]) => d === "2025-11-30")![1]);
  });

  it("lo que espera el REM empieza después del último dato", () => {
    const { ahead, points } = economy[0];
    expect(ahead!.points.every(([date]) => date > points.at(-1)![0])).toBe(true);
    expect(ahead!.points[0][0]).toBe("2026-12-31");
    expect(economy.find((r) => r.id === "saldo")!.ahead).toBeNull();
  });

  it("avisa si el dato tendría que haber salido, según el calendario", () => {
    const late = (calendar: ReleaseEvent[]) => buildEconomyRows(series, "2026-12-30", calendar).flatMap((r) => (r.delayed ? [r.id] : []));
    expect(late([])).not.toContain("inflacion");
    expect(late([{ release: "ipc", date: "2026-12-29", time: "16:00", period: "2026-12" }])).toEqual(expect.arrayContaining(["inflacion", "nucleo", "interanual"]));
  });

  it("no compara un dato con la encuesta de otro mes", () => {
    const late = { ...series, "rem-inflacion": series["rem-inflacion"].filter(([date]) => date !== "2026-11-30") } as typeof series;
    expect(buildEconomyRows(late, TODAY)[0]).toMatchObject({ value: "1,5%", expected: null, deviations: null });
    for (const r of buildEconomyRows(empty, TODAY)) expect(r, r.id).toMatchObject({ value: null, expected: null, previous: null, when: "Sin dato" });
  });
});

describe("dato nuevo", () => {
  const boardWith = (seen: Partial<Record<MacroSeriesId, string>>, points: Record<string, MacroPoint[]> = series): MacroBoardResponse =>
    ({ series: Object.fromEntries(MACRO_CATALOG.map(({ id }) => [id, { points: points[id], latestSeenAt: seen[id] ?? null } as MacroSeriesPayload])) }) as MacroBoardResponse;

  it("marca lo que entró hoy en Buenos Aires, y nada si entró otro día o no se sabe", () => {
    // 23:55 del 22/12 en Buenos Aires ya es 23/12 en el servidor.
    const board = boardWith({ "riesgo-pais": "2026-12-23T02:55:00Z", reservas: "2026-12-21T21:30:00Z" });
    expect(arrivedToday(row("riesgo"), board, TODAY)).toBe("2026-12-23T02:55:00Z");
    expect(arrivedToday(row("reservas"), board, TODAY)).toBeNull();
    expect(arrivedToday(row("tamar"), board, TODAY)).toBeNull();
    expect(arrivedToday(row("ccl"), board, TODAY)).toBeNull();
    // La barra trajo un dato más nuevo que el que vio el servidor: esa hora es la del anterior.
    const newer = { ...row("riesgo"), points: [...series["riesgo-pais"], ["2026-12-22", 793] as MacroPoint] };
    expect(arrivedToday(newer, board, TODAY)).toBeNull();
  });

  it("dice cuál fue el último en entrar", () => {
    const board = boardWith({ "riesgo-pais": "2026-12-23T02:55:00Z", reservas: "2026-12-22T21:30:00Z" });
    expect(latestArrival(desk, board)).toMatchObject({ row: { id: "riesgo" }, seenAt: "2026-12-23T02:55:00Z" });
    expect(latestArrival(desk, boardWith({}))).toBeNull();
    // La serie se vació después de haberla visto: no hay valor para mostrar.
    expect(latestArrival(build(empty).desk, board)).toBeNull();
  });
});

describe("copiar la tabla", () => {
  const tables = buildDeskCells(desk, buildEconomyRows(series, TODAY));

  it("lleva los números sin redondear, con coma y sin puntos de miles", () => {
    const [market, economy] = tables;
    const official = market.find((cells) => cells[0] === "Oficial")!;
    expect(official.slice(0, 5)).toEqual(["Oficial", "$ por US$", "22/12/2026", String(series["dolar-oficial"].findLast(([d]) => d <= TODAY)![1]).replace(".", ","), "%"]);
    expect(economy.find((cells) => cells[0] === "Inflación mensual")!.slice(0, 5)).toEqual(["Inflación mensual", "%", "Nov 26", "1,5", "1,8"]);
    for (const rows of tables) for (const cells of rows) expect(cells).toHaveLength(rows[0].length);
    expect(market.flat().join(" ")).not.toMatch(/null|NaN|undefined/);
  });

  it("se pega en columnas en una planilla y como tabla en un mail", () => {
    const { text, html } = toClipboardTable([[["A & B", "<x>"], ["1,5", ""]]]);
    expect(text).toBe("A & B\t<x>\n1,5\t");
    expect(html).toBe("<table><tr><th>A &amp; B</th><th>&lt;x&gt;</th></tr><tr><td>1,5</td><td></td></tr></table>");
  });
});

it("el período se ajusta a lo que tiene cada renglón", () => {
  expect([1, 6, 12, 60].map((m) => periodFor({ frequency: "D" }, m))).toEqual([1, 6, 12, 12]);
  expect([1, 24, 60].map((m) => periodFor({ frequency: "M" }, m))).toEqual([12, 24, 60]);
});
