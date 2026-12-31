import { describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/research/regimes/route";
import { shiftMonth } from "@/engine/macro/months";
import { parseFredSeriesCsv, parseFredSeriesObservations } from "@/lib/macro/sources/fred";
import { loadMacroRegimes } from "@/lib/research/macroRegimesLoader";
import type { MacroPoint } from "@/types/macro";

function makeMonthlyPoints(startMonth: string, count: number, valueAt: (i: number) => number): MacroPoint[] {
  return Array.from({ length: count }, (_, i) => [`${shiftMonth(startMonth, i)}-01`, valueAt(i)]);
}

describe("parsers genéricos de FRED", () => {
  it("parseFredSeriesCsv y parseFredSeriesObservations descartan feriados ('.') y respetan escala", () => {
    const csv = "observation_date,INDPRO\n2025-01-01,102.5\n2025-02-01,.\n2025-03-01,103.1\n";
    expect(parseFredSeriesCsv(csv, "INDPRO")).toEqual([
      ["2025-01-01", 102.5],
      ["2025-03-01", 103.1],
    ]);
    expect(() => parseFredSeriesCsv(csv, "CPIAUCSL")).toThrow(/formato/);

    const json = {
      observations: [
        { date: "2025-01-01", value: "315.4" },
        { date: "2025-02-01", value: "." },
        { date: "2025-03-01", value: "316.2" },
      ],
    };
    expect(parseFredSeriesObservations(json)).toEqual([
      ["2025-01-01", 315.4],
      ["2025-03-01", 316.2],
    ]);
  });
});

describe("loadMacroRegimes", () => {
  const indpro = makeMonthlyPoints("2024-01", 24, (i) => 100 + i * 0.6);
  const cpi = makeMonthlyPoints("2024-01", 24, (i) => 300 + i * 0.8);
  const emaeYoY = makeMonthlyPoints("2025-01", 12, (i) => -1 + i * 0.5);
  const ipcYoY = makeMonthlyPoints("2025-01", 12, (i) => 120 - i * 4);

  it("carga EE.UU. (con curva 10Y–2Y) y Argentina cuando ambas fuentes responden", async () => {
    const res = await loadMacroRegimes({
      fetchIndpro: async () => indpro,
      fetchUsCpi: async () => cpi,
      fetchUsTreasury: async () => ({
        asOfDate: "2026-12-29",
        y10Pct: 4.45,
        y2Pct: 3.9,
        spreadBps: 55,
      }),
      fetchIndecIpcFile: async () => ({ series: new Map([["0:anio", ipcYoY]]), tag: null }),
      fetchIndecEmaeFile: async () => ({ series: new Map([["anio", emaeYoY]]), tag: null }),
    });

    expect(res.us.error).toBeNull();
    expect(res.us.months.length).toBeGreaterThan(0);
    expect(res.us.yieldCurve?.spreadBps).toBe(55);
    expect(res.ar.error).toBeNull();
    expect(res.ar.months.length).toBeGreaterThan(0);
    expect(res.ar.current?.regime).toBe("recuperacion");
  });

  it("degrada cada región de forma independiente cuando FRED falla", async () => {
    const res = await loadMacroRegimes({
      fetchIndpro: async () => {
        throw new Error("FRED caído");
      },
      fetchUsCpi: async () => cpi,
      fetchUsTreasury: async () => null,
      fetchIndecIpcFile: async () => ({ series: new Map([["0:anio", ipcYoY]]), tag: null }),
      fetchIndecEmaeFile: async () => ({ series: new Map([["anio", emaeYoY]]), tag: null }),
    });

    expect(res.us.error).toBeTruthy();
    expect(res.us.months).toEqual([]);
    expect(res.ar.error).toBeNull();
    expect(res.ar.months.length).toBeGreaterThan(0);
  });
});

describe("GET /api/research/regimes", () => {
  it("devuelve 503 con no-store si caen tanto FRED como INDEC", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("down", { status: 503 }));
    try {
      const res = await GET(new Request("http://localhost/api/research/regimes"));
      expect(res.status).toBe(503);
      expect(res.headers.get("cache-control")).toBe("no-store");
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
