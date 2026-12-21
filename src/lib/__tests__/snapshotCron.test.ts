import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/cron/snapshot/route";
import catalogFile from "@/data/bonds_catalog.json";
import { buildCaucionRates, parseCaucionRates } from "@/lib/caucionesData";
import type { BondCatalogItem, DailyMarketSnapshot } from "@/types/turbonos";

const catalog = (catalogFile as { bonds: BondCatalogItem[] }).bonds;
const pesos = catalog.filter((b) => b.type !== "HARD_DOLLAR" && b.type !== "BOPREAL");
const withoutVolume = pesos[0].ticker;

describe("/api/cron/snapshot", () => {
  let saved: DailyMarketSnapshot | null;
  let cauciones: () => Response;

  beforeEach(() => {
    saved = null;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-21T21:15:00Z"));
    vi.stubEnv("CRON_SECRET", "s");
    vi.stubEnv("KV_REST_API_URL", "https://kv.example");
    vi.stubEnv("KV_REST_API_TOKEN", "t");
    const row = (symbol: string, c: number, v: number) => ({ symbol, c, px_bid: c, px_ask: c, v });
    // Volumen decreciente: los últimos quedan bien afuera del top 20
    const bonds = [
      ...pesos.map((b, i) => row(b.ticker, 100, b.ticker === withoutVolume ? 0 : 10_000_000 - i * 10_000)),
      row("AL30", 90_000, 1000),
      row("AL30D", 60, 2000),
      row("AL30C", 58, 1000),
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { body?: string }) => {
        if (url === "https://kv.example") {
          const cmd = JSON.parse(init!.body!) as string[];
          if (cmd[0] === "HSET") saved = JSON.parse(cmd[3]) as DailyMarketSnapshot;
          return Response.json({ result: cmd[0] === "HMGET" ? [null] : [] });
        }
        if (url.endsWith("/live/arg_bonds")) return Response.json(bonds);
        if (url.endsWith("/live/arg_stocks")) return Response.json([{ symbol: "GGAL", pct_change: -2.5 }]);
        if (url.endsWith("/live/cauciones")) return cauciones();
        if (url.endsWith("/riesgo-pais/ultimo")) return Response.json({ valor: 701 });
        return new Response("", { status: 503 });
      })
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const run = async () => {
    const res = await GET(new Request("https://x/api/cron/snapshot", { headers: { authorization: "Bearer s" } }));
    expect(res.status).toBe(200);
    return saved!;
  };

  it("guarda la caución a 1 día y el volumen de todos los bonos operados", async () => {
    cauciones = () => Response.json([{ days_to_maturity: 7, tna: 25 }, { days_to_maturity: 1, tna: 22.5 }]);
    const snap = await run();
    expect(snap).toMatchObject({ date: "2026-12-21", caucion1dTna: 22.5, ggalPctChange: -2.5, embiBps: 701 });

    const traded = pesos.filter((b) => b.ticker !== withoutVolume);
    expect(traded.length).toBeGreaterThan(20);
    for (const b of traded) expect(snap.bonds[b.ticker].volumeArsM, b.ticker).toBeGreaterThan(0);
    expect(snap.bonds[withoutVolume].volumeArsM).toBeNull();
    expect(snap.bonds.GD30.volumeArsM).toBeNull();
    // AL30 suma sus tres especies: 0,9 M en pesos + dólares al MEP y CCL
    expect(snap.bonds.AL30.volumeArsM!).toBeGreaterThan(0.9);
  });

  it.each([
    ["HTTP 500", () => new Response("", { status: 500 })],
    ["error de red", () => { throw new TypeError("fetch failed"); }],
    ["JSON inválido", () => new Response("<html>")],
    ["sin plazo de 1 día", () => Response.json([{ days_to_maturity: 7, tna: 25 }])],
    ["tasa no positiva", () => Response.json([{ days_to_maturity: 1, tna: 0 }, { days_to_maturity: 1, tna: "NaN" }])],
  ])("sin caución válida (%s) guarda null y no aborta", async (_name, response) => {
    cauciones = response;
    const snap = await run();
    expect(snap.caucion1dTna).toBeNull();
    expect(snap.ggalPctChange).toBe(-2.5);
  });
});

describe("caucionesData", () => {
  it("para mostrar completa plazos vecinos o estima; lo observado queda sin inventar", () => {
    const rows = [{ days_to_maturity: "7", tna: "25" }, null, { days_to_maturity: 1, tna: 900 }];
    expect(parseCaucionRates(rows)).toEqual({ d1: null, d7: 25, d30: null });
    expect(buildCaucionRates(rows, 30)).toEqual({ d1Tna: 25, d7Tna: 25, d30Tna: 25, source: "data912" });
    expect(buildCaucionRates([], 30)).toEqual({ d1Tna: 27, d7Tna: 27.6, d30Tna: 28.2, source: "estimated" });
  });
});
