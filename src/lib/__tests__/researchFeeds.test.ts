import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RESEARCH_ASSETS, RESEARCH_CATEGORIES, RESEARCH_PORTFOLIOS } from "@/data/research/presets";
import { bondOfSpecies } from "@/lib/portfolio/priceHistory";
import { parseResearchId } from "@/lib/research/loadHistory";
import { buildDollarIndex } from "@/lib/research/turbonosFeed";
import { parseStooqCsv, parseYahooChart, yahooUrl } from "@/lib/research/yahooFeed";
import type { FeedKey, PortfolioHistoryResponse } from "@/types/portfolio";
import type { ResearchHistoryResponse } from "@/types/research";

const NOW = Date.parse("2026-12-24T23:00:00Z");
/** Apertura de Nueva York, en segundos. */
const open = (iso: string) => Date.parse(`${iso}T14:30:00Z`) / 1000;

const chart = (over: { currency?: string; granularity?: string; adjclose?: Array<number | null> | null; end?: string } = {}) => ({
  chart: {
    result: [
      {
        meta: {
          currency: over.currency ?? "USD",
          dataGranularity: over.granularity ?? "1d",
          gmtoffset: -18_000,
          longName: "SPDR S&P 500 ETF",
          currentTradingPeriod: { regular: { start: open("2026-12-23"), end: Date.parse(over.end ?? "2026-12-23T21:00:00Z") / 1000 } },
        },
        timestamp: ["2026-12-21", "2026-12-22", "2026-12-23"].map(open),
        indicators: {
          quote: [{ close: [600, 606, 612] }],
          ...(over.adjclose === null ? {} : { adjclose: [{ adjclose: over.adjclose ?? [590, 596, 602] }] }),
        },
      },
    ],
    error: null,
  },
});

