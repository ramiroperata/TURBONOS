import { describe, expect, it } from "vitest";
import { COMPANIES } from "@/data/credit/issuers";
import { buildBankMetrics, returnOnEquityPct } from "@/engine/equity/bankMetrics";
import { buildBankPro } from "@/engine/equity/bankPro";
import { buildDuPont } from "@/engine/equity/dupont";
import { capitalizationFactor, type AccountPoint, type CompanyAccounts, type EquityFiling } from "@/engine/equity/fundamentals";
import { buildPiotroski } from "@/engine/equity/piotroski";
import { buildShareTrend, buildSolvency, solvencyRows } from "@/engine/equity/solvency";
import { buildStatements, lineChangePct, periodYearBefore, singleQuarterFlow, statementsCsv } from "@/engine/equity/statements";
import { singleQuarter, type SecFact } from "@/engine/equity/usFundamentals";
import type { CreditIssuer, IssuerFiling } from "@/engine/issuerCredit";
import { companyDataOf, COMPANY_PAPERS, companyStatementsOf, type CompanyData } from "@/lib/equity/companyData";
import { statementSheets } from "@/lib/equity/statementSheets";
import { stockListing } from "@/lib/equity/catalog";
import { foreignCompanyOf, usCompanyOf } from "@/lib/equity/companies";
import { localShareCounts, usShareCounts } from "@/lib/equity/shareCounts";

const ALL = COMPANY_PAPERS.map((paper) => ({ ...paper, data: companyDataOf(paper), statements: companyStatementsOf(paper)?.statements ?? null }))
const statementsOf = (symbol: string) => ALL.find((p) => p.symbol === symbol)!.statements!;
const accountsOf = (data: CompanyData): CompanyAccounts | null => data.fundamentals ?? data.us;
const modelOf = ({ list, symbol }: (typeof ALL)[number]) => (list === "stocks" ? stockListing(symbol)!.model : usCompanyOf(list, symbol)!.model)!;
const COVERED = ALL.filter(({ data }) => accountsOf(data)?.latest);
const sharesOf = ({ symbol, data }: (typeof ALL)[number]) =>
  data.us ? usShareCounts(data.us, symbol, "2026-12-27") : data.fundamentals ? localShareCounts(data.fundamentals, stockListing(symbol)?.nominalValue ?? null) : [];

const point = (closeISO: string, values: Partial<AccountPoint> = {}): AccountPoint => ({
  closeISO, base: "ARS", filing: { url: "" }, revenue: 1000, operatingResult: 150, ebitda: 200, netIncome: 100, netIncomeOwners: 90, operatingCashFlow: 120,
  assets: 4000, equity: 1000, minorityInterest: 0, equityOwners: 1000, debt: 500, liquidity: 100, netDebt: 400,
  detail: { grossProfit: 400, financeCosts: 50, currentAssets: 800, currentLiabilities: 400, debtShort: 100, debtLong: 400 }, ...values,
});
const company = (points: AccountPoint[], isBank = false): CompanyAccounts => ({ issuer: { name: "X", isBank }, ipcMonth: "2026-11", points, latest: points.at(-1) ?? null });
const THREE_YEARS = ["2024-09-30", "2025-09-30", "2026-09-30"];

