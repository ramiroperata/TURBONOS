import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RelativeValueApiResponse } from "@/engine/relativeValueEngine";
import { addArgBusinessDays } from "@/lib/calendarAR";
import { fetchCerHistory } from "@/lib/bcraSeries";

vi.mock("@/lib/historyStore", () => ({ readStoredSnapshots: async () => ({ snapshots: [] }) }));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** Data912 con 27 ruedas desde el 11/11/2026; el BCRA responde lo que devuelva `bcra`. */
function stubFeeds(bcra: (url: URL) => Response): URL[] {
  const bcraCalls: URL[] = [];
  const dates = Array.from({ length: 27 }, (_, i) => addArgBusinessDays("2026-11-11", i));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = new URL(input);
      if (url.hostname === "api.bcra.gob.ar") {
        bcraCalls.push(url);
        return bcra(url);
      }
      if (url.hostname !== "data912.com") return json([]);
      const ticker = url.pathname.split("/").pop() ?? "";
      const base = ticker === "TX28" ? 1430 : ticker === "DICP" ? 49_000 : 55;
      return json(dates.map((date, i) => ({ date, c: base * (1 + Math.sin(i) * 0.002) })));
    })
  );
  return bcraCalls;
}

const run = async () => {
  const { GET } = await import("@/app/api/relative-value/route");
  const res = await GET(new Request("http://localhost/api/relative-value?window=60"));
  const body = (await res.json()) as RelativeValueApiResponse;
  return { res, body, cer: body.series.find((s) => s.id === "cer-tx28-dicp")! };
};

beforeEach(() => {
  vi.resetModules(); // la caché vive en la instancia: cada test arranca con una nueva
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-21T22:00:00Z") });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("CER histórico en /api/relative-value", () => {
  it("pide la serie 30 desde 25 días antes del primer corte útil y arma el spread en pb", async () => {
    const calls = stubFeeds((url) => {
      const detalle = [];
      const end = Date.parse(`${url.searchParams.get("hasta")}T12:00:00Z`);
      for (let t = Date.parse(`${url.searchParams.get("desde")}T12:00:00Z`); t <= end; t += 86_400_000) {
        detalle.push({ fecha: new Date(t).toISOString().slice(0, 10), valor: 870 });
      }
      return json({ results: [{ idVariable: 30, detalle }] });
    });
    const { cer } = await run();
    expect(calls).toHaveLength(1);
    expect(calls[0].pathname).toMatch(/\/monetarias\/30$/);
    // DICP pagó el 30/6/2026.
    expect(calls[0].searchParams.get("desde")).toBe("2026-06-05");
    expect(cer.unit).toBe("pb");
    expect(cer.totalPoints).toBe(27);
    expect(cer.insufficientReason).toBeUndefined();
  });

  it.each([
    ["responde 500", () => json({}, 500)],
    [
      "da timeout",
      () => {
        throw new DOMException("timeout", "TimeoutError");
      },
    ],
  ])("si el BCRA %s, el par CER queda insuficiente y los USD responden", async (_, bcra) => {
    stubFeeds(bcra);
    const { res, body, cer } = await run();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("s-maxage=300");
    expect(cer.signal).toBe("nodata");
    expect(cer.currentValue).toBeNull();
    expect(body.series.find((s) => s.id === "leg-GD30-AL30")?.zScore).not.toBeNull();
    expect(body.series.find((s) => s.id === "fx-canje-al30")?.totalPoints).toBe(27);
  });

  it("fetchCerHistory usa caché de 1 h", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      json({ results: [{ detalle: [{ fecha: "2026-12-04", valor: 882.77654256423 }] }] })
    );
    vi.stubGlobal("fetch", fetchMock);
    expect(await fetchCerHistory("2026-12-04", "2026-12-04")).toEqual([{ date: "2026-12-04", value: 882.7765 }]);
    expect(fetchMock.mock.calls[0][1]?.next?.revalidate).toBe(3600);
  });
});