const STOOQ_CSV = "Date,Open,High,Low,Close,Volume\r\n2026-12-22,1,1,1,606,10\r\n2026-12-23,1,1,1,612,10\r\n";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("R-14: precios de Investigación", () => {
  /** Redis de mentira: lo guardado queda entre pedidos. */
  let kv: Map<string, string>;
  let commands: string[][];
  let calls: string[];

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    kv = new Map();
    commands = [];
    calls = [];
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  function serve(answer: (url: string) => Response | Promise<Response>, { withKv = false } = {}) {
    if (withKv) {
      vi.stubEnv("KV_REST_API_URL", "https://kv.test");
      vi.stubEnv("KV_REST_API_TOKEN", "t");
    }
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.startsWith("https://kv.test")) {
          const command = JSON.parse(String(init?.body)) as string[];
          commands.push(command);
          if (command[0] === "SET") kv.set(command[1], command[2]);
          return json({ result: command[0] === "GET" ? (kv.get(command[1]) ?? null) : "OK" });
        }
        if (url.startsWith("https://home.treasury.gov")) throw new Error("caído");
        calls.push(url);
        return answer(url);
      })
    );
  }

  /** Cada pedido con los módulos recién cargados: lo único que queda del anterior es la base. */
  async function ask(ids: string, { isFresh = false } = {}) {
    if (isFresh) vi.resetModules();
    const { GET } = await import("@/app/api/research/history/route");
    const response = await GET(new Request(`http://test/api/research/history?ids=${encodeURIComponent(ids)}`));
    return { response, body: (await response.json()) as ResearchHistoryResponse };
  }

  it("rechaza lo que no es un símbolo sin salir a la red", async () => {
    serve(() => json(chart()));
    const bad = ["yahoo:../../v7/quote", "yahoo:SPY?x=1", "yahoo:evil.com/a", "yahoo:SPY@evil", "yahoo:", "http://169.254.169.254", "turbonos:bonds:../x", "SPY"];
    const { body } = await ask(bad.join(","));
    expect(body.series).toEqual([]);
    expect(body.failed.map((f) => f.code)).toEqual(bad.map(() => "INVALID_ID"));
    expect(calls).toEqual([]);
  });

  it("rechaza un papel en pesos y sugiere el ADR", async () => {
    serve(() => json(chart({ currency: "ARS" })));
    const { body } = await ask("yahoo:GGAL.BA,yahoo:XYZ");
    expect(body.failed.map((f) => [f.id, f.code])).toEqual([["yahoo:GGAL.BA", "NON_USD_CURRENCY"], ["yahoo:XYZ", "NON_USD_CURRENCY"]]);
    expect(body.failed[0].message).toContain("ADR");
    // El .BA no se consulta: ya se sabe que está en pesos.
    expect(calls).toHaveLength(1);
  });

  it("ante un 429 de Yahoo usa Stooq, marcado y sin dividendos", async () => {
    serve((url) => (url.includes("yahoo") ? json({}, 429) : new Response(STOOQ_CSV)), { withKv: true });
    const { response, body } = await ask("yahoo:SPY");
    expect(body.series[0]).toMatchObject({ source: "stooq_fallback", returnType: "price_return", dates: ["2026-12-22", "2026-12-23"], values: [606, 612] });
    expect(body.series[0].warnings.join(" ")).toContain("Stooq");
    expect(calls[1]).toBe("https://stooq.com/q/d/l/?s=spy.us&i=d");
    expect(response.headers.get("Cache-Control")).toContain("s-maxage=60,");
    const saved = commands.filter((c) => c[0] === "SET");
    expect(saved.map((c) => [c[1], c[4]])).toEqual([["turbonos:research:v2:stooq:SPY", "7200"]]);
  });

  it.each([403, 500, 503])("también con un %s", async (status) => {
    serve((url) => (url.includes("yahoo") ? json({}, status) : new Response(STOOQ_CSV)));
    expect((await ask("yahoo:SPY")).body.series[0].source).toBe("stooq_fallback");
  });

  it("un símbolo que Yahoo no tiene no se busca en Stooq", async () => {
    serve(() => json({ chart: { result: null, error: { code: "Not Found", description: "No data found" } } }, 404));
    const { body } = await ask("yahoo:NOEXISTE");
    expect(body.failed[0].code).toBe("NOT_FOUND");
    expect(calls).toHaveLength(1);
  });

  it("si Stooq pide la clave en lugar de mandar el archivo, dice que no hay dato y no guarda nada", async () => {
    serve((url) => (url.includes("yahoo") ? json({}, 429) : new Response("Get your apikey:")), { withKv: true });
    const { body } = await ask("yahoo:SPY");
    expect(body.series).toEqual([]);
    expect(body.failed[0].code).toBe("SOURCE_UNAVAILABLE");
    expect(kv.size).toBe(0);
  });

  it("la clave de Stooq va en el pedido y no aparece en la respuesta ni en los avisos", async () => {
    vi.stubEnv("STOOQ_API_KEY", "secreta");
    serve((url) => {
      if (url.includes("yahoo")) return json({}, 429);
      throw new Error("caído");
    });
    const { body } = await ask("yahoo:SPY");
    expect(calls[1]).toContain("apikey=secreta");
    expect(JSON.stringify(body)).not.toContain("secreta");
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain("secreta");
  });

  it("con la serie en la base no vuelve a pedirla a Yahoo", async () => {
    serve(() => json(chart()), { withKv: true });
    const first = await ask("yahoo:spy,yahoo:SPY");
    expect(first.body.series).toHaveLength(1);
    expect(first.body.series[0]).toMatchObject({ source: "yahoo", returnType: "total_return", values: [590, 596, 602] });
    const second = await ask("yahoo:SPY", { isFresh: true });
    expect(second.body.series).toEqual(first.body.series);
    expect(calls).toHaveLength(1);
    expect(commands.filter((c) => c[0] === "SET").map((c) => [c[1], c[4]])).toEqual([["turbonos:research:v2:yahoo:SPY", "64800"]]);
  });

  it("con la base caída responde igual, y dentro de la media hora usa la memoria", async () => {
    vi.stubEnv("KV_REST_API_URL", "https://caida.test");
    vi.stubEnv("KV_REST_API_TOKEN", "t");
    serve((url) => (url.includes("caida.test") ? json({}, 500) : json(chart())));
    await ask("yahoo:SPY");
    await ask("yahoo:SPY");
    expect(calls.filter((u) => u.includes("yahoo"))).toHaveLength(1);
    // Pasada la media hora y con todo caído, queda lo último que se bajó, dicho como tal.
    vi.setSystemTime(NOW + 31 * 60_000);
    serve(() => json({}, 503));
    const { body } = await ask("yahoo:SPY");
    expect(body.series[0].values).toEqual([590, 596, 602]);
    expect(body.series[0].warnings.join(" ")).toContain("hasta el 23/12/2026");
  });

  it("atiende hasta 15 activos y avisa cuáles quedaron afuera", async () => {
    serve(() => json(chart()));
    const { body } = await ask(Array.from({ length: 17 }, (_, i) => `yahoo:T${i}`).join(","));
    expect(body.series).toHaveLength(15);
    expect(body.failed.map((f) => [f.id, f.code])).toEqual([["yahoo:T15", "TOO_MANY_ASSETS"], ["yahoo:T16", "TOO_MANY_ASSETS"]]);
  });

  it("sin el Tesoro va la tasa de respaldo con su fecha, y sin activos responde 400", async () => {
    serve(() => json(chart()));
    const { body } = await ask("yahoo:SPY");
    expect(body.riskFree).toMatchObject({ label: "UST 3M", source: "STATIC_FALLBACK" });
    expect(body.riskFree!.annualRate).toBeGreaterThan(0);
    expect(body.riskFree!.annualRate).toBeLessThan(0.2);
    expect(body.riskFree!.asOfDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((await ask("")).response.status).toBe(400);
  });
});

