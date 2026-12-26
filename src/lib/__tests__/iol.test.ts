import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isAuthorized } from "@/lib/appAccess";
import { __resetIolClient, fetchIol, isIolLive, readIolEnv } from "@/lib/iolClient";
import {
  __resetIolPanelWatch,
  fetchIolBook,
  fetchIolQuotes,
  IOL_FROZEN_AFTER_MS,
  normalizeIolRow,
} from "@/lib/iolQuotes";
import { buildCaucionRates, fetchIolCaucionRates, parseIolCaucionBook } from "@/lib/caucionesData";
import { GET as getSettlementSpreads } from "@/app/api/settlement-spreads/route";

const row = (symbol: string, bid: number | null, ask: number | null, last: number | null) => ({
  instrument: { symbol, name: symbol, market: "BCBA", currency: "ARS" },
  quotes: { last, change_percent: 0.5, volume: 1000 },
  book: { bid: { price: bid, size: 10 }, ask: { price: ask, size: 20 } },
});

const REFERENCE: Record<string, unknown> = {
  "/broker/assets/types": [
    { id: "acciones", name: "Acciones" },
    { id: "bonos", name: "Bonos" },
    { id: "letras", name: "Letras" },
    { id: "obligaciones_negociables", name: "Obligaciones Negociables" },
    { id: "opciones", name: "Opciones" },
  ],
  "/broker/assets/panels?bonos": [
    { id: "todosbonos", name: "Todos" },
    { id: "soberanos", name: "Soberanos en dólares" },
  ],
  "/broker/assets/panels?letras": [
    { id: "lecaps", name: "Lecaps" },
    { id: "boncaps", name: "Boncaps" },
  ],
  "/broker/assets/panels?obligaciones_negociables": [{ id: "onstodas", name: "Todas" }],
};
const SCREENER: Record<string, unknown> = {
  todosbonos: [row("AL30", 100, 101, 100.5), row("SINDATO", null, null, null)],
  lecaps: [row("S16F7", 110, 111, 110)],
  boncaps: [row("T30J7", 120, 121, 120)],
  onstodas: [row("YMCHO", 150, 151, 150)],
};

type Handler = (url: URL, init: RequestInit) => Response | null;
let override: Handler = () => null;
let calls: Array<{ method: string; url: URL; body: unknown }> = [];

const ok = (data: unknown) => Response.json({ data, error: null });

