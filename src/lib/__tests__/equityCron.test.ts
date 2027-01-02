import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/cron/equity/route";
import { GET as getStatus } from "@/app/api/equity/status/route";
import { isArgTradingDay, subArgSessions } from "@/lib/calendarAR";
import { MAX_EQUITY_SESSIONS, readEquityDays, readEquityHistory } from "@/lib/equity/snapshotStore";
import { __resetIolClient } from "@/lib/iolClient";
import { __resetIolPanelWatch } from "@/lib/iolQuotes";
import type { EquitySample } from "@/types/equityData";
import vercel from "../../../vercel.json";

const STOCKS = "turbonos:equity:stocks:v1";
const CEDEARS = "turbonos:equity:cedears:v1";
const BONDS = "turbonos:samples:bonds:v1";
const ONS = "turbonos:samples:corporate:v1";
type Row = Record<string, string | number | null>;
const raw = (symbol: string, c: number, v: number, bid: number | null = null, ask: number | null = null): Row => ({
  symbol, c, v, q_op: v > 0 ? 9 : 0, pct_change: 1, px_bid: bid, q_bid: bid === null ? null : 50, px_ask: ask, q_ask: ask === null ? null : 70,
});
/** Hora de Buenos Aires del lunes 28/12/2026. */
const at = (time: string, day = "2026-12-28") => new Date(`${day}T${time}:00-03:00`);

