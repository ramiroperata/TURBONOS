import { afterEach, describe, expect, it, vi } from "vitest";
import { TREASURY_CSV } from "@/engine/__tests__/fixtures/ustCurves";
import { isValidIsoDate } from "@/lib/catalogValidation";
import { STATIC_UST_CURVE, fetchUstCurve, parseTreasuryCurve } from "@/lib/ustCurve";

/** Quita una columna del CSV por nombre. */
function dropColumn(csv: string, name: string): string {
  const lines = csv.split("\n").map((l) => l.split(","));
  const col = lines[0].indexOf(`"${name}"`);
  expect(col).toBeGreaterThan(0);
  return lines.map((cells) => cells.filter((_, i) => i !== col).join(",")).join("\n");
}

const silenceWarn = () => vi.spyOn(console, "warn").mockImplementation(() => undefined);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("parseTreasuryCurve", () => {
  it("lee de 1M a 30Y de la última rueda, en cualquier orden de filas", () => {
    const [header, ...rows] = TREASURY_CSV.split("\n");
    for (const csv of [TREASURY_CSV, [header, ...rows.reverse()].join("\r\n")]) {
      const curve = parseTreasuryCurve(csv);
      expect(curve).toMatchObject({ source: "US_TREASURY_OFFICIAL", asOfDate: "2026-12-21" });
      expect(curve?.points.map((p) => p.label)).toEqual([
        "1M", "1.5M", "2M", "3M", "4M", "6M", "1Y", "2Y", "3Y", "5Y", "7Y", "10Y", "20Y", "30Y",
      ]);
      expect(curve?.points[0].years).toBeCloseTo(1 / 12, 10);
      expect(curve?.points.find((p) => p.years === 5)?.yieldPct).toBe(4.86);
    }
  });

  it("tolera que falte o se agregue un nodo corto, y celdas vacías", () => {
    expect(parseTreasuryCurve(dropColumn(TREASURY_CSV, "1.5 Month"))?.points).toHaveLength(13);
    const added = TREASURY_CSV.replace('"6 Mo"', '"5 Mo","6 Mo"').replace("4.54,4.65", "4.54,4.6,4.65");
    expect(parseTreasuryCurve(added)?.points.map((p) => p.label)).toContain("5M");
    const blank = parseTreasuryCurve(TREASURY_CSV.replace("4.38,4.45,4.45", ",,4.45"));
    expect(blank?.points.map((p) => p.label)).not.toContain("1.5M");
    expect(blank?.asOfDate).toBe("2026-12-21");
  });

  it("si la última rueda viene incompleta usa la anterior", () => {
    const csv = TREASURY_CSV.replace(/12\/21\/2026.*/, "12/21/2026,4.31,,,,,,,,,,,,,");
    expect(parseTreasuryCurve(csv)?.asOfDate).toBe("2026-12-18");
  });

  it("sin ruedas, o si no es el CSV, devuelve null", () => {
    expect(parseTreasuryCurve(TREASURY_CSV.split("\n")[0])).toBeNull();
    expect(parseTreasuryCurve("<html><body>Error</body></html>")).toBeNull();
  });
});

describe("fetchUstCurve", () => {
  it("devuelve la curva oficial cuando responde el Tesoro", async () => {
    vi.stubGlobal("fetch", async () => new Response(TREASURY_CSV));
    expect((await fetchUstCurve("2026-12-21")).source).toBe("US_TREASURY_OFFICIAL");
  });

  it.each([
    ["sin ruedas", () => new Response(TREASURY_CSV.split("\n")[0])],
    ["que todavía no existe", () => new Response("", { status: 404 })],
  ])("los primeros días de enero, con el archivo del año %s, toma el del año anterior", async (_label, newYear) => {
    vi.stubGlobal("fetch", async (url: string) => (url.includes("/2027/") ? newYear() : new Response(TREASURY_CSV)));
    expect(await fetchUstCurve("2027-01-01")).toMatchObject({
      source: "US_TREASURY_OFFICIAL",
      asOfDate: "2026-12-21",
    });
  });

  it.each([
    ["HTTP 503", async () => new Response("", { status: 503 })],
    ["timeout o red caída", async () => Promise.reject(new Error("timeout"))],
    ["respuesta que no es el CSV", async () => new Response("<html></html>")],
  ])("%s → respaldo estático", async (_label, impl) => {
    const warn = silenceWarn();
    vi.stubGlobal("fetch", impl);
    expect(await fetchUstCurve("2026-12-21")).toBe(STATIC_UST_CURVE);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("el respaldo tiene fecha y cubre de 1M a 30Y", () => {
    expect(STATIC_UST_CURVE.source).toBe("STATIC_FALLBACK");
    expect(isValidIsoDate(STATIC_UST_CURVE.asOfDate)).toBe(true);
    expect(STATIC_UST_CURVE.points[0].label).toBe("1M");
    expect(STATIC_UST_CURVE.points.at(-1)?.label).toBe("30Y");
  });
});