beforeEach(() => {
  __resetIolClient();
  __resetIolPanelWatch();
  override = () => null;
  calls = [];
  vi.stubEnv("IOL_USERNAME", "usuario");
  vi.stubEnv("IOL_PASSWORD", "clave");
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    calls.push({
      method: init.method ?? "GET",
      url,
      body: init.body ? JSON.parse(String(init.body)) : null,
    });
    const custom = override(url, init);
    if (custom) return custom;
    if (url.pathname === "/auth/token") {
      return ok({ access_token: `t${calls.length}`, refresh_token: "r" });
    }
    if (url.pathname.endsWith("/screener")) return ok(SCREENER[url.searchParams.get("panel")!]);
    const type = url.searchParams.get("asset_type");
    return ok(REFERENCE[url.pathname + (type ? `?${type}` : "")]);
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const logins = () => calls.filter((c) => c.url.pathname === "/auth/token");

describe("activación", () => {
  it("se usa solo con la rueda abierta", () => {
    const at = (time: string) => isIolLive(new Date(`${time}:00-03:00`));
    expect(at("2026-12-21T10:29")).toBe(false);
    expect(at("2026-12-21T10:30")).toBe(true);
    expect(at("2026-12-21T16:59")).toBe(true);
    expect(at("2026-12-21T17:00")).toBe(false);
    expect(at("2026-12-20T12:00")).toBe(false);
    expect(at("2026-12-25T12:00")).toBe(false);
    expect(at("2026-12-24T14:59")).toBe(true);
    expect(at("2026-12-24T15:00")).toBe(false);
    vi.stubEnv("IOL_PASSWORD", "");
    expect(at("2026-12-21T12:00")).toBe(false);
  });

  it("acciones y CEDEARs, hasta las 18", () => {
    const at = (time: string) => isIolLive(new Date(`${time}:00-03:00`), "equity");
    expect(at("2026-12-21T10:30")).toBe(true);
    expect(at("2026-12-21T17:59")).toBe(true);
    expect(at("2026-12-21T18:00")).toBe(false);
    expect(at("2026-12-24T15:00")).toBe(false);
    vi.stubEnv("IOL_PASSWORD", "");
    expect(at("2026-12-21T12:00")).toBe(false);
  });

  it("alcanza con las credenciales: la contraseña de la app es opcional", () => {
    vi.stubEnv("APP_PASSWORD", "");
    expect(readIolEnv()).not.toBeNull();
  });

  it("sin credenciales no se activa ni consulta", async () => {
    vi.stubEnv("IOL_PASSWORD", "");
    expect(readIolEnv()).toBeNull();
    await expect(fetchIolQuotes("public")).rejects.toThrow("IOL no configurado");
    expect(calls).toHaveLength(0);
  });
});

describe("solo lectura de precios", () => {
  it("rechaza sin salir a la red todo lo que no sea datos de mercado", async () => {
    for (const path of [
      "/broker/orders",
      "/broker/orders/estimate",
      "/broker/repos",
      "/broker/repos/estimate",
      "/broker/market-data/repos",
      "/broker/market-data/repos/terms/1",
      "/broker/accounts/AR/balances",
      "/broker/mutual-funds/subscriptions",
      "/broker/market-data/../orders",
      "/broker/market-data/AL30/depth/../../../orders",
    ]) {
      await expect(fetchIol(path, {}, 1000)).rejects.toThrow("no permitida");
    }
    expect(calls).toHaveLength(0);
  });

  it("solo usa POST para el login", async () => {
    await fetchIolQuotes("public");
    const posts = calls.filter((c) => c.method !== "GET");
    expect(posts.map((c) => c.url.pathname)).toEqual(["/auth/token"]);
  });
});

describe("cotizaciones", () => {
  it("bonos y letras: usa el panel Todos si existe y, si no, todos los del tipo", async () => {
    const { quotes, partialErrors } = await fetchIolQuotes("public");
    expect(Object.keys(quotes).sort()).toEqual(["AL30", "S16F7", "T30J7"]);
    expect(partialErrors).toEqual([]);
    const screener = calls.filter((c) => c.url.pathname.endsWith("/screener"));
    expect(screener.map((c) => c.url.searchParams.get("panel")).sort()).toEqual(["boncaps", "lecaps", "todosbonos"]);
    expect(screener.every((c) => c.url.searchParams.get("term") === "T1")).toBe(true);
  });

  it("las ONs van aparte", async () => {
    expect(Object.keys((await fetchIolQuotes("corporate")).quotes)).toEqual(["YMCHO"]);
  });

  it("no informa el volumen, porque la unidad no está documentada", () => {
    expect(normalizeIolRow(row("AL30", 100, 101, 100.5), "OPEN")).toMatchObject({
      ticker: "AL30", bid: 100, ask: 101, last: 100.5, bidSize: 10, askSize: 20, volume: null, quoteSource: "iol",
    });
  });

  it("si falla un panel devuelve el resto y avisa; si fallan todos, lanza", async () => {
    override = (url) =>
      url.searchParams.get("panel") === "lecaps" ? new Response("", { status: 500 }) : null;
    const res = await fetchIolQuotes("public");
    expect(Object.keys(res.quotes)).toContain("AL30");
    expect(res.partialErrors).toEqual(["lecaps: HTTP 500"]);

    __resetIolClient();
    override = (url) => (url.pathname.endsWith("/screener") ? new Response("", { status: 500 }) : null);
    await expect(fetchIolQuotes("public")).rejects.toThrow("HTTP 500");
  });

  it("dos pedidos seguidos comparten la consulta", async () => {
    await Promise.all([fetchIolQuotes("public"), fetchIolQuotes("public")]);
    const n = calls.length;
    await fetchIolQuotes("public");
    expect(calls).toHaveLength(n);
    expect(logins()).toHaveLength(1);
  });
});

describe("tipos y paneles reales de IOL (21/12/2026)", () => {
  const list = (pairs: Array<[string, string]>) => pairs.map(([id, name]) => ({ id, name }));
  const TYPES = list([
    ["acciones", "Acciones"], ["cedears", "Cedears"], ["etfs", "Etfs"], ["opciones", "Opciones"],
    ["bonos", "Bonos"], ["letras", "Letras"], ["obligaciones_negociables", "Obligaciones_Negociables"],
    ["fondos", "Fondos"], ["cauciones", "Cauciones"], ["cheques", "Cheques"], ["indices", "Indices"],
    ["monedas", "Monedas"],
  ]);
  const PANELS: Record<string, unknown> = {
    bonos: list([
      ["argbonostodos", "Todos"],
      ["argbonossoberanosenpesosmascer", "Soberanos en pesos más Cer"],
      ["argbonossoberanosendolares", "Soberanos en dólares"],
      ["argbonoscorporativosendolares", "Bonos corporativos en dólares"],
    ]),
    letras: list([
      ["argletrastodas", "Todas"],
      ["argletrasletrascapitalizables", "Letras Capitalizables (LECAPs)"],
    ]),
    obligaciones_negociables: list([["argobligacionesnegociablestodas", "Todas"]]),
  };
  /** Supuestos: los tipos son los reales, y los paneles de renta variable no se vieron todavía. */
  const EQUITY_PANELS: Record<string, unknown> = {
    acciones: list([["argaccioneslideres", "Líderes"], ["argaccionesgeneral", "Panel general"], ["argaccionescedears", "Cedears"]]),
    cedears: list([["argcedearstodos", "Todos"], ["argcedearstech", "Tecnología"]]),
    etfs: list([["argetfstodos", "Todos"]]),
  };

  it("alcanza con tres consultas: el panel completo de cada tipo", async () => {
    override = (url) => {
      if (url.pathname.endsWith("/types")) return ok(TYPES);
      if (url.pathname.endsWith("/panels")) return ok(PANELS[url.searchParams.get("asset_type")!]);
      if (url.pathname.endsWith("/screener")) return ok([row("AL30", 100, 101, 100)]);
      return null;
    };
    const used = () =>
      calls.filter((c) => c.url.pathname.endsWith("/screener")).map((c) => c.url.searchParams.get("panel"));
    await fetchIolQuotes("public");
    expect(used()).toEqual(["argbonostodos", "argletrastodas"]);
    await fetchIolQuotes("corporate");
    expect(used()).toEqual(["argbonostodos", "argletrastodas", "argobligacionesnegociablestodas"]);
  });

  it("acciones y CEDEARs usan sus propios paneles, sin tocar los de renta fija ni las opciones", async () => {
    override = (url) => {
      if (url.pathname.endsWith("/types")) return ok(TYPES);
      if (url.pathname.endsWith("/panels")) return ok(EQUITY_PANELS[url.searchParams.get("asset_type")!]);
      if (url.pathname.endsWith("/screener")) return ok([row(url.searchParams.get("panel")!.slice(3), 100, 101, 100)]);
      return null;
    };
    const stocks = await fetchIolQuotes("stock");
    expect(Object.keys(stocks.quotes)).toEqual(["ACCIONESLIDERES", "ACCIONESGENERAL"]);
    const cedears = await fetchIolQuotes("cedear");
    expect(Object.keys(cedears.quotes)).toEqual(["ACCIONESCEDEARS", "CEDEARSTODOS", "ETFSTODOS"]);
    const asked = calls.filter((c) => c.url.pathname.endsWith("/panels")).map((c) => c.url.searchParams.get("asset_type"));
    expect(asked).toEqual(["acciones", "cedears", "etfs"]);
  });

  it("sin paneles de acciones, lo dice", async () => {
    override = (url) => (url.pathname.endsWith("/types") ? ok(list([["bonos", "Bonos"]])) : null);
    await expect(fetchIolQuotes("stock")).rejects.toThrow("sin paneles de acciones");
  });
});

describe("libro", () => {
  it("ordena las puntas, deja 5 por lado y pide el plazo correcto", async () => {
    override = (url) =>
      url.pathname.endsWith("/depth")
        ? ok({
            bids: [98, 100, 99, 97, 96, 95].map((price, i) => ({ price, size: 10, position: i + 1 })),
            asks: [{ price: 102, size: 5 }, { price: 101, size: 0 }, { price: 103, size: 5 }],
            last_updated: "2026-12-21T15:00:00-03:00",
          })
        : null;
    const book = (await fetchIolBook("AL30", "CI"))!;
    expect(book.bids.map((l) => l.price)).toEqual([100, 99, 98, 97, 96]);
    expect(book.asks.map((l) => l.price)).toEqual([102, 103]);
    expect(book.source).toBe("iol_live");
    expect(calls.at(-1)!.url.searchParams.get("term")).toBe("T0");
  });

  it("no consulta especies fuera del catálogo", async () => {
    expect(await fetchIolBook("ZZZZ9", "24hs")).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("libro vacío devuelve null", async () => {
    override = (url) => (url.pathname.endsWith("/depth") ? ok({ bids: [], asks: [] }) : null);
    expect(await fetchIolBook("AL30", "24hs")).toBeNull();
  });
});

describe("sesión", () => {
  const depth = () => fetchIol("/broker/market-data/AL30/depth", { market: "BCBA", term: "T1" }, 0);

  it("clave rechazada: no reintenta durante 15 minutos para no bloquear la cuenta", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    override = (url) => (url.pathname === "/auth/token" ? new Response("", { status: 401 }) : null);
    await expect(depth()).rejects.toThrow("rechazados");
    vi.setSystemTime(Date.now() + 14 * 60_000);
    await expect(depth()).rejects.toThrow("en pausa");
    expect(logins()).toHaveLength(1);
    vi.setSystemTime(Date.now() + 2 * 60_000);
    await expect(depth()).rejects.toThrow("rechazados");
    expect(logins()).toHaveLength(2);
  });

  it("renueva con refresh_token antes de que venza", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    override = (url) => (url.pathname.endsWith("/depth") ? ok({}) : null);
    await depth();
    vi.setSystemTime(Date.now() + 13 * 60_000);
    await depth();
    expect(logins().map((c) => (c.body as { grant_type: string }).grant_type)).toEqual(["password", "refresh_token"]);
  });

  it("un 401 en la consulta renueva el token una sola vez", async () => {
    override = (url) => (url.pathname.endsWith("/depth") ? new Response("", { status: 401 }) : null);
    await expect(depth()).rejects.toThrow("401");
    expect(logins()).toHaveLength(2);
  });

  it("no pasa de 60 consultas por minuto, aunque entren muchas visitas", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    override = (url) => (url.pathname.endsWith("/depth") ? ok({}) : null);
    const results = await Promise.allSettled(Array.from({ length: 80 }, depth));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(60);
    expect(calls.filter((c) => c.method === "GET")).toHaveLength(60);
    vi.setSystemTime(Date.now() + 61_000);
    await expect(depth()).resolves.toEqual({});
  });

  it("un 429 frena las consultas el tiempo que pide IOL", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    override = (url) =>
      url.pathname.endsWith("/depth") ? new Response("", { status: 429, headers: { "Retry-After": "30" } }) : null;
    await expect(depth()).rejects.toThrow("429");
    const n = calls.length;
    await expect(depth()).rejects.toThrow("límite de consultas");
    expect(calls).toHaveLength(n);
    vi.setSystemTime(Date.now() + 31_000);
    await expect(depth()).rejects.toThrow("429");
  });
});

