import { describe, expect, it } from "vitest";
import { buildFreeCashFlow, buildRoic, freeCashFlowOf } from "@/engine/equity/freeCashFlow";
import type { AccountDetail, AccountPoint, CompanyAccounts } from "@/engine/equity/fundamentals";

const detail = (over: Partial<AccountDetail> = {}): AccountDetail => ({
  grossProfit: null, financeCosts: null, currentAssets: null, currentLiabilities: null, debtShort: null, debtLong: null,
  capex: 300, interestInFinancing: 50, pretaxResult: 400, incomeTax: 100, ...over,
});
const point = (closeISO: string, over: Partial<AccountPoint> = {}): AccountPoint => ({
  closeISO, base: "USD", filing: { url: "" }, revenue: 2000, operatingResult: 500, ebitda: 700, netIncome: 300, netIncomeOwners: 300,
  operatingCashFlow: 600, assets: 5000, equity: 2000, minorityInterest: 0, equityOwners: 2000, debt: 1000, liquidity: 500, netDebt: 500, detail: detail(), ...over,
});
const company = (points: AccountPoint[], issuer: Partial<CompanyAccounts["issuer"]> = {}): CompanyAccounts => ({
  issuer: { name: "Empresa", isBank: false, ...issuer }, ipcMonth: "", points, latest: points.at(-1) ?? null,
});

describe("flujo de caja libre", () => {
  it("resta la inversión y los intereses que el flujo operativo no tiene", () => {
    const { now, yearBefore } = buildFreeCashFlow(company([point("2025-09-30", { operatingCashFlow: 400 }), point("2026-09-30")]), "no_financiera")!;
    expect(now).toMatchObject({ value: 250, capexToSalesPct: 15, marginPct: 12.5, gap: null });
    expect(yearBefore?.value).toBe(50);
  });

  it("sin alguno de los tres no hay número, y dice cuál falta", () => {
    expect(freeCashFlowOf({ operatingCashFlow: 600, capex: null, interestInFinancing: 0 })).toBeNull();
    expect(freeCashFlowOf({ operatingCashFlow: 600, capex: 0, interestInFinancing: undefined })).toBeNull();
    const gapWith = (over: Partial<AccountPoint>) => buildFreeCashFlow(company([point("2026-09-30", over)]), "no_financiera")!.now;
    expect(gapWith({ operatingCashFlow: null })).toMatchObject({ value: null, gap: "sin-operativo" });
    expect(gapWith({ detail: detail({ capex: null }) })).toMatchObject({ value: null, gap: "sin-inversion", capexToSalesPct: null });
    expect(gapWith({ detail: detail({ interestInFinancing: null }) })).toMatchObject({ value: null, gap: "sin-intereses", capexToSalesPct: 15 });
  });

  it("no se calcula donde la caja es de los clientes ni donde la empresa dice por qué no", () => {
    const data = company([point("2026-09-30")]);
    for (const model of ["banco", "aseguradora", "mercado"] as const) expect(buildFreeCashFlow(data, model)).toBeNull();
    expect(buildFreeCashFlow(company([point("2026-09-30")], { noFreeCashFlow: "Fondo inmobiliario." }), "no_financiera")).toBeNull();
  });

  it("la historia no mezcla pesos con dólares", () => {
    const { history, yearBefore } = buildFreeCashFlow(company([point("2025-09-30", { base: "ARS" }), point("2026-06-30"), point("2026-09-30")]), "no_financiera")!;
    expect(history.map((p) => p.closeISO)).toEqual(["2026-06-30", "2026-09-30"]);
    expect(yearBefore).toBeNull();
  });
});

describe("rendimiento del capital invertido", () => {
  const before = point("2025-09-30", { equity: 1500 });

  it("descuenta el impuesto y promedia el capital con el de un año antes", () => {
    const { now } = buildRoic(company([before, point("2026-09-30")]), "no_financiera")!;
    // Capital: (2.000 + 500 y 1.500 + 500) / 2 = 2.250. Impuesto: 25%.
    expect(now.investedCapital).toBe(2250);
    expect(now.preTaxPct).toBeCloseTo(22.22, 2);
    expect(now.roicPct).toBeCloseTo(16.67, 2);
    expect(now.gap).toBeNull();
  });

  it("si el impuesto no sirve de tasa, queda el de antes de impuestos", () => {
    for (const incomeTax of [-20, 250]) {
      const { now } = buildRoic(company([before, point("2026-09-30", { detail: detail({ incomeTax }) })]), "no_financiera")!;
      expect(now).toMatchObject({ roicPct: null, taxRatePct: null, gap: "sin-impuesto" });
      expect(now.preTaxPct).toBeCloseTo(22.22, 2);
    }
  });

  it("dice qué falta cuando no hay capital para dividir", () => {
    const gapOf = (points: AccountPoint[]) => buildRoic(company(points), "no_financiera")!.now.gap;
    expect(gapOf([point("2026-09-30")])).toBe("sin-capital");
    expect(gapOf([{ ...before, base: "ARS" }, point("2026-09-30")])).toBe("cambio-de-moneda");
    expect(gapOf([before, point("2026-09-30", { netDebt: -9000 })])).toBe("capital-negativo");
    expect(gapOf([before, point("2026-09-30", { operatingResult: null })])).toBe("sin-operativo");
    expect(buildRoic(company([before, point("2026-09-30")]), "banco")).toBeNull();
  });

  it("saca las participaciones de los dos cierres aunque se hayan leído solo del último", () => {
    const { now } = buildRoic(company([before, point("2026-09-30", { associates: 1000 })]), "no_financiera")!;
    expect(now.investedCapital).toBe(1250);
  });
});
