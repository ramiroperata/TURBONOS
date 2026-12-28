import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/cron/futures/route";
import { summarizeSession } from "@/engine/futures/session";
import { addDaysISO } from "@/engine/curveEngine";
import { isA3TradingDay } from "@/lib/futures/a3Calendar";
import { KV_FUTURES_HASH_KEY, type ContractHistory } from "@/lib/futures/futuresHistory";
import type { ClosingRow } from "@/lib/matbaRofex";

/** Cierres de un contrato que vence el 29/1/2027 y de ENE20, que ya venció. */
function closings(from: string, to: string) {
  const rows: Record<string, unknown>[] = [];
  const add = (day: string, symbol: string, settlement: number, openInterest: number) =>
    rows.push({ dateTime: `${day}T00:00:00.000Z`, symbol, settlement, close: settlement, high: settlement, low: settlement, volume: 5, openInterest });
  if (from <= "2020-01-31" && to >= "2020-01-31") {
    add("2020-01-30", "DLR012020", 60.3, 10);
    add("2020-01-31", "DLR012020", 60.35, 0);
  }
  for (let day = from > "2022-01-01" ? from : "2022-01-01"; day <= to; day = addDaysISO(day, 1)) {
    if (isA3TradingDay(day)) add(day, "DLR012027", 1665, 100);
  }
  return rows;
}

describe("/api/cron/futures", () => {
  let base: Record<string, string>;
  let a3: (from: string, to: string) => Response;
  let kvDown: (command: string) => boolean;
  let asked: string[];
  let dollar: number;

  beforeEach(() => {
    base = {};
    asked = [];
    dollar = 60.35;
    kvDown = () => false;
    a3 = (from, to) => Response.json({ data: closings(from, to) });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-23T23:15:00Z"));
    vi.stubEnv("CRON_SECRET", "s");
    vi.stubEnv("KV_REST_API_URL", "https://kv.example");
    vi.stubEnv("KV_REST_API_TOKEN", "t");
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("fetch", async (input: string, init?: { body?: string }) => {
      if (input === "https://kv.example") {
        const [name, key, ...args] = JSON.parse(init!.body!) as string[];
        if (kvDown(name)) return new Response("", { status: 500 });
        expect(key).toBe(KV_FUTURES_HASH_KEY);
        if (name === "HSET") for (let i = 0; i < args.length; i += 2) base[args[i]] = args[i + 1];
        return Response.json({ result: name === "HMGET" ? args.map((f) => base[f] ?? null) : 1 });
      }
      const url = new URL(input);
      if (url.hostname === "api.bcra.gob.ar") return Response.json({ results: [{ detalle: [{ fecha: "2020-01-31", valor: dollar }] }] });
      const [from, to] = [url.searchParams.get("from")!, url.searchParams.get("to")!];
      asked.push(from);
      return a3(from, to);
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const run = async (secret = "s") => {
    const res = await GET(new Request("https://x/api/cron/futures", { headers: { authorization: `Bearer ${secret}` } }));
    return { status: res.status, body: await res.json() };
  };

  it("sin la clave no corre, y sin base no baja nada", async () => {
    expect((await run("otra")).status).toBe(401);
    vi.stubEnv("KV_REST_API_URL", "");
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    vi.stubEnv("KV_REST_API_URL", undefined);
    vi.stubEnv("UPSTASH_REDIS_REST_URL", undefined);
    expect((await run()).status).toBe(503);
    expect(asked).toEqual([]);
  });

  it("la primera vez carga desde 2020 y después solo los últimos días", async () => {
    expect((await run()).body).toMatchObject({ ok: true, isFirstLoad: true, lastSession: "2026-12-23", contracts: 2, problems: [] });
    expect(asked).toHaveLength(7);
    const before = (JSON.parse(base["DLR/ENE27"]) as ContractHistory).sessions.length;
    asked = [];
    expect((await run()).body).toMatchObject({ ok: true, isFirstLoad: false, contracts: 1 });
    expect(asked).toEqual(["2026-11-13"]);
    expect((JSON.parse(base["DLR/ENE27"]) as ContractHistory).sessions).toHaveLength(before);
  });

  it("no guarda una historia que no cierra, ni una respuesta cortada", async () => {
    dollar = 61;
    const wrong = await run();
    expect(wrong.status).toBe(502);
    expect(wrong.body.problems).toEqual(["DLR/ENE20: venció a 60.35 y el A3500 fue 61"]);
    dollar = 60.35;
    a3 = () => Response.json({ data: [], totalEntries: 9 });
    expect((await run()).status).toBe(502);
    a3 = () => new Response("", { status: 500 });
    expect((await run()).status).toBe(502);
    expect(base).toEqual({});
  });

  it("una rueda de menos se avisa y no frena el guardado del día", async () => {
    await run();
    a3 = (from, to) => Response.json({ data: closings(from, to).filter((r) => !String(r.dateTime).startsWith("2026-12-22")) });
    expect((await run()).body).toMatchObject({ ok: true, problems: ["2026-12-22: falta la rueda"] });
  });

  it("si la base falla no pisa nada", async () => {
    kvDown = (command) => command === "HMGET";
    expect((await run()).status).toBe(503);
    expect(asked).toEqual([]);
    kvDown = (command) => command === "HSET";
    expect((await run()).status).toBe(503);
  });
});

describe("resumen de la rueda", () => {
  const row = (date: string, symbol: string, volume: number | null, openInterest: number | null, settlement = 1665): ClosingRow => ({
    date, symbol, maturityDate: symbol === "DLR/ENE27" ? "2027-01-29" : "2027-02-26", settlement, close: null, high: null, low: null, volume, openInterest,
  });

  it("compara contra la rueda anterior y contra las 20 previas, sin contar la última", () => {
    const days = Array.from({ length: 23 }, (_, i) => `2026-12-${String(i + 1).padStart(2, "0")}`);
    const rows = days.map((d, i) => row(d, "DLR/ENE27", i === 0 ? 9999 : i === 22 ? 300 : 100, 1000 + i, 1600 + i));
    const session = summarizeSession([...rows, row("2026-12-23", "DLR/FEB27", 0, 50)], "2026-12-23")!;
    expect(session.previousDate).toBe("2026-12-22");
    expect(session.contracts[0]).toEqual({ symbol: "DLR/ENE27", previousSettlement: 1621, volume: 300, normalVolume: 100, normalSessions: 20, openInterest: 1022, openInterestChange: 1 });
    // Un contrato que se listó hoy no tiene contra qué compararse.
    expect(session.contracts[1]).toEqual({ symbol: "DLR/FEB27", previousSettlement: null, volume: 0, normalVolume: null, normalSessions: 0, openInterest: 50, openInterestChange: null });
    expect(session.daily).toHaveLength(21);
    expect(session.daily.at(-1)).toEqual({ date: "2026-12-23", volume: 300, openInterest: 1072 });
  });

  it("si a un contrato le falta el dato, el total de esa rueda también falta", () => {
    const session = summarizeSession([row("2026-12-23", "DLR/ENE27", null, 10), row("2026-12-23", "DLR/FEB27", 7, null)], "2026-12-23")!;
    expect(session.daily).toEqual([{ date: "2026-12-23", volume: null, openInterest: null }]);
    expect(session.previousDate).toBeNull();
    expect(summarizeSession([], "2026-12-23")).toBeNull();
  });
});
