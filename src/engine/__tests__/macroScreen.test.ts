import { describe, expect, it } from "vitest";
import { MACRO_CATALOG, type MacroSeriesId } from "@/data/macro/catalog";
import { buildInflationPath, createBandProjector } from "@/engine/macro/bandProjection";
import { boardPoints, describeSourceIssue, listSeriesStatus } from "@/engine/macro/boardStatus";
import {
  buildBandRows,
  buildPesosRows,
  buildPurchaseRows,
  extremesOf,
  monthStarts,
  rateStressByLiquidity,
  sumByMonth,
  toDateISO,
  toTimestamp,
} from "@/engine/macro/chartRows";
import { listMonthlyBridges } from "@/engine/macro/reservesBridge";
import {
  formatDataDate,
  formatDateTimeAR,
  formatMacroChange,
  formatMacroValue,
  formatMonthName,
  formatMonthTick,
} from "@/lib/macro/formatMacro";
import type { MacroBoardResponse, MacroSeriesPayload } from "@/types/macro";
import { loadMacroSeries, plain } from "./helpers/macroFixture";

const series = loadMacroSeries();
const TODAY = "2026-12-22";

function boardWith(overrides: Partial<Record<MacroSeriesId, Partial<MacroSeriesPayload>>> = {}): MacroBoardResponse {
  const live = (id: MacroSeriesId): MacroSeriesPayload => ({
    points: series[id].length > 0 ? series[id] : [["2026-12-18", 100]],
    origin: "vivo",
    checkedAt: "2026-12-22T23:40:00.000Z",
    error: null,
    latestSeenAt: null,
    corrections: [],
    ...overrides[id],
  });
  return {
    updatedAt: "2026-12-22T23:40:00.000Z",
    refreshSec: 300,
    calendar: {
      events: [],
      auctions: { events: [], until: "2026-12-31", live: true },
      coverage: { indec: null, bcra: null, hacienda: null },
      live: true,
      savedOn: "2026-12-22",
    },
    complete: true,
    series: Object.fromEntries(MACRO_CATALOG.map(({ id }) => [id, live(id)])) as MacroBoardResponse["series"],
  };
}

describe("filas del gráfico de bandas", () => {
  const band = createBandProjector({
    floor: series["banda-piso"],
    ceiling: series["banda-techo"],
    inflationFor: buildInflationPath({ published: series["inflacion-mensual"], market: null, rem: [
      { month: "2026-12", inflationMonthlyPct: 2 },
      { month: "2027-01", inflationMonthlyPct: 2 },
    ] }),
  })!;
  const rows = buildBandRows({
    official: series["dolar-oficial"],
    ceiling: series["banda-techo"],
    band,
    futures: [
      { maturityDate: "2027-01-29", settlement: 1665.5 },
      { maturityDate: "2027-02-26", settlement: 1696.5 },
      { maturityDate: "2027-03-31", settlement: 1733.5 },
      { maturityDate: "2027-04-30", settlement: 0 },
    ],
    fromISO: "2025-12-22",
  });
  const at = (date: string) => rows.find((r) => r.date === date)!;

  it("va del primer día pedido al último futuro con precio, en orden y sin repetir", () => {
    expect(rows[0].date).toBe("2025-12-22");
    expect(rows.at(-1)!.date).toBe("2027-03-31");
    expect(rows.map((r) => r.ts)).toEqual([...new Set(rows.map((r) => r.ts))].sort((a, b) => a - b));
    expect(rows.every((r) => toDateISO(r.ts) === r.date)).toBe(true);
  });

  it("separa lo publicado de lo estimado y los une en un solo día", () => {
    expect(band.lastPublished).toBe("2027-01-29");
    expect(rows.filter((r) => r.published && r.estimated).map((r) => r.date)).toEqual(["2027-01-29"]);
    expect(at("2027-01-28").estimated).toBeNull();
    expect(at("2027-02-26").published).toBeNull();
    // El IPC de diciembre (2%) mueve febrero: 28 de 28 días para el fin de mes.
    expect(at("2027-02-26").estimated![1]).toBeGreaterThan(at("2027-01-29").estimated![1]);
  });

  it("el dólar llega hasta el último dato y los futuros van en su vencimiento", () => {
    expect(at(TODAY)).toMatchObject({ official: 1627.707, future: null });
    expect(at("2026-12-23").official).toBeNull();
    expect(rows.filter((r) => r.future !== null).map((r) => [r.date, r.future])).toEqual([
      ["2027-01-29", 1665.5],
      ["2027-02-26", 1696.5],
      ["2027-03-31", 1733.5],
    ]);
  });

  it("sin inflación para un mes no dibuja la banda de ese mes", () => {
    const short = createBandProjector({
      floor: series["banda-piso"],
      ceiling: series["banda-techo"],
      inflationFor: buildInflationPath({ published: series["inflacion-mensual"], market: null, rem: [] }),
    })!;
    const last = buildBandRows({
      official: series["dolar-oficial"],
      ceiling: series["banda-techo"],
      band: short,
      futures: [{ maturityDate: "2027-02-26", settlement: 1696.5 }],
      fromISO: "2026-12-01",
    }).at(-1)!;
    expect(last).toMatchObject({ date: "2027-02-26", future: 1696.5, published: null, estimated: null });
  });

  it("sin futuros termina donde termina lo publicado", () => {
    const only = buildBandRows({ official: series["dolar-oficial"], ceiling: series["banda-techo"], band, futures: [], fromISO: "2026-12-01" });
    expect(only.at(-1)!.date).toBe("2027-01-29");
  });

  it("marca el primer día de cada mes", () => {
    expect(monthStarts("2026-11-15", "2027-02-10")).toEqual(["2026-12-01", "2027-01-01", "2027-02-01"]);
    expect(monthStarts("2026-11-01", "2026-11-01")).toEqual(["2026-11-01"]);
    expect(monthStarts("2027-02-02", "2027-02-28")).toEqual([]);
    expect(new Date(toTimestamp("2026-12-01")).toISOString()).toBe("2026-12-01T12:00:00.000Z");
  });
});

