import { describe, expect, it } from "vitest";
import {
  addYearsISO,
  analyzeEntryValuationReturn,
  MIN_ENTRY_OBSERVATIONS,
  type ReturnPoint,
} from "@/engine/equity/entryValuationReturn";
import type { MultiplePoint } from "@/engine/equity/valuationBands";

function monthEndISO(year: number, month: number): string {
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

/** Serie sintética mensual desde (startYear, startMonth) por `months` meses. */
function buildSeries(
  startYear: number,
  startMonth: number,
  months: number,
  fn: (i: number, date: string) => { pe: number | null; price: number | null }
): { multiples: MultiplePoint[]; prices: ReturnPoint[] } {
  const multiples: MultiplePoint[] = [];
  const prices: ReturnPoint[] = [];
  for (let i = 0; i < months; i++) {
    const totalMonth = startMonth - 1 + i;
    const year = startYear + Math.floor(totalMonth / 12);
    const month = (totalMonth % 12) + 1;
    const date = monthEndISO(year, month);
    const { pe, price } = fn(i, date);
    multiples.push({ date, closeISO: date, pe, pb: null, evEbitda: null });
    prices.push({ date, value: price });
  }
  return { multiples, prices };
}

describe("addYearsISO", () => {
  it("respeta años bisiestos sin desbordar a marzo", () => {
    expect(addYearsISO("2024-02-29", 1)).toBe("2025-02-28");
    expect(addYearsISO("2024-02-29", 4)).toBe("2028-02-29");
    expect(addYearsISO("2023-06-15", 2)).toBe("2025-06-15");
  });
});

describe("analyzeEntryValuationReturn", () => {
  it("toma la última rueda válida de cada mes y omite múltiplos nulos o negativos", () => {
    const multiples: MultiplePoint[] = [];
    const prices: ReturnPoint[] = [];
    for (let i = 0; i < 30; i++) {
      const year = 2022 + Math.floor(i / 12);
      const month = (i % 12) + 1;
      const mid = `${year}-${String(month).padStart(2, "0")}-15`;
      const end = monthEndISO(year, month);
      multiples.push({ date: mid, closeISO: mid, pe: 10, pb: null, evEbitda: null });
      multiples.push({ date: end, closeISO: end, pe: i === 0 ? -4 : 12 + (i % 5), pb: null, evEbitda: null });
      prices.push({ date: mid, value: 100 });
      prices.push({ date: end, value: 100 * 1.01 ** i });
    }
    const { analysis } = analyzeEntryValuationReturn({ multiples, prices, multiple: "pe", horizonYears: 1 });
    expect(analysis).not.toBeNull();
    // 30 meses totales, los últimos 12 no maduran a 1 año (y en el mes 0 la última rueda es negativa, pero la del 15 sí es válida).
    expect(analysis!.observations.length).toBeGreaterThanOrEqual(MIN_ENTRY_OBSERVATIONS);
    expect(analysis!.observations[0].entryDate).toBe("2022-01-15");
    expect(analysis!.observations[0].entryMultiple).toBe(10);
    expect(analysis!.observations[1].entryDate).toBe("2022-02-28");
  });

  it("calcula el retorno anualizado y acumulado exacto para horizontes 1A, 2A y 3A", () => {
    // Precio crece exactamente 12% por año (base 365.25 días) => ~12% anualizado en 1A, 2A y 3A.
    const { multiples, prices } = buildSeries(2020, 1, 60, (i, date) => {
      const years = (Date.parse(date) - Date.parse("2020-01-31")) / (365.25 * 86_400_000);
      return { pe: 8 + (i % 10), price: 100 * 1.12 ** years };
    });
    for (const horizonYears of [1, 2, 3] as const) {
      const { analysis } = analyzeEntryValuationReturn({ multiples, prices, multiple: "pe", horizonYears });
      expect(analysis).not.toBeNull();
      for (const obs of analysis!.observations) {
        expect(obs.annualReturnPct).toBeCloseTo(12, 1);
      }
      if (horizonYears === 2) {
        expect(analysis!.observations[0].totalReturnPct).toBeCloseTo((1.12 ** 2 - 1) * 100, 0);
      }
    }
  });

  it("no empareja salidas con huecos mayores a 20 días", () => {
    const { multiples, prices } = buildSeries(2022, 1, 15, (i) => ({ pe: 10 + i, price: 100 + i }));
    // Agregamos una salida recién 40 días después del objetivo para todos los meses.
    const latePrices: ReturnPoint[] = [
      ...prices,
      { date: "2023-05-15", value: 150 },
    ];
    const res = analyzeEntryValuationReturn({ multiples, prices: latePrices, multiple: "pe", horizonYears: 1 });
    expect(res.analysis).toBeNull();
    expect(res.observationCount).toBeLessThan(MIN_ENTRY_OBSERVATIONS);
    expect(res.insufficientReason).toMatch(/se necesitan al menos 12/i);
  });

  it("detecta relación inversa sintética, ordena los tramos y marca cepo y tramo actual", () => {
    // Múltiplo de entrada oscila entre 6 y 18; precio se revierte de modo que entrar bajo da más retorno a 1A.
    const multiples: MultiplePoint[] = [];
    const prices: ReturnPoint[] = [];
    const priceValues: number[] = [];
    for (let i = 0; i < 36; i++) {
      const year = 2022 + Math.floor(i / 12);
      const month = (i % 12) + 1;
      const date = monthEndISO(year, month);
      const pe = 6 + (i % 12);
      multiples.push({ date, closeISO: date, pe, pb: null, evEbitda: null });
      const prevYearPe = 6 + ((i - 12) % 12);
      const price = i < 12 ? 100 : priceValues[i - 12] * (1.25 - (prevYearPe - 6) * 0.04);
      priceValues.push(price);
      prices.push({ date, value: price });
    }
    const { analysis } = analyzeEntryValuationReturn({
      multiples,
      prices,
      multiple: "pe",
      horizonYears: 1,
      cepo: [{ from: "2022-03-01", to: "2022-06-30" }],
    });
    expect(analysis).not.toBeNull();
    expect(analysis!.line).not.toBeNull();
    expect(analysis!.line!.beta).toBeLessThan(0);
    expect(analysis!.line!.r2).toBeGreaterThan(0.75);
    expect(analysis!.cepoCount).toBe(4);
    const lowZone = analysis!.zones.find((z) => z.key === "bajo")!;
    const highZone = analysis!.zones.find((z) => z.key === "alto")!;
    expect(lowZone.medianAnnualReturnPct).toBeGreaterThan(highZone.medianAnnualReturnPct);
    expect(analysis!.currentMultiple).toBe(17);
    expect(analysis!.currentZone).toBe("alto");
    expect(highZone.isCurrent).toBe(true);
  });

  it("aparta múltiplos extremos por encima de 2,5 × P90 e informa cuántos quedaron afuera", () => {
    const { multiples, prices } = buildSeries(2021, 1, 32, (i) => ({
      pe: i === 5 ? 90 : 10 + (i % 6),
      price: 100 + i * 2,
    }));
    const { analysis } = analyzeEntryValuationReturn({ multiples, prices, multiple: "pe", horizonYears: 1 });
    expect(analysis).not.toBeNull();
    expect(analysis!.excludedOutliers).toBe(1);
    expect(analysis!.outlierCap).not.toBeNull();
    expect(analysis!.observations.every((o) => o.entryMultiple <= analysis!.outlierCap!)).toBe(true);
  });
});
