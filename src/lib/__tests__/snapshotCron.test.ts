import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/cron/snapshot/route";
import catalogFile from "@/data/bonds_catalog.json";
import { MACRO_CATALOG } from "@/data/macro/catalog";
import { buildCaucionRates, parseCaucionRates } from "@/lib/caucionesData";
import { readCaucion } from "@/engine/macro/caucionQuote";
import type { BondCatalogItem, DailyMarketSnapshot } from "@/types/turbonos";

const catalog = (catalogFile as { bonds: BondCatalogItem[] }).bonds;
const pesos = catalog.filter((b) => b.type !== "HARD_DOLLAR" && b.type !== "BOPREAL");
const caucion = (
  plazo: number,
  tasaActual: number,
  over: Partial<Record<"fechaOperacion" | "fechaActualizacion" | "fechaVencimiento", string>> & { montoContado?: number } = {}
) => {
  const fechaOperacion = over.fechaOperacion ?? "2026-12-22";
  const venc = new Date(Date.parse(`${fechaOperacion}T00:00:00Z`) + plazo * 86_400_000).toISOString().slice(0, 10);
  return {
    plazo,
    tasaActual,
    montoContado: 1000,
    fechaOperacion,
    fechaActualizacion: "2026-12-21T21:15:15.826Z",
    fechaVencimiento: `${venc}T00:00:00`,
    ...over,
  };
};
const withoutVolume = pesos[0].ticker;
/** Letra que solo viene en arg_notes / lebacs. */
const LETRA = pesos.at(-1)!.ticker;