describe("compras por día y por mes", () => {
  it("cada rueda lleva el promedio de las veinte que terminan ese día", () => {
    const rows = buildPurchaseRows(series["compras-bcra"], 60);
    expect(rows).toHaveLength(60);
    expect(rows.at(-1)).toMatchObject({ date: "2026-12-17", bought: 36.05 });
    expect(rows.at(-1)!.average).toBeCloseTo(38.4, 1);
    expect(buildPurchaseRows(series["compras-bcra"].slice(0, 25), 25)[0].average).toBeNull();
  });

  it("los totales por mes coinciden con los del puente y el mes en curso queda abierto", () => {
    const months = sumByMonth(series["compras-bcra"], 13);
    expect(months).toHaveLength(13);
    expect(months.at(-1)).toMatchObject({ month: "2026-12", until: "2026-12-17", closed: false });
    expect(months.slice(0, -1).every((m) => m.closed)).toBe(true);
    for (const { month, bridge } of listMonthlyBridges(series, 12)) {
      expect(months.find((m) => m.month === month)!.total, month).toBeCloseTo(bridge.parts.compras, 6);
    }
  });
});

describe("pesos y tasas", () => {
  it("las tres series comparten fechas y el saldo va en billones", () => {
    const rows = buildPesosRows(series, 60);
    expect(rows).toHaveLength(60);
    expect(rows.at(-1)).toMatchObject({ date: "2026-12-21", baibar: 22.61, tamar: 24.9375 });
    expect(rows.at(-1)!.repo).toBeCloseTo(1.8134138533, 9);
    expect(rows.map((r) => r.date)).toEqual(rows.map((r) => r.date).sort());
  });

  it("la tasa entre bancos supera a la TAMAR sobre todo cuando quedan pocos pesos", () => {
    expect(rateStressByLiquidity(series, "2025-12-21")).toEqual({
      ample: { tense: 7, total: 190 },
      tight: { tense: 23, total: 48 },
    });
  });

  it("extremos de una serie", () => {
    const year = series["riesgo-pais"].filter(([d]) => d > "2025-12-21");
    expect(extremesOf(year)).toEqual({ min: ["2026-07-10", 402], max: ["2026-11-24", 1094] });
    expect(extremesOf([])).toBeNull();
  });
});