describe("lectura de Yahoo y de Stooq", () => {
  it("pide fechas y no range=max, que trae barras mensuales", () => {
    const url = new URL(yahooUrl("BRK-B", NOW));
    expect(url.origin + url.pathname).toBe("https://query1.finance.yahoo.com/v8/finance/chart/BRK-B");
    expect(url.searchParams.get("range")).toBeNull();
    expect(url.searchParams.get("period1")).toBe("946684800");
    expect(url.searchParams.get("interval")).toBe("1d");
    expect(() => parseYahooChart(chart({ granularity: "1mo" }), "SPY", NOW)).toThrow("1mo");
  });

  it("trae los dividendos en dólares por fecha ex, del más viejo al más nuevo", () => {
    const json = chart();
    const at = (iso: string) => Date.parse(`${iso}T14:30:00Z`) / 1000;
    Object.assign(json.chart.result[0], { events: { dividends: { b: { amount: 2.34, date: at("2026-12-18") }, a: { amount: 1.89, date: at("2026-09-18") }, c: { date: at("2026-06-18") } } } });
    expect(parseYahooChart(json, "SPY", NOW).dividends).toEqual([{ date: "2026-09-18", amount: 1.89 }, { date: "2026-12-18", amount: 2.34 }]);
  });

  it("sin precio ajustado usa el cierre y lo dice", () => {
    const series = parseYahooChart(chart({ adjclose: null }), "SPY", NOW);
    expect(series).toMatchObject({ returnType: "price_return", values: [600, 606, 612] });
    expect(series.warnings).toHaveLength(1);
  });

  it("saltea una rueda sin dato y la que todavía no cerró", () => {
    expect(parseYahooChart(chart({ adjclose: [590, null, 602] }), "SPY", NOW).dates).toEqual(["2026-12-21", "2026-12-23"]);
    expect(parseYahooChart(chart({ end: "2026-12-25T21:00:00Z" }), "SPY", NOW).dates).toEqual(["2026-12-21", "2026-12-22"]);
  });

  it("Stooq: solo vale con el encabezado, y no toma la barra de hoy", () => {
    expect(parseStooqCsv(`${STOOQ_CSV}2026-12-24,1,1,1,999,1`, "SPY", NOW).values).toEqual([606, 612]);
    expect(() => parseStooqCsv("Exceeded the daily hits limit", "SPY", NOW)).toThrow();
    expect(() => parseStooqCsv("<html></html>", "SPY", NOW)).toThrow();
  });
});

