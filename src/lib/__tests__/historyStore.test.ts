import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  MAX_SNAPSHOTS,
  mergeStoredWithBackfill,
  readStoredSnapshots,
  storedCoversFx,
  storedCoversHistoryWindow,
  upsertDailySnapshot,
  upsertDailySnapshotsBatch,
} from "@/lib/historyStore";
import { subArgBusinessDays } from "@/lib/calendarAR";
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

  it("guardar un día lee y escribe solo ese día: nunca toca el resto (sin riesgo de borrado)", async () => {
    mockKv((cmd) =>
      cmd[0] === "HKEYS"
        ? { result: ["2026-12-18", "2026-12-21"] }
        : { result: cmd[0] === "HMGET" ? [null] : 1 }
    );
    const res = await upsertDailySnapshot(snap("2026-12-21"));
    expect(res.persisted).toBe(true);
    expect(calls[0]).toEqual(["HMGET", "turbonos:history:v2", "2026-12-21"]);
    expect(calls[1].slice(0, 3)).toEqual(["HSET", "turbonos:history:v2", "2026-12-21"]);
    expect(calls[1]).toHaveLength(4);
    expect(calls.some((c) => c[0] === "SET" || c[0] === "GET" || c[0] === "HGETALL")).toBe(false);
    expect(res.totalDays).toBe(2);
  });

  it("si KV falla al escribir informa persisted=false", async () => {
    mockKv(() => ({ status: 500 }));
    const res = await upsertDailySnapshot(snap("2026-12-21"));
    expect(res.persisted).toBe(false);
  });

  it("recorta solo los días que exceden 520", async () => {
    expect(MAX_SNAPSHOTS).toBe(520);
    const dates = Array.from({ length: 522 }, (_, i) => {
      const d = new Date(Date.UTC(2025, 11, 1 + i, 12));
      return d.toISOString().slice(0, 10);
    });
    mockKv((cmd) => (cmd[0] === "HKEYS" ? { result: dates } : { result: 1 }));
    await upsertDailySnapshot(snap(dates[521]));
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

  it("repetir el cron no borra lo que la segunda corrida no trajo", async () => {
    const first = { ...snap("2026-12-21", 1500), caucion1dTna: 22.5, embiBps: 700 };
    mockKv((cmd) => ({ result: cmd[0] === "HMGET" ? [JSON.stringify(first)] : cmd[0] === "HKEYS" ? [] : 1 }));
    await upsertDailySnapshot({ ...snap("2026-12-21", 1510), embiBps: 710 });
    const saved = JSON.parse(calls.find((c) => c[0] === "HSET")![3]) as DailyMarketSnapshot;
    expect(saved).toMatchObject({ mep: 1510, embiBps: 710, caucion1dTna: 22.5 });
  });

  it("si falla la lectura previa, el cron igual guarda la rueda y el backfill no escribe nada", async () => {
    mockKv((cmd) => (cmd[0] === "HMGET" ? { status: 503 } : { result: cmd[0] === "HKEYS" ? [] : 1 }));
    expect((await upsertDailySnapshotsBatch([snap("2026-12-21")], "CRON_WINS")).written).toBe(1);
    calls = [];
    const res = await upsertDailySnapshotsBatch([snap("2026-12-18")], "FILL_MISSING_ONLY");
    expect(res).toMatchObject({ persisted: false, written: 0 });
    expect(calls.some((c) => c[0] === "HSET")).toBe(false);
  });

  /** Redis en memoria con los comandos que usa historyStore. */
  const fakeRedis = (hash: Map<string, string>, legacy: string | null = null) =>
    mockKv((cmd) => {
      const args = cmd.slice(2);
      if (cmd[0] === "GET") return { result: legacy };
      if (cmd[0] === "HMGET") return { result: args.map((d) => hash.get(d) ?? null) };
      if (cmd[0] === "HGETALL") return { result: Array.from(hash).flat() };
      if (cmd[0] === "HKEYS") return { result: Array.from(hash.keys()) };
      if (cmd[0] === "HDEL") args.forEach((d) => hash.delete(d));
      if (cmd[0] === "HSET") for (let i = 0; i < args.length; i += 2) hash.set(args[i], args[i + 1]);
      return { result: 1 };
    });

  it("lote: escribe ordenado de a 25, conserva los días de v1 y la segunda corrida no escribe", async () => {
    const hash = new Map<string, string>();
    const days = Array.from({ length: 60 }, (_, i) => subArgBusinessDays("2026-12-21", i + 1));
    const legacyDay = { ...snap(days[3], 1111), ggalPctChange: -2 };
    fakeRedis(hash, JSON.stringify([legacyDay]));
    const incoming = days.map((d) => ({ ...snap(d, 1500), embiBps: 700 }));

    const first = await upsertDailySnapshotsBatch(incoming, "FILL_MISSING_ONLY");
    expect(first).toMatchObject({ persisted: true, written: 60, totalDays: 60 });
    const sets = calls.filter((c) => c[0] === "HSET");
    expect(sets.map((c) => (c.length - 2) / 2)).toEqual([25, 25, 10]);
    const order = sets.flatMap((c) => c.slice(2).filter((_, i) => i % 2 === 0));
    expect(order).toEqual([...order].sort());
    expect(JSON.parse(hash.get(days[3])!)).toMatchObject({ mep: 1111, ggalPctChange: -2, embiBps: 700 });

    const before = new Map(hash);
    calls = [];
    const second = await upsertDailySnapshotsBatch(incoming, "FILL_MISSING_ONLY");
    expect(second).toMatchObject({ persisted: true, written: 0 });
    expect(calls.some((c) => c[0] === "HSET")).toBe(false);
    expect(hash).toEqual(before);
  });
});