describe("estado de las fuentes", () => {
  it("sin fallas no avisa nada", () => {
    const board = boardWith();
    expect(describeSourceIssue(board, ["reservas", "compras-bcra"])).toBeNull();
    expect(listSeriesStatus(board, TODAY)).toHaveLength(MACRO_CATALOG.length);
    expect(listSeriesStatus(board, TODAY).filter((s) => s.freshness.state !== "al día")).toEqual([]);
    expect(boardPoints(board).reservas.at(-1)).toEqual(["2026-12-18", 51833]);
  });

  it("dice por qué, de cuándo es lo guardado y si falta algo", () => {
    const down = { origin: "guardado", error: "El BCRA no responde", checkedAt: "2026-12-21T21:05:00.000Z" } as const;
    const board = boardWith({
      reservas: down,
      "compras-bcra": { origin: "sin datos", error: "El BCRA no responde", checkedAt: null, points: [] },
    });
    expect(describeSourceIssue(board, ["reservas"])).toBe("El BCRA no responde. Mostramos lo guardado el 21/12 a las 18:05.");
    expect(describeSourceIssue(board, ["reservas", "compras-bcra"])).toBe(
      "El BCRA no responde. Mostramos lo guardado el 21/12 a las 18:05. Lo que falta no estaba guardado."
    );
    expect(describeSourceIssue(board, ["compras-bcra"])).toBe("El BCRA no responde. Todavía no hay nada guardado.");
    expect(describeSourceIssue(board, ["tamar"])).toBeNull();
    expect(listSeriesStatus(board, TODAY).find((s) => s.def.id === "compras-bcra")!.freshness.state).toBe("sin datos");
  });
});

describe("formato", () => {
  const shown = (...args: Parameters<typeof formatMacroValue>) => plain(formatMacroValue(...args));

  it("cada unidad se escribe como se lee", () => {
    expect(shown(51833, "USD_M")).toBe("US$ 51.833 M");
    expect(shown(-36.05, "USD_M")).toBe("-US$ 36,1 M");
    expect(shown(1813413.85, "ARS_M")).toBe("$ 1,81 billones");
    expect(shown(-61234, "ARS_M")).toBe("-$ 61.234 M");
    expect(shown(1627.707, "ARS_PER_USD")).toBe("$ 1.627,71");
    expect(shown(24.9375, "TNA_PCT")).toBe("24,94%");
    expect(shown(1.5, "PCT")).toBe("1,5%");
    expect(shown(785, "BPS")).toBe("785 puntos");
    // El signo de pesos no queda solo al final de un renglón.
    expect(formatMacroValue(51833, "USD_M")).not.toContain(" ");
  });

  it("los cambios llevan signo, salvo cuando no hay cambio", () => {
    expect(formatMacroChange(1000, 1256, "USD_M")).toBe("+256");
    expect(formatMacroChange(0, -36.05, "USD_M")).toBe("-36,1");
    expect(formatMacroChange(1500, 300, "USD_M")).toBe("-1.200");
    expect(formatMacroChange(7, 7, "USD_M")).toBe("0");
    expect(formatMacroChange(24, 24.004, "TNA_PCT")).toBe("0 pp");
    expect(formatMacroChange(24, 23.75, "TNA_PCT")).toBe("-0,25 pp");
    expect(formatMacroChange(450_000, 0, "ARS_M")).toBe("-0,45 bill.");
    expect(formatMacroChange(0, 5_120, "ARS_M")).toBe("+5.120 M");
    expect(formatMacroChange(805, 785, "BPS")).toBe("-20");
    expect(formatMacroChange(2.2, 1.5, "PCT")).toBe("-0,7 pp");
  });

  it("un índice muestra su nivel y cambia en %, no en puntos", () => {
    expect(shown(12980.678, "INDEX")).toBe("12.980,7");
    expect(formatMacroChange(12785.9321, 12980.678, "INDEX")).toBe("+1,5%");
    expect(formatMacroChange(152.21, 152.1512, "INDEX")).toBe("0%");
    expect(formatMacroChange(150, 147, "INDEX")).toBe("-2,0%");
  });

  it("lo que redondea a cero no lleva signo", () => {
    expect(shown(-0.04, "PCT")).toBe("0,0%");
    expect(shown(-0.05, "PCT")).toBe("-0,1%");
    expect(shown(-1.84, "PCT")).toBe("-1,8%");
    expect(shown(0, "PCT")).toBe("0,0%");
  });

  it("fechas y horas en castellano y en hora de Buenos Aires", () => {
    expect(formatDateTimeAR("2026-12-23T02:05:00.000Z")).toBe("22/12 a las 23:05");
    expect(formatDateTimeAR("2026-12-23T03:05:00.000Z")).toBe("23/12 a las 00:05");
    expect(formatDateTimeAR("2027-01-08T12:05:00.000Z")).toBe("08/01 a las 09:05");
    expect(formatDataDate("2026-12-18", "D")).toBe("18/12/2026");
    expect(formatDataDate("2026-11-30", "M")).toBe("Nov 26");
    expect(formatMonthName("2026-12")).toBe("diciembre");
    expect(formatMonthTick("2026-12-01")).toBe("Dic");
    expect(formatMonthTick("2027-01-01")).toBe("Ene 27");
  });
});
