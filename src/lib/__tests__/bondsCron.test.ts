import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/cron/bonds/route";
import { getMarketSessionAR, isArgTradingDay, subArgSessions } from "@/lib/calendarAR";
import { MAX_BOND_SESSIONS } from "@/lib/equity/snapshotStore";
import { createFakeKv } from "./helpers/fakeKv";
import vercel from "../../../vercel.json";

const BONDS = "turbonos:samples:bonds:v1";
const ONS = "turbonos:samples:corporate:v1";
type Row = Record<string, string | number | null>;
const raw = (symbol: string, c: number, v: number, bid: number | null = null, ask: number | null = null): Row => ({
  symbol, c, v, q_op: v > 0 ? 9 : 0, pct_change: 1, px_bid: bid, q_bid: bid === null ? null : 50, px_ask: ask, q_ask: ask === null ? null : 70,
});
/** Hora de Buenos Aires del lunes 28/12/2026. */
const at = (time: string, day = "2026-12-28") => new Date(`${day}T${time}:00-03:00`);

describe("/api/cron/bonds", () => {
  let kv: ReturnType<typeof createFakeKv>;
  let feeds: Record<string, Row[] | null>;
  let byma: Row[] | null;

  beforeEach(() => {
    kv = createFakeKv();
    byma = null;
    feeds = {
      arg_bonds: [raw("AL30", 91_000, 1000, 90_900, 91_100), raw("AL30D", 61.2, 20, 61.1, 61.3), raw("AL30C", 59, 0, 58, 60)],
      arg_notes: [raw("S29E7", 120, 500, 119.9, 120.1)],
      arg_corp: [raw("YMCXO", 150_000, 30, 149_000, 151_000), raw("YMCXD", 101, 10, 100.5, 101.5)],
    };
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at("14:30"));
    vi.stubEnv("CRON_SECRET", "s");
    vi.stubEnv("KV_REST_API_URL", kv.config.url);
    vi.stubEnv("KV_REST_API_TOKEN", "t");
    vi.stubEnv("IOL_USERNAME", "");
    // Los reintentos esperan de verdad: en el test, no.
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
      if ((ms ?? 0) <= 3_000) queueMicrotask(fn);
      return 0;
    }) as typeof setTimeout);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: { body?: string }) => {
        const reply = kv.fetchKv(input, init);
        if (reply) return reply;
        const rows = input.includes("bymadata") ? byma : feeds[input.split("/").at(-1)!];
        return rows ? Response.json(rows) : new Response("", { status: 503 });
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

  const run = async (time?: Date, secret = "s") => {
    if (time) vi.setSystemTime(time);
    const res = await GET(new Request("https://x/api/cron/bonds", { headers: { authorization: `Bearer ${secret}` } }));
    return { status: res.status, body: await res.json() };
  };

  it("pide el secreto", async () => {
    expect((await run(undefined, "otro")).status).toBe(401);
    expect(kv.commands).toEqual([]);
  });

  it("guarda puntas, tamaños y volumen de todas las especies, en pesos, MEP y cable", async () => {
    const { status, body } = await run();
    expect(status).toBe(200);
    expect(body.bonds).toMatchObject({ status: "saved", species: 4, withBook: 4, withVolume: 3, sources: { DATA912: 4 } });
    const sample = JSON.parse(kv.hashes[BONDS]["2026-12-28 14:30"]);
    expect(sample).toMatchObject({ date: "2026-12-28", session: "OPEN" });
    expect(sample.rows.AL30D).toEqual([61.2, 20, 9, 61.1, 50, 61.3, 70]);
    expect(Object.keys(sample.rows)).toEqual(["AL30", "AL30D", "AL30C", "S29E7"]);
    expect(JSON.parse(kv.hashes[ONS]["2026-12-28 14:30"]).rows.YMCXO).toEqual([150_000, 30, 9, 149_000, 50, 151_000, 70]);
  });

  it("desde las 17 la muestra va como cerrada, aunque las acciones sigan", async () => {
    await run(at("17:20"));
    expect(JSON.parse(kv.hashes[BONDS]["2026-12-28 17:20"]).session).toBe("CLOSED");
  });

  it("si faltan las letras, guarda los bonos y lo dice", async () => {
    feeds.arg_notes = null;
    const { status, body } = await run();
    expect(status).toBe(200);
    expect(body.bonds).toMatchObject({ status: "saved", species: 3 });
    expect(body.bonds.warnings.join()).toContain("arg_notes");
  });

  it("si cae Data912, los bonos salen de BYMA y las ONs quedan como falla", async () => {
    feeds = {};
    byma = [{ symbol: "AL30", settlementType: "2", trade: 91_000, bidPrice: 90_900, offerPrice: 91_100, quantityBid: 5, quantityOffer: 6, volume: 100 }];
    const { status, body } = await run();
    expect(status).toBe(502);
    expect(body.bonds).toMatchObject({ status: "saved", sources: { BYMA: 1 } });
    expect(body.corporates).toMatchObject({ status: "failed", stage: "feed" });
    expect(kv.hashes[ONS] ?? {}).toEqual({});
  });

  it("una lista sin operaciones con la rueda abierta no se guarda", async () => {
    feeds.arg_corp = [raw("YMCXD", 101, 0)];
    expect((await run()).body.corporates).toMatchObject({ status: "failed", stage: "feed" });
  });

  it("en la base queda un año", async () => {
    await run(at("14:30", "2026-12-23"));
    const old = subArgSessions("2026-12-28", MAX_BOND_SESSIONS);
    for (let d = old; d < "2026-12-28"; d = new Date(Date.parse(d) + 86_400_000).toISOString().slice(0, 10)) {
      if (isArgTradingDay(d)) kv.hashes[BONDS][`${d} 12:00`] = "{}";
    }
    expect((await run(at("14:30"))).body.bonds.sessions).toBe(MAX_BOND_SESSIONS);
    expect(Object.keys(kv.hashes[BONDS]).some((f) => f.startsWith(old))).toBe(false);
  });

  it("los horarios caen tres veces en rueda y una después del cierre, aunque Vercel los corra tarde", () => {
    const sessions = vercel.crons
      .filter((c) => c.path === "/api/cron/bonds")
      .map(({ schedule }) => {
        const hour = Number(schedule.split(" ")[1]) - 3;
        return [`${hour}:00`, `${hour}:59`].map((t) => getMarketSessionAR(at(t)));
      });
    expect(sessions).toEqual([["OPEN", "OPEN"], ["OPEN", "OPEN"], ["OPEN", "OPEN"], ["CLOSED", "CLOSED"]]);
  });
});