describe("/api/cron/snapshot", () => {
  let saved: DailyMarketSnapshot | null;
  let savedCurves: unknown;
  let curvesKvFail: boolean;
  let cauciones: () => Response;
  /** Respuesta por endpoint; undefined = la normal. */
  let feeds: Partial<Record<"arg_bonds" | "arg_notes" | "arg_corp" | "public-bonds" | "lebacs", () => Response>>;
  let calls: string[];

  beforeEach(() => {
    saved = null;
    savedCurves = null;
    curvesKvFail = false;
    feeds = {};
    calls = [];
    cauciones = () => Response.json([caucion(1, 22.5)]);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-21T21:15:00Z"));
    vi.stubEnv("CRON_SECRET", "s");
    vi.stubEnv("KV_REST_API_URL", "https://kv.example");
    vi.stubEnv("KV_REST_API_TOKEN", "t");
    const row = (symbol: string, c: number, v: number) => ({ symbol, c, px_bid: c, px_ask: c, v });
    // Volumen decreciente: los últimos quedan bien afuera del top 20
    const bonds = [
      ...pesos.filter((b) => b.ticker !== LETRA).map((b, i) => row(b.ticker, 100, b.ticker === withoutVolume ? 0 : 10_000_000 - i * 10_000)),
      row("AL30", 90_000, 1000),
      row("AL30D", 60, 2000),
      row("AL30C", 58, 1000),
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { body?: string }) => {
        if (url === "https://kv.example") {
          const cmd = JSON.parse(init!.body!) as string[];
          if (cmd[0] === "HSET" && cmd[1] === "turbonos:history:v2") saved = JSON.parse(cmd[3]) as DailyMarketSnapshot;
          if (cmd[0] === "HSET" && cmd[1] === "turbonos:curves:v1") {
            if (curvesKvFail) return new Response("", { status: 503 });
            savedCurves = JSON.parse(cmd[3]);
          }
          return Response.json({ result: cmd[0] === "HMGET" ? [null] : [] });
        }
        calls.push(url.split("/").at(-1)!);
        const custom = feeds[url.split("/").at(-1) as keyof typeof feeds];
        if (custom) return custom();
        if (url.endsWith("/live/arg_bonds")) return Response.json(bonds);
        if (url.endsWith("/live/arg_notes")) return Response.json([row(LETRA, 110, 5_000)]);
        if (url.endsWith("/live/arg_corp")) return Response.json([row("YM34D", 108.9, 5_000)]);
        if (url.endsWith("/live/arg_stocks")) return Response.json([{ symbol: "GGAL", pct_change: -2.5 }]);
        if (url.endsWith("/finanzas/cauciones/ars")) return cauciones();
        if (url.endsWith("/riesgo-pais/ultimo")) return Response.json({ valor: 701 });
        return new Response("", { status: 503 });
      })
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const run = async () => {
    const res = await GET(new Request("https://x/api/cron/snapshot", { headers: { authorization: "Bearer s" } }));
    expect(res.status).toBe(200);
    return saved!;
  };

  it("guarda la caución a 1 día y el volumen de todos los bonos operados", async () => {
    cauciones = () => Response.json([caucion(7, 25), caucion(1, 22.5, { fechaOperacion: "2026-12-21" })]);
    const snap = await run();
    expect(snap).toMatchObject({ date: "2026-12-21", caucion1dTna: 22.5, ggalPctChange: -2.5, embiBps: 701 });

    const traded = pesos.filter((b) => b.ticker !== withoutVolume);
    expect(traded.length).toBeGreaterThan(20);
    for (const b of traded) expect(snap.bonds[b.ticker].volumeArsM, b.ticker).toBeGreaterThan(0);
    expect(snap.bonds[withoutVolume].volumeArsM).toBeNull();
    expect(snap.bonds.GD30.volumeArsM).toBeNull();
    // AL30 suma sus tres especies: 0,9 M en pesos + dólares al MEP y CCL
    expect(snap.bonds.AL30.volumeArsM!).toBeGreaterThan(0.9);
  });

  it.each([
    ["HTTP 500", () => new Response("", { status: 500 })],
    ["error de red", () => { throw new TypeError("fetch failed"); }],
    ["JSON inválido", () => new Response("<html>")],
    ["sin plazo de 1 día", () => Response.json([caucion(7, 25)])],
    ["tasa no positiva", () => Response.json([caucion(1, 0), caucion(1, NaN)])],
    ["dato de otro día", () => Response.json([caucion(1, 22, { fechaActualizacion: "2026-12-18T21:00:00Z" })])],
    ["rueda vieja recién publicada", () => Response.json([caucion(1, 22, { fechaOperacion: "2026-12-16" })])],
    // Después del cierre la fuente trae puntas para la rueda siguiente: no son la tasa de hoy.
    ["puntas de la rueda siguiente", () => Response.json([caucion(1, 22, { fechaOperacion: "2026-12-22" })])],
  ])("sin caución válida (%s) guarda null y no aborta", async (_name, response) => {
    cauciones = response;
    const snap = await run();
    expect(snap.caucion1dTna).toBeNull();
    expect(snap.ggalPctChange).toBe(-2.5);
  });

  it("el 24/12 guarda la rueda sin caución; el 31/12 no guarda nada", async () => {
    vi.setSystemTime(new Date("2026-12-24T21:15:00Z"));
    cauciones = () =>
      Response.json([caucion(1, 22.5, { fechaOperacion: "2026-12-28", fechaActualizacion: "2026-12-24T18:00:00Z" })]);
    expect(await run()).toMatchObject({ date: "2026-12-24", caucion1dTna: null, embiBps: 701 });
    expect(saved!.bonds[LETRA].price).toBe(110);

    saved = null;
    vi.setSystemTime(new Date("2026-12-31T21:15:00Z"));
    expect(await run()).toBeNull();
  });

  describe("reintentos y respaldo de precios", () => {
    const down = () => new Response("", { status: 503 });
    const byma = (symbol: string, trade: number) => () =>
      Response.json({ data: [{ symbol, settlementType: "2", bidPrice: trade - 1, offerPrice: trade + 1, trade, volume: 900 }] });
    const count = (name: string) => calls.filter((c) => c === name).length;
    /** Corre el cron salteando las esperas entre intentos. */
    const get = async () => {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      vi.setSystemTime(new Date("2026-12-21T21:15:00Z"));
      const pending = GET(new Request("https://x/api/cron/snapshot", { headers: { authorization: "Bearer s" } }));
      await vi.advanceTimersByTimeAsync(20_000);
      const res = await pending;
      return { status: res.status, body: await res.json() };
    };

    it("con Data912 sano hace un solo intento y no consulta BYMA", async () => {
      const { status, body } = await get();
      expect(status).toBe(200);
      expect(body.priceSources).toEqual(["DATA912"]);
      expect(body.corporates).toMatchObject({ ok: true, speciesCaptured: 1, yieldsCaptured: 1 });
      expect(body.curves).toMatchObject({ ok: true, backend: "kv_cron" });
      expect(savedCurves).not.toBeNull();
      expect([count("arg_bonds"), count("arg_notes"), count("public-bonds")]).toEqual([1, 1, 0]);
    });

    it("si falla la escritura de curvas igual devuelve 200 y guarda la foto diaria", async () => {
      curvesKvFail = true;
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { status, body } = await get();
      expect(status).toBe(200);
      expect(saved).not.toBeNull();
      expect(body.curves.ok).toBe(false);
    });

    it("sin ONs guarda igual los soberanos e informa la falla", async () => {
      feeds.arg_corp = down;
      const { status, body } = await get();
      expect(status).toBe(200);
      expect(body.corporates.ok).toBe(false);
      expect(saved!.bonds[LETRA].price).toBe(110);
    });

    it("con el BCRA caído guarda igual los precios e informa qué series macro faltaron", async () => {
      const { status, body } = await get();
      expect(status).toBe(200);
      expect(body.macroSeries).toMatchObject({ ok: false, liveSeries: 0, totalSeries: MACRO_CATALOG.length });
      expect(saved!.bonds[LETRA].price).toBe(110);
    });

    it("una falla pasajera se recupera reintentando", async () => {
      let n = 0;
      feeds.arg_notes = () =>
        ++n < 3 ? down() : Response.json([{ symbol: LETRA, c: 111, px_bid: 110, px_ask: 112, v: 10 }]);
      const { body } = await get();
      expect(count("arg_notes")).toBe(3);
      expect(body.priceSources).toEqual(["DATA912"]);
      expect(saved!.bonds[LETRA].price).toBe(111);
    });

    it.each([
      ["caído", down],
      ["vacío", () => Response.json([])],
    ])("si el listado de letras sigue %s, las completa BYMA", async (_name, response) => {
      feeds.arg_notes = response;
      feeds.lebacs = byma(LETRA, 105);
      const { status, body } = await get();
      expect(status).toBe(200);
      expect(body.priceSources).toEqual(["DATA912", "BYMA"]);
      expect(saved!.bonds[LETRA].price).toBe(105);
      expect(saved!.bonds[pesos[1].ticker].price).toBe(100);
    });

    it("con Data912 caído entero guarda la rueda con BYMA", async () => {
      feeds.arg_bonds = feeds.arg_notes = down;
      feeds["public-bonds"] = byma(pesos[1].ticker, 98);
      feeds.lebacs = byma(LETRA, 105);
      const { status, body } = await get();
      expect(status).toBe(200);
      expect(body.priceSources).toEqual(["BYMA"]);
      expect(saved!.bonds[pesos[1].ticker].price).toBe(98);
    });

    it("sin ninguna fuente responde 502 y no pisa lo guardado", async () => {
      feeds.arg_bonds = feeds.arg_notes = down;
      const { status, body } = await get();
      expect(status).toBe(502);
      expect(body.details).toHaveLength(2);
      expect(saved).toBeNull();
    });
  });
});

describe("caucionesData", () => {
  it("elige la de 1 día por vencimiento hábil y, en los demás plazos, la de mayor monto", () => {
    const rows = [
      caucion(1, 21.5),
      caucion(7, 20.1, { montoContado: 48 }),
      caucion(8, 20.2, { montoContado: 100 }),
      caucion(29, 25.9, { montoContado: 1 }),
      caucion(31, 22, { montoContado: 200 }),
      caucion(28, 900),
      null,
    ];
    expect(parseCaucionRates(rows, "2026-12-21")).toEqual({ d1: 21.5, d7: 20.2, d30: 22 });
  });

  it("antes de un feriado largo la caución a 1 día hábil tiene más días corridos", () => {
    // Mié 23/12 → lun 28/12: el 24 no se liquida y el 25, feriado.
    const rows = [caucion(5, 24, { fechaOperacion: "2026-12-23" }), caucion(7, 25, { fechaOperacion: "2026-12-23" })];
    expect(parseCaucionRates(rows, "2026-12-23")).toEqual({ d1: 24, d7: 25, d30: null });
  });

  it("de madrugada la fuente trae puntas de una rueda que no abrió: no se muestran como tasa", () => {
    // Respuesta real del 23/12 a las 00:53 de Buenos Aires: $9 M a 7 días.
    const quote = (fechaActualizacion: string) => [
      { plazo: 7, montoContado: 8971598, tasaActual: 20, fechaOperacion: "2026-12-23", fechaActualizacion, fechaVencimiento: "2026-12-30T00:00:00" },
    ];
    const shortest = (updated: string, today = "2026-12-23") => buildCaucionRates(quote(updated), 30, today).shortest;
    expect(shortest("2026-12-23T03:53:08.399Z")).toBeNull();
    expect(shortest("2026-12-23T13:29:00Z")).toBeNull();
    // Desde que abre es de esa rueda, y después del cierre de la víspera, de la víspera.
    expect(shortest("2026-12-23T13:35:00Z")).toEqual({ days: 7, tna: 20, date: "2026-12-23" });
    expect(shortest("2026-12-22T21:15:00Z")).toEqual({ days: 7, tna: 20, date: "2026-12-22" });
    // Las cuentas que necesitan una tasa la siguen teniendo.
    expect(buildCaucionRates(quote("2026-12-23T03:53:08.399Z"), 30, "2026-12-23")).toMatchObject({ d7Tna: 20, source: "argentinadatos" });
  });

  it("la caución que se muestra es la de la rueda, o la última guardada; nunca una estimada", () => {
    const history = [
      { date: "2026-12-18", mep: 1, ccl: 1, caucion1dTna: 21 },
      { date: "2026-12-21", mep: 1, ccl: 1, caucion1dTna: null },
    ];
    const live = buildCaucionRates([caucion(7, 25)], 30, "2026-12-21");
    expect(readCaucion(live, history)).toEqual({ days: 7, tna: 25, when: "21/12, ArgentinaDatos", date: "2026-12-21" });
    const estimated = buildCaucionRates([], 30, "2026-12-23");
    expect(readCaucion(estimated, history)).toEqual({ days: 1, tna: 21, when: "18/12, guardada en rueda", date: "2026-12-18" });
    expect(readCaucion(estimated, [])).toBeNull();
    expect(readCaucion(null, [])).toBeNull();
  });

  it("después del cierre manda la de 1 día guardada en esa rueda, no las puntas para la siguiente", () => {
    // Respuesta real del 23/12 a las 18:27: ya es la rueda del 28/12 y lo más corto es a 7 días.
    const next = { fechaOperacion: "2026-12-28", fechaActualizacion: "2026-12-23T21:27:00Z" };
    const saved = { date: "2026-12-23", mep: 1, ccl: 1, caucion1dTna: 27.5 };
    const after = buildCaucionRates([caucion(7, 25, next)], 30, "2026-12-23");
    expect(readCaucion(after, [saved])).toEqual({ days: 1, tna: 27.5, when: "23/12, guardada en rueda", date: "2026-12-23" });
    // Tampoco la pisa una de 1 día de la rueda siguiente.
    expect(readCaucion(buildCaucionRates([caucion(1, 19, next)], 30, "2026-12-23"), [saved])?.tna).toBe(27.5);
    // Con la rueda abierta manda el libro de IOL, aunque ya se haya guardado una.
    const open = buildCaucionRates([], 30, "2026-12-23", { d1: 29, d7: 26, d30: null });
    expect(readCaucion(open, [saved])).toEqual({ days: 1, tna: 29, when: "23/12, IOL", date: "2026-12-23" });
  });

  it("para mostrar completa plazos vecinos; sin datos o con datos viejos, estima", () => {
    expect(buildCaucionRates([caucion(7, 25)], 30, "2026-12-21")).toEqual({
      d1Tna: 25,
      d7Tna: 25,
      d30Tna: 25,
      source: "argentinadatos",
      // El número es de 7 días y lo dice, aunque complete el lugar de la de 1 día.
      shortest: { days: 7, tna: 25, date: "2026-12-21" },
    });
    const estimated = { d1Tna: 27, d7Tna: 27.6, d30Tna: 28.2, source: "estimated", shortest: null };
    expect(buildCaucionRates([], 30, "2026-12-21")).toEqual(estimated);
    expect(buildCaucionRates([caucion(1, 22, { fechaOperacion: "2026-12-07" })], 30, "2026-12-14")).toEqual(estimated);
  });
});
