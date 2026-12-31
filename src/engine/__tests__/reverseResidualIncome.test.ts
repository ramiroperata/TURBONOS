import { describe, expect, it } from "vitest";
import {
  hasResidualIncome,
  impliedRoe,
  impliedRoeGrid,
  isValidRimTerms,
  presentValueRim,
  startingRimTerms,
  type RimTerms,
} from "@/engine/equity/reverseResidualIncome";

const TERMS: RimTerms = { discountPct: 10, terminalPct: 2, payoutPct: 40, years: 10 };

const roeOf = (marketCap: number, bookEquity: number, terms = TERMS) => {
  const found = impliedRoe(marketCap, bookEquity, terms);
  return found?.kind === "valor" ? found.roePct : found?.kind;
};

/** DDM clean-surplus independiente para comprobar la identidad matemática PV_RIM === PV_DDM. */
function presentValueDdm(bookEquity: number, roePct: number, { discountPct, terminalPct, payoutPct, years }: RimTerms): number {
  const r = roePct / 100;
  const ke = discountPct / 100;
  const gTerm = terminalPct / 100;
  const p = payoutPct / 100;
  let book = bookEquity;
  let pv = 0;
  for (let year = 1; year <= years; year++) {
    const div = r > 0 ? p * r * book : 0;
    pv += div / (1 + ke) ** year;
    book = Math.max(0, book * (1 + (r > 0 ? r * (1 - p) : r)));
  }
  const gEff = Math.min(gTerm, Math.max(0, (1 - p) * r));
  const terminalDiv = (r - gEff) * book;
  return pv + terminalDiv / (ke - gEff) / (1 + ke) ** years;
}

describe("valor por ingreso residual", () => {
  it("coincide con el DDM clean-surplus para cualquier nivel de reparto", () => {
    for (const payoutPct of [0, 20, 40, 60, 100]) {
      const terms = { ...TERMS, payoutPct };
      for (const roePct of [0, 5, 10, 16, 28]) {
        const rim = presentValueRim(1000, roePct, terms).total;
        const ddm = presentValueDdm(1000, roePct, terms);
        expect(Math.abs(rim - ddm), `payout=${payoutPct} roe=${roePct}`).toBeLessThan(1e-9);
      }
    }
  });

  it("si P/B es 1,00x el ROE implícito es igual a la tasa de descuento", () => {
    for (const payoutPct of [0, 40, 100]) {
      for (const terminalPct of [0, 2, 4]) {
        for (const years of [1, 5, 15]) {
          const terms = { discountPct: 12, terminalPct, payoutPct, years };
          expect(presentValueRim(500, 12, terms).total).toBeCloseTo(500, 8);
          const solved = impliedRoe(500, 500, terms);
          expect(solved?.kind).toBe("valor");
          if (solved?.kind === "valor") {
            expect(solved.roePct).toBeCloseTo(12, 6);
            expect(solved.excessSpreadPct).toBeCloseTo(0, 6);
            expect(solved.bookSharePct).toBeCloseTo(100, 6);
          }
        }
      }
    }
  });

  it("con reparto de 100% coincide con ROE = P/B × ke", () => {
    const terms: RimTerms = { discountPct: 11, terminalPct: 2, payoutPct: 100, years: 10 };
    expect(roeOf(2200, 1000, terms)).toBeCloseTo(24.2, 6);
    expect(roeOf(700, 1000, terms)).toBeCloseTo(7.7, 6);
  });

  it("en estado estacionario (1 - reparto) × ROE = g final coincide con Gordon", () => {
    // r = 15%, ke = 10%, g = 3% => (1 - p) = 0,2 => payout = 80%. P/B = (0,15 - 0,03) / (0,10 - 0,03) = 12/7.
    const terms: RimTerms = { discountPct: 10, terminalPct: 3, payoutPct: 80, years: 10 };
    const pb = (0.15 - 0.03) / (0.1 - 0.03);
    expect(presentValueRim(1000, 15, terms).total).toBeCloseTo(1000 * pb, 8);
    expect(roeOf(1000 * pb, 1000, terms)).toBeCloseTo(15, 6);
  });
});

describe("ROE implícito", () => {
  it("deshace la cuenta de ida en un rango amplio", () => {
    for (const roe of [3, 8, 12, 18, 30, 50]) {
      const value = presentValueRim(800, roe, TERMS).total;
      expect(roeOf(value, 800)).toBeCloseTo(roe, 6);
    }
  });

  it("sube con el precio y con la tasa, baja con el crecimiento final y no depende de la escala", () => {
    const base = roeOf(1500, 1000) as number;
    expect(roeOf(2200, 1000)).toBeGreaterThan(base);
    expect(roeOf(1500, 1000, { ...TERMS, discountPct: 12 })).toBeGreaterThan(base);
    expect(roeOf(1500, 1000, { ...TERMS, terminalPct: 4 })).toBeLessThan(base);
    expect(roeOf(1500, 1000)).toBeCloseTo(roeOf(1_500_000, 1_000_000) as number, 8);
  });

  it("avisa cuando se pasa del tope de 80% y rechaza entradas inválidas", () => {
    expect(roeOf(1e9, 100)).toBe("mas");
    expect(impliedRoe(0, 1000, TERMS)).toBeNull();
    expect(impliedRoe(1000, 0, TERMS)).toBeNull();
    expect(impliedRoe(1000, -100, TERMS)).toBeNull();
    expect(impliedRoe(null, 1000, TERMS)).toBeNull();
    expect(impliedRoe(1000, null, TERMS)).toBeNull();
    expect(impliedRoe(1000, 1000, { ...TERMS, terminalPct: 9.5 })).toBeNull();
    expect(isValidRimTerms({ ...TERMS, terminalPct: -0.5 })).toBe(false);
    expect(isValidRimTerms({ ...TERMS, payoutPct: 101 })).toBe(false);
    expect(isValidRimTerms({ ...TERMS, years: 3.5 })).toBe(false);
  });
});

describe("grilla de 5 × 5, supuestos iniciales y alcance por modelo", () => {
  it("el centro coincide con impliedRoe y las celdas inválidas van en null", () => {
    const { terminals, rows } = impliedRoeGrid(1600, 1000, TERMS);
    expect(terminals).toEqual([1, 1.5, 2, 2.5, 3]);
    expect(rows.map((r) => r.discountPct)).toEqual([8, 9, 10, 11, 12]);
    expect(rows[2].cells[2]).toEqual(impliedRoe(1600, 1000, TERMS));

    const edge = impliedRoeGrid(1600, 1000, { ...TERMS, discountPct: 4, terminalPct: 0.5 });
    // terminal = [-0.5, 0, 0.5, 1, 1.5]; primera columna negativa es null; fila discount=2 con terminal=1.5 tiene spread 0.5 < 1 => null.
    expect(edge.rows[0].cells.map((c) => c === null)).toEqual([true, false, false, false, true]);
  });

  it("los supuestos de arranque cierran en todas las bases y solo aplican a bancos y aseguradoras", () => {
    for (const terms of [startingRimTerms("ARS", true), startingRimTerms("USD", true), startingRimTerms("USD", false)]) {
      expect(isValidRimTerms(terms)).toBe(true);
    }
    expect(hasResidualIncome("banco")).toBe(true);
    expect(hasResidualIncome("aseguradora")).toBe(true);
    expect(hasResidualIncome("no_financiera")).toBe(false);
    expect(hasResidualIncome("inmobiliaria")).toBe(false);
    expect(hasResidualIncome("mercado")).toBe(false);
  });
});
