import { describe, expect, it } from "vitest";
import { buildIssuerCredit, type CreditIssuer, type IssuerFiling } from "@/engine/issuerCredit";
import { buildBankMetrics } from "@/engine/equity/bankMetrics";
import { buildCapitalStructure } from "@/engine/equity/capitalStructure";
import { buildFundamentals, sharesOutstandingM, yearGrowthPct, type EquityFiling } from "@/engine/equity/fundamentals";
import { computeMultiples, marketCapIn, type MultipleInputs } from "@/engine/equity/multiples";

const DOLLAR: CreditIssuer = { name: "Prueba", sector: "Energía", cuit: "0", fiscalYearEndMonth: 12, inflationAdjusted: false };
const PESOS: CreditIssuer = { ...DOLLAR, inflationAdjusted: true };
const IPC = { "2024-09": 80, "2024-12": 90, "2025-09": 100, "2025-12": 110, "2026-09": 132, "2026-11": 138.6 };

const filing = (closeISO: string, over: Partial<IssuerFiling> = {}): IssuerFiling => ({
  closeISO,
  basis: "CONSOLIDADO",
  filingId: closeISO,
  filedISO: closeISO,
  url: `https://example.com/${closeISO}`,
  fxClose: 1000,
  fxAverage: 1000,
  assets: 1_000_000,
  equity: 400_000,
  cash: 50_000,
  investments: 50_000,
  debtShort: 100_000,
  debtLong: 300_000,
  revenue: null,
  operatingResult: null,
  ebitda: null,
  financeCosts: null,
  ...over,
});

const extra = (closeISO: string, over: Partial<EquityFiling> = {}): EquityFiling => ({
  closeISO,
  filingId: closeISO,
  capital: 1000,
  netIncome: null,
  netIncomeOwners: null,
  minorityInterest: 100_000,
  eps: null,
  operatingCashFlow: null,
  investingCashFlow: null,
  financingCashFlow: null,
  ...over,
});

describe("base de los fundamentales", () => {
  it("con ajuste por inflación, todo queda en pesos del último IPC publicado", () => {
    const filings = [filing("2025-09-30"), filing("2025-12-31"), filing("2026-09-30")];
    const extras = [
      extra("2025-09-30", { netIncomeOwners: 100 }),
      extra("2025-12-31", { netIncomeOwners: 154 }),
      extra("2026-09-30", { netIncomeOwners: 120 }),
    ];
    const { latest, ipcMonth } = buildFundamentals(PESOS, filings, extras, IPC);
    expect([latest!.base, ipcMonth]).toEqual(["ARS", "2026-11"]);
    // Último trimestre de 2025: 154 − 100 × 1,1 = 44, en pesos de septiembre 52,8. De septiembre a noviembre, 5%.
    expect(latest!.netIncomeOwners).toBeCloseTo((120 + 52.8) * 1.05, 8);
    expect(latest!.equityOwners).toBeCloseTo(300_000 * 1.05, 6);
    expect(latest!.netDebt).toBeCloseTo(300_000 * 1.05, 6);
  });

  it("con moneda funcional dólar, cada acumulado vuelve a dólares y no se toca con el IPC", () => {
    const { latest } = buildFundamentals(
      DOLLAR,
      [filing("2025-09-30", { fxAverage: 600 }), filing("2025-12-31", { fxAverage: 800 }), filing("2026-09-30")],
      [extra("2025-09-30", { netIncomeOwners: 60 }), extra("2025-12-31", { netIncomeOwners: 104 }), extra("2026-09-30", { netIncomeOwners: 120 })],
      IPC
    );
    expect(latest!.base).toBe("USD");
    expect(latest!.netIncomeOwners).toBeCloseTo(0.15, 10);
    expect(latest!.equityOwners).toBeCloseTo(300, 10);
  });

  it("la deuda neta y el EBITDA son los de la ficha de ONs", () => {
    const filings = [filing("2026-12-31", { ebitda: 200_000 })];
    const credit = buildIssuerCredit(DOLLAR, filings, IPC).latest!;
    const usd = buildFundamentals(DOLLAR, filings, [], IPC).latest!;
    expect([usd.debt, usd.netDebt, usd.ebitda]).toEqual([credit.debt, credit.netDebt, credit.ebitda]);
  });

  it("no combina el dato de la acción con otro balance del mismo cierre", () => {
    const { latest } = buildFundamentals(DOLLAR, [filing("2026-12-31")], [extra("2026-12-31", { filingId: "otro" })], IPC);
    expect([latest!.capital, latest!.equityOwners]).toEqual([null, null]);
  });

  it("el crecimiento es real en las que ajustan por inflación", () => {
    const year = (closeISO: string, revenue: number) => filing(closeISO, { revenue });
    const data = buildFundamentals(
      PESOS,
      [year("2024-09-30", 80), year("2024-12-31", 110), year("2025-09-30", 100), year("2025-12-31", 140), year("2026-09-30", 132)],
      [],
      IPC
    );
    // Hoy: 132 + (140 − 110) × 1,2 = 168 en pesos de sep-26. Hace un año: 100 + (110 − 90) × 100/90 = 122,2, que hoy son 161,3.
    expect(yearGrowthPct(data, "revenue")).toBeCloseTo((168 / ((100 + (20 * 100) / 90) * 1.32) - 1) * 100, 8);
  });
});