describe("F-09: identidad de DuPont", () => {
  it("margen por rotación por apalancamiento da el ROE en todas las empresas cargadas", () => {
    let measured = 0;
    for (const { symbol, data } of COVERED) {
      const accounts = accountsOf(data)!;
      const { value } = buildDuPont(accounts);
      if (!value) continue;
      measured++;
      expect(Math.abs(value.marginPct * value.turnover * value.leverage - value.roePct), symbol).toBeLessThan(0.05);
      expect(value.roePct, symbol).toBe(returnOnEquityPct(accounts));
    }
    expect(measured).toBeGreaterThan(40);
  });

  it("no se calcula en un banco, sin patrimonio positivo ni con dos monedas, y dice por qué", () => {
    expect(buildDuPont(company([point("2025-09-30"), point("2026-09-30")], true))).toEqual({ value: null, gap: "banco" });
    expect(buildDuPont(company([point("2025-09-30"), point("2026-09-30", { equityOwners: 0 })]))).toEqual({ value: null, gap: "patrimonio-negativo" });
    expect(buildDuPont(company([point("2025-09-30", { equityOwners: -1500 }), point("2026-09-30")]))).toEqual({ value: null, gap: "patrimonio-negativo" });
    expect(buildDuPont(company([point("2025-09-30"), point("2026-09-30", { base: "USD" })]))).toEqual({ value: null, gap: "cambio-de-moneda" });
    expect(buildDuPont(company([point("2026-09-30")]))).toEqual({ value: null, gap: "sin-anterior" });
  });
});

describe("F-10: bancos con la misma cuenta", () => {
  const banks = COVERED.filter((p) => p.list === "stocks" && modelOf(p) === "banco");

  it("margen, eficiencia y préstamos sobre depósitos salen de la planilla con una sola fórmula", () => {
    expect(banks.map((b) => b.symbol).sort()).toEqual(["BBAR", "BMA", "GGAL", "SUPV", "VALO"]);
    for (const { symbol, data } of banks) {
      const accounts = data.fundamentals!;
      const { latest, points } = accounts;
      const before = points.find((p) => p.closeISO === "2025-09-30");
      const { bank } = latest!.detail!;
      const { now } = buildBankPro(accounts)!;
      expect(now.loansToDepositsPct, symbol).toBeCloseTo((bank!.loans! / bank!.deposits!) * 100, 8);
      if (bank!.netInterest === null || !before?.assets) continue;
      expect(now.netInterestMarginPct, symbol).toBeCloseTo((bank!.netInterest / ((latest!.assets! + before.assets) / 2)) * 100, 8);
      expect(now.efficiencyPct, symbol).toBeCloseTo((bank!.expenses! / bank!.netOperatingIncome!) * 100, 8);
    }
  });

  it("Galicia: la cuenta a mano con los renglones de la planilla", () => {
    const statements = statementsOf("GGAL");
    const { fundamentals } = companyDataOf({ list: "stocks", symbol: "GGAL" });
    const { values: v } = statements.periods.ttm.find((p) => p.closeISO === "2026-09-30")!;
    const { now } = buildBankPro(fundamentals!)!;
    if (now.closeISO !== "2026-09-30") return;
    const spent = -(v.personnel! + v.adminExpenses! + v.depreciationExpense! + v.otherExpenses!);
    expect(now.efficiencyPct).toBeCloseTo((spent / v.netOperatingIncome!) * 100, 6);
    expect(v.revenue! + v.interestExpense! + v.feeIncome! + v.feeExpense! + v.otherBanking! + v.loanLosses!).toBeCloseTo(v.netOperatingIncome!, -1);
  });

  it("un banco no tiene EBITDA, deuda neta, cobertura ni controles de Piotroski", () => {
    for (const paper of COVERED.filter((p) => modelOf(p) === "banco")) {
      const accounts = accountsOf(paper.data)!;
      expect(buildSolvency(accounts, "banco"), paper.symbol).toBeNull();
      expect(solvencyRows(accounts, "banco"), paper.symbol).toEqual([]);
      expect(buildPiotroski(accounts, "banco", []), paper.symbol).toBeNull();
      expect(buildDuPont(accounts).gap, paper.symbol).toBe("banco");
      if (paper.list === "stocks") expect(accounts.points.every((p) => p.ebitda === null && p.netDebt === null), paper.symbol).toBe(true);
    }
    expect(buildBankPro(company([point("2026-09-30")]))).toBeNull();
    expect(buildBankMetrics(company([point("2026-09-30")]))).toBeNull();
  });
});

