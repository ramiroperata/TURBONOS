import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addDaysISO } from "@/engine/curveEngine";
import type { RiskSplitResponse } from "@/lib/macro/countryRiskSplit";
import { emergingSpreadUrl, parseFredCsv, parseFredObservations } from "@/lib/macro/sources/fred";

/** Datos inventados para el test: la serie de ICE no se puede guardar en el repositorio. */
const LAST = "2026-12-21";
const days = Array.from({ length: 420 }, (_, i) => addDaysISO(LAST, i - 419));
const spreadPct = days.map((_, i) => 5 + 0.4 * Math.sin(i / 9) + 0.001 * i);
const embi = days.map((date, i) => ({ fecha: date, valor: Math.round(100 + 200 * spreadPct[i] + 20 * Math.sin(i / 4)) }));
const HEADER = "observation_date,BAMLEMHBHYCRPIOAS";
const csv = [HEADER, ...days.map((date, i) => `${date},${spreadPct[i].toFixed(2)}`)].join("\n");

let fred: () => Response;
let requested: string[];

beforeEach(() => {
  vi.resetModules(); // el último resultado bueno vive en la instancia
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-22T23:40:00Z"));
  fred = () => new Response(csv);
  requested = [];
  vi.stubEnv("FRED_API_KEY", "");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (url: string) => {
    requested.push(url);
    if (new URL(url).hostname.endsWith("stlouisfed.org")) return fred();
    return Response.json(url.endsWith("/ultimo") ? embi.at(-1) : embi);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const load = async () => {
  const { GET } = await import("@/app/api/macro/country-risk/route");
  const res = await GET(new Request("https://x/api/macro/country-risk"));
  return { status: res.status, cache: res.headers.get("cache-control"), body: (await res.json()) as RiskSplitResponse };
};

describe("spread emergente por FRED", () => {
  it("pasa a puntos básicos y saltea los feriados, que vienen vacíos o con un punto", () => {
    expect(parseFredCsv(`${HEADER}\r\n2026-12-16,5.01\r\n2026-12-17,\r\n2026-12-18,.\r\n2026-12-21,4.90\r\n`)).toEqual([
      ["2026-12-16", 501],
      ["2026-12-21", 490],
    ]);
  });

  it("si contesta otra cosa, lo dice en vez de leerla", () => {
    expect(() => parseFredCsv("<!doctype html><title>Mantenimiento</title>")).toThrow("FRED cambió el formato del archivo");
    expect(() => parseFredCsv("")).toThrow("FRED cambió el formato del archivo");
    expect(() => parseFredObservations({ error_message: "Bad Request" })).toThrow("FRED cambió el formato de la respuesta");
  });

  it("la API trae lo mismo que el archivo", () => {
    const observations = [{ date: "2026-12-16", value: "5.01" }, { date: "2026-12-18", value: "." }, { date: "2026-12-21", value: "4.90" }];
    expect(parseFredObservations({ observations })).toEqual([
      ["2026-12-16", 501],
      ["2026-12-21", 490],
    ]);
  });
});

describe("/api/macro/country-risk", () => {
  it("separa el cambio y las dos partes suman el total", async () => {
    const { status, cache, body } = await load();
    expect(status).toBe(200);
    expect(cache).toBe("public, s-maxage=900, stale-while-revalidate=3600");
    expect(body.error).toBeNull();
    expect(body.split).toMatchObject({ asOf: LAST, isStable: true });
    expect(body.split!.beta).toBeGreaterThan(1.5);
    expect(body.split!.beta).toBeLessThan(2.5);
    for (const p of body.split!.periods) expect(p.global + p.own).toBeCloseTo(p.change, 8);
    // Desde el primer día del mes: la dirección no cambia a diario y la caché sirve.
    expect(requested).toContain(emergingSpreadUrl("2025-10-01"));
  });

  it("no deja salir la serie de ICE, sólo la cuenta", async () => {
    const { body } = await load();
    expect(Object.keys(body).sort()).toEqual(["error", "split"]);
    expect(Object.keys(body.split!).sort()).toEqual(["asOf", "beta", "isStable", "periods", "r2", "tStat"]);
    expect(Object.keys(body.split!.periods[0]).sort()).toEqual(["change", "global", "own", "weeks"]);
  });

  it("con clave usa la API oficial y da la misma cuenta", async () => {
    const withoutKey = await load();
    vi.resetModules();
    vi.stubEnv("FRED_API_KEY", " clave-de-prueba ");
    requested = [];
    fred = () => Response.json({ observations: days.map((date, i) => ({ date, value: spreadPct[i].toFixed(2) })) });
    expect((await load()).body).toEqual(withoutKey.body);
    const asked = new URL(requested.find((url) => url.includes("stlouisfed"))!);
    expect(asked.origin + asked.pathname).toBe("https://api.stlouisfed.org/fred/series/observations");
    expect(asked.searchParams.get("api_key")).toBe("clave-de-prueba");
    expect(asked.searchParams.get("observation_start")).toBe("2025-10-01");
  });

  it("si falla la conexión, la clave no aparece en la respuesta ni en el registro", async () => {
    vi.stubEnv("FRED_API_KEY", "clave-de-prueba");
    fred = () => {
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
    };
    const { status, body } = await load();
    expect([status, body.error]).toEqual([503, "FRED no responde."]);
    expect(console.warn).toHaveBeenCalledWith("[macro] FRED no responde:", "ECONNRESET");
    expect(JSON.stringify([body, vi.mocked(console.warn).mock.calls])).not.toContain("clave-de-prueba");
  });

  it("con FRED caído muestra la última cuenta y avisa", async () => {
    const before = await load();
    fred = () => new Response("", { status: 503 });
    const { status, cache, body } = await load();
    expect(status).toBe(200);
    expect(cache).toBe("public, s-maxage=60, stale-while-revalidate=300");
    expect(body).toEqual({ split: before.body.split, error: "FRED respondió con el error 503." });
  });

  it("sin nada guardado responde 503 y no lo deja en caché", async () => {
    fred = () => new Response("", { status: 503 });
    expect(await load()).toEqual({ status: 503, cache: "no-store", body: { split: null, error: "FRED respondió con el error 503." } });
  });

  it("con pocas semanas no hace la cuenta", async () => {
    fred = () => new Response([HEADER, ...csv.split("\n").slice(-60)].join("\n"));
    const { status, body } = await load();
    expect(status).toBe(503);
    expect(body).toEqual({ split: null, error: "Faltan semanas de datos para separar el riesgo país." });
  });
});
