import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MarketExtraApiResponse } from "@/types/turbonos";

const NOW = "2026-12-28T15:33:00Z";
const OLD = "2026-12-26T19:00:00Z";
const corp = (ask: number, dateISO: string | null) =>
  Response.json([{ symbol: "TLCMD", px_bid: ask - 1, px_ask: ask, c: ask, q_op: 5, v: 1000 }], {
    headers: dateISO ? { date: new Date(dateISO).toUTCString() } : {},
  });

/** Lo que tiene guardado la caché de Next y lo que contesta Data912 en el momento. */
let stored: () => Response;
let live: () => Response;
let corpCalls: Array<"stored" | "live">;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
  vi.stubEnv("IOL_USERNAME", "");
  vi.stubEnv("IOL_PASSWORD", "");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  corpCalls = [];
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    if (!String(url).endsWith("/arg_corp")) return new Response("", { status: 503 });
    const isLive = init?.cache === "no-store";
    corpCalls.push(isLive ? "live" : "stored");
    return isLive ? live() : stored();
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const load = async () => {
  const { GET } = await import("@/app/api/market-extra/route");
  const res = await GET(new Request("https://x/api/market-extra"));
  return (await res.json()) as MarketExtraApiResponse;
};

describe("edad de los precios de ONs", () => {
  it("con lo guardado reciente no vuelve a pedir", async () => {
    stored = () => corp(111, "2026-12-28T15:32:00Z");
    const data = await load();
    expect(data.corpQuotes.TLCMD.ask).toBe(111);
    expect(data.corpStaleSince).toBeNull();
    expect(corpCalls).toEqual(["stored"]);
  });

  it.each([OLD, null])("con lo guardado viejo o sin hora (%s) muestra el precio de ahora", async (date) => {
    stored = () => corp(100, date);
    live = () => corp(111.7, NOW);
    const data = await load();
    expect(data.corpQuotes.TLCMD.ask).toBe(111.7);
    expect(data.corpStaleSince).toBeNull();
    expect(corpCalls).toEqual(["stored", "live"]);
  });

  it("si Data912 no contesta, muestra lo guardado y dice de cuándo es", async () => {
    stored = () => corp(100, OLD);
    live = () => new Response("", { status: 502 });
    const data = await load();
    expect(data.corpQuotes.TLCMD.ask).toBe(100);
    expect(data.corpStaleSince).toBe(new Date(OLD).toISOString());
    expect(data.corpQuotes.TLCMD.quoteTimestamp).toBe(Date.parse(OLD));
  });

  it("sin nada guardado y sin respuesta, queda sin precio", async () => {
    stored = () => new Response("", { status: 502 });
    const data = await load();
    expect(data.corpQuotes).toEqual({});
    expect(data.corpSource).toBe("empty");
    expect(data.corpStaleSince).toBeNull();
  });
});