describe("F-11: trimestre suelto y cambio de moneda", () => {
  const ISSUER = { name: "X", sector: "S", cuit: "1", fiscalYearEndMonth: 12, inflationAdjusted: true } satisfies CreditIssuer;
  const filing = (closeISO: string, revenue: number, extra: Partial<IssuerFiling> = {}): IssuerFiling => ({
    closeISO, basis: "CONSOLIDADO", filingId: closeISO, filedISO: closeISO, url: "", fxClose: 1000, fxAverage: 1000, assets: 100, equity: 50, cash: 1, investments: 1, debtShort: 1, debtLong: 1,
    revenue, operatingResult: 1, ebitda: 1, financeCosts: 1, ...extra,
  });
  const IPC = { "2025-12": 80, "2026-03": 100, "2026-06": 110, "2026-09": 121 };
  // La misma venta real cada trimestre: 100 en pesos de marzo.
  const filings = [filing("2026-03-31", 100), filing("2026-06-30", 220), filing("2026-09-30", 363)];
  const byClose = new Map(filings.map((f) => [f.closeISO, f]));

  it("lleva el acumulado anterior a pesos del cierre antes de restar: sin crecimiento real, no hay crecimiento", () => {
    const quarters = filings.map((f) => singleQuarterFlow((x: IssuerFiling) => x.revenue, f, byClose, ISSUER, IPC)! / IPC[f.closeISO.slice(0, 7) as keyof typeof IPC]);
    expect(quarters[1]).toBeCloseTo(quarters[0], 10);
    expect(quarters[2]).toBeCloseTo(quarters[0], 10);
    // Restar sin reexpresar daría 143 en vez de 121 en pesos de septiembre.
    expect(singleQuarterFlow((x: IssuerFiling) => x.revenue, filings[2], byClose, ISSUER, IPC)).toBeCloseTo(121, 10);
  });

  it("en dólares resta cada acumulado a su tipo de cambio promedio", () => {
    const usd = [filing("2026-03-31", 1000, { fxAverage: 10 }), filing("2026-06-30", 2400, { fxAverage: 12 })];
    expect(singleQuarterFlow((x: IssuerFiling) => x.revenue, usd[1], new Map(usd.map((f) => [f.closeISO, f])), { ...ISSUER, inflationAdjusted: false }, IPC)).toBeCloseTo(100, 10);
  });

  it("no resta contra un balance que falta, de otra base ni de otra moneda", () => {
    const revenue = (x: IssuerFiling) => x.revenue;
    expect(singleQuarterFlow(revenue, filings[2], new Map([[filings[2].closeISO, filings[2]]]), ISSUER, IPC)).toBeNull();
    const individual = { ...filings[1], basis: "INDIVIDUAL" as const };
    expect(singleQuarterFlow(revenue, filings[2], new Map([[individual.closeISO, individual]]), ISSUER, IPC)).toBeNull();
    expect(singleQuarterFlow(revenue, filings[1], byClose, { ...ISSUER, inflationAdjusted: { untilISO: "2026-03-31" } }, IPC)).toBeNull();
  });

  it("los cuatro trimestres sueltos suman los 12 meses, en todas las empresas de la CNV", () => {
    for (const { symbol, data, statements } of ALL) {
      if (!statements || data.us) continue;
      const { quarter, ttm } = statements.periods;
      for (let i = 3; i < quarter.length; i++) {
        for (const key of ["revenue", "netIncome", "incomeTax", "recpam"] as const) {
          const parts = [0, 1, 2, 3].map((j) => quarter[i - j].values[key] ?? null);
          const total = ttm[i].values[key] ?? null;
          if (total === null || parts.some((p) => p === null) || quarter[i - 3].closeISO.slice(0, 4) < ttm[i].closeISO.slice(0, 4).replace(/\d$/, (d) => String(Number(d) - 1))) continue;
          const scale = Math.abs(ttm[i].values.revenue ?? 0);
          expect(Math.abs(parts.reduce<number>((a, b) => a + b!, 0) - total), `${symbol} ${ttm[i].closeISO} ${key}`).toBeLessThan(Math.max(1, scale * 0.01));
        }
      }
    }
  });

  it("Central Puerto corta en 2026: nada mezcla pesos con dólares", () => {
    const statements = statementsOf("CEPU");
    expect(statements.baseChangeISO).toBe("2026-03-31");
    for (const mode of ["ttm", "annual", "quarter"] as const) {
      for (const period of statements.periods[mode]) {
        expect(period.base).toBe(period.closeISO < "2026-01-01" ? "ARS" : "USD");
        const before = periodYearBefore(statements.periods[mode], period);
        if (before) expect(before.base).toBe(period.base);
      }
    }
    const [ttm, quarter] = [statements.periods.ttm, statements.periods.quarter].map((p) => p.find((x) => x.closeISO === "2026-09-30")!);
    expect(ttm).toMatchObject({ gap: "cambio-de-moneda", values: { revenue: null, netIncome: null } });
    expect(quarter.values.revenue).toBeGreaterThan(0);
    const old = statements.periods.quarter.find((p) => p.closeISO === "2025-09-30")!;
    expect(lineChangePct(quarter, old, "revenue")).toBeNull();
  });
});

