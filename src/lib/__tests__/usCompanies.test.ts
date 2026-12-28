import { describe, expect, it } from "vitest";
import { US_COMPANIES } from "@/data/equity/us_companies";
import { US_CONCEPTS } from "@/data/equity/us_concepts";
import data from "@/data/equity/us_financials.json";
import { daysBetween } from "@/engine/calendar/dates";
import readingsData from "@/data/equity/us_readings.json";
import { readingAt, type UsFinancialsFile, type UsReadingsFile } from "@/engine/equity/usFundamentals";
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
    // Cotizan, se separaron de otra o presentan 10-Q hace menos de tres años: están todos los cierres que hay.
    const RECENT: Record<string, number> = { ALAB: 11, CRWV: 7, GEV: 11, HUT: 11, IREN: 6, KEEL: 4, LAC: 8, SATL: 8, SNDK: 8 };
    for (const { company, points } of each) {
      expect([company.symbol, points.length >= (RECENT[company.symbol] ?? 12)]).toEqual([company.symbol, true]);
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
    const FINANCIAL = ["cash", "debt", "interestExpense", "operatingIncome", "costOfRevenue", "grossProfit", "interestCost", "currentAssets", "currentLiabilities", "debtLong"];
    // Renglones que solo van a los estados. Si aparece uno nuevo, la empresa cambió de etiqueta: mirarlo en us_concepts.ts.
    const NOT_IN_STATEMENTS: Record<string, string[]> = {
      AAPL: ["interestCost"], AMD: ["dividendsPaid"], AMZN: ["dividendsPaid", "shareRepurchases"], CVX: ["debtLong"], DIS: ["costOfRevenue", "grossProfit", "interestCost"],
      IBM: ["shareRepurchases"], INTC: ["dividendsPaid", "shareRepurchases"],
      LLY: ["interestCost"], MA: ["costOfRevenue", "grossProfit"], MCD: ["costOfRevenue", "grossProfit"], MELI: ["interestCost", "dividendsPaid"], NFLX: ["dividendsPaid"],
      ORCL: ["costOfRevenue", "grossProfit", "shareRepurchases"], PFE: ["shareRepurchases"], TSLA: ["dividendsPaid", "shareRepurchases", "debtLong"], UBER: ["costOfRevenue", "grossProfit", "dividendsPaid"],
      ADBE: ["dividendsPaid"],
      ALAB: ["interestCost", "dividendsPaid", "shareRepurchases"],
      ANET: ["interestCost", "dividendsPaid"],
      ANF: ["costOfRevenue", "grossProfit", "interestCost", "dividendsPaid"],
      ASTS: ["costOfRevenue", "grossProfit", "dividendsPaid", "shareRepurchases"],
      BA: ["shareRepurchases"],
      "BRK.B": ["dividendsPaid", "shareRepurchases"],
      CAT: ["interestCost", "debt", "debtLong"],
      CEG: ["costOfRevenue", "grossProfit"],
      COIN: ["costOfRevenue", "grossProfit", "dividendsPaid"],
      CRWD: ["depreciation", "dividendsPaid", "shareRepurchases"],
      CRWV: ["costOfRevenue", "grossProfit", "dividendsPaid", "shareRepurchases", "debtLong"],
      CSCO: ["depreciation"],
      FSLR: ["dividendsPaid", "shareRepurchases"],
      GE: ["costOfRevenue", "grossProfit", "interestCost"],
      GEV: ["interestCost"],
      HIMS: ["interestCost", "dividendsPaid"],
      HUT: ["dividendsPaid", "shareRepurchases", "debtLong"],
      IREN: ["costOfRevenue", "grossProfit", "dividendsPaid", "shareRepurchases"],
      KEEL: ["financingCashFlow", "dividendsPaid", "shareRepurchases"],
      LAC: ["depreciation", "pretaxIncome", "costOfRevenue", "grossProfit", "incomeTax", "interestCost", "dividendsPaid", "shareRepurchases", "debt", "debtLong"],
      MO: ["costOfRevenue", "grossProfit"],
      MP: ["costOfRevenue", "grossProfit", "dividendsPaid", "shareRepurchases"],
      MRNA: ["interestCost", "dividendsPaid", "shareRepurchases"],
      MSTR: ["interestCost", "dividendsPaid", "shareRepurchases"],
      NKE: ["interestCost"],
      NOW: ["interestCost", "dividendsPaid"],
      O: ["costOfRevenue", "grossProfit", "shareRepurchases", "currentAssets", "currentLiabilities", "debtLong"],
      PANW: ["interestCost", "dividendsPaid", "shareRepurchases"],
      PLTR: ["interestCost", "dividendsPaid", "shareRepurchases"],
      PYPL: ["costOfRevenue", "grossProfit"],
      RBLX: ["dividendsPaid", "shareRepurchases"],
      RGTI: ["incomeTax", "interestCost", "dividendsPaid", "shareRepurchases"],
      RIOT: ["costOfRevenue", "grossProfit", "interestCost", "dividendsPaid"],
      RKLB: ["dividendsPaid", "shareRepurchases", "debtLong"],
      SATL: ["costOfRevenue", "grossProfit", "interestCost", "dividendsPaid", "shareRepurchases"],
      SNDK: ["dividendsPaid"],
      V: ["costOfRevenue", "grossProfit"],
      VST: ["costOfRevenue", "grossProfit"],
      XOM: ["costOfRevenue", "grossProfit"],
    };
    for (const { company, points } of each) {
      const gaps = Object.entries(points.at(-1)!).flatMap(([key, value]) => (value === null ? [key] : []));
      const isFinancial = company.model === "banco" || company.model === "aseguradora";
      const allowed = [...(isFinancial ? FINANCIAL : ["interestExpense", ...(company.note?.match(/no publica resultado operativo/i) ? ["operatingIncome"] : [])]), ...(NOT_IN_STATEMENTS[company.symbol] ?? [])];
      expect([company.symbol, gaps.filter((g) => !allowed.includes(g))]).toEqual([company.symbol, []]);
    }
  });

  it("son coherentes: el activo cubre al patrimonio y la caja, y nada tiene la escala corrida", () => {
    for (const { company, points } of each) {
      for (const p of points) {
        const at = `${company.symbol} ${p.closeISO}`;
        expect([at, p.assets! > p.equity! + (p.minorityInterest ?? 0)]).toEqual([at, true]);
        expect([at, (p.cash ?? 0) + p.shortInvestments! < p.assets!]).toEqual([at, true]);
        // En General Electric, la resta de dos resultados redondeados da un millón de menos. Strategy paga más por sus preferidas de lo que vende: vive de emitir acciones para comprar bitcoins.
        expect([at, p.preferredDividends === null || p.preferredDividends >= -1 && (p.preferredDividends === 0 || p.revenue === null || p.preferredDividends! < p.revenue || company.symbol === "MSTR")]).toEqual([at, true]);
        expect([at, p.shares === null || (p.shares > 10 && p.shares < 30_000)]).toEqual([at, true]);
      }
    }
  });

  it("los números son los que publicó cada empresa", () => {
    // De sus informes anuales. El operativo de Disney es ventas menos costos: 17.551 es la suma de sus segmentos.
    expect(FILE.companies.DIS.find((p) => p.closeISO === "2025-09-27")).toMatchObject({ revenue: 94425, operatingIncome: 13832 });
    expect(FILE.companies.AAPL.find((p) => p.closeISO === "2025-09-27")).toMatchObject({ revenue: 416161, netIncome: 112010, operatingIncome: 133050, assets: 359241, equity: 73733 });
    expect(FILE.companies.MSFT.find((p) => p.closeISO === "2025-06-30")).toMatchObject({ revenue: 281724, netIncome: 101832, operatingIncome: 128528 });
    expect(FILE.companies.KO.find((p) => p.closeISO === "2024-12-31")).toMatchObject({ revenue: 47061, netIncome: 10631 });
    expect(FILE.companies.V.find((p) => p.closeISO === "2025-09-30")).toMatchObject({ revenue: 40000, netIncome: 20058, equity: 37909 });
    expect(FILE.companies.CAT.find((p) => p.closeISO === "2024-12-31")).toMatchObject({ revenue: 64809, netIncome: 10792 });
    expect(FILE.companies["BRK.B"].find((p) => p.closeISO === "2024-12-31")).toMatchObject({ netIncome: 88995, equity: 649368 });
    // En la convocatoria a la asamblea dice 1.300, redondeado.
    expect(FILE.companies.COIN.find((p) => p.closeISO === "2025-12-31")).toMatchObject({ netIncome: 1260.3 });
    // El patrimonio del balance: el estado de cambios suma después un ajuste contable por los bitcoins.
    expect(FILE.companies.MSTR.find((p) => p.closeISO === "2024-12-31")).toMatchObject({ equity: 18230, assets: 25843.7 });
  });
});

