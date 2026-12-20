import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readStoredSnapshots, upsertDailySnapshot } from "@/lib/historyStore";
import type { DailyMarketSnapshot } from "@/types/turbonos";

const snap = (date: string, mep = 1500): DailyMarketSnapshot => ({
  date,
  capturedAt: `${date}T21:15:00.000Z`,
  mep,
  ccl: null,
  embiBps: null,
  caucion1dTna: null,
  ggalPctChange: null,
  familyVolumesArsM: {},
  bonds: {},
});

type Cmd = string[];

describe("historyStore (KV hash por día)", () => {
  let calls: Cmd[];
  beforeEach(() => {
    calls = [];
    vi.stubEnv("KV_REST_API_URL", "https://kv.example");
    vi.stubEnv("KV_REST_API_TOKEN", "t");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const mockKv = (handler: (cmd: Cmd) => { status?: number; result?: unknown }) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body: string }) => {
        const cmd = JSON.parse(init.body) as Cmd;
        calls.push(cmd);
        const { status = 200, result = null } = handler(cmd);
        return new Response(JSON.stringify({ result }), { status });
      })
    );

  it("guardar un día es un HSET de ese día: nunca reescribe ni lee el resto (sin riesgo de borrado)", async () => {
    mockKv((cmd) => (cmd[0] === "HKEYS" ? { result: ["2026-12-18", "2026-12-21"] } : { result: 1 }));
    const res = await upsertDailySnapshot(snap("2026-12-21"));
    expect(res.persisted).toBe(true);
    expect(calls[0].slice(0, 3)).toEqual(["HSET", "turbonos:history:v2", "2026-12-21"]);
    expect(calls.some((c) => c[0] === "SET" || c[0] === "GET" || c[0] === "HGETALL")).toBe(false);
    expect(res.totalDays).toBe(2);
  });

  it("si KV falla al escribir informa persisted=false", async () => {
    mockKv(() => ({ status: 500 }));
    const res = await upsertDailySnapshot(snap("2026-12-21"));
    expect(res.persisted).toBe(false);
  });

  it("recorta solo los días que exceden 365", async () => {
    const dates = Array.from({ length: 367 }, (_, i) => {
      const d = new Date(Date.UTC(2025, 11, 1 + i, 12));
      return d.toISOString().slice(0, 10);
    });
    mockKv((cmd) => (cmd[0] === "HKEYS" ? { result: dates } : { result: 1 }));
    await upsertDailySnapshot(snap(dates[366]));
    const hdel = calls.find((c) => c[0] === "HDEL")!;
    expect(hdel.slice(2)).toEqual([dates[0], dates[1]]);
  });

  it("lectura: fusiona el formato viejo (v1) con el hash, ganando el hash ante duplicados", async () => {
    mockKv((cmd) => {
      if (cmd[0] === "GET") return { result: JSON.stringify([snap("2026-12-17", 1400), snap("2026-12-18", 1400)]) };
      if (cmd[0] === "HGETALL")
        return { result: ["2026-12-18", JSON.stringify(snap("2026-12-18", 1600)), "2026-12-21", JSON.stringify(snap("2026-12-21"))] };
      return {};
    });
    const res = await readStoredSnapshots();
    expect(res.readOk).toBe(true);
    expect(res.snapshots.map((s) => s.date)).toEqual(["2026-12-17", "2026-12-18", "2026-12-21"]);
    expect(res.snapshots[1].mep).toBe(1600);
  });

  it("lectura fallida se informa como readOk=false (no como histórico vacío)", async () => {
    mockKv(() => ({ status: 503 }));
    const res = await readStoredSnapshots();
    expect(res.readOk).toBe(false);
  });
});