describe("F-12: nueve controles sueltos", () => {
  it("devuelve nueve, con su cifra o el motivo de lo que falta, y sin puntaje", () => {
    let companies = 0;
    for (const paper of COVERED) {
      const checks = buildPiotroski(accountsOf(paper.data)!, modelOf(paper), sharesOf(paper));
      if (["banco", "mercado", "aseguradora"].includes(modelOf(paper))) {
        expect(checks, paper.symbol).toBeNull();
        continue;
      }
      companies++;
      expect(checks!.map((c) => c.id)).toEqual([
        "roaPositive", "ocfPositive", "deltaRoaPositive", "accrualsQuality", "lowerLeverage", "higherLiquidity", "noDilution", "higherGrossMargin", "higherAssetTurnover",
      ]);
      for (const check of checks!) {
        expect(Object.keys(check).sort()).toEqual(["comparisonText", "id", "label", "missingReason", "passed", "valueText"]);
        if (check.passed === null) expect(check.missingReason, `${paper.symbol} ${check.id}`).toBeTruthy();
        else expect([check.missingReason, typeof check.valueText], `${paper.symbol} ${check.id}`).toEqual([null, "string"]);
        expect(JSON.stringify(check)).not.toMatch(/\d\/9|fuerte|débil|barat|car[oa]\b/i);
      }
    }
    expect(companies).toBeGreaterThan(40);
  });

  it("cada uno mira su propio número", () => {
    const passed = (last: Partial<AccountPoint>, sharesM = 100) =>
      Object.fromEntries(
        buildPiotroski(company([...THREE_YEARS.slice(0, 2).map((d) => point(d)), point(THREE_YEARS[2], last)]), "no_financiera", [{ closeISO: "2025-09-30", sharesM: 100 }, { closeISO: "2026-09-30", sharesM }])!.map((c) => [c.id, c.passed])
      );
    const detail = point("").detail!;
    expect(passed({})).toMatchObject({ roaPositive: true, ocfPositive: true, deltaRoaPositive: false, accrualsQuality: true, lowerLeverage: false, higherLiquidity: false, noDilution: true, higherGrossMargin: false, higherAssetTurnover: false });
    expect(passed({ netIncome: 130 })).toMatchObject({ deltaRoaPositive: true, accrualsQuality: false });
    expect(passed({ detail: { ...detail, debtLong: 300, currentAssets: 900, grossProfit: 450 } })).toMatchObject({ lowerLeverage: true, higherLiquidity: true, higherGrossMargin: true });
    expect(passed({}, 110)).toMatchObject({ noDilution: false });
    expect(passed({ detail: { ...detail, grossProfit: null } })).toMatchObject({ higherGrossMargin: null, higherLiquidity: false });
  });
});

