import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCorporateSnapshot, captureCorporateSnapshot } from "@/lib/corporateHistory";
import { STATIC_UST_CURVE } from "@/lib/ustCurve";

const official = { ...STATIC_UST_CURVE, source: "US_TREASURY_OFFICIAL" as const, asOfDate: "2026-12-21" };
const row = (symbol: string, c: number, bid: number, ask: number, v = 1000) => ({
  symbol,
  c,
  px_bid: bid,
  px_ask: ask,
  v,
  q_op: v > 0 ? 5 : 0,
});
const build = (rows: ReturnType<typeof row>[], ust: typeof STATIC_UST_CURVE = official) =>
  buildCorporateSnapshot({ rows, ust, dateISO: "2026-12-22", capturedAt: "2026-12-22T21:15:00Z" }).species;

describe("buildCorporateSnapshot", () => {
  it("valúa MEP y cable por separado: más precio, menos TIR", () => {
    const s = build([row("YM34D", 108.9, 108.85, 108.95), row("YM34C", 103.6, 103.2, 104), row("YM34O", 165_000, 1, 2)]);
    expect(Object.keys(s).sort()).toEqual(["YM34C", "YM34D"]);
    expect(s.YM34D).toMatchObject({ last: 108.9, bid: 108.85, ask: 108.95, volume: 1000, price: 108.9 });
    expect(s.YM34C.price).toBeCloseTo(103.6, 6);
    expect(s.YM34C.teaPct!).toBeGreaterThan(s.YM34D.teaPct! + 0.5);
    expect(s.YM34D.worstTeaPct!).toBeLessThanOrEqual(s.YM34D.teaPct!);
    expect(s.YM34D.ustSpreadBps).toBeTypeOf("number");
  });

  it("sin cable no completa el hueco con el precio MEP", () => {
    expect(build([row("YM34D", 108.9, 108.85, 108.95)]).YM34C).toBeUndefined();
  });

  it("guarda el precio de una ON fuera del catálogo, sin TIR", () => {
    expect(build([row("ZZZ9D", 101, 100, 102)]).ZZZ9D).toEqual({ last: 101, bid: 100, ask: 102, volume: 1000 });
  });

  it("no hace pasar por de hoy un precio de otra rueda", () => {
    const s = build([row("YM34D", 108.9, 0, 0, 0), row("YM34C", 103.6, 90, 110, 0)]);
    expect(s.YM34D).toBeUndefined();
    expect(s.YM34C).toEqual({ bid: 90, ask: 110 });
  });

  it("no anualiza la pérdida de un rescate a menos de 90 días", () => {
    const s = build([row("VSCUD", 105.3, 105.1, 105.5)]);
    expect(s.VSCUD.teaPct).toBeTypeOf("number");
    expect(s.VSCUD.worstTeaPct).toBeUndefined();
  });

  it("con la curva de respaldo no guarda spread", () => {
    const s = build([row("YM34D", 108.9, 108.85, 108.95)], STATIC_UST_CURVE);
    expect(s.YM34D.teaPct).toBeTypeOf("number");
    expect(s.YM34D.ustSpreadBps).toBeUndefined();
  });
});

describe("captureCorporateSnapshot", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const capture = (corp: () => Response, kvDates: string[] = []) => {
    const commands: string[][] = [];
    vi.stubEnv("KV_REST_API_URL", "https://kv.example");
    vi.stubEnv("KV_REST_API_TOKEN", "t");
    vi.stubGlobal("fetch", async (url: string, init?: { body?: string }) => {
      if (url === "https://kv.example") {
        const cmd = JSON.parse(init!.body!) as string[];
        commands.push(cmd);
        return Response.json({ result: cmd[0] === "HKEYS" ? kvDates : 1 });
      }
      return url.endsWith("/arg_corp") ? corp() : new Response("", { status: 503 });
    });
    return captureCorporateSnapshot("2026-12-22", { init: {} }).then((result) => ({ result, commands }));
  };

  it("escribe en su propio hash y recorta a 520 ruedas", async () => {
    const dates = Array.from({ length: 521 }, (_, i) => new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10));
    const { result, commands } = await capture(() => Response.json([row("YM34D", 108.9, 108.85, 108.95)]), dates);
    expect(result).toMatchObject({ ok: true, speciesCaptured: 1, yieldsCaptured: 1, totalDays: 520 });
    expect(commands[0].slice(0, 3)).toEqual(["HSET", "turbonos:history:corporate:v1", "2026-12-22"]);
    expect(commands.at(-1)).toEqual(["HDEL", "turbonos:history:corporate:v1", "2025-01-01"]);
  });

  it.each([
    ["caído", () => new Response("", { status: 503 })],
    ["sin operaciones", () => Response.json([row("YM34D", 108.9, 108.85, 108.95, 0)])],
  ])("con Data912 %s informa el error y no escribe", async (_name, corp) => {
    const { result, commands } = await capture(corp);
    expect(result.ok).toBe(false);
    expect(commands).toEqual([]);
  });
});
