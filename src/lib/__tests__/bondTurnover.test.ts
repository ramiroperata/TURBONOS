import { afterEach, describe, expect, it, vi } from "vitest";
import { turnoverInPesos } from "@/engine/portfolio/liquidity";
import { bondNormals, fetchBondBars } from "@/lib/portfolio/bondTurnover";

const SESSIONS = ["2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-21", "2026-12-22"];
const fx = SESSIONS.map((date) => ({ date, mep: 1500, ccl: 1600 }));
const bars = (close: number, volumes: number[]) => volumes.map((volume, i) => ({ date: SESSIONS[i], close, volume }));

describe("volumen normal de un bono", () => {
  it("suma las especies en pesos, con el precio y el dólar de cada rueda", () => {
    const total = turnoverInPesos(
      [
        { bars: bars(90_000, [1000, 0]), fx: null },
        { bars: bars(60, [1000, 2000]), fx: "mep" },
        { bars: bars(50, [0, 1000]), fx: "ccl" },
      ],
      fx
    )!;
    expect(total.get(SESSIONS[0])).toBe(900_000 + 900_000);
    expect(total.get(SESSIONS[1])).toBe(1_800_000 + 800_000);
  });

  it("un cierre en cero usa el anterior, y sin precio o sin dólar no hay suma", () => {
    const zero = [{ date: SESSIONS[0], close: 100, volume: 10 }, { date: SESSIONS[1], close: 0, volume: 20 }];
    expect(turnoverInPesos([{ bars: zero, fx: null }], fx)!.get(SESSIONS[1])).toBe(20);
    expect(turnoverInPesos([{ bars: zero.slice(1), fx: null }], fx)).toBeNull();
    expect(turnoverInPesos([{ bars: bars(60, [1000]), fx: "mep" }], [])).toBeNull();
  });

  const input = (own: Array<[string, number[]]>) => ({
    bars: new Map(own.map(([ticker, volumes]) => [ticker, bars(100, volumes)])),
    sessions: SESSIONS.map((date) => ({ date })),
    fx,
    latestSessionISO: "2026-12-22",
  });

  it("es la mediana de las ruedas anteriores, sin la última, y cuenta en cero las que no operó", () => {
    const normals = bondNormals(["bonds:TX28", "stocks:GGAL"], input([["TX28", [10, 30, 0, 50, 20, 9_999]]]));
    expect(normals).toEqual({ "bonds:TX28": { medianArs: 20, sessions: 5, traded: 4 } });
  });

  it("sin una de las especies no hay dato, y cualquiera de ellas da el mismo total", () => {
    const volumes = [10, 10, 10, 10, 10];
    expect(bondNormals(["bonds:YMCXD"], input([["YMCXO", volumes], ["YMCXD", volumes]]))).toEqual({});
    const all = bondNormals(["bonds:YMCXD", "bonds:YMCXO"], input([["YMCXO", volumes], ["YMCXD", volumes], ["YMCXC", volumes]]));
    expect(all["bonds:YMCXD"]).toEqual({ medianArs: 10 + 15_000 + 16_000, sessions: 5, traded: 5 });
    expect(all["bonds:YMCXO"]).toEqual(all["bonds:YMCXD"]);
  });
});

describe("barras de BYMA", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("lee la fecha de Buenos Aires, distingue no operó de no contestó y no pide acciones", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fetchMock = vi.fn(async (url: string) => {
      const symbol = new URL(url).searchParams.get("symbol");
      if (symbol === "YMCXO 24HS") return Response.json({ s: "ok", t: [1798599600], c: [186_990], v: [500] });
      if (symbol === "YMCXD 24HS") return Response.json({ s: "no_data" });
      return new Response("", { status: 503 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const out = await fetchBondBars(["bonds:YMCXD", "bonds:YMCXO", "stocks:GGAL"]);
    expect(out.get("YMCXO")).toEqual([{ date: "2026-12-30", close: 186_990, volume: 500 }]);
    expect(out.get("YMCXD")).toEqual([]);
    expect(out.has("YMCXC")).toBe(false);
    // Una vez cada especie, y la que falló, dos.
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
