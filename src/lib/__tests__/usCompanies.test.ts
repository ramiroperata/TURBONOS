import { describe, expect, it } from "vitest";
import { US_COMPANIES } from "@/data/equity/us_companies";
import { US_CONCEPTS } from "@/data/equity/us_concepts";
import data from "@/data/equity/us_financials.json";
import { daysBetween } from "@/engine/calendar/dates";
import type { UsFinancialsFile } from "@/engine/equity/usFundamentals";
import { newYorkSymbol, sharesFactor, splitFactor } from "@/lib/equity/cedears";
import { hasCompanyData, isCovered, usCompanyOf } from "@/lib/equity/companies";
import { COMPANY_PAPERS, companyDataOf } from "@/lib/equity/companyData";

const FILE = data as unknown as UsFinancialsFile;
const each = US_COMPANIES.map((company) => ({ company, points: FILE.companies[company.symbol] }));
const last = (symbol: string) => FILE.companies[symbol].at(-1)!;

describe("empresas de EE.UU. con CEDEAR", () => {
  it("cada CEDEAR lleva a su empresa, y no queda ninguna regla ni balance de más", () => {
    for (const { cedear, symbol } of US_COMPANIES) expect([cedear, newYorkSymbol(cedear)]).toEqual([cedear, symbol]);
    const symbols = US_COMPANIES.map((c) => c.symbol);
    expect(new Set(symbols).size).toBe(symbols.length);
    expect(Object.keys(FILE.companies).sort()).toEqual([...symbols].sort());
    expect(Object.keys(US_CONCEPTS).filter((s) => !symbols.includes(s))).toEqual([]);
  });

  it("la ficha las toma, y las que no están siguen sin balances", () => {
    const papers = new Set(COMPANY_PAPERS.filter((p) => p.list === "cedears").map((p) => p.symbol));
    for (const { cedear } of US_COMPANIES) {
      expect([cedear, papers.has(cedear), hasCompanyData("cedears", cedear), isCovered("cedears", cedear)]).toEqual([cedear, true, true, true]);
      expect(companyDataOf({ list: "cedears", symbol: cedear }).us?.latest?.closeISO).toBe(last(usCompanyOf("cedears", cedear)!.symbol).closeISO);
    }
    expect(isCovered("cedears", "SPY")).toBe(false);
    expect(usCompanyOf("stocks", "AMD")).toBeNull();
    expect(companyDataOf({ list: "stocks", symbol: "GGAL" }).us).toBeNull();
  });
});