describe("historyStore (archivo local)", () => {
  it("el lote fusiona sobre .turbonos-cache/history.json y es idempotente", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "turbonos-history-"));
    for (const k of ["KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"]) {
      vi.stubEnv(k, undefined);
    }
    // La ruta local se resuelve al cargar el módulo: se lo importa con el cwd temporal.
    vi.spyOn(process, "cwd").mockReturnValue(dir);
    vi.resetModules();
    try {
      const store = await import("@/lib/historyStore");
      const file = path.join(dir, ".turbonos-cache", "history.json");
      await store.upsertDailySnapshotsBatch([{ ...snap("2026-12-18", 1490), ggalPctChange: 1.5 }], "CRON_WINS");
      const batch = [snap("2026-12-17"), { ...snap("2026-12-18"), embiBps: 700 }];
      const res = await store.upsertDailySnapshotsBatch(batch, "FILL_MISSING_ONLY");
      expect(res).toMatchObject({ backend: "local_store", persisted: true, written: 2, totalDays: 2 });
      const once = await readFile(file, "utf8");
      expect((JSON.parse(once) as DailyMarketSnapshot[])[1]).toMatchObject({ mep: 1490, ggalPctChange: 1.5, embiBps: 700 });
      expect((await store.upsertDailySnapshotsBatch(batch, "FILL_MISSING_ONLY")).written).toBe(0);
      expect(await readFile(file, "utf8")).toBe(once);
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      vi.resetModules();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("cobertura de la ventana de 252 ruedas", () => {
  const TODAY = "2026-12-21";
  const days = (n: number) => Array.from({ length: n }, (_, i) => subArgBusinessDays(TODAY, i)).reverse();
  const withBonds = (date: string, price: number, tickers: string[]): DailyMarketSnapshot => ({
    ...snap(date),
    bonds: Object.fromEntries(
      tickers.map((tk) => [tk, { price, yieldPct: price / 10, spreadVsCurveBps: null, volumeArsM: null }])
    ),
  });

  it.each([19, 20, 25])("con %i ruedas en Redis y 110 de backfill quedan 110 y Redis gana el solapamiento", (n) => {
    const backfill = days(110).map((d) => withBonds(d, 50, ["AL30", "TX28"]));
    const stored = days(n).map((d) => withBonds(d, 60, ["AL30"]));
    expect(storedCoversHistoryWindow(stored, ["AL30", "TX28"], TODAY)).toBe(false);
    const merged = mergeStoredWithBackfill(stored, backfill);
    expect(merged).toHaveLength(110);
    expect(merged.filter((s) => s.bonds.AL30.price === 60).map((s) => s.date)).toEqual(days(n));
    expect(merged.every((s) => s.bonds.TX28.price === 50)).toBe(true);
  });

  it("pide el MEP y el CCL públicos hasta que la base tenga los dos de un año entero", () => {
    const full = days(252).map((d) => ({ ...snap(d), ccl: 1550 }));
    expect(storedCoversFx(full, TODAY)).toBe(true);
    expect(storedCoversFx(full.slice(1), TODAY)).toBe(false);
    expect(storedCoversFx(full.map((s, i) => (i < 100 ? { ...s, ccl: null } : s)), TODAY)).toBe(false);
  });

  it("deja de pedir backfill solo cuando cada bono cubre las 252 ruedas", () => {
    const full = days(252).map((d) => withBonds(d, 60, ["AL30", "TX28"]));
    expect(storedCoversHistoryWindow(full, ["AL30", "TX28"], TODAY)).toBe(true);
    const withoutCerTail = full.map((s, i) => (i < 100 ? withBonds(s.date, 60, ["AL30"]) : s));
    expect(storedCoversHistoryWindow(withoutCerTail, ["AL30", "TX28"], TODAY)).toBe(false);
  });
});
