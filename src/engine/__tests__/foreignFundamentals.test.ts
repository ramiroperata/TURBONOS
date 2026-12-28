import { describe, expect, it } from "vitest";
import { averageRate, buildForeignPoints, checkLines, checkShares, closingRate, type Rates, type ReadOfficial, type YahooAccounts } from "@/engine/equity/foreignFundamentals";

const DAY_MS = 86_400_000;
/** Un dólar vale 5 hasta fin de 2025 y 4 desde ahí. */
const RATES: Rates = Array.from({ length: 1100 }, (_, i) => {
  const iso = new Date(Date.parse("2024-01-01") + i * DAY_MS).toISOString().slice(0, 10);
  return [iso, iso <= "2025-12-31" ? 5 : 4] as const;
}).filter(([d]) => d <= "2026-09-30");

const Q = ["2025-09-30", "2025-12-31", "2026-03-31", "2026-06-30", "2026-09-30"];
const byClose = (dates: string[], values: number[]) => Object.fromEntries(dates.map((d, i) => [d, values[i]]));
const yahoo = (over: Partial<YahooAccounts> = {}): YahooAccounts => ({
  currency: "BRL",
  annual: {
    TotalAssets: byClose(["2024-12-31", "2025-12-31"], [900e6, 1000e6]),
    StockholdersEquity: byClose(["2024-12-31", "2025-12-31"], [450e6, 500e6]),
    NetIncome: byClose(["2024-12-31", "2025-12-31"], [80e6, 100e6]),
    OrdinarySharesNumber: byClose(["2024-12-31", "2025-12-31"], [60e6, 60e6]),
  },
  quarterly: {
    TotalAssets: byClose(Q, [950e6, 1000e6, 1020e6, 1050e6, 1100e6]),
    StockholdersEquity: byClose(Q, [480e6, 500e6, 520e6, 540e6, 560e6]),
    NetIncome: byClose(Q, [20e6, 30e6, 25e6, 25e6, 40e6]),
    OrdinarySharesNumber: byClose(Q.slice(0, 4), [60e6, 60e6, 60e6, 66e6]),
  },
  trailing: {},
  ...over,
});
const official: Record<string, number> = { Assets: 1000e6, EquityAttributableToOwnersOfParent: 500e6, ProfitLossAttributableToOwnersOfParent: 100e6, EntityCommonStockSharesOutstanding: 60e6 };
const read =
  (values: Record<string, number> = official): ReadOfficial =>
  (tag, closeISO) =>
    closeISO === "2025-12-31" && values[tag] !== undefined ? [values[tag]] : [];
const source = (_: string, isAnnual: boolean) => ({ form: isAnnual ? "20-F" : "trimestre", filedISO: "", url: "https://finance.yahoo.com/" });
const build = (accounts = yahoo(), values = official, terms = {}) => buildForeignPoints(accounts, checkLines(accounts, read(values)), RATES, { sharesPerPaper: 2, ...terms }, source);

describe("control contra el balance anual", () => {
  it("un renglón que no coincide, o que no se puede controlar, queda sin dato", () => {
    const right = checkLines(yahoo(), read());
    expect(right.assets?.closeISO).toBe("2025-12-31");
    expect(right.netIncome).toBeDefined();
    expect(right.debt).toBeUndefined();
    expect(checkLines(yahoo(), read({ ...official, Assets: 1020e6 })).assets).toBeUndefined();
    // Uno por ciento de redondeo no es otra cuenta.
    expect(checkLines(yahoo(), read({ ...official, Assets: 1005e6 })).assets).toBeDefined();
  });

  it("avisa cuando las acciones no son las del balance", () => {
    expect(checkShares(yahoo(), read())).toEqual({ isChecked: true, wrongCloses: [] });
    expect(checkShares(yahoo(), read({ EntityCommonStockSharesOutstanding: 30e6 }))).toEqual({ isChecked: false, wrongCloses: ["2025-12-31"] });
    expect(checkShares(yahoo(), read({ EntityCommonStockSharesOutstanding: 20e6 }), 3)).toEqual({ isChecked: true, wrongCloses: [] });
    expect(checkShares(yahoo(), read({}))).toEqual({ isChecked: false, wrongCloses: [] });
  });
});

describe("doce meses en dólares", () => {
  it("suma los cuatro trimestres al dólar promedio y pasa los saldos al del cierre", () => {
    const last = build().at(-1)!;
    expect(last.closeISO).toBe("2026-09-30");
    const perUsd = averageRate(RATES, "2026-09-30", 365)!;
    expect(perUsd).toBeGreaterThan(4);
    expect(perUsd).toBeLessThan(5);
    expect(last.netIncome).toBeCloseTo((30 + 25 + 25 + 40) / perUsd, 1);
    expect(last.quarter?.netIncome).toBe(10);
    expect([last.assets, last.equity]).toEqual([275, 140]);
    expect(last.revenue).toBeNull();
  });

  it("el ejercicio usa el dato anual, y sin los cuatro trimestres no hay 12 meses", () => {
    const points = build();
    expect(points.find((p) => p.closeISO === "2025-12-31")).toMatchObject({ netIncome: 20, form: "20-F" });
    expect(points.find((p) => p.closeISO === "2025-09-30")?.netIncome).toBeNull();
  });

  it("si ventas menos costo no da el resultado bruto, no va ninguno de los tres", () => {
    const sales = (gross: number) => {
      const { annual, quarterly } = yahoo();
      const [years, quarters]: Array<Record<string, Record<string, number>>> = [{ ...annual }, { ...quarterly }];
      const flow = (name: string, value: number) => {
        years[name] = { "2025-12-31": value * 4 };
        quarters[name] = byClose(Q, Q.map(() => value));
      };
      flow("OperatingRevenue", 100e6);
      flow("CostOfRevenue", 60e6);
      flow("GrossProfit", 40e6);
      quarters.GrossProfit["2026-09-30"] = gross;
      return build(yahoo({ annual: years, quarterly: quarters }), { ...official, Revenue: 400e6, CostOfSales: 240e6, GrossProfit: 160e6 }).at(-1)!;
    };
    expect(sales(40e6).quarter).toMatchObject({ revenue: 25, costOfRevenue: 15, grossProfit: 10 });
    expect(sales(40e6).revenue).toBeGreaterThan(80);
    expect(sales(20e6).quarter).toMatchObject({ revenue: null, costOfRevenue: null, grossProfit: null });
    expect(sales(20e6).revenue).toBeNull();
  });

  it("cuenta papeles de Nueva York, con la fecha de las últimas acciones publicadas", () => {
    const [june, last] = build().slice(-2);
    expect([june.shares, june.sharesAsOfISO]).toEqual([33, "2026-06-30"]);
    expect([last.shares, last.sharesAsOfISO]).toEqual([33, "2026-06-30"]);
    expect(build(yahoo(), official, { wrongShares: ["2025-12-31"] }).find((p) => p.closeISO === "2025-12-31")?.shares).toBeNull();
  });

  it("sin el dólar de esos días no inventa uno", () => {
    expect(closingRate(RATES, "2026-10-04")).toBe(4);
    expect(closingRate(RATES, "2026-11-30")).toBeNull();
    expect(averageRate(RATES, "2024-03-01", 365)).toBeNull();
  });
});