describe("isAuthorized", () => {
  const basic = (s: string) => `Basic ${Buffer.from(s, "utf8").toString("base64")}`;
  it("acepta la clave con cualquier usuario, incluso con acentos o dos puntos", () => {
    expect(isAuthorized(basic("andres:clave"), "clave")).toBe(true);
    expect(isAuthorized(basic(":ñandú:1"), "ñandú:1")).toBe(true);
  });
  it("rechaza todo lo demás", () => {
    for (const h of [null, "", "Bearer clave", "Basic", "Basic %%%", basic("clave"), basic("a:"), basic("a:clav"), basic("a:clavex"), basic("a:claveclave")]) {
      expect(isAuthorized(h, "clave")).toBe(false);
    }
  });
});

describe("precios congelados", () => {
  const STEP_MS = 60_000;
  let bid = 100;
  const { lecaps, boncaps } = SCREENER;
  afterEach(() => {
    Object.assign(SCREENER, { lecaps, boncaps });
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-21T15:00:00Z"));
    bid = 100;
    override = (url) =>
      url.searchParams.get("panel") === "todosbonos" && url.pathname.endsWith("/screener")
        ? ok([row("AL30", bid, 101, 100.5)])
        : null;
  });
  const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);
  /** Consulta una vez por minuto; las letras se mueven siempre para aislar el panel de bonos. */
  const poll = async (minutes: number, moving = false) => {
    let res = await fetchIolQuotes("public");
    for (let i = 0; i < minutes; i++) {
      advance(STEP_MS);
      if (moving) bid += 0.01;
      SCREENER.lecaps = [row("S16F7", 110, 111, 110 + i / 100)];
      SCREENER.boncaps = [row("T30J7", 120, 121, 120 + i / 100)];
      res = await fetchIolQuotes("public");
    }
    return res;
  };

  it("un panel sin ningún cambio durante 5 minutos se descarta y avisa; el resto sigue", async () => {
    const before = await poll(IOL_FROZEN_AFTER_MS / STEP_MS - 1);
    expect(before.quotes.AL30).toBeDefined();
    expect(before.partialErrors).toEqual([]);

    advance(STEP_MS);
    SCREENER.lecaps = [row("S16F7", 110, 111, 115)];
    SCREENER.boncaps = [row("T30J7", 120, 121, 125)];
    const frozen = await fetchIolQuotes("public");
    expect(frozen.quotes.AL30).toBeUndefined();
    expect(Object.keys(frozen.quotes).sort()).toEqual(["S16F7", "T30J7"]);
    expect(frozen.partialErrors).toEqual(["todosbonos: precios congelados hace 5 min"]);
  });

  it("vuelve solo en cuanto cambia un precio", async () => {
    expect((await poll(6)).quotes.AL30).toBeUndefined();
    bid = 100.05;
    advance(STEP_MS);
    expect((await fetchIolQuotes("public")).quotes.AL30.bid).toBe(100.05);
  });

  it("un mercado que se mueve nunca se marca", async () => {
    expect((await poll(12, true)).partialErrors).toEqual([]);
  });

  it("un hueco sin consultas no cuenta como congelado", async () => {
    await fetchIolQuotes("public");
    advance(30 * 60_000);
    expect((await fetchIolQuotes("public")).quotes.AL30).toBeDefined();
  });
});