describe("solvencia y acciones en circulación", () => {
  it("cobertura, deuda y liquidez, con el motivo de lo que falta", () => {
    const solvency = buildSolvency(company([point("2026-09-30")]), "no_financiera");
    expect(solvency).toMatchObject({ ebitToFinanceCosts: 3, ebitdaToFinanceCosts: 4, netDebtToEbitda: 2, shortDebtPct: 20, workingCapital: 400, currentRatio: 2 });
    const noCosts = company([point("2026-09-30", { detail: { ...point("").detail!, financeCosts: 0 } })]);
    expect(buildSolvency(noCosts, "no_financiera")).toMatchObject({ ebitToFinanceCosts: null, ebitdaToFinanceCosts: null });
    expect(solvencyRows(noCosts, "no_financiera")[0].missing).toContain("costos financieros");
  });

  it("la cobertura del EBITDA es la misma de la ficha del emisor", () => {
    for (const { symbol, data } of ALL) {
      if (!data.fundamentals?.latest || !data.credit?.latest || data.fundamentals.issuer.isBank) continue;
      const own = buildSolvency(data.fundamentals, "no_financiera")!;
      const { ebitdaToFinanceCosts, netDebtToEbitda, shortDebtPct } = data.credit.latest;
      if (ebitdaToFinanceCosts !== null) expect(own.ebitdaToFinanceCosts, symbol).toBeCloseTo(ebitdaToFinanceCosts, 8);
      if (netDebtToEbitda !== null) expect(own.netDebtToEbitda, symbol).toBeCloseTo(netDebtToEbitda, 8);
      if (shortDebtPct !== null && own.shortDebtPct !== null) expect(own.shortDebtPct, symbol).toBeCloseTo(shortDebtPct, 8);
    }
  });

  it("una capitalización no es una emisión, y una emisión sí", () => {
    const equity = (closeISO: string, capital: number, capitalAdjustment: number) => ({ closeISO, filingId: closeISO, capital, lines: { capitalAdjustment } }) as EquityFiling;
    const ipc = { "2024-03": 100, "2024-06": 110 };
    // 100 de capital y 900 de ajuste en marzo son 1.100 en junio: 500 de capital y 600 de ajuste.
    expect(capitalizationFactor(equity("2024-03-31", 100, 900), equity("2024-06-30", 500, 600), ipc)).toBe(5);
    expect(capitalizationFactor(equity("2024-03-31", 100, 900), equity("2024-06-30", 500, 1000), ipc)).toBe(1);
    expect(capitalizationFactor(equity("2024-03-31", 100, 900), equity("2024-06-30", 500, 1000), ipc, [5])).toBe(5);
  });

  it("sin splits ni capitalizaciones, las series no saltan", () => {
    const trend = (symbol: string) => buildShareTrend(sharesOf(ALL.find((p) => p.symbol === symbol)!));
    for (const symbol of ["BYMA", "MIRG", "COME", "NVDA", "AVGO", "NFLX", "WMT"]) {
      const { points } = trend(symbol);
      for (let i = 1; i < points.length; i++) expect(Math.abs(points[i].sharesM / points[i - 1].sharesM - 1), `${symbol} ${points[i].closeISO}`).toBeLessThan(0.1);
    }
    expect(trend("AAPL").direction).toBe("recompra");
    expect(trend("CRES").direction).toBe("emision");
  });
});

