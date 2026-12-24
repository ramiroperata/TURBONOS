import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OverviewPanel, type OverviewPanelProps } from "@/components/macro/OverviewPanel";
import { UPCOMING } from "@/components/macro/ReleasesPanel";
import { MACRO_CATALOG } from "@/data/macro/catalog";
import type { AgendaRow } from "@/engine/macro/agendaRows";
import { buildDeskMarket, buildEconomyRows } from "@/engine/macro/desk";
import type { ElectionReading } from "@/engine/macro/election";
import { buildGlobalRows } from "@/engine/macro/globalContext";
import { BOND_GROUP, type BondRow, type BondRowId } from "@/engine/macro/marketBonds";
import { readNetReserves } from "@/engine/macro/netReserves";
import { buildMarketRows, RATE } from "@/engine/macro/overview";
import { buildOverviewTable, MAX_ROWS } from "@/engine/macro/overviewTable";
import { depositTem, tamarTem } from "@/engine/macro/realRate";
import { formatNumberAR } from "@/lib/format";
import type { MacroCalendar } from "@/types/macro";
import type { MarketHistoryPoint } from "@/types/turbonos";
import { loadMacroSeries, plain } from "./helpers/macroFixture";

const TODAY = "2026-12-22";
const series = loadMacroSeries();
const empty = Object.fromEntries(MACRO_CATALOG.map(({ id }) => [id, []])) as unknown as typeof series;
const NO_FX = { mep: null, ccl: null, mepPctChange: null, cclPctChange: null };
/** Cierres reales del MEP y el CCL con AL30 (Data912). La caución es inventada: no hay historia. */
const HISTORY: MarketHistoryPoint[] = [
  { date: "2026-12-18", mep: 1662.9063, ccl: 1746.3855, caucion1dTna: 22 },
  { date: "2026-12-21", mep: 1670.9482, ccl: 1763.9083, caucion1dTna: 22 },
  { date: "2026-12-22", mep: 1664.2185, ccl: 1753.0252, caucion1dTna: 21 },
];
const BOND_IDS: readonly BondRowId[] = ["fija-corta", "fija-larga", "cer-corto", "cer-largo", "al30", "gd35", "forward-eleccion"];
const BONDS = BOND_IDS.map(
  (id): BondRow => ({
    ...{ id, group: BOND_GROUP, label: id, note: "", value: "1,0%", moves: { 1: null, 5: null, 20: null }, range: null, points: [], when: "22/12", delayed: false, unit: "PCT", measure: RATE },
    numbers: { value: 1, moves: { 1: null, 5: null, 20: null }, min: null, max: null },
  })
);

function build(from = series, { history = HISTORY, days = 1 } = {}) {
  const caucion = history.length > 0 ? { days, tna: 21, when: "22/12, IOL", date: TODAY } : null;
  const market = buildMarketRows({ series: from, todayISO: TODAY, session: { date: TODAY, open: false }, fx: NO_FX, history, caucion, liveRisk: null });
  const desk = buildDeskMarket({ market, series: from, todayISO: TODAY, netReserves: readNetReserves(from), liveRisk: null, sessionISO: TODAY });
  return { desk, groups: buildOverviewTable({ desk, bonds: BONDS, global: buildGlobalRows({ series: from, todayISO: TODAY }), caucionDays: days }) };
}
const { desk, groups } = build();
const row = (id: string, from = groups) => from.flatMap((g) => g.rows).find((r) => r.id === id)!;