describe("/api/cron/equity", () => {
  let base: Record<string, Record<string, string>>;
  let stocks: Row[] | null;
  let cedears: Row[] | null;
  let kvDown: (command: string) => boolean;
  let iol: Row[] | null;

  beforeEach(() => {
    __resetIolClient();
    __resetIolPanelWatch();
    base = { [STOCKS]: {}, [CEDEARS]: {}, [BONDS]: {}, [ONS]: {} };
    stocks = [raw("GGAL", 5600, 1000, 5590, 5610), raw("GGALD", 3.4, 20, 3.38, 3.42), raw("LONG", 16.35, 0, 16, 17)];
    cedears = [raw("AAPL", 30_000, 500, 29_900, 30_100), raw("AAPLD", 18.1, 10, 18, 18.2), raw("AAPLC", 17.2, 0)];
    kvDown = () => false;
    iol = null;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at("17:30"));
    vi.stubEnv("CRON_SECRET", "s");
    vi.stubEnv("KV_REST_API_URL", "https://kv.example");
    vi.stubEnv("KV_REST_API_TOKEN", "t");
    vi.stubEnv("IOL_USERNAME", "usuario");
    vi.stubEnv("IOL_PASSWORD", "clave");
    // Los reintentos esperan de verdad: en el test, no.
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
      if ((ms ?? 0) <= 3_000) queueMicrotask(fn);
      return 0;
    }) as typeof setTimeout);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: { body?: string }) => {
        if (input === "https://kv.example") {
          const [name, key, ...args] = JSON.parse(init!.body!) as string[];
          if (kvDown(name)) return new Response("", { status: 500 });
          const hash = base[key];
          if (name === "HSET") for (let i = 0; i < args.length; i += 2) hash[args[i]] = args[i + 1];
          if (name === "HDEL") for (const field of args) delete hash[field];
          return Response.json({ result: name === "HKEYS" ? Object.keys(hash) : name === "HMGET" ? args.map((f) => hash[f] ?? null) : 1 });
        }
        if (input.endsWith("/live/arg_stocks")) return stocks ? Response.json(stocks) : new Response("", { status: 503 });
        if (input.endsWith("/live/arg_cedears")) return cedears ? Response.json(cedears) : new Response("", { status: 503 });
        const url = new URL(input);
        if (iol === null || url.hostname !== "api.iolinversiones.com") return new Response("", { status: 503 });
        const ok = (data: unknown) => Response.json({ data, error: null });
        if (url.pathname.endsWith("/auth/token")) return ok({ access_token: "a", refresh_token: "r" });
        if (url.pathname.endsWith("/types")) return ok([{ id: "acciones", name: "Acciones" }, { id: "cedears", name: "Cedears" }]);
        if (url.pathname.endsWith("/panels")) return ok([{ id: "todos", name: "Todos" }]);
        return ok(
          iol.map((r) => ({
            instrument: { symbol: r.symbol },
            quotes: { last: r.c, change_percent: 1 },
            book: { bid: { price: r.px_bid, size: 1 }, ask: { price: r.px_ask, size: 2 } },
          }))
        );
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
    const res = await GET(new Request("https://x/api/cron/equity", { headers: { authorization: `Bearer ${secret}` } }));
    return { status: res.status, body: await res.json() };
  };
  const saved = (key: string) => Object.fromEntries(Object.entries(base[key]).map(([f, v]) => [f, JSON.parse(v) as EquitySample]));

  it("pide el secreto", async () => {
    expect((await run(undefined, "otro")).status).toBe(401);
    expect(base[STOCKS]).toEqual({});
  });

  it("guarda la lista completa, con sus especies en dólares, en un campo por muestra", async () => {
    const { status, body } = await run();
    expect(status).toBe(200);
    expect(body.stocks).toMatchObject({ status: "saved", species: 3, withBook: 3, withVolume: 2, sources: { DATA912: 3 }, sessions: 1 });
    expect(saved(STOCKS)).toEqual({
      "2026-12-28 17:30": {
        date: "2026-12-28",
        at: "2026-12-28T20:30:00.000Z",
        session: "OPEN",
        sources: { DATA912: 3 },
        columns: ["last", "volume", "operations", "bid", "bidSize", "ask", "askSize"],
        rows: { GGAL: [5600, 1000, 9, 5590, 50, 5610, 70], GGALD: [3.4, 20, 9, 3.38, 50, 3.42, 70], LONG: [16.35, 0, 0, 16, 50, 17, 70] },
      },
    });
    expect(Object.keys(saved(CEDEARS)["2026-12-28 17:30"].rows)).toEqual(["AAPL", "AAPLD", "AAPLC"]);
  });

  it("la muestra del cierre no borra las puntas de la rueda, y deja el volumen final", async () => {
    await run(at("12:10"));
    stocks = [raw("GGAL", 5650, 4000, 5640, 5660), raw("GGALD", 3.45, 20, 3.4, 3.5), raw("LONG", 16.35, 0)];
    await run(at("17:30"));
    stocks = [raw("GGAL", 5670, 5000), raw("GGALD", 3.45, 20), raw("LONG", 16.35, 0)];
    expect((await run(at("18:20"))).body.stocks.status).toBe("saved");

    const [day] = await readEquityDays("stock", ["2026-12-28"]);
    expect(day).toMatchObject({ date: "2026-12-28", isFinal: true });
    expect(Object.keys(day.papers)).toEqual(["GGAL", "LONG"]);
    expect(day.papers.GGAL.ars).toMatchObject({ close: 5670, volume: 5000, operations: 9 });
    expect(day.papers.GGAL.ars.books.map((b) => [b.at.slice(11, 16), b.bid, b.ask])).toEqual([["15:10", 5590, 5610], ["20:30", 5640, 5660]]);
    expect(day.papers.GGAL.mep).toMatchObject({ symbol: "GGALD", close: 3.45, volume: 20 });
    expect(day.papers.GGAL.ccl).toBeNull();
    // Con puntas y sin operaciones: el último es de otra rueda.
    expect(day.papers.LONG.ars).toMatchObject({ close: null, volume: 0 });
    expect(day.papers.LONG.ars.books).toHaveLength(1);
  });

  it("si la fuente ya borró el volumen después del cierre, vale el de la última muestra que lo trajo", async () => {
    await run(at("17:30"));
    stocks = [raw("GGAL", 5670, 0), raw("GGALD", 3.45, 0), raw("LONG", 16.35, 0)];
    await run(at("18:20"));
    const [{ papers }] = await readEquityDays("stock", ["2026-12-28"]);
    expect(papers.GGAL.ars).toMatchObject({ close: 5670, volume: 1000 });
    expect(papers.LONG.ars.close).toBeNull();
  });

  it("una fuente congelada no se guarda con la hora de ahora", async () => {
    await run(at("12:10"));
    const again = await run(at("15:10"));
    expect(again.status).toBe(502);
    expect(again.body.stocks).toEqual({ status: "failed", stage: "feed", error: "la fuente repite la muestra del 2026-12-28: precios congelados" });
    expect((await run(at("12:10", "2026-12-29"))).status).toBe(502);
    expect(Object.keys(base[STOCKS])).toEqual(["2026-12-28 12:10"]);
  });

  it("con la rueda ya cerrada, una lista sin cambios se saltea sin error", async () => {
    await run(at("17:30", "2026-12-23"));
    await run(at("18:10", "2026-12-23"));
    // El 24/12 cierra a las 15: las corridas de las 17 y las 18 ven lo mismo que la de las 15.
    stocks = [raw("GGAL", 5605, 700)];
    cedears = [raw("AAPL", 30_050, 70)];
    expect((await run(at("15:20", "2026-12-24"))).body.stocks.status).toBe("saved");
    const later = await run(at("17:30", "2026-12-24"));
    expect(later).toMatchObject({ status: 200, body: { ok: true, stocks: { status: "skipped" }, cedears: { status: "skipped" } } });
  });

  it.each([
    ["feriado", at("12:10", "2026-12-25")],
    ["sin rueda", at("17:30", "2026-12-31")],
    ["antes de abrir", at("10:00")],
  ])("no guarda en %s", async (_name, time) => {
    const { status, body } = await run(time);
    expect(status).toBe(200);
    expect(body.stocks.status).toBe("skipped");
    expect(base[STOCKS]).toEqual({});
  });

  it("sin Data912 usa IOL, y una lista sin operaciones en plena rueda cuenta como caída", async () => {
    iol = [raw("GGAL", 5600, 0, 5595, 5605)];
    stocks = null;
    cedears = [raw("AAPL", 30_000, 0), raw("AAPLD", 18, 0)];
    const { status, body } = await run();
    expect(status).toBe(200);
    expect(body.stocks.sources).toEqual({ IOL: 1 });
    expect(body.cedears.sources).toEqual({ IOL: 1 });
    expect(saved(STOCKS)["2026-12-28 17:30"].rows.GGAL).toEqual([5600, null, null, 5595, 1, 5605, 2]);
    // IOL no dice cuánto se operó: hay puntas, y el cierre queda sin dato.
    const [day] = await readEquityDays("stock", ["2026-12-28"]);
    expect(day.papers.GGAL.ars).toMatchObject({ close: null, volume: null });
    expect(day.papers.GGAL.ars.books).toHaveLength(1);
  });

  it("si cae una lista, la otra se guarda igual y la respuesta lo dice", async () => {
    cedears = null;
    const { status, body } = await run();
    expect(status).toBe(502);
    expect(body).toMatchObject({ ok: false, stocks: { status: "saved" }, cedears: { status: "failed", stage: "feed" } });
    expect(Object.keys(base[STOCKS])).toHaveLength(1);
  });

  it("si no puede leer la base, guarda igual; si no puede escribir, avisa", async () => {
    kvDown = (command) => command !== "HSET";
    const blind = await run();
    expect(blind.status).toBe(200);
    expect(blind.body.stocks).toMatchObject({ status: "saved", sessions: null });
    kvDown = () => true;
    const down = await run(at("18:20"));
    expect(down.status).toBe(503);
    expect(down.body.stocks).toMatchObject({ status: "failed", stage: "store" });
  });

  it("borra las ruedas que pasan la retención, con todas sus muestras", async () => {
    const old = subArgSessions("2026-12-28", MAX_EQUITY_SESSIONS);
    for (let day = old; day < "2026-12-28"; day = new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10)) {
      if (isArgTradingDay(day)) base[STOCKS][`${day} 12:00`] = base[STOCKS][`${day} 18:20`] = "{}";
    }
    expect((await run()).body.stocks.sessions).toBe(MAX_EQUITY_SESSIONS);
    expect(Object.keys(base[STOCKS]).some((f) => f.startsWith(old))).toBe(false);
  });

  it("lee la serie de un papel, y una muestra ilegible no arruina el resto", async () => {
    await run(at("17:30", "2026-12-23"));
    base[CEDEARS]["2026-12-23 18:20"] = "{roto";
    cedears = [raw("AAPL", 31_000, 800, 30_900, 31_100), raw("AAPLD", 18.7, 0, 18.5, 18.8)];
    await run(at("17:30"));
    const history = await readEquityHistory("cedear", "AAPL", ["2026-12-23", "2026-12-24", "2026-12-28"]);
    expect(history.map((d) => [d.date, d.isFinal, d.ars.close, d.mep?.close ?? null])).toEqual([
      ["2026-12-23", false, 30_000, 18.1],
      ["2026-12-28", false, 31_000, null],
    ]);
    expect(await readEquityHistory("cedear", "NOEXISTE", ["2026-12-28"])).toEqual([]);
  });

  it("el estado dice cuándo fue la última muestra y qué trajo, sin precios", async () => {
    const status = async () => {
      const res = await getStatus(new Request("https://x/api/equity/status"));
      return { status: res.status, body: await res.json() };
    };
    const empty = { ok: true, last: null };
    expect(await status()).toEqual({ status: 200, body: { stocks: empty, cedears: empty, bonds: empty, corporates: empty } });
    await run(at("12:10"));
    expect((await status()).body.stocks.last).toEqual({
      date: "2026-12-28", at: "2026-12-28T15:10:00.000Z", session: "OPEN", sources: { DATA912: 3 }, species: 3, withBook: 3, withVolume: 2,
    });
    kvDown = () => true;
    expect((await status()).status).toBe(503);
  });

  it("los horarios caen tres veces en rueda y una después del cierre, aunque Vercel los corra tarde", async () => {
    const crons = vercel.crons.filter((c) => c.path.startsWith("/api/cron/equity"));
    // En el plan gratuito una tarea corre en cualquier momento de su hora.
    const sessions = crons.map(({ schedule }) => {
      const [, hour, ...days] = schedule.split(" ");
      expect(days.join(" ")).toBe("* * 1-5");
      return [`${Number(hour) - 3}:00`, `${Number(hour) - 3}:59`].map((t) => (at(t) < at("18:00") ? "OPEN" : "CLOSED"));
    });
    expect(sessions).toEqual([["OPEN", "OPEN"], ["OPEN", "OPEN"], ["OPEN", "OPEN"], ["CLOSED", "CLOSED"]]);
  });
});
