import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ARCHIVE_SOURCES, exportHistory, restoreHistory } from "@/lib/historyArchive";
import { isArgTradingDay } from "@/lib/calendarAR";
import { createFakeKv } from "./helpers/fakeKv";

const V2 = "turbonos:history:v2";
const BONDS = "turbonos:samples:bonds:v1";
const FUTURES = "turbonos:history:rofex:v1";
const VERSIONS = "turbonos:macro:v1:versions:reservas";
const TODAY = "2026-12-29";
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
/** Sin las claves vacías que el simulador crea al leer. */
const contents = (kv: ReturnType<typeof createFakeKv>) =>
  clone({ hashes: Object.fromEntries(Object.entries(kv.hashes).filter(([, h]) => Object.keys(h).length > 0)), strings: kv.strings });

describe("copia de la historia", () => {
  let dir: string;
  let kv: ReturnType<typeof createFakeKv>;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "historia-"));
    kv = createFakeKv();
    kv.hashes[V2] = { "2026-12-23": '{"date":"2026-12-23","mep":1500}', "2026-12-24": '{"a":1}', "2026-12-28": '{"date":"2026-12-28","mep":1510.5}' };
    kv.hashes[BONDS] = { "2026-12-28 11:10": '{"rows":{"AL30":[1,2]}}', "2026-12-28 17:20": '{"rows":{}}' };
    kv.hashes[FUTURES] = { "DLR/ENE20": '{"symbol":"DLR/ENE20","nota":"ñ \\n"}' };
    kv.hashes[VERSIONS] = { "2026-12-01": "[[1,null]]" };
    kv.strings["turbonos:history:v1"] = "[]";
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: { body?: string }) => kv.fetchKv(input, init) ?? new Response("", { status: 503 })));
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(dir, { recursive: true, force: true });
  });
  const run = () => exportHistory(kv.config, dir, TODAY);
  const file = (...p: string[]) => path.join(dir, ...p);

  it("restaurar en una base vacía deja exactamente lo mismo", async () => {
    expect((await run()).problems).toEqual([]);
    const before = contents(kv);
    const empty = createFakeKv();
    kv = empty;
    const simulated = await restoreHistory(empty.config, dir);
    expect(simulated.reduce((n, r) => n + r.toWrite, 0)).toBe(8);
    expect(contents(empty)).toEqual({ hashes: {}, strings: {} });
    const rows = await restoreHistory(empty.config, dir, { write: true });
    expect(rows.every((r) => r.verified === r.toWrite)).toBe(true);
    expect(contents(empty)).toEqual(before);
  });

  it("repetir la copia no cambia nada, y una muestra ya copiada no se vuelve a bajar", async () => {
    await run();
    const again = await run();
    expect(again.sources.every((s) => s.added === 0 && s.updated === 0)).toBe(true);
    kv.hashes[BONDS]["2026-12-28 11:10"] = '{"otra":1}';
    expect((await run()).sources.find((s) => s.key === BONDS)).toMatchObject({ fields: 2, updated: 0 });
  });

  it("toma lo que se completó hacia atrás", async () => {
    await run();
    kv.hashes[V2]["2026-12-23"] = '{"date":"2026-12-23","mep":1501}';
    expect((await run()).sources.find((s) => s.key === V2)).toMatchObject({ added: 0, updated: 1 });
    expect(await readFile(file("soberanos", "2026", "2026-12-23.jsonl"), "utf8")).toContain("1501");
  });

  it("lo que Redis recorta por antigüedad queda en la copia, sin aviso", async () => {
    await run();
    delete kv.hashes[V2]["2026-12-23"];
    const { sources, problems } = await run();
    expect(problems).toEqual([]);
    expect(sources.find((s) => s.key === V2)).toMatchObject({ fields: 3, first: "2026-12-23" });
  });

  it("si Redis se vacía, la copia no se toca y avisa", async () => {
    await run();
    kv.hashes[V2] = {};
    const { sources, problems } = await run();
    expect(problems).toEqual([expect.stringContaining("3 de 3 campos están en la copia y no en Redis")]);
    expect(sources.find((s) => s.key === V2)?.fields).toBe(3);
  });

  it("un valor ilegible en Redis no pisa la versión buena", async () => {
    await run();
    kv.hashes[V2]["2026-12-28"] = "{roto";
    expect((await run()).problems).toEqual([expect.stringContaining("queda la versión de la copia")]);
    expect(await readFile(file("soberanos", "2026", "2026-12-28.jsonl"), "utf8")).toContain("1510.5");
  });

  it("avisa si falta la última rueda", async () => {
    delete kv.hashes[V2]["2026-12-28"];
    const { problems, gaps } = await run();
    expect(problems).toEqual([`${V2}: falta la rueda del 2026-12-28`]);
    expect(gaps).toEqual(["soberanos: 2026-12-28"]);
  });

  it("restaurar completa lo que falta y no pisa lo distinto, salvo que se pida", async () => {
    await run();
    delete kv.hashes[V2]["2026-12-24"];
    kv.hashes[V2]["2026-12-28"] = '{"nuevo":1}';
    const [row] = await restoreHistory(kv.config, dir, { write: true });
    expect(row).toMatchObject({ key: V2, different: 1, toWrite: 1, verified: 1 });
    expect(kv.hashes[V2]).toMatchObject({ "2026-12-24": '{"a":1}', "2026-12-28": '{"nuevo":1}' });
    await restoreHistory(kv.config, dir, { write: true, overwrite: true });
    expect(kv.hashes[V2]["2026-12-28"]).toContain("1510.5");
  });

  it("no restaura más ruedas de las que la base guarda", async () => {
    const max = ARCHIVE_SOURCES.find((s) => s.key === BONDS)!.maxDates!;
    kv.hashes[BONDS] = {};
    for (let d = "2025-06-02", n = 0; n < max + 5; d = new Date(Date.parse(d) + 86_400_000).toISOString().slice(0, 10)) {
      if (isArgTradingDay(d)) [kv.hashes[BONDS][`${d} 11:10`], n] = ["{}", n + 1];
    }
    await run();
    kv = createFakeKv();
    const rows = await restoreHistory(kv.config, dir, { write: true });
    expect(rows.find((r) => r.key === BONDS)).toMatchObject({ archived: max + 5, beyondRetention: 5, toWrite: max });
  });

  it("una copia dañada frena la exportación y la restauración", async () => {
    await run();
    await writeFile(file("futuros", "DLR%2FENE20.jsonl"), '["DLR/ENE20"');
    await expect(run()).rejects.toThrow("ilegible");
    await expect(restoreHistory(kv.config, dir, { write: true })).rejects.toThrow("ilegible");
  });
});
