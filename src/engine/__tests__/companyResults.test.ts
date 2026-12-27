import { describe, expect, it } from "vitest";
import { nextBalance } from "@/engine/calendar/balanceDeadline";
import { returnOnEquityPct } from "@/engine/equity/bankMetrics";
import { bondYieldRange } from "@/engine/equity/bondYields";
import { companyResults, trailingSeries } from "@/engine/equity/companyResults";
import { companyTimeline } from "@/engine/equity/companyTimeline";
import type { FundamentalBase, FundamentalPoint, Fundamentals } from "@/engine/equity/fundamentals";
import type { CompanyEvent } from "@/types/equity";
import type { CorporateBondRow } from "@/types/turbonos";

const point = (closeISO: string, values: Partial<FundamentalPoint> = {}, base: FundamentalBase = "ARS"): FundamentalPoint => ({
  closeISO, base, filing: { closeISO } as FundamentalPoint["filing"], capital: 100, revenue: 1000, operatingResult: 150, ebitda: 200, netIncome: 100,
  netIncomeOwners: 100, operatingCashFlow: 120, assets: 4000, equity: 1000, minorityInterest: 0, equityOwners: 1000, debt: 500, liquidity: 100, netDebt: 400, ...values,
});
const company = (points: FundamentalPoint[], isBank = false): Fundamentals => ({
  issuer: { name: "X", sector: "S", cuit: "1", fiscalYearEndMonth: 12, inflationAdjusted: true, isBank },
  ipcMonth: "2026-11", points, latest: points.at(-1) ?? null,
});
const row = (data: Fundamentals, key: string, model: Parameters<typeof companyResults>[1] = "no_financiera") => companyResults(data, model).find((r) => r.key === key);

describe("resultados de 12 meses contra un año antes", () => {
  const data = company([
    point("2025-09-30", { revenue: 800, ebitda: 80, netIncomeOwners: -50, operatingCashFlow: 10 }),
    point("2026-09-30", { netIncomeOwners: 90, operatingCashFlow: 280, equityOwners: 800 }),
  ]);

  it("mide la variación en % y los márgenes en puntos", () => {
    expect(row(data, "revenue")).toMatchObject({ now: 1000, before: 800, change: { kind: "pct", value: 25 } });
    expect(row(data, "margin")).toMatchObject({ label: "Margen de EBITDA", now: 20, before: 10, change: { kind: "points", value: 10 } });
  });

  it("con un cambio de signo no hay porcentaje, y desde diez veces se dice cuántas", () => {
    expect(row(data, "netIncomeOwners")?.change).toEqual({ kind: "sign", text: "pasó a positivo" });
    expect(row(data, "operatingCashFlow")?.change).toEqual({ kind: "veces", value: 28 });
    const loss = company([point("2025-09-30", { netIncomeOwners: -5 }), point("2026-09-30", { netIncomeOwners: -9 })]);
    expect(row(loss, "netIncomeOwners")?.change).toEqual({ kind: "sign", text: "negativo en los dos" });
  });

  it("el ROE usa el patrimonio promedio y sin el año anterior queda sin dato", () => {
    expect(returnOnEquityPct(data)).toBeCloseTo((90 / 900) * 100);
    expect(row(data, "roe")).toMatchObject({ before: null, change: null });
    expect(returnOnEquityPct(company([point("2026-09-30")]))).toBeNull();
  });

  it("si cambió la moneda de sus cuentas no compara ni dibuja lo anterior", () => {
    const changed = company([point("2025-09-30"), point("2026-03-31", {}, "USD"), point("2026-06-30", {}, "USD"), point("2026-09-30", {}, "USD")]);
    expect(row(changed, "revenue")).toMatchObject({ before: null, change: null });
    expect(trailingSeries(changed, "no_financiera")[0].points.map((p) => p.closeISO)).toEqual(["2026-03-31", "2026-06-30", "2026-09-30"]);
  });

  it("cada tipo de empresa lleva sus renglones", () => {
    const keys = (model: Parameters<typeof companyResults>[1], isBank = false) => companyResults(company(data.points, isBank), model).map((r) => r.key);
    expect(keys("banco", true)).toEqual(["netIncomeOwners", "roe", "roa", "leverage"]);
    expect(keys("mercado")).toContain("operatingResult");
    expect(keys("inmobiliaria")).not.toContain("margin");
    expect(row(company([point("2026-09-30", { ebitda: null })]), "margin")).toMatchObject({ label: "Margen operativo", now: 15 });
  });

  it("la evolución empieza en el primer dato y pide tres", () => {
    const series = trailingSeries(company([point("2025-12-31", { revenue: null }), point("2026-03-31"), point("2026-06-30"), point("2026-09-30", { ebitda: 1 })]), "no_financiera");
    expect(series.map((s) => [s.key, s.points.length])).toEqual([["revenue", 3], ["ebitda", 4], ["netIncomeOwners", 4]]);
    expect(trailingSeries(data, "no_financiera")).toEqual([]);
  });

  it("la que todavía no vende no lleva el renglón ni el gráfico de ventas", () => {
    const none = { revenue: 0 };
    const starting = company([point("2025-09-30", none), point("2026-03-31", none), point("2026-06-30", none), point("2026-09-30", none)]);
    expect(companyResults(starting, "no_financiera").map((r) => r.key)).not.toContain("revenue");
    expect(trailingSeries(starting, "no_financiera").map((s) => s.key)).toEqual(["ebitda", "netIncomeOwners"]);
  });
});

describe("novedades, plazos y ONs", () => {
  it("junta balances y hechos por fecha, sin los balances anteriores al período", () => {
    const events: CompanyEvent[] = [
      { id: "1", kind: "fact", date: "2026-11-04", time: "09:00", title: "A", category: null, url: "u1" },
      { id: "2", kind: "dividend", date: "2026-05-05", time: null, title: "B", category: null, url: "u2" },
    ];
    const filing = (closeISO: string, filedISO: string) => ({ closeISO, filedISO, filingId: closeISO, url: "b" });
    const items = companyTimeline(events, [filing("2025-09-30", "2025-11-05"), filing("2026-09-30", "2026-11-10")], "2025-12-01");
    expect(items.map((i) => [i.kind, i.date])).toEqual([["balance", "2026-11-10"], ["fact", "2026-11-04"], ["dividend", "2026-05-05"]]);
  });

  it("el balance anual tiene 70 días y los demás 42, según el cierre de cada empresa", () => {
    expect(nextBalance("2026-09-30", 12)).toEqual({ closeISO: "2026-12-31", dueISO: "2027-03-11" });
    expect(nextBalance("2026-09-30", 6)).toEqual({ closeISO: "2026-12-31", dueISO: "2027-02-11" });
    expect(nextBalance("2026-12-31", 12)).toEqual({ closeISO: "2027-03-31", dueISO: "2027-05-12" });
  });

  it("el rango de TIR deja afuera las ONs sin precio y respeta la convención", () => {
    const on = (tea: number | null, sa: number | null) => ({ impliedTirTeaPct: tea, impliedTirSaPct: sa }) as CorporateBondRow;
    const rows = [on(7.5, 7.36), on(null, null), on(5, 4.94)];
    expect(bondYieldRange(rows, "tea")).toEqual({ low: 5, high: 7.5, count: 2 });
    expect(bondYieldRange(rows, "sa")).toEqual({ low: 4.94, high: 7.36, count: 2 });
    expect(bondYieldRange([on(null, null)], "tea")).toBeNull();
  });
});
