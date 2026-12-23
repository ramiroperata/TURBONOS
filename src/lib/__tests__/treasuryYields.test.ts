import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MACRO_CATALOG } from "@/data/macro/catalog";
import { TREASURY_CSV } from "@/engine/__tests__/fixtures/ustCurves";
import { fetchSeriesHistory } from "@/lib/macro/seriesHistory";
import { SourceBreaker } from "@/lib/macro/sources/sourceFetch";
import { fetchTreasuryYields } from "@/lib/macro/sources/treasuryYields";

/** Una rueda por año, con la tasa a 10 años igual al año sobre mil. */
const csvOf = (year: string) => `Date,"3 Mo","6 Mo","1 Yr","2 Yr","10 Yr","30 Yr"\n06/15/${year},3,3,3,3.5,${Number(year) / 1000},5`;

/** El sitio del Tesoro: un archivo por año. `answer` reemplaza la respuesta de un año. */
function treasurySite(answer: (year: string) => Response | undefined = () => undefined) {
  const years: string[] = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    expect(url.hostname).toBe("home.treasury.gov");
    const year = url.searchParams.get("field_tdr_date_value")!;
    years.push(year);
    return answer(year) ?? new Response(csvOf(year));
  });
  return years;
}

const at = (iso: string) => vi.setSystemTime(new Date(iso));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at("2026-12-22T22:00:00Z");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("tasas del Tesoro de EE.UU. por día", () => {
  it("lee las dos tasas del archivo oficial, de la más vieja a la más nueva", async () => {
    treasurySite((year) => (year === "2026" ? new Response(TREASURY_CSV) : undefined));
    const { series, tag } = await fetchTreasuryYields(new SourceBreaker());
    expect(tag).toBeNull();
    expect(series.get("10Y")).toEqual([["2025-06-15", 2.025], ["2026-12-17", 4.99], ["2026-12-18", 4.98], ["2026-12-21", 5.02]]);
    expect(series.get("2Y")!.at(-1)).toEqual(["2026-12-21", 4.86]);
  });

  it("para el tablero pide los años que cubren catorce meses", async () => {
    const years = treasurySite();
    await fetchTreasuryYields(new SourceBreaker());
    expect(years).toEqual(["2025", "2026"]);
    years.length = 0;
    at("2027-01-20T15:00:00Z");
    await fetchTreasuryYields(new SourceBreaker());
    expect(years).toEqual(["2025", "2026", "2027"]);
  });

  it("los primeros días de enero, sin el archivo del año, sigue con los anteriores", async () => {
    at("2027-01-02T15:00:00Z");
    for (const missing of [() => new Response("", { status: 404 }), () => new Response('Date,"2 Yr","10 Yr"')]) {
      treasurySite((year) => (year === "2027" ? missing() : undefined));
      const { series } = await fetchTreasuryYields(new SourceBreaker());
      expect(series.get("10Y")!.at(-1)).toEqual(["2026-06-15", 2.026]);
    }
  });

  it("si falta un año cerrado o el sitio no contesta, falla: no arma una historia con agujeros", async () => {
    treasurySite((year) => (year === "2025" ? new Response("", { status: 404 }) : undefined));
    await expect(fetchTreasuryYields(new SourceBreaker())).rejects.toThrow("El Tesoro de EE.UU. respondió con el error 404");
    treasurySite(() => new Response("<html></html>"));
    await expect(fetchTreasuryYields(new SourceBreaker())).rejects.toThrow("El Tesoro de EE.UU. no trajo las tasas");
  });

  it("el CSV de una serie trae la historia desde 1990", async () => {
    const years = treasurySite();
    const points = await fetchSeriesHistory(MACRO_CATALOG.find((def) => def.id === "treasury-10")!);
    expect(years).toHaveLength(37);
    expect([points.length, points[0], points.at(-1)]).toEqual([37, ["1990-06-15", 1.99], ["2026-06-15", 2.026]]);
  });
});
