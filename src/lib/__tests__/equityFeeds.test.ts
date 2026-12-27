import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { historyOf } from "@/engine/__tests__/equityFixtures";
import { historyParts, normalByKey, partSymbols } from "@/lib/equity/historyFeed";
import { mergeEquityHistories } from "@/lib/equity/mergeHistory";
import { readBymaEquity } from "@/lib/equity/panelFeed";
import { createSharedResource } from "@/lib/equity/sharedResource";
import { STOCKS_WITH_ADR } from "@/lib/equity/catalog";

const OPEN = new Date("2026-12-28T17:30:00-03:00");
const CLOSED = new Date("2026-12-26T12:00:00-03:00");

const row = (symbol: string, extra: object = {}) => ({ symbol, c: 5605, pct_change: 1.5, v: 1000, q_op: 50, px_bid: 5600, px_ask: 5610, q_bid: 10, q_ask: 20, ...extra });

describe("lectura de las listas", () => {
  it("BYMA: la cantidad es de papeles, no cada 100, y solo entran los conocidos", () => {
    const byma = (symbol: string, extra: object = {}) => ({
      symbol,
      settlementType: "2",
      denominationCcy: "ARS",
      trade: 5605,
      previousClosingPrice: 5500,
      volumeAmount: 5_605_000,
      ...extra,
    });
    const quotes = readBymaEquity([byma("GGAL"), byma("NOEXISTE")], "stocks", "OPEN");
    expect(Object.keys(quotes)).toEqual(["GGAL"]);
    expect(quotes.GGAL).toMatchObject({ last: 5605, volume: 1000, pctChange: 1.91 });
  });
});