describe("sus balances", () => {
  it("traen un cierre por trimestre, sin saltos, con el enlace a la SEC", () => {
    for (const { company, points } of each) {
      expect([company.symbol, points.length]).toEqual([company.symbol, 12]);
      for (const p of points) {
        expect(p.url).toMatch(/^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/\d+\/\d{18}\//);
        expect(p.filedISO > p.closeISO).toBe(true);
      }
      points.slice(1).forEach((p, i) => {
        const days = daysBetween(points[i].closeISO, p.closeISO);
        expect([company.symbol, p.closeISO, days > 75 && days < 125]).toEqual([company.symbol, p.closeISO, true]);
      });
      // Un 10-Q vence a los 40 días del cierre: más de cinco meses es una actualización que no se hizo.
      expect([company.symbol, daysBetween(points.at(-1)!.closeISO, FILE._metadata.updatedISO) < 150]).toEqual([company.symbol, true]);
    }
  });

  it("en el último, lo único que falta es lo que la empresa no publica", () => {
    const NOT_FILED: Record<string, string[]> = { banco: ["cash", "debt", "interestExpense", "operatingIncome"], otras: ["interestExpense"] };
    // Renglones que solo van a los estados. Si aparece uno nuevo, la empresa cambió de etiqueta: mirarlo en us_concepts.ts.
    const NOT_IN_STATEMENTS: Record<string, string[]> = {
      AAPL: ["interestCost"], AMD: ["dividendsPaid"], AMZN: ["dividendsPaid", "shareRepurchases"], CVX: ["debtLong"], DIS: ["costOfRevenue", "grossProfit", "interestCost"],
      IBM: ["shareRepurchases"], INTC: ["dividendsPaid", "shareRepurchases"], JPM: ["costOfRevenue", "grossProfit", "interestCost", "currentAssets", "currentLiabilities", "debtLong"],
      LLY: ["interestCost"], MA: ["costOfRevenue", "grossProfit"], MCD: ["costOfRevenue", "grossProfit"], MELI: ["interestCost", "dividendsPaid"], NFLX: ["dividendsPaid"],
      ORCL: ["costOfRevenue", "grossProfit", "shareRepurchases"], PFE: ["shareRepurchases"], TSLA: ["dividendsPaid", "shareRepurchases", "debtLong"], UBER: ["costOfRevenue", "grossProfit", "dividendsPaid"],
    };
    for (const { company, points } of each) {
      const gaps = Object.entries(points.at(-1)!).flatMap(([key, value]) => (value === null ? [key] : []));
      const allowed = [...(company.model === "banco" ? NOT_FILED.banco : [...NOT_FILED.otras, ...(company.note?.includes("resultado operativo") ? ["operatingIncome"] : [])]), ...(NOT_IN_STATEMENTS[company.symbol] ?? [])];
      expect([company.symbol, gaps.filter((g) => !allowed.includes(g))]).toEqual([company.symbol, []]);
    }
  });

  it("son coherentes: el activo cubre al patrimonio y la caja, y nada tiene la escala corrida", () => {
    for (const { company, points } of each) {
      for (const p of points) {
        const at = `${company.symbol} ${p.closeISO}`;
        expect([at, p.assets! > p.equity! + p.minorityInterest!]).toEqual([at, true]);
        expect([at, (p.cash ?? 0) + p.shortInvestments! < p.assets!]).toEqual([at, true]);
        expect([at, p.preferredDividends! >= 0 && p.preferredDividends! < p.revenue!]).toEqual([at, true]);
        expect([at, p.shares === null || (p.shares > 40 && p.shares < 30_000)]).toEqual([at, true]);
      }
    }
  });

  it("los números son los que publicó cada empresa", () => {
    // De sus informes anuales. El operativo de Disney es ventas menos costos: 17.551 es la suma de sus segmentos.
    expect(FILE.companies.DIS.find((p) => p.closeISO === "2025-09-27")).toMatchObject({ revenue: 94425, operatingIncome: 13832 });
    expect(FILE.companies.AAPL.find((p) => p.closeISO === "2025-09-27")).toMatchObject({ revenue: 416161, netIncome: 112010, operatingIncome: 133050, assets: 359241, equity: 73733 });
    expect(FILE.companies.MSFT.find((p) => p.closeISO === "2025-06-30")).toMatchObject({ revenue: 281724, netIncome: 101832, operatingIncome: 128528 });
    expect(FILE.companies.KO.find((p) => p.closeISO === "2024-12-31")).toMatchObject({ revenue: 47061, netIncome: 10631 });
  });
});

describe("splits entre el balance y hoy", () => {
  it("multiplica las acciones por el split de la empresa", () => {
    expect(sharesFactor("NFLX", "2025-10-15", "2025-11-14")).toBe(1);
    expect(sharesFactor("NFLX", "2025-10-15", "2025-11-17")).toBeCloseTo(10);
    expect(sharesFactor("NFLX", "2025-12-31", "2026-12-28")).toBe(1);
  });

  it("también cuando el programa lo compensó en el ratio, y un cambio de ratio solo no cuenta", () => {
    const term = (from: string | null, cedears: number, offsetsSplit?: boolean) => ({ from, cedears, shares: 1, offsetsSplit, checkedISO: "2024-01-01", source: { name: "", url: "", asOf: "" } });
    expect(splitFactor([], [term(null, 20), term("2026-06-10", 2, true)], "2026-05-01", "2026-12-28")).toBe(10);
    expect(splitFactor([], [term(null, 20), term("2026-06-10", 60)], "2026-05-01", "2026-12-28")).toBe(1);
  });
});