describe("tabla Mercado del monitoreo general", () => {
  it("dice lo mismo que la pantalla de mesa, salvo las tasas que lleva a TEM", () => {
    for (const id of ["dolar", "mep", "ccl", "canje", "riesgo", "netas", "compras", "depositos", "pesos"]) {
      const { value, moves, when, range } = desk.find((r) => r.id === id)!;
      expect(row(id), id).toMatchObject({ value, moves, when, percentile: range?.percentile ?? null });
    }
  });

  it("lo que antes era un renglón va al lado del número que explica", () => {
    expect([row("dolar").note, row("mep").note, row("ccl").note]).toEqual(["Techo a 24,1%", "Brecha 2,2%", "Brecha 7,7%"]);
    expect(row("netas").note).toBe("Estimadas, brutas 51.833");
    // El oficial del día todavía no salió: la brecha dice con cuál se midió.
    const pending = { ...series, "dolar-oficial": series["dolar-oficial"].filter(([date]) => date < TODAY) } as typeof series;
    expect(row("mep", build(pending).groups).note).toMatch(/^Brecha .*, oficial 21\/12$/);
    const above = { ...series, "banda-techo": series["banda-techo"].map(([date]) => [date, 1500] as const) } as unknown as typeof series;
    expect(row("dolar", build(above).groups).note).toBe("Encima del techo");
  });

  it("la caución y la TAMAR van en TEM, como las Lecaps, con la TNA al lado y el cambio en puntos básicos", () => {
    const pct = (v: number) => `${formatNumberAR(v, 2)}%`;
    const [, tamar] = series.tamar.at(-1)!;
    expect(row("tamar")).toMatchObject({ value: pct(tamarTem(tamar)), note: "TNA 24,9%" });
    expect(plain(row("tamar").moves[1]!.text)).toBe(`+${Math.round((tamarTem(tamar) - tamarTem(series.tamar.at(-2)![1])) * 100)} pb`);
    expect(row("caucion")).toMatchObject({ value: pct(depositTem(21, 1)), note: "TNA 21,0%" });
    expect(plain(row("caucion").moves[1]!.text)).toBe("-8 pb");
    // A 3 días no hay historia para comparar: va el nivel, sin cambio.
    expect(row("caucion", build(series, { days: 3 }).groups)).toMatchObject({ value: pct(depositTem(21, 3)), moves: { 1: null, 5: null, 20: null } });
  });

  it("la línea es la de los últimos 12 meses, y con pocos meses no se dibuja", () => {
    expect(row("riesgo").line[0][0] >= "2025-12-21").toBe(true);
    expect(row("riesgo").line.at(-1)).toEqual(series["riesgo-pais"].at(-1));
    expect(row("mep").line).toEqual([]);
  });

  it("sin datos quedan los mismos renglones, sin un número ni una nota inventados", () => {
    const blank = build(empty, { history: [] }).groups;
    expect(blank.map((g) => g.rows.map((r) => r.id))).toEqual(groups.map((g) => g.rows.map((r) => r.id)));
    for (const r of blank.flatMap((g) => g.rows).filter((r) => !BOND_IDS.includes(r.id as BondRowId))) {
      expect(r, r.id).toMatchObject({ value: null, percentile: null, line: [], when: "Sin dato" });
      expect(r.note, r.id).not.toMatch(/\d+,\d|null|NaN/);
    }
  });
});

/**
 * El 23/12/2026 la pantalla había pasado de 1.800 a 3.900 px de alto en un día, sumando de a una cosa.
 * Si algo de esto falla, lo nuevo va en su tema o reemplaza a algo de acá.
 */
describe("lo que entra en el monitoreo general", () => {
  const closures = Array.from({ length: 30 }, (_, i): AgendaRow => {
    const date = `2027-01-${String(i + 1).padStart(2, "0")}`;
    return { kind: "feriado", id: `feriado-${date}`, date, main: true, closure: { from: date, to: date, names: ["Feriado"], tradesUntil: null } } as unknown as AgendaRow;
  });
  const calendar = { events: [], auctions: { events: [], until: "2027-12-31", live: true }, coverage: { indec: null, bcra: null, hacienda: null }, live: true } as unknown as MacroCalendar;
  const none = () => {};
  const props: OverviewPanelProps = {
    marketTable: groups,
    deskRows: desk,
    economy: buildEconomyRows(series, TODAY),
    agenda: closures,
    calendar,
    agendaUntil: "2027-02-01",
    treasuryUsd: null,
    expectations: [],
    sameTerm: [],
    election: { markets: [] } as unknown as ElectionReading,
    priceDate: TODAY,
    pesoDebt: { months: [] } as unknown as OverviewPanelProps["pesoDebt"],
    lastAuction: null,
    auctionIssue: null,
    impact: { families: [], inputs: {} as OverviewPanelProps["impact"]["inputs"], nextIpcMonth: "2026-12" },
    futuresDate: TODAY,
    futuresOrigin: "vivo",
    calendarIssue: null,
    todayISO: TODAY,
    statuses: [],
    updatedAt: "2026-12-22T21:00:00Z",
    isLoading: false,
    notice: null,
    isStale: false,
    onRefresh: none,
    onOpen: none,
    onOpenDesk: none,
  };

  it(`Mercado tiene ${MAX_ROWS} renglones como máximo`, () => {
    expect(groups.flatMap((g) => g.rows).length).toBeLessThanOrEqual(MAX_ROWS);
    expect(MAX_ROWS).toBeLessThanOrEqual(22);
  });

  it("son siete tarjetas, y la agenda muestra lo más cercano", () => {
    const html = renderToString(createElement(OverviewPanel, props));
    const titles = [...html.matchAll(/<h3[^>]*>(.*?)<\/h3>/g)].map(([, inner]) => inner.replace(/<[^>]+>/g, ""));
    expect(titles).toEqual([
      "Mercado",
      "Agenda",
      "Economía",
      "Qué descuenta el mercado, mes a mes",
      "Fija, CER y linked: qué los empata",
      "Elección del 24/10/27",
      "Pesos que vencen del Tesoro",
    ]);
    expect(html.match(/Sin rueda/g)).toHaveLength(UPCOMING);
    expect(UPCOMING).toBeLessThanOrEqual(8);
  });
});
