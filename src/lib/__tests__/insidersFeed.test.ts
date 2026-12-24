import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INSIDERS_URL, parseInsiders, parseInsiderTrade } from "@/lib/insidersFeed";

const row = (over: Record<string, unknown> = {}) => ({
  row_key: "0001-26-000001#1", ticker: "PAM", company: "Pampa Energía", owner_cik: "0000000001", owner_name: "Perez Ana",
  roles: ["10% Owner", "Director"], officer_titles: [], transaction_code: "P", security_title: "American Depositary shares",
  shares: 100, price: 60, price_currency: "USD", value_usd: 6000, value_ars: null,
  transaction_date: "2026-12-10", filing_date: "2026-12-11", is_amended_4a: false, is_10b5_1: false,
  sec_url: "https://www.sec.gov/Archives/edgar/data/1/2/3-index.htm", footnotes: [{ id: "F1", text: "no se usa" }],
  ...over,
});
const file = (over: Record<string, unknown> = {}) => ({
  schema_version: 1, status: "ok", generated_at_utc: "2026-12-23T19:42:30.139594+00:00",
  window_start: "2026-03-29", window_end: "2026-12-23",
  watchlist: [
    { ticker: "PAM", display_name: "Pampa Energía", n_form4_filings: 40 },
    { ticker: "EDN", display_name: "Edenor", n_form4_filings: 0 },
  ],
  transactions: [row(), row({ row_key: "2", transaction_code: "S" }), row({ row_key: "3", transaction_code: "A", value_usd: null })],
  ...over,
});

describe("parseInsiderTrade", () => {
  it("traduce cargos y separa ADR de acción", () => {
    expect(parseInsiderTrade(row())).toMatchObject({ side: "COMPRA", roles: ["Accionista +10%", "Director"], securityKind: "ADR", valueUsd: 6000 });
    for (const title of ["American Depositary Shares (ADS)", "ADSs representing class B shares"]) {
      expect(parseInsiderTrade(row({ security_title: title }))?.securityKind).toBe("ADR");
    }
    for (const title of ["Common Shares", "Cammon Stock", "Class B Ordinary Shares"]) {
      expect(parseInsiderTrade(row({ security_title: title }))?.securityKind).toBe("ACCION");
    }
  });
  it("usa el título del ejecutivo, salvo cuando manda a leer una nota", () => {
    expect(parseInsiderTrade(row({ roles: ["Officer"], officer_titles: ["CEO"] }))?.roles).toEqual(["CEO"]);
    expect(parseInsiderTrade(row({ roles: ["Officer"], officer_titles: ["See Remarks"] }))?.roles).toEqual(["Ejecutivo"]);
  });
  it("un precio en pesos queda sin monto en dólares", () => {
    expect(parseInsiderTrade(row({ price_currency: "ARS", value_usd: null, value_ars: 6000 }))).toMatchObject({ priceCurrency: "ARS", valueUsd: null });
  });
  it.each([
    ["cantidad con el punto de miles como decimal", { shares: 319.031, price: 90_900, value_usd: 28_999_917.9 }],
    ["precio imposible", { shares: 27, price: 90_800, value_usd: 2_451_600 }],
  ])("muestra sin sumar una fila mal cargada: %s", (_name, over) => {
    expect(parseInsiderTrade(row(over))).toMatchObject({ isSuspect: true, valueUsd: null, shares: over.shares, price: over.price });
  });
  it("un precio alto pero posible suma, también con una fracción de acción", () => {
    expect(parseInsiderTrade(row({ shares: 124.64, price: 1_604.62, value_usd: 199_999.84 }))).toMatchObject({ isSuspect: false, valueUsd: 199_999.84 });
  });
  it.each([
    ["sin persona", { owner_name: "" }],
    ["precio cero", { price: 0 }],
    ["cantidad como texto", { shares: "100" }],
    ["fecha imposible", { transaction_date: "2026-02-31" }],
    ["en dólares y sin monto", { value_usd: null }],
    ["moneda desconocida", { price_currency: "EUR" }],
    ["enlace fuera de la SEC", { sec_url: "javascript:alert(1)" }],
    ["enlace a un dominio parecido", { sec_url: "https://www.sec.gov.example.com/x" }],
  ])("descarta la fila: %s", (_name, over) => {
    expect(parseInsiderTrade(row(over))).toBeNull();
  });
});

describe("parseInsiders", () => {
  it("deja solo compras y ventas, y cuenta las incompletas", () => {
    const out = parseInsiders(file({ transactions: [row(), row({ row_key: "2", transaction_code: "S" }), row({ transaction_code: "F" }), row({ price: null })] }));
    expect(out.trades.map((t) => t.side)).toEqual(["COMPRA", "VENTA"]);
    expect(out.discarded).toBe(1);
    expect(out.issuers).toEqual([
      { ticker: "PAM", company: "Pampa Energía", filings: 40 },
      { ticker: "EDN", company: "Edenor", filings: 0 },
    ]);
  });
  it.each([
    ["otra versión", { schema_version: 2 }],
    ["todavía sin datos", { status: "no_data" }],
    ["sin fecha de lectura", { generated_at_utc: null }],
    ["sin operaciones", { transactions: null }],
    ["todas las operaciones con otro formato", { transactions: [row({ owner_name: undefined })] }],
  ])("rechaza el archivo: %s", (_name, over) => {
    expect(() => parseInsiders(file(over))).toThrow();
  });
});

describe("/api/insiders-ar", () => {
  let reply: () => Response | Promise<Response>;
  const calls: string[] = [];

  beforeEach(() => {
    vi.resetModules(); // la última lectura buena vive en la instancia
    vi.spyOn(console, "warn").mockImplementation(() => {});
    calls.length = 0;
    reply = () => Response.json(file());
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      return reply();
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const load = async () => {
    const { GET } = await import("@/app/api/insiders-ar/route");
    return async () => {
      const res = await GET(new Request("https://x/api/insiders-ar"));
      return { status: res.status, cache: res.headers.get("cache-control"), body: await res.json() };
    };
  };

  it("responde en vivo y no manda lo que la pantalla no usa", async () => {
    const { status, cache, body } = await (await load())();
    expect(calls).toEqual([INSIDERS_URL]);
    expect(status).toBe(200);
    expect(cache).toContain("s-maxage=1800");
    expect(body).toMatchObject({ source: "vivo", windowStart: "2026-03-29", discarded: 0 });
    expect(body.trades).toHaveLength(2);
    expect(JSON.stringify(body)).not.toContain("no se usa");
  });

  it.each([
    ["la fuente se cae", () => new Response("", { status: 500 })],
    ["no hay red", () => Promise.reject(new Error("red"))],
    ["cambia el formato", () => Response.json(file({ schema_version: 2 }))],
  ])("si %s, va la última lectura buena con su fecha", async (_name, failure) => {
    const get = await load();
    await get();
    reply = failure;
    const { status, cache, body } = await get();
    expect(status).toBe(200);
    expect(cache).toContain("s-maxage=300");
    expect(body).toMatchObject({ source: "guardado", generatedAt: "2026-12-23T19:42:30.139594+00:00" });
    expect(body.trades).toHaveLength(2);
  });

  it("sin ninguna lectura buena responde 503 y no se guarda en caché", async () => {
    reply = () => new Response("", { status: 500 });
    const { status, cache, body } = await (await load())();
    expect(status).toBe(503);
    expect(cache).toBe("no-store");
    expect(body.trades).toBeUndefined();
  });
});