describe("lo que se lee a mano de cada presentación", () => {
  const { readings } = readingsData as UsReadingsFile;

  it("es de una empresa cargada, con período, enlace y un dato", () => {
    const symbols = new Set(US_COMPANIES.map((c) => c.symbol));
    for (const r of readings) {
      const at = `${r.symbol} ${r.fromISO}`;
      expect([at, symbols.has(r.symbol), r.fromISO <= r.toISO, r.url.startsWith("https://"), (r.shares ?? r.preferredEquity ?? 0) > 0]).toEqual([at, true, true, true, true]);
      if (r.sharesAsOfISO) expect([at, r.sharesAsOfISO > r.toISO]).toEqual([at, true]);
    }
  });

  it("no hay dos lecturas del mismo dato para un cierre", () => {
    readings.forEach((a, i) =>
      readings.slice(i + 1).forEach((b) => {
        const isSame = a.symbol === b.symbol && (a.shares === undefined) === (b.shares === undefined);
        expect([a.symbol, a.fromISO, b.fromISO, isSame && a.fromISO <= b.toISO && b.fromISO <= a.toISO]).toEqual([a.symbol, a.fromISO, b.fromISO, false]);
      })
    );
  });

  it("un cierre nuevo queda sin el dato hasta que se lea", () => {
    expect(readingAt(readings, "V", "2026-09-30")).toEqual({ shares: 1867, sharesAsOfISO: undefined, preferredEquity: undefined });
    expect(readingAt(readings, "V", "2026-12-31").shares).toBeUndefined();
    expect(last("BAC").preferredEquity).toBe(24996);
    // 480.476 clase A por 1.500, más 1.403.805.594 clase B.
    expect(last("BRK.B")).toMatchObject({ shares: 2124.52, sharesAsOfISO: "2026-10-28", sharesBasis: "tapa" });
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
