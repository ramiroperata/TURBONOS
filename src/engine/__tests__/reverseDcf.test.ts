import { describe, expect, it } from "vitest";
import { equityClaims, impliedGrowth, impliedGrowthGrid, isValidTerms, presentValue, startingTerms, type DcfTerms } from "@/engine/equity/reverseDcf";

const TERMS: DcfTerms = { discountPct: 10, terminalPct: 2, years: 10 };
const growthOf = (value: number, flow: number, terms = TERMS) => {
  const found = impliedGrowth(value, flow, terms);
  return found?.kind === "valor" ? found.growthPct : found?.kind;
};

describe("valor de los flujos", () => {
  it("si crece siempre igual, da la perpetuidad de Gordon", () => {
    // 100 × 1,02 ÷ (0,10 − 0,02) = 1.275, sin importar cuántos años se cuenten aparte.
    for (const years of [1, 5, 10, 30]) expect(presentValue(100, 2, { ...TERMS, years }).total).toBeCloseTo(1275, 6);
  });

  it("suma año por año", () => {
    // 110/1,1 + 121/1,21 = 200; después, 121 × 1,02 ÷ 0,08 ÷ 1,21 = 1.275.
    const { total, terminal } = presentValue(100, 10, { ...TERMS, years: 2 });
    expect(terminal).toBeCloseTo(1275, 6);
    expect(total).toBeCloseTo(1475, 6);
  });
});

describe("crecimiento que supone el precio", () => {
  it("deshace la cuenta de ida", () => {
    for (const growth of [-20, -3, 0, 7.5, 25, 60]) expect(growthOf(presentValue(80, growth, TERMS).total, 80)).toBeCloseTo(growth, 6);
  });

  it("sube con el precio y con la tasa, y baja con el crecimiento final", () => {
    const base = growthOf(3000, 100) as number;
    expect(growthOf(4000, 100)).toBeGreaterThan(base);
    expect(growthOf(3000, 100, { ...TERMS, discountPct: 11 })).toBeGreaterThan(base);
    expect(growthOf(3000, 100, { ...TERMS, terminalPct: 3 })).toBeLessThan(base);
  });

  it("no depende de la escala", () => {
    expect(growthOf(3000, 100)).toBeCloseTo(growthOf(3_000_000, 100_000) as number, 8);
  });

  it("fuera de los extremos lo dice, sin inventar un número", () => {
    expect(growthOf(1e9, 1)).toBe("mas");
    expect(growthOf(1, 1000)).toBe("menos");
  });

  it("sin flujo positivo, sin precio o con supuestos que no cierran no hay cuenta", () => {
    expect(impliedGrowth(1000, -5, TERMS)).toBeNull();
    expect(impliedGrowth(1000, 0, TERMS)).toBeNull();
    expect(impliedGrowth(null, 100, TERMS)).toBeNull();
    expect(impliedGrowth(1000, null, TERMS)).toBeNull();
    expect(impliedGrowth(1000, 100, { ...TERMS, terminalPct: 9.5 })).toBeNull();
    expect(isValidTerms({ ...TERMS, years: 2.5 })).toBe(false);
  });
});

describe("tabla de cinco por cinco", () => {
  it("el centro es la respuesta y alrededor se mueven los supuestos", () => {
    const { terminals, rows } = impliedGrowthGrid(3000, 100, TERMS);
    expect(terminals).toEqual([1, 1.5, 2, 2.5, 3]);
    expect(rows.map((r) => r.discountPct)).toEqual([8, 9, 10, 11, 12]);
    expect(rows.every((r) => r.cells.length === 5)).toBe(true);
    expect(rows[2].cells[2]).toEqual(impliedGrowth(3000, 100, TERMS));
  });

  it("donde la tasa queda pegada al crecimiento final va vacío", () => {
    const { rows } = impliedGrowthGrid(3000, 100, { ...TERMS, discountPct: 5, terminalPct: 3 });
    expect(rows[0].cells.map((c) => c === null)).toEqual([false, true, true, true, true]);
  });
});

it("el valor que se explica suma a los socios y a las preferidas", () => {
  expect(equityClaims({ marketCap: 100, minorityInterest: 20, preferredEquity: 5 })).toBe(125);
  expect(equityClaims({ marketCap: 100, minorityInterest: null, preferredEquity: 0 })).toBeNull();
});

it("los supuestos de arranque cierran en todas las bases", () => {
  for (const terms of [startingTerms("ARS", true), startingTerms("USD", true), startingTerms("USD", false)]) expect(isValidTerms(terms)).toBe(true);
});