describe("cauciones", () => {
  const level = (position: number, colocador: number, tomador: number, amount = 1000) => ({
    position,
    bid: { rate: colocador, amount },
    ask: { rate: tomador, amount },
  });
  const TERMS = [
    { term_id: 1, term_days: 1, due_date: "2026-12-22T00:00:00" },
    { term_id: 2, term_days: 7, due_date: "2026-12-28" },
    { term_id: 3, term_days: 8, due_date: "2026-12-29" },
    { term_id: 4, term_days: 10, due_date: "2026-12-31" },
    { term_id: 5, term_days: 30, due_date: "2027-01-20" },
    { term_id: 6, term_days: 90, due_date: "2027-03-21" },
  ];
  let books: Record<string, unknown>;

  beforeEach(() => {
    books = {
      "1": [level(2, 24, 21), level(1, 23, 22.5)],
      "2": [level(1, 24, 23, 10)],
      "3": [level(1, 25, 24, 5000)],
      "5": [level(1, 27, 26)],
    };
    override = (url) => {
      if (url.pathname.endsWith("/repos/terms")) return ok(TERMS);
      if (url.pathname.endsWith("/repos/quotes")) return ok(books[url.searchParams.get("term_id")!] ?? []);
      return null;
    };
  });
  const DATE = "2026-12-21";

  it("toma la colocadora de la mejor posición y, entre plazos parecidos, la de mayor monto", async () => {
    expect(await fetchIolCaucionRates(DATE)).toEqual({ d1: 22.5, d7: 24, d30: 26 });
    const asked = calls.filter((c) => c.url.pathname.endsWith("/repos/quotes"));
    expect(asked.map((c) => c.url.searchParams.get("term_id")).sort()).toEqual(["1", "2", "3", "5"]);
    expect(asked.every((c) => c.method === "GET")).toBe(true);
  });

  it("sin las dos puntas, con puntas muy separadas o con tasas rotas no hay tasa", () => {
    expect(parseIolCaucionBook([level(1, 23, 22.5)])).toEqual({ tna: 22.5, amount: 1000 });
    expect(parseIolCaucionBook([{ position: 1, bid: { rate: 23, amount: 10 }, ask: null }])).toBeNull();
    expect(parseIolCaucionBook([level(1, 23, 22.5, 0)])).toBeNull();
    expect(parseIolCaucionBook([level(1, 23, 1)])).toBeNull();
    expect(parseIolCaucionBook([level(1, 900, 899)])).toBeNull();
    expect(parseIolCaucionBook([])).toBeNull();
    expect(parseIolCaucionBook(null)).toBeNull();
  });

  it("si falla el libro de un plazo, los demás quedan", async () => {
    const base = override;
    override = (url, init) =>
      url.searchParams.get("term_id") === "5" ? new Response("", { status: 500 }) : base(url, init);
    expect(await fetchIolCaucionRates(DATE)).toEqual({ d1: 22.5, d7: 24, d30: null });
  });

  it("IOL manda si trae la de 1 día y ArgentinaDatos completa; si no, queda ArgentinaDatos", () => {
    const published = [1, 7, 30].map((days) => ({
      plazo: days,
      tasaActual: 30 + days / 10,
      montoContado: 1000,
      fechaOperacion: DATE,
      fechaVencimiento: new Date(Date.parse(DATE) + days * 86_400_000).toISOString(),
    }));
    expect(buildCaucionRates(published, 25, DATE, { d1: 22.5, d7: 24, d30: null })).toEqual({
      d1Tna: 22.5, d7Tna: 24, d30Tna: 33, source: "iol", shortest: { days: 1, tna: 22.5, date: DATE },
    });
    const fromPublished = {
      d1Tna: 30.1, d7Tna: 30.7, d30Tna: 33, source: "argentinadatos", shortest: { days: 1, tna: 30.1, date: null },
    };
    expect(buildCaucionRates(published, 25, DATE, { d1: null, d7: 24, d30: null })).toEqual(fromPublished);
    expect(buildCaucionRates(published, 25, DATE, null)).toEqual(fromPublished);
  });
});

