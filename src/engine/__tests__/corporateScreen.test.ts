import { describe, expect, it } from "vitest";
import {
  NO_CORPORATE_FILTERS,
  filterCorporateRows,
  flagCorporateYields,
  sortCorporateRows,
  type CorporateFilters,
} from "@/engine/corporateScreen";
import type { CorporateBondRow, CorporatePurchase } from "@/types/turbonos";

const row = (ticker: string, tea: number | null, extra: Partial<CorporateBondRow> = {}, item: Partial<CorporateBondRow["item"]> = {}) =>
  ({
    item: { ticker, issuer: "YPF", law: "NY", maturityDate: "2030-06-30", couponTnaPct: 8, ...item },
    displayTicker: ticker,
    price: tea === null ? null : 100,
    impliedTirTeaPct: tea,
    impliedTirSaPct: tea === null ? null : tea - 0.1,
    spreadOverUstBps: tea === null ? null : Math.round((tea - 4) * 100),
    yieldToWorst: null,
    volumeArsM: null,
    ...extra,
  }) as unknown as CorporateBondRow;
const tickers = (rows: CorporateBondRow[]) => rows.map((r) => r.item.ticker).join(" ");

const rows = [
  row("A", 7, { volumeArsM: 5 }, { maturityDate: "2029-12-31", callTerms: { steps: [], source: "t" } }),
  row("B", 7.05, {}, { issuer: "Vista", law: "ARG", maturityDate: "2030-01-01", callTerms: { steps: [{ from: "2028-01-01", pricePct: 100 }], source: "t" } }),
  row("C", null, {}, { maturityDate: "2027-05-01" }),
  row("D", 9, { volumeArsM: 20 }, { maturityDate: "2034-01-01" }),
];

describe("filtros de ONs", () => {
  const filter = (f: Partial<CorporateFilters>, convention: "tea" | "sa" = "tea") =>
    tickers(filterCorporateRows(rows, { ...NO_CORPORATE_FILTERS, ...f }, convention));

  it("sin filtros están todas, y cada filtro se combina con los demás", () => {
    expect(filter({})).toBe("A B C D");
    expect(filter({ issuer: "YPF" })).toBe("A C D");
    expect(filter({ law: "ARG" })).toBe("B");
    expect(filter({ maxYear: 2029 })).toBe("A C");
    expect(filter({ law: "NY", maxYear: 2029, minYieldPct: 7 })).toBe("A");
  });

  it("la TIR mínima usa la convención en pantalla y deja afuera a las que no tienen TIR", () => {
    expect(filter({ minYieldPct: 7 })).toBe("A B D");
    expect(filter({ minYieldPct: 7 }, "sa")).toBe("D");
  });

  it("distingue la que no se puede rescatar de la que no se verificó", () => {
    expect(filter({ call: "NOT_CALLABLE" })).toBe("A");
    expect(filter({ call: "CALLABLE" })).toBe("B");
    expect(filter({ call: "UNVERIFIED" })).toBe("C D");
  });
});

describe("orden de ONs", () => {
  it("lo que no tiene dato va al final en los dos sentidos", () => {
    expect(tickers(sortCorporateRows(rows, { key: "yield", desc: true }))).toBe("D B A C");
    expect(tickers(sortCorporateRows(rows, { key: "yield", desc: false }))).toBe("A B D C");
  });

  it("los empates van por vencimiento, con las que no tienen precio al final", () => {
    expect(tickers(sortCorporateRows(rows, { key: "volume", desc: true }))).toBe("D A B C");
    expect(tickers(sortCorporateRows(rows, { key: "coupon", desc: true }))).toBe("A B D C");
    expect(tickers(sortCorporateRows(rows, { key: "maturity", desc: false }))).toBe("C A B D");
  });

  it("ordena por la compra y no mezcla un rescate a pocos días con tasas anuales", () => {
    const side = (teaPct: number | null) => ({ mep: { teaPct }, cable: { teaPct: null } }) as unknown as CorporatePurchase;
    expect(tickers(sortCorporateRows(rows, { key: "buyMep", desc: true }, { purchases: { A: side(6), B: side(8), D: side(null) } }))).toBe("B A D C");
    const worst = (teaPct: number, daysToDate: number) => ({ yieldToWorst: { kind: "CALL", teaPct, daysToDate } }) as unknown as Partial<CorporateBondRow>;
    const near = [row("X", 7, worst(40, 10)), row("Y", 7, worst(5, 400))];
    expect(tickers(sortCorporateRows(near, { key: "worst", desc: true }))).toBe("Y X");
  });

  it("ordena por los indicadores de la ON y por los del emisor, con lo que falta al final", () => {
    const valuation = (parityPct: number | null) => ({ technicalValue: 101, parityPct, currentYieldPct: null });
    expect(tickers(sortCorporateRows(rows, { key: "parity", desc: false }, { valuations: { A: valuation(103), B: valuation(98), C: valuation(null) } }))).toBe("B A D C");
    const credit = (netDebtToEbitda: number | null) => ({ ebitda: null, netDebt: null, netDebtToEbitda, ebitdaToFinanceCosts: null, liabilitiesToEquity: null });
    // Una deuda neta negativa es menos que cero, no un dato que falta.
    expect(tickers(sortCorporateRows(rows, { key: "netDebtToEbitda", desc: false }, { credits: { YPF: credit(1.8), Vista: credit(-0.2) } }))).toBe("B A D C");
    expect(tickers(sortCorporateRows(rows, { key: "netDebtToEbitda", desc: true }, { credits: { YPF: credit(null), Vista: credit(1) } }))).toBe("B A D C");
  });
});

describe("tasas fuera de lo común", () => {
  it("marca negativas, bajo el Treasury y muy por encima de la mediana", () => {
    const flags = flagCorporateYields([row("N", -2), row("L", 3), row("M1", 7), row("M2", 7.2), row("M3", 7.4), row("H", 11.4), row("S", null)]);
    expect(Object.fromEntries(Object.entries(flags).map(([k, f]) => [k, f.label]))).toEqual({
      N: "negativa",
      L: "bajo el Treasury",
      H: "muy alta",
    });
    expect(flagCorporateYields([])).toEqual({});
  });
});
