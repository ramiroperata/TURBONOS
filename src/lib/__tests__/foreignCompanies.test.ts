import { describe, expect, it } from "vitest";
import { FOREIGN_COMPANIES } from "@/data/equity/foreign_companies";
import data from "@/data/equity/foreign_financials.json";
import readingsData from "@/data/equity/foreign_readings.json";
import { US_COMPANIES } from "@/data/equity/us_companies";
import { daysBetween } from "@/engine/calendar/dates";
import type { ForeignFinancialsFile } from "@/engine/equity/foreignFundamentals";
import { newYorkSymbol } from "@/lib/equity/cedears";
import { foreignCompanyOf, hasValuationHistory, isCovered, usCompanyOf } from "@/lib/equity/companies";
import { companyDataOf, companyStatementsOf } from "@/lib/equity/companyData";
import { annualFilings, joinYahooAccounts, officialReader, parseYahooAccounts, parseYahooRates, type ForeignReadingsFile } from "@/lib/equity/foreignFacts";
import { valuationHistoryOf } from "@/lib/equity/valuationHistory";

const FILE = data as unknown as ForeignFinancialsFile;
const { readings } = readingsData as unknown as ForeignReadingsFile;

describe("empresas de afuera de EE.UU. con CEDEAR", () => {
  it("cada CEDEAR lleva a una sola empresa, con su balance y su control", () => {
    for (const { cedear, symbol } of FOREIGN_COMPANIES) expect([cedear, newYorkSymbol(cedear)]).toEqual([cedear, symbol]);
    const symbols = FOREIGN_COMPANIES.map((c) => c.symbol);
    expect(new Set([...symbols, ...US_COMPANIES.map((c) => c.symbol)]).size).toBe(symbols.length + US_COMPANIES.length);
    expect(Object.keys(FILE.companies).sort()).toEqual([...symbols].sort());
    expect(Object.keys(FILE.checks).sort()).toEqual([...symbols].sort());
    expect(readings.filter((r) => !symbols.includes(r.symbol))).toEqual([]);
  });

  it("se controlan contra un balance anual de menos de dos años, con su enlace", () => {
    for (const [symbol, check] of Object.entries(FILE.checks)) {
      expect([symbol, /^(20-F|40-F)$/.test(check.form)]).toEqual([symbol, true]);
      expect(check.url).toMatch(/^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/\d+\//);
      expect([symbol, daysBetween(check.closeISO, FILE._metadata.updatedISO) < 760]).toEqual([symbol, true]);
    }
  });

  it("el último cierre trae activo, patrimonio, resultado y acciones, con la fecha de cada uno", () => {
    for (const { symbol } of FOREIGN_COMPANIES) {
      const points = FILE.companies[symbol];
      const last = points.at(-1)!;
      expect([symbol, last.assets !== null, last.equity !== null, last.netIncome !== null, last.shares !== null]).toEqual([symbol, true, true, true, true]);
      expect([symbol, last.sharesAsOfISO! <= last.closeISO]).toEqual([symbol, true]);
      // Las que informan por semestre llegan a junio o a marzo.
      expect([symbol, daysBetween(last.closeISO, FILE._metadata.updatedISO) < 300]).toEqual([symbol, true]);
      points.slice(1).forEach((p, i) => expect(p.closeISO > points[i].closeISO).toBe(true));
    }
  });
});

describe("en la ficha", () => {
  it("entran con las cuentas de siempre y dicen de dónde salen", () => {
    for (const { cedear } of FOREIGN_COMPANIES) {
      expect(isCovered("cedears", cedear)).toBe(true);
      const { us } = companyDataOf({ list: "cedears", symbol: cedear });
      expect([cedear, us?.foreign?.closeISO !== undefined, us?.nextBalance]).toEqual([cedear, true, null]);
    }
    expect(companyDataOf({ list: "cedears", symbol: "AAPL" }).us?.foreign).toBeNull();
    expect(foreignCompanyOf("cedears", "AAPL")).toBeNull();
    expect(usCompanyOf("cedears", "TSM")?.name).toBe(foreignCompanyOf("cedears", "TSM")?.name);
  });

  it("no tienen historia de múltiplos, y las de EE.UU. sí", () => {
    expect(hasValuationHistory("cedears", "TSM")).toBe(false);
    expect(valuationHistoryOf({ list: "cedears", symbol: "TSM" })).toBeNull();
    expect(hasValuationHistory("cedears", "AAPL")).toBe(true);
    expect(hasValuationHistory("cedears", "SPY")).toBe(false);
  });
});

describe("lectura de Yahoo y de la SEC", () => {
  const row = (asOfDate: string, raw: number, currencyCode = "USD") => ({ asOfDate, currencyCode, reportedValue: { raw } });
  const answer = (period: string, rows: Record<string, unknown[]>) => ({ timeseries: { result: Object.entries(rows).map(([k, v]) => ({ [period + k]: v })) } });

  it("si la empresa cambió de moneda, deja afuera la vieja", () => {
    const parsed = parseYahooAccounts(answer("annual", { NetIncome: [row("2024-12-31", 9, "RUB"), row("2025-12-31", 5)], TotalAssets: [row("2024-12-31", 90, "RUB"), row("2025-12-31", 50)] }), "annual");
    expect(parsed).toEqual({ currency: "USD", values: { NetIncome: { "2025-12-31": 5 }, TotalAssets: { "2025-12-31": 50 } } });
    const other = { currency: "EUR", values: {} };
    expect(() => joinYahooAccounts({ annual: parsed, quarterly: other, trailing: { currency: null, values: {} } })).toThrow("una sola moneda");
    expect(() => parseYahooAccounts({}, "annual")).toThrow();
  });

  it("el dólar de cada rueda, sin los días vacíos", () => {
    expect(parseYahooRates({ chart: { result: [{ timestamp: [1767139200, 1767225600], indicators: { quote: [{ close: [5.5, null] }] } }] } })).toEqual([["2025-12-31", 5.5]]);
  });

  it("del balance anual toma el año completo, y lo leído a mano manda", () => {
    const units = { BRL: [{ start: "2025-01-01", end: "2025-12-31", val: 7 }, { start: "2025-10-01", end: "2025-12-31", val: 2 }] };
    const facts = { facts: { "ifrs-full": { ProfitLoss: { units } } } };
    expect(officialReader(facts, "BRL", [])("ProfitLoss", "2025-12-31")).toEqual([7]);
    const reading = { symbol: "X", closeISO: "2025-12-31", form: "20-F", url: "", values: { ProfitLoss: 8 } };
    expect(officialReader(facts, "BRL", [reading])("ProfitLoss", "2025-12-31")).toEqual([8e6]);
    expect(officialReader(null, "BRL", [])("ProfitLoss", "2025-12-31")).toEqual([]);
  });

  it("de las presentaciones, solo los balances anuales", () => {
    const recent = { form: ["6-K", "20-F"], reportDate: ["2026-06-30", "2025-12-31"], filingDate: ["2026-08-01", "2026-03-10"], accessionNumber: ["0001-26-1", "0001-26-2"], primaryDocument: ["a.htm", "b.htm"] };
    const found = annualFilings({ filings: { recent } }, 99);
    expect([...found.keys()]).toEqual(["2025-12-31"]);
    expect(found.get("2025-12-31")).toMatchObject({ form: "20-F", filedISO: "2026-03-10" });
  });
});

it("los estados por ejercicio de una de afuera traen todos los balances anuales", () => {
  const { annual } = companyStatementsOf({ list: "cedears", symbol: "TSM" })!.statements.periods;
  expect(annual.map((p) => p.closeISO)).toEqual(expect.arrayContaining(["2023-12-31", "2024-12-31", "2025-12-31"]));
  expect(annual.every((p) => p.closeISO.endsWith("12-31"))).toBe(true);
});