describe("índice en dólares MEP de los papeles locales", () => {
  const DATES = ["2024-07-04", "2024-07-05", "2024-07-08", "2024-07-10"];
  const history = (key: FeedKey, prices: Array<number | null>, over: Partial<PortfolioHistoryResponse> = {}): PortfolioHistoryResponse => ({
    updatedAt: "",
    dates: DATES,
    prices: { [key]: prices },
    currency: { [key]: "USD" },
    payments: { [key]: [] },
    adjustments: [],
    lastTrades: {},
    missing: [],
    fx: { mep: [1000, 1000, 1100, 1100], ccl: [1050, 1050, 1210, 1210], official: [900, 900, 900, 900] },
    cer: [1, 1, 1, 1],
    rates: { plazoFijo: [1, 1, 1, 1], tamar: [1, 1, 1, 1] },
    ...over,
  });

  it("reinvierte lo que pagó el bono en la rueda en que el precio deja de incluirlo", () => {
    const { dates, values } = buildDollarIndex(history("bonds:AL30D", [50, 52, 48, 48], { payments: { "bonds:AL30D": [{ date: "2024-07-08", amount: 4 }] } }), "bonds:AL30D");
    expect(dates).toEqual(DATES);
    [100, 104, 104, 104].forEach((v, i) => expect(values[i]).toBeCloseTo(v, 6));
  });

  it("un papel en pesos se pasa al MEP del día, y una rueda sin MEP se omite", () => {
    const fx = { mep: [1000, null, 1100, 1100], ccl: [null, null, null, null], official: [null, null, null, null] };
    const out = buildDollarIndex(history("stocks:GGAL", [1000, 5000, 2200, null], { currency: { "stocks:GGAL": "ARS" }, fx }), "stocks:GGAL");
    expect(out.dates).toEqual(["2024-07-04", "2024-07-08"]);
    expect(out.values[1]).toBeCloseTo(200, 6);
  });

  it("la especie C se lleva de cable a MEP", () => {
    const { values } = buildDollarIndex(history("bonds:AL30C", [50, 50, 50, 50]), "bonds:AL30C");
    expect(values[2]).toBeCloseTo((100 * (1210 / 1100)) / (1050 / 1000), 5);
  });

  it("con un pago sin monto la serie arranca después, y lo avisa", () => {
    const out = buildDollarIndex(history("bonds:AL30D", [50, 52, 48, 49], { payments: { "bonds:AL30D": [{ date: "2024-07-08", amount: null }] } }), "bonds:AL30D");
    expect(out.dates).toEqual(["2024-07-08", "2024-07-10"]);
    expect(out.warnings[0]).toContain("08/07/2024");
  });
});

describe("activos y carteras para arrancar", () => {
  it("todos tienen un id válido, sin repetir, y los bonos están en el catálogo", () => {
    expect(new Set(RESEARCH_ASSETS.map((a) => a.id)).size).toBe(RESEARCH_ASSETS.length);
    for (const asset of RESEARCH_ASSETS) {
      expect(parseResearchId(asset.id)?.id, asset.id).toBe(asset.id);
      expect(RESEARCH_CATEGORIES.some((c) => c.id === asset.category)).toBe(true);
      if (asset.category === "ar_bond") expect(bondOfSpecies(asset.symbol)?.currency, asset.symbol).toBe("USD");
    }
  });

  it("las carteras suman 100% y usan activos de la lista", () => {
    for (const { id, weights } of RESEARCH_PORTFOLIOS) {
      expect(Object.values(weights).reduce((s, w) => s + w, 0), id).toBeCloseTo(1, 12);
      for (const asset of Object.keys(weights)) expect(RESEARCH_ASSETS.some((a) => a.id === asset), asset).toBe(true);
    }
  });
});
