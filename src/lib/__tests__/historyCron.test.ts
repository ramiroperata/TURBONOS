import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/cron/history/route";
import { BACKFILL_FEED_TICKERS } from "@/lib/historyBackfill";
import { FLOWS_REVISION } from "@/lib/historyFlowFixes";
import type { DailyMarketSnapshot } from "@/types/turbonos";

const KV = "https://kv.example";
const HASH = "turbonos:history:v2";

function calendarDays(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T12:00:00Z`); t <= Date.parse(`${to}T12:00:00Z`); t += 86_400_000) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

describe("/api/cron/history", () => {
  /** Hash de Redis en memoria. */
  let store: Map<string, string>;
  let writes: number;
  let down: (url: string) => boolean;

  beforeEach(() => {
    store = new Map();
    writes = 0;
    down = () => false;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-23T22:45:00Z"));
    vi.stubEnv("CRON_SECRET", "s");
    vi.stubEnv("KV_REST_API_URL", KV);
    vi.stubEnv("KV_REST_API_TOKEN", "t");
    const close = (tk: string) =>
      tk === "AL30" ? 90_000 : tk === "AL30C" ? 57.6 : tk === "DICP" ? 49_000 : tk === "TX28" ? 1_450 : 60;
    const days = calendarDays("2026-12-14", "2026-12-23");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { body?: string }) => {
        if (url === KV) {
          const [cmd, key, ...rest] = JSON.parse(init!.body!) as string[];
          if (cmd === "HMGET") return Response.json({ result: rest.map((d) => (key === HASH ? store.get(d) ?? null : null)) });
          if (cmd === "HKEYS") return Response.json({ result: [...store.keys()] });
          if (cmd === "HSET") {
            for (let i = 0; i < rest.length; i += 2) store.set(rest[i], rest[i + 1]);
            writes += rest.length / 2;
          }
          return Response.json({ result: null });
        }
        if (down(url)) return new Response("", { status: 503 });
        if (url.includes("/historical/bonds/")) {
          const tk = url.split("/").at(-1)!;
          return Response.json(days.map((date) => ({ date, c: close(tk) })));
        }
        if (url.endsWith("/riesgo-pais")) return Response.json(days.map((fecha) => ({ fecha, valor: 700 })));
        if (url.includes("api.bcra.gob.ar")) {
          const detalle = calendarDays("2026-11-20", "2026-12-23").map((fecha) => ({ fecha, valor: 780 }));
          return Response.json({ results: [{ idVariable: 30, detalle }] });
        }
        return new Response("", { status: 404 });
      })
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const get = async (authorization = "Bearer s") => {
    const res = await GET(new Request("https://x/api/cron/history", { headers: { authorization } }));
    return { status: res.status, body: await res.json() };
  };
  const day = (date: string) => JSON.parse(store.get(date)!) as DailyMarketSnapshot;

  it("sin la clave correcta no consulta ni escribe nada", async () => {
    expect((await get("Bearer otra")).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "");
    expect((await get()).status).toBe(500);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("guarda las ruedas hábiles anteriores a hoy, con TIR, dólar y riesgo país", async () => {
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body).toMatchObject({ ok: true, backend: "kv_cron", dateMin: "2026-12-14", dateMax: "2026-12-22", written: 7, failures: [] });
    // La rueda de hoy es de la foto diaria.
    expect([...store.keys()].sort()).toEqual(calendarDays("2026-12-14", "2026-12-22").filter((d) => !["2026-12-19", "2026-12-20"].includes(d)));
    const snap = day("2026-12-22");
    expect(snap.mep).toBeCloseTo(1500, 4);
    expect(snap.embiBps).toBe(700);
    for (const tk of ["AL30", "GD35", "DICP", "TX28"]) expect(snap.bonds[tk].yieldPct, tk).not.toBeNull();
  });

  it("no pisa lo que guardó la foto diaria y al repetir no reescribe nada", async () => {
    const cron: DailyMarketSnapshot = {
      date: "2026-12-21",
      capturedAt: "2026-12-21T21:15:00.000Z",
      mep: 1664,
      ccl: null,
      embiBps: 455,
      caucion1dTna: 22.5,
      ggalPctChange: 1,
      familyVolumesArsM: { AL30: 10 },
      bonds: { AL30: { price: 52.94, yieldPct: 13.6, spreadVsCurveBps: 12, volumeArsM: 900 } },
    };
    store.set(cron.date, JSON.stringify({ ...cron, flowsRevision: FLOWS_REVISION }));
    await get();
    const snap = day("2026-12-21");
    expect(snap).toMatchObject({ mep: 1664, embiBps: 455, caucion1dTna: 22.5 });
    expect(snap.bonds.AL30).toEqual(cron.bonds.AL30);
    expect(snap.ccl).toBeCloseTo(1562.5, 4);
    expect(snap.bonds.GD35.yieldPct).not.toBeNull();

    writes = 0;
    expect((await get()).body).toMatchObject({ ok: true, written: 0, totalDays: 7 });
    expect(writes).toBe(0);
  });

  it("con una fuente caída guarda el resto y la siguiente corrida completa el hueco", async () => {
    down = (url) => url.includes("api.bcra.gob.ar") || url.endsWith("/GD35D");
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body.failures.map((f: { source: string }) => f.source).sort()).toEqual(["CER", "GD35D"]);
    expect(day("2026-12-22").bonds.DICP).toBeUndefined();

    down = () => false;
    await get();
    expect(day("2026-12-22").bonds.DICP.yieldPct).not.toBeNull();
    expect(day("2026-12-22").bonds.GD35.yieldPct).not.toBeNull();
  });

  it("con Data912 caído responde 502 y no escribe", async () => {
    down = (url) => url.includes("data912.com");
    const { status, body } = await get();
    expect(status).toBe(502);
    expect(body.failures).toHaveLength(BACKFILL_FEED_TICKERS.length);
    expect(writes).toBe(0);
  });
});