describe("GET /api/equity/panel", () => {
  const respond = (routes: Record<string, unknown>) =>
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      const hit = Object.keys(routes).find((part) => url.includes(part));
      if (!hit || routes[hit] === null) return new Response("no", { status: 500 });
      return Response.json(routes[hit]);
    });
  const get = async (query: string) => {
    const { GET } = await import("@/app/api/equity/panel/route");
    return GET(new Request(`https://x/api/equity/panel?${query}`));
  };
  const LIVE = {
    arg_stocks: [row("GGAL"), row("GGALD", { c: 3.4 }), row("ALUA", { v: 0 })],
    usa_adrs: [row("GGAL", { c: 31.9 }), row("AMX", { c: 25 })],
  };

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["Date"], now: OPEN });
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("a las 17:30 sigue en vivo: especie en pesos, puntas y los ADR del catálogo", async () => {
    vi.stubGlobal("fetch", respond(LIVE));
    const res = await get("list=stocks");
    const body = await res.json();
    expect(res.headers.get("Cache-Control")).toContain("s-maxage=20");
    expect(Object.keys(body.quotes).sort()).toEqual(["ALUA", "GGAL"]);
    expect(body.quotes.GGAL).toMatchObject({ last: 5605, bid: 5600, ask: 5610, volume: 1000, pctChange: 1.5, source: "data912" });
    expect(body.quotes.ALUA).toMatchObject({ volume: 0, pctChange: null });
    expect(body.newYork).toEqual({ GGAL: { symbol: "GGAL", last: 31.9, pctChange: 1.5 } });
    expect(body).toMatchObject({ issue: null, isStored: false, sources: ["data912"] });
  });

  it("sin Data912 van los precios de BYMA, y se avisa", async () => {
    const byma = { symbol: "GGAL", settlementType: "2", denominationCcy: "ARS", trade: 5600, previousClosingPrice: 5500, volume: 10 };
    vi.stubGlobal("fetch", respond({ "leading-equity": { data: [byma] }, "general-equity": { data: [] } }));
    const body = await (await get("list=stocks")).json();
    expect(body.quotes.GGAL).toMatchObject({ last: 5600, source: "bymadata" });
    expect(body.issue).toMatch(/no responde/);
    expect(body.issue).toMatch(/ADR/);
  });

  it("si se cae todo, repite lo último con su hora; sin nada antes, responde 503", async () => {
    vi.stubGlobal("fetch", respond({}));
    expect((await get("list=cedears")).status).toBe(503);
    vi.stubGlobal("fetch", respond(LIVE));
    const good = await (await get("list=stocks")).json();
    vi.setSystemTime(new Date(OPEN.getTime() + 60_000));
    vi.stubGlobal("fetch", respond({}));
    const stored = await (await get("list=stocks")).json();
    expect(stored).toMatchObject({ isStored: true, updatedAt: good.updatedAt, newYork: good.newYork });
    expect(stored.quotes.GGAL.last).toBe(5605);
  });

  it("cerrado, la rueda guardada dice quién operó; si no contesta, no se sabe", async () => {
    vi.setSystemTime(CLOSED);
    vi.stubGlobal("fetch", respond({ arg_stocks: [row("GGAL", { v: 0 }), row("ALUA", { v: 0 })], usa_adrs: [] }));
    const ars = (volume: number) => ({ ars: { volume, operations: volume && 7 }, mep: null, ccl: null });
    const read = vi.fn().mockRejectedValueOnce(new Error("base caída")).mockResolvedValue([{ date: "2026-12-24", isFinal: true, papers: { GGAL: ars(900), ALUA: ars(0) } }]);
    vi.doMock("@/lib/equity/snapshotStore", () => ({ readEquityDays: read }));
    expect((await (await get("list=stocks")).json()).quotes.GGAL.volume).toBeNull();
    const { quotes } = await (await get("list=stocks")).json();
    expect(quotes.GGAL).toMatchObject({ volume: 900, operations: 7, pctChange: 1.5 });
    expect(quotes.ALUA).toMatchObject({ volume: 0, pctChange: null });
    expect(read).toHaveBeenLastCalledWith("stock", ["2026-12-24"]);
    vi.doUnmock("@/lib/equity/snapshotStore");
  });

  it("CEDEARs: Nueva York sale de las dos listas, con el símbolo de allá, y la especie en dólares solo si opera", async () => {
    const cedears = {
      arg_cedears: [
        row("AAPL", { c: 24_000 }), row("AAPLD", { c: 15.6 }), row("AAPLC", { c: 15.5, q_op: 3 }),
        row("TEN", { c: 90_000 }), row("ADS", { c: 20_000 }), row("ADSC", { c: 11, v: 0 }),
      ],
      // TEN y ADS son otras empresas en Nueva York.
      usa_stocks: [row("AAPL", { c: 272 }), row("TEN", { c: 25 }), row("ADS", { c: 60 })],
      usa_adrs: [row("TS", { c: 51 })],
    };
    vi.stubGlobal("fetch", respond(cedears));
    const body = await (await get("list=cedears")).json();
    expect(Object.fromEntries(Object.values<{ symbol: string; last: number }>(body.newYork).map((q) => [q.symbol, q.last]))).toEqual({ AAPL: 272, TS: 51 });
    expect(body.dollarSpecies).toEqual({ AAPL: { mep: { last: 15.6, bid: 5600, ask: 5610, operations: 50 }, ccl: null } });
    expect(body.issue).toBeNull();
  });

  it("CEDEARs: sin los precios de Nueva York siguen los de acá, y se avisa", async () => {
    vi.stubGlobal("fetch", respond({ arg_cedears: [row("AAPL", { c: 24_000 })], usa_stocks: null, usa_adrs: [row("TS")] }));
    const body = await (await get("list=cedears")).json();
    expect(body.quotes.AAPL).toMatchObject({ last: 24_000 });
    expect(body.newYork).toEqual({});
    expect(body.issue).toMatch(/Nueva York/);
  });

  it("rechaza lo que no entiende", async () => {
    expect((await get("list=bonos")).status).toBe(400);
    const { GET } = await import("@/app/api/equity/history/route");
    for (const query of ["", "list=x", "list=cedears&part=99", "key=bonds:AL30", "key=stocks:%3Cscript%3E"]) {
      expect((await GET(new Request(`https://x/api/equity/history?${query}`))).status, query).toBe(400);
    }
  });

  it("los trece ADR están en el catálogo con su ratio", () => {
    expect(STOCKS_WITH_ADR).toHaveLength(13);
    for (const s of STOCKS_WITH_ADR) expect(s.adr!.ratio, s.ticker).toBeGreaterThan(0);
  });
});

