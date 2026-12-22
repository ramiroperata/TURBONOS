import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isAuthorized } from "@/lib/appAccess";
import { __resetIolClient, fetchIol, isIolLive, readIolEnv } from "@/lib/iolClient";
import { fetchIolBook, fetchIolQuotes, normalizeIolRow } from "@/lib/iolQuotes";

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
    expect(at("2026-12-21T10:59")).toBe(false);
    expect(at("2026-12-21T11:00")).toBe(true);
    expect(at("2026-12-21T16:59")).toBe(true);
    expect(at("2026-12-21T17:00")).toBe(false);
    expect(at("2026-12-20T12:00")).toBe(false);
    expect(at("2026-12-25T12:00")).toBe(false);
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
    expect(normalizeIolRow(row("AL30", 100, 101, 100.5))).toMatchObject({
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
