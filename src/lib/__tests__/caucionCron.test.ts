import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/cron/caucion/route";
import { getMarketSessionAR } from "@/lib/calendarAR";
import { __resetIolClient } from "@/lib/iolClient";
import type { DailyMarketSnapshot } from "@/types/turbonos";
import vercel from "../../../vercel.json";

/** Miércoles 23/12/2026 a las 16:30 de Buenos Aires: la caución a 1 día vence el lunes 28. */
const NOW = "2026-12-23T19:30:00Z";
const published = (tasaActual: number, over: Record<string, unknown> = {}) => ({
  plazo: 5,
  tasaActual,
  montoContado: 1000,
  fechaOperacion: "2026-12-23",
  fechaActualizacion: "2026-12-23T19:28:00Z",
  fechaVencimiento: "2026-12-28T00:00:00",
  ...over,
});

describe("/api/cron/caucion", () => {
  let base: Record<string, DailyMarketSnapshot>;
  let argentinaDatos: () => Response;
  /** Libro de IOL a 1 día. null = IOL caído. */
  let iol: { colocador: number; tomador: number } | null;
  let kvDown: boolean;
  let outside: string[];

  beforeEach(() => {
    __resetIolClient();
    base = {};
    argentinaDatos = () => Response.json([published(24)]);
    iol = { colocador: 28, tomador: 27.5 };
    kvDown = false;
    outside = [];
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(NOW));
    vi.stubEnv("CRON_SECRET", "s");
    vi.stubEnv("IOL_USERNAME", "usuario");
    vi.stubEnv("IOL_PASSWORD", "clave");
    vi.stubEnv("KV_REST_API_URL", "https://kv.example");
    vi.stubEnv("KV_REST_API_TOKEN", "t");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: { body?: string }) => {
        if (input === "https://kv.example") {
          if (kvDown) return new Response("", { status: 500 });
          const cmd = JSON.parse(init!.body!) as string[];
          if (cmd[0] === "HMGET") return Response.json({ result: cmd.slice(2).map((d) => (base[d] ? JSON.stringify(base[d]) : null)) });
          if (cmd[0] === "HSET") base[cmd[2]] = JSON.parse(cmd[3]) as DailyMarketSnapshot;
          return Response.json({ result: cmd[0] === "HKEYS" ? Object.keys(base) : 1 });
        }
        const { pathname } = new URL(input);
        outside.push(pathname);
        if (pathname.endsWith("/finanzas/cauciones/ars")) return argentinaDatos();
        if (iol === null) return new Response("", { status: 503 });
        if (pathname.endsWith("/auth/token")) {
          return Response.json({ data: { access_token: "a", refresh_token: "r" }, error: null });
        }
        if (pathname.endsWith("/repos/terms")) return Response.json({ data: [{ term_id: 1, term_days: 5, due_date: "2026-12-28" }], error: null });
        if (pathname.endsWith("/repos/quotes")) {
          const side = (rate: number) => ({ rate, amount: 1000 });
          return Response.json({ data: [{ position: 1, bid: side(iol.colocador), ask: side(iol.tomador) }], error: null });
        }
        return new Response("", { status: 404 });
      })
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const run = async (secret = "s") => {
    const res = await GET(new Request("https://x/api/cron/caucion", { headers: { authorization: `Bearer ${secret}` } }));
    return { status: res.status, body: await res.json() };
  };

  it("guarda la tasa del libro de IOL en la rueda de hoy", async () => {
    expect(await run()).toMatchObject({ status: 200, body: { ok: true, date: "2026-12-23", caucion1dTna: 27.5 } });
    expect(base["2026-12-23"]).toMatchObject({ caucion1dTna: 27.5, mep: null, bonds: {} });
    expect(outside.some((p) => p.endsWith("/finanzas/cauciones/ars"))).toBe(false);
  });

  it("si IOL no responde usa ArgentinaDatos, solo con lo de esta rueda", async () => {
    iol = null;
    expect((await run()).body).toMatchObject({ ok: true, caucion1dTna: 24 });

    base = {};
    argentinaDatos = () => Response.json([published(19, { fechaOperacion: "2026-12-28", fechaVencimiento: "2026-12-29T00:00:00" })]);
    expect((await run()).status).toBe(502);
    expect(base).toEqual({});
  });

  it("no toca lo que ya haya guardado de ese día", async () => {
    base["2026-12-23"] = {
      date: "2026-12-23", capturedAt: "2026-12-23T18:00:00Z", mep: 1660.4, ccl: 1754.42, embiBps: 793, caucion1dTna: null, ggalPctChange: 1,
      familyVolumesArsM: { AL30: 10 }, bonds: { GD30: { price: 70, yieldPct: 10.57, spreadVsCurveBps: 1, volumeArsM: null } },
    };
    await run();
    expect(base["2026-12-23"]).toMatchObject({
      mep: 1660.4, ccl: 1754.42, embiBps: 793, ggalPctChange: 1, caucion1dTna: 27.5, familyVolumesArsM: { AL30: 10 },
      bonds: { GD30: { price: 70, yieldPct: 10.57 } },
    });
  });

  it.each([
    ["feriado", "2026-12-25T19:30:00Z"],
    ["24/12, sin cauciones", "2026-12-24T16:30:00Z"],
    ["después del cierre", "2026-12-23T20:05:00Z"],
    ["antes de abrir", "2026-12-23T13:29:00Z"],
  ])("sin rueda de cauciones abierta no consulta ni escribe: %s", async (_name, now) => {
    vi.setSystemTime(new Date(now));
    expect(await run()).toMatchObject({ status: 200, body: { ok: true, skipped: true } });
    expect(outside).toEqual([]);
    expect(base).toEqual({});
  });

  it("avisa si la base no guardó, y exige la clave del cron", async () => {
    expect((await run("otra")).status).toBe(401);
    expect(outside).toEqual([]);
    kvDown = true;
    expect(await run()).toMatchObject({ status: 503, body: { ok: false } });
  });

  it("si la segunda corrida no consigue la tasa, queda la de la primera", async () => {
    vi.setSystemTime(new Date("2026-12-23T18:10:00Z"));
    await run();
    iol = null;
    argentinaDatos = () => new Response("", { status: 503 });
    vi.setSystemTime(new Date(NOW));
    expect((await run()).status).toBe(502);
    expect(base["2026-12-23"].caucion1dTna).toBe(27.5);
  });

  it("las dos corridas caen con la rueda abierta aunque Vercel las demore 55 minutos", () => {
    const crons = vercel.crons.filter((c) => c.path === "/api/cron/caucion");
    expect(crons).toHaveLength(2);
    for (const { schedule } of crons) {
      const [minute, hour] = schedule.split(" ").map(Number);
      const start = Date.UTC(2026, 11, 23, hour, minute);
      for (const delay of [0, 55]) expect(getMarketSessionAR(new Date(start + delay * 60_000))).toBe("OPEN");
    }
  });
});