describe("historia en partes", () => {
  it("cada CEDEAR está en una sola parte, y uno nuevo va en la última", () => {
    const parts = historyParts("cedears");
    const all = Array.from({ length: parts }, (_, i) => partSymbols("cedears", i, ["NUEVO", "AAPL"])).flat();
    expect(new Set(all).size).toBe(all.length);
    expect(partSymbols("cedears", parts - 1, ["NUEVO", "AAPL"]).at(-1)).toBe("NUEVO");
    expect(all.length).toBeGreaterThan(400);
  });

  it("lo normal no cuenta la rueda en curso", () => {
    const sessions = Array.from({ length: 8 }, (_, i) => ({ date: `2026-12-${String(i + 14).padStart(2, "0")}`, value: 1 }));
    const turnoverArs = new Map(sessions.map((s, i) => [s.date, i < 5 ? 100 : 9_999]));
    const histories = { "stocks:GGAL": { turnoverArs } } as unknown as Parameters<typeof normalByKey>[1]["histories"];
    expect(normalByKey(["stocks:GGAL"], { histories, sessions } as unknown as Parameters<typeof normalByKey>[1], "2026-12-19")["stocks:GGAL"]).toEqual({ medianArs: 100, sessions: 5, traded: 5 });
  });

  it("une las partes por fecha y corta en la última rueda que tienen todas", () => {
    const a = historyOf(["2026-12-21", "2026-12-22"], { "cedears:AAPL": [1, 2] }, { updatedAt: "2026-12-22T21:00:00Z" });
    const b = historyOf(["2026-12-22", "2026-12-23"], { "cedears:SPY": [5, 6] }, { updatedAt: "2026-12-23T21:00:00Z", isPartial: true });
    b.fx.ccl = [1700, 1761];
    const all = mergeEquityHistories([a, b])!;
    expect(all.dates).toEqual(["2026-12-21", "2026-12-22"]);
    expect(all.prices).toEqual({ "cedears:AAPL": [1, 2], "cedears:SPY": [null, 5] });
    expect(all.fx.ccl).toEqual([1000, 1700]);
    expect(all).toMatchObject({ isPartial: true, updatedAt: b.updatedAt });
    expect(mergeEquityHistories([a])).toBe(a);
    expect(mergeEquityHistories([])).toBeNull();
  });
});

describe("datos compartidos entre componentes", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: CLOSED });
    vi.stubGlobal("document", { visibilityState: "visible", addEventListener: () => {}, removeEventListener: () => {} });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const settle = () => vi.advanceTimersByTimeAsync(0);

  it("dos que miran lo mismo hacen un solo pedido, y sin nadie no pide más", async () => {
    const load = vi.fn(async () => load.mock.calls.length);
    const resource = createSharedResource({ load, intervalMs: 1_000, retryMs: [] });
    const leave = [resource.subscribe(() => {}), resource.subscribe(() => {})];
    await settle();
    expect(resource.read()).toEqual({ data: 1, status: "ready" });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(load).toHaveBeenCalledTimes(2);
    leave.forEach((stop) => stop());
    await vi.advanceTimersByTimeAsync(5_000);
    expect(load).toHaveBeenCalledTimes(2);
    expect(resource.read().data).toBe(2);
  });

  it("si falla queda lo anterior, y una parte no reemplaza a un dato completo", async () => {
    let mode: "ok" | "partes" | "falla" = "partes";
    const seen: unknown[] = [];
    const resource = createSharedResource<string>({
      load: async (_signal, onPart) => {
        if (mode === "falla") throw new Error("caída");
        if (mode === "partes") onPart("parte");
        return "todo";
      },
      intervalMs: 1_000,
      retryMs: [],
    });
    const stop = resource.subscribe(() => seen.push({ ...resource.read() }));
    await settle();
    expect(seen).toEqual([{ data: "parte", status: "partial" }, { data: "todo", status: "ready" }]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(seen).toHaveLength(3);
    mode = "falla";
    await vi.advanceTimersByTimeAsync(1_000);
    expect(resource.read()).toEqual({ data: "todo", status: "error" });
    stop();
  });
});