describe("CI vs 24 hs", () => {
  const spreads = async (now = "2026-12-21T15:00:00Z") => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(now));
    const res = await getSettlementSpreads(new Request("https://x/api/settlement-spreads?ticker=AL30"));
    return res.json();
  };
  const withBooks = (asks: unknown[], byma: unknown[]) => {
    override = (url) => {
      if (url.pathname.endsWith("/depth")) return ok({ bids: [{ price: 100, size: 1 }], asks });
      if (url.pathname.endsWith("/public-bonds")) return Response.json({ data: byma });
      if (url.pathname.endsWith("/lebacs")) return Response.json({ data: [] });
      return null;
    };
  };
  const bymaCi = { symbol: "AL30", settlementType: "1", bidPrice: 99.9, offerPrice: 100.1 };

  it("el 24/12 no hay CI: no lo pide ni muestra una punta vieja", async () => {
    withBooks([{ price: 100.2, size: 1 }], [bymaCi]);
    expect(await spreads("2026-12-24T15:00:00Z")).toMatchObject({ hasLiveCI: false, ci: null });
    expect(calls).toHaveLength(0);
  });

  it("con las dos puntas de IOL no consulta BYMA", async () => {
    withBooks([{ price: 100.2, size: 1 }], [bymaCi]);
    expect(await spreads()).toMatchObject({ source: "iol", ci: { bid: 100, ask: 100.2 } });
    expect(calls.some((c) => c.url.pathname.endsWith("/public-bonds"))).toBe(false);
  });

  it("con una sola punta en IOL usa las dos de BYMA", async () => {
    withBooks([], [bymaCi]);
    expect(await spreads()).toMatchObject({ source: "bymadata", ci: { bid: 99.9, ask: 100.1 } });
  });

  it("si BYMA tampoco las tiene, queda la punta de IOL", async () => {
    withBooks([], []);
    expect(await spreads()).toMatchObject({ source: "iol", hasLiveCI: true, ci: { bid: 100, ask: null } });
  });
});