describe("cantidad de acciones y capitalización", () => {
  it("es el capital dividido por el valor nominal, que no siempre es 1", () => {
    expect(sharesOutstandingM(58.4, 0.1)).toBeCloseTo(584, 10);
    expect(sharesOutstandingM(null, 1)).toBeNull();
    expect(sharesOutstandingM(100, 0)).toBeNull();
  });

  it("un split no cambia la capitalización: baja el precio y baja el valor nominal", () => {
    const before = marketCapIn("ARS", { priceArs: 50_000, sharesM: sharesOutstandingM(3933, 10), ccl: null });
    const after = marketCapIn("ARS", { priceArs: 5_000, sharesM: sharesOutstandingM(3933, 1), ccl: null });
    expect(after).toBeCloseTo(before!, 6);
  });

  it("en dólares necesita el CCL", () => {
    expect(marketCapIn("USD", { priceArs: 2000, sharesM: 10, ccl: 1000 })).toBe(20);
    expect(marketCapIn("USD", { priceArs: 2000, sharesM: 10, ccl: null })).toBeNull();
  });
});

describe("múltiplos", () => {
  const inputs: MultipleInputs = { model: "no_financiera", marketCap: 1000, netIncomeOwners: 100, equityOwners: 500, minorityInterest: 50, netDebt: 250, ebitda: 260 };

  it("usa lo de los accionistas, y el valor empresa suma la parte de terceros", () => {
    const m = computeMultiples(inputs);
    expect([m.pe.value, m.pb.value, m.enterpriseValue, m.evEbitda.value, m.earningsYieldPct]).toEqual([10, 2, 1300, 5, 10]);
    expect([m.evEbitda.numerator, m.evEbitda.denominator]).toEqual([1300, 260]);
  });

  it("un banco nunca recibe valor empresa ni EV/EBITDA", () => {
    const m = computeMultiples({ ...inputs, model: "banco" });
    expect([m.enterpriseValue, m.evEbitda.value, m.evEbitda.gap]).toEqual([null, null, "no-aplica-banco"]);
    expect(m.pb.value).toBe(2);
  });

  it("sin la parte de terceros no hay P/B ni EV: no se supone que es cero", () => {
    const m = computeMultiples({ ...inputs, minorityInterest: null, equityOwners: null });
    expect([m.pb.gap, m.evEbitda.gap, m.enterpriseValue]).toEqual(["sin-terceros", "sin-terceros", null]);
  });

  it("con pérdida no hay P/E, y la utilidad sobre precio es negativa", () => {
    const m = computeMultiples({ ...inputs, netIncomeOwners: -20 });
    expect([m.pe.value, m.pe.gap, m.earningsYieldPct]).toEqual([null, "perdida", -2]);
  });
});

describe("estructura de capital", () => {
  it("lleva la fecha del balance, la del precio y el enlace", () => {
    const data = buildFundamentals(DOLLAR, [filing("2026-12-31", { ebitda: 200_000 })], [extra("2026-12-31", { netIncomeOwners: 90_000 })], IPC);
    const s = buildCapitalStructure(data, { model: "no_financiera", nominalValue: 1 }, { priceArs: 1500, priceISO: "2027-01-04", ccl: 1500 })!;
    expect(s).toMatchObject({ base: "USD", ipcMonth: null, closeISO: "2026-12-31", priceISO: "2027-01-04", filingUrl: "https://example.com/2026-12-31" });
    expect(s.marketCap).toBeCloseTo(1000, 10);
    expect(s.enterpriseValue).toBeCloseTo(1000 + 300 + 100, 10);
    expect(s.netDebtToEvPct).toBeCloseTo((300 / 1400) * 100, 10);
    expect(s.multiples.pe.value).toBeCloseTo(1000 / 90, 10);
  });
});

describe("bancos", () => {
  it("ROE y ROA sobre el promedio del año, en la misma moneda", () => {
    const filings = [filing("2025-12-31", { fxClose: 1100 }), filing("2026-12-31")];
    const extras = [extra("2025-12-31"), extra("2026-12-31", { netIncome: 30_000, netIncomeOwners: 24_000 })];
    const ipc = { "2025-12": 100, "2026-12": 120 };
    const metrics = buildBankMetrics(buildFundamentals({ ...PESOS, isBank: true }, filings, extras, ipc))!;
    // Patrimonio de los accionistas: 300.000 hoy y 300.000 × 1,2 hace un año.
    expect(metrics.roePct).toBeCloseTo((24_000 / 330_000) * 100, 8);
    expect(metrics.roaPct).toBeCloseTo((30_000 / 1_100_000) * 100, 8);
    expect(metrics.leverage).toBeCloseTo(2.5, 10);
    expect(buildBankMetrics(buildFundamentals(PESOS, filings, extras, ipc))).toBeNull();
  });
});