describe("los estados de cada empresa", () => {
  it("los renglones suman sus totales", () => {
    for (const { symbol, statements } of ALL) {
      if (!statements) continue;
      const { template, periods } = statements;
      for (const { closeISO, values: v } of periods.quarter) {
        const near = (sum: number | null, total: number | null | undefined) =>
          sum === null || total == null || expect(Math.abs(sum - total), `${symbol} ${closeISO}`).toBeLessThan(Math.max(1, Math.abs(v.assets ?? 0) * 0.005));
        const add = (...values: Array<number | null | undefined>) => (values.some((x) => x == null) ? null : values.reduce<number>((a, b) => a + b!, 0));
        near(add(v.revenue, v.costOfSales), v.grossProfit);
        near(add(v.liabilities, v.equityOwners, v.minorityInterest, template === "sec" ? v.preferredEquity : 0), v.assets);
        if (template !== "empresa") continue;
        near(add(v.grossProfit, v.adminExpenses, v.sellingExpenses, v.otherOperating, v.depreciationExpense), v.operatingResult);
        near(add(v.operatingResult, v.financeIncome, v.financeExpense, v.recpam, v.otherFinancial), v.pretaxResult);
        near(add(v.pretaxResult, v.incomeTax, v.discontinued), v.netIncome);
        near(add(v.currentAssets, v.longAssets), v.assets);
        near(add(v.debtShort, v.otherCurrentLiabilities, v.debtLong, v.otherLongLiabilities), v.liabilities);
      }
    }
  });

  it("toda acción cubierta y todo CEDEAR con balances los tienen", () => {
    // Cotizan o presentan 10-Q hace poco: tienen menos cierres.
    const RECENT = new Set(["CLS", "CRWV", "IREN", "KEEL", "LAC", "SATL", "SHOP", "SNDK", "TLN"]);
    // De las de otros países Yahoo trae cuatro ejercicios y los últimos trimestres.
    const least = (symbol: string) => (RECENT.has(symbol) || foreignCompanyOf("cedears", symbol) ? 4 : 9);
    for (const { symbol, statements } of COVERED) expect(statements?.periods.ttm.length, symbol).toBeGreaterThanOrEqual(least(symbol));
    expect(buildStatements(COMPANIES[0], [], [], {})).toBeNull();
  });

  it("el CSV lleva cada cierre con su moneda, y lo que falta va vacío", () => {
    const statements = statementsOf("CEPU");
    const csv = statementsCsv(statements, "ttm", "CEPU", "CNV");
    const rows = csv.replace("\uFEFF", "").split("\r\n").map((r) => r.split(","));
    const column = rows[0].indexOf("2026-09-30");
    expect([rows[2][column], rows[2][column - 3]]).toEqual(["millones de USD", expect.stringMatching(/^millones de ARS de \d{4}-\d{2}$/)]);
    expect(rows.find((r) => r[1] === "Ventas")![column]).toBe("");
  });

  it("el Excel lleva una hoja por período, con los importes como números", () => {
    const sheets = statementSheets(statementsOf("GGAL"), "GGAL", "CNV");
    expect(sheets.map((s) => s.name)).toEqual(["12 meses", "Ejercicios", "Trimestres"]);
    const net = sheets[0].rows.find((r) => r[1].value === "Resultado neto")!;
    expect(net.at(-1)).toMatchObject({ format: "decimal", value: expect.any(Number) });
    expect(sheets.every((s) => s.rows.every((r) => r.length === s.widths.length))).toBe(true);
  });
});

describe("trimestre suelto de la SEC", () => {
  const fact = (start: string, end: string, value: number, filedISO = end): SecFact => ({ start, end, value, accession: "", form: "", filedISO });

  it("usa el publicado, y si no, resta dos acumulados del mismo ejercicio", () => {
    expect(singleQuarter([fact("2026-04-01", "2026-06-30", 30), fact("2026-01-01", "2026-06-30", 50)], "2026-06-30")).toBe(30);
    expect(singleQuarter([fact("2026-01-01", "2026-03-31", 20), fact("2026-01-01", "2026-06-30", 50)], "2026-06-30")).toBe(30);
    expect(singleQuarter([fact("2025-01-01", "2025-12-31", 100), fact("2025-01-01", "2025-09-30", 70)], "2025-12-31")).toBe(30);
    expect(singleQuarter([fact("2025-01-01", "2025-12-31", 100)], "2025-12-31")).toBeNull();
  });
});
