import { describe, expect, it } from "vitest";
import type { UsCompany } from "@/data/equity/us_companies";
import { buildUsCapitalStructure } from "@/engine/equity/capitalStructure";
import { fundamentalYearBefore } from "@/engine/equity/fundamentals";
import { buildUsAccounts } from "@/engine/equity/usAccounts";
import type { UsFundamentalPoint } from "@/engine/equity/usFundamentals";

const COMPANY: UsCompany = { cedear: "ABC", symbol: "ABC", name: "Abc", cik: 1, model: "no_financiera" };

const point = (closeISO: string, values: Partial<UsFundamentalPoint> = {}): UsFundamentalPoint => ({
  closeISO, form: "10-Q", filedISO: closeISO, url: `https://www.sec.gov/${closeISO}`,
  revenue: 1000, operatingIncome: 200, depreciation: 50, pretaxIncome: 190, interestExpense: 20, netIncome: 150, preferredDividends: 10, operatingCashFlow: 210,
  assets: 3000, equity: 1100, preferredEquity: 100, minorityInterest: 40, debt: 600, cash: 150, shortInvestments: 250, longInvestments: 70,
  shares: 100, sharesAsOfISO: "2026-10-20", sharesBasis: "tapa", ...values,
});
const accountsOf = (points: UsFundamentalPoint[], company = COMPANY) => buildUsAccounts(company, { companies: { ABC: points } })!;

describe("los balances de la SEC con las cuentas de las acciones", () => {
  it("separa lo de las preferidas y suma las inversiones corrientes a la caja", () => {
    expect(accountsOf([point("2026-09-30")]).latest).toMatchObject({
      base: "USD", ebitda: 250, netIncomeOwners: 140, equityOwners: 1000, equity: 1140, liquidity: 400, netDebt: 200, filing: { url: "https://www.sec.gov/2026-09-30" },
    });
  });

  it("sin resultado operativo, el EBITDA sale del resultado antes de impuestos más intereses", () => {
    const latest = (values: Partial<UsFundamentalPoint>) => accountsOf([point("2026-09-30", { operatingIncome: null, ...values })]).latest!;
    expect(latest({}).ebitda).toBe(190 + 20 + 50);
    expect(latest({ interestExpense: null }).ebitda).toBeNull();
  });

  it("lo que falta no cuenta como cero", () => {
    expect(accountsOf([point("2026-09-30", { debt: null, preferredDividends: null, shortInvestments: null })]).latest).toMatchObject({ netDebt: null, netIncomeOwners: null, liquidity: null });
    expect(buildUsAccounts(COMPANY, { companies: {} })).toBeNull();
  });

  it("encuentra el cierre de un año antes aunque el ejercicio termine otro día", () => {
    const { points } = accountsOf([point("2025-09-26"), point("2025-12-31"), point("2026-10-02")]);
    expect(fundamentalYearBefore({ issuer: { name: "" }, ipcMonth: "", points, latest: points[2] })?.closeISO).toBe("2025-09-26");
  });

  it("avisa cuando el resultado no viene de la operación", () => {
    const notes = (values: Partial<UsFundamentalPoint>, company = COMPANY) => accountsOf([point("2026-09-30", values)], company).notes;
    expect(notes({})).toEqual([]);
    expect(notes({ pretaxIncome: 400 })).toEqual([expect.stringMatching(/^El 50% .* no viene de la operación/)]);
    expect(notes({ pretaxIncome: -5 })).toEqual([expect.stringContaining("La operación dio ganancia")]);
    expect(notes({ issues: { revenue: "reexpresado", netIncome: "reexpresado" } }, { ...COMPANY, note: "Nota." })).toEqual(["Nota.", expect.stringContaining("mezclan las dos bases")]);
  });
});

describe("cuánto vale, con el precio de Nueva York", () => {
  const structure = (quote: { priceUsd: number | null; splitFactor?: number }, points = [point("2026-09-30")]) =>
    buildUsCapitalStructure(accountsOf(points), { model: "no_financiera", splitFactor: 1, ...quote })!;

  it("el valor empresa suma la deuda neta, los socios y las preferidas", () => {
    const s = structure({ priceUsd: 28 });
    expect(s).toMatchObject({ marketCap: 2800, enterpriseValue: 2800 + 200 + 40 + 100, preferredEquity: 100, minorityInterest: 40, priceCurrency: "USD", ipcMonth: null });
    expect(s.multiples.pe.value).toBe(20);
    expect(s.multiples.pb.value).toBe(2.8);
    expect(s.multiples.evEbitda.value).toBeCloseTo(3140 / 250);
  });

  it("un split posterior al balance no cambia el valor de mercado", () => {
    expect(structure({ priceUsd: 2.8, splitFactor: 10 })).toMatchObject({ sharesM: 1000, marketCap: 2800 });
  });

  it("sin precio no hay múltiplos, y se dice por qué", () => {
    const s = structure({ priceUsd: null });
    expect(s).toMatchObject({ marketCap: null, enterpriseValue: null });
    expect(s.multiples.pe).toMatchObject({ value: null, gap: "sin-capitalizacion" });
  });
});
