import { daysBetween } from "@/engine/calendar/dates";
import {
  isInflationAdjusted,
  trailingTwelveMonths,
  type CreditIssuer,
  type FlowFiling,
  type IssuerFiling,
} from "@/engine/issuerCredit";
import { freeCashFlowOf } from "./freeCashFlow";
import type { EquityFiling, FundamentalBase } from "./fundamentals";
import { STATEMENT_LINES, type LineKey, type LineSpec, type StatementLines, type StatementSection, type StatementTemplate } from "./statementLines";
import type { UsFundamentalPoint } from "./usFundamentals";

/**
 * Los estados contables completos, en tres formas: 12 meses, ejercicio y trimestre suelto.
 *
 * Todo va en la misma base que el resto de la ficha: pesos del último IPC en las que ajustan por inflación y dólares en
 * las demás. Los saldos del balance son los mismos en las tres formas: al cierre.
 */

export type StatementMode = "ttm" | "annual" | "quarter";

/** Por qué un período no trae resultados. */
export const PERIOD_GAPS = {
  "cambio-de-moneda": "Cambio de moneda funcional: el período junta trimestres en pesos y en dólares, y no se suman.",
  "falta-balance": "Falta algún balance para armar el período.",
} as const;
export type PeriodGap = keyof typeof PERIOD_GAPS;

export interface StatementPeriod {
  closeISO: string;
  base: FundamentalBase;
  url: string;
  values: Partial<Record<LineKey, number | null>>;
  gap?: PeriodGap;
}

export interface Statements {
  template: StatementTemplate;
  /** Mes del IPC al que están llevados los pesos. Vacío si todo está en dólares. */
  ipcMonth: string;
  /** Primer cierre en la moneda funcional nueva, si cambió. */
  baseChangeISO: string | null;
  /** Del más viejo al más nuevo. */
  periods: Record<StatementMode, StatementPeriod[]>;
}

const FLOW_SECTIONS: readonly StatementSection[] = ["resultados", "flujo"];
const keysOf = (template: StatementTemplate, sections: readonly StatementSection[]) =>
  sections.flatMap((s) => STATEMENT_LINES[template][s].map((l) => l.key));

/**
 * El trimestre solo, en pesos o dólares de su cierre: el acumulado menos el del trimestre anterior. En las que ajustan
 * por inflación el acumulado anterior está en pesos de tres meses antes, así que primero se reexpresa: sin eso, la
 * inflación aparece como crecimiento. null si falta el anterior, si es de otra base o si cambió la moneda funcional.
 */
export function singleQuarterFlow<F extends FlowFiling>(
  flow: (filing: F) => number | null,
  filing: F,
  byClose: ReadonlyMap<string, F>,
  issuer: Pick<CreditIssuer, "fiscalYearEndMonth" | "inflationAdjusted">,
  ipc: Readonly<Record<string, number>>
): number | null {
  const current = flow(filing);
  if (current === null) return null;
  const adjusted = isInflationAdjusted(issuer, filing.closeISO);
  const own = adjusted ? current : current / filing.fxAverage;
  const [year, month] = filing.closeISO.split("-").map(Number);
  if ((month - issuer.fiscalYearEndMonth + 12) % 12 === 3) return own;
  const before = byClose.get(new Date(Date.UTC(year, month - 3, 0)).toISOString().slice(0, 10));
  const accumulated = before && before.basis === filing.basis ? flow(before) : null;
  if (!before || accumulated === null || isInflationAdjusted(issuer, before.closeISO) !== adjusted) return null;
  if (!adjusted) return own - accumulated / before.fxAverage;
  const inflation = ipc[filing.closeISO.slice(0, 7)] / ipc[before.closeISO.slice(0, 7)];
  return Number.isFinite(inflation) ? own - accumulated * inflation : null;
}

type CompanyFiling = IssuerFiling & Partial<EquityFiling>;

const minus = (a: number | null | undefined, b: number | null | undefined) => (a == null || b == null ? null : a - b);

/** Cada renglón de un balance, en millones de pesos como se informó. */
function readLine(key: LineKey, f: CompanyFiling): number | null {
  const lines: StatementLines = f.lines ?? {};
  switch (key) {
    case "liabilities":
      return f.assets - f.equity;
    case "equityOwners":
      return minus(f.equity, f.minorityInterest);
    case "otherCurrentLiabilities":
      return minus(lines.currentLiabilities, f.debtShort);
    case "otherLongLiabilities":
      return minus(lines.longLiabilities, f.debtLong);
    case "discontinued": {
      const continuing = lines.pretaxResult === undefined || lines.incomeTax === undefined ? null : lines.pretaxResult + lines.incomeTax;
      const rest = minus(f.netIncome, continuing);
      // Menos de un millón de pesos es el redondeo de la resta.
      return rest !== null && Math.abs(rest) < 1 ? 0 : rest;
    }
    case "revenue":
    case "operatingResult":
    case "ebitda":
    case "netIncome":
    case "netIncomeOwners":
    case "cash":
    case "investments":
    case "assets":
    case "debtShort":
    case "debtLong":
    case "equity":
    case "minorityInterest":
    case "operatingCashFlow":
    case "investingCashFlow":
    case "financingCashFlow":
      return f[key] ?? null;
    // Se leen a mano de algunos balances: donde falta uno, el período queda sin dato.
    case "capex":
    case "interestInFinancing":
      return cost(f[key]);
    case "freeCashFlow":
      return freeCashFlowOf(f as Parameters<typeof freeCashFlowOf>[0]);
    case "dividendsPaid":
    case "shareRepurchases":
    case "preferredEquity":
      return null;
    default:
      return lines[key] ?? null;
  }
}

/** La planilla trae millones con un decimal: más no agrega nada y triplica lo que pesa la respuesta. */
const rounded = (value: number | null) => (value === null ? null : Math.round(value * 100) / 100);

/** Los estados de una empresa que presenta en la CNV. null si ningún balance trae los rubros. */
export function buildStatements(
  issuer: CreditIssuer,
  filings: readonly IssuerFiling[],
  extras: readonly EquityFiling[],
  ipc: Readonly<Record<string, number>>
): Statements | null {
  const extraById = new Map(extras.map((e) => [e.filingId, e]));
  const joined = filings
    .map((f): CompanyFiling => ({ ...f, ...extraById.get(f.filingId), closeISO: f.closeISO }))
    .sort((a, b) => a.closeISO.localeCompare(b.closeISO));
  if (!joined.some((f) => f.lines)) return null;
  const byClose = new Map(joined.map((f) => [f.closeISO, f]));
  const template: StatementTemplate = issuer.isBank ? "banco" : "empresa";
  const ipcMonth = Object.keys(ipc).sort().at(-1) ?? "";
  const baseOf = (closeISO: string): FundamentalBase => (isInflationAdjusted(issuer, closeISO) ? "ARS" : "USD");
  const changed = joined.find((f, i) => i > 0 && baseOf(f.closeISO) !== baseOf(joined[i - 1].closeISO));

  const periodOf = (filing: CompanyFiling, mode: StatementMode): StatementPeriod => {
    const base = baseOf(filing.closeISO);
    const toToday = ipc[ipcMonth] / ipc[filing.closeISO.slice(0, 7)];
    const values: StatementPeriod["values"] = {};
    for (const key of keysOf(template, ["balance"])) {
      const value = readLine(key, filing);
      values[key] = value === null ? null : base === "ARS" ? value * toToday : value / filing.fxClose;
    }
    const isYearEnd = Number(filing.closeISO.slice(5, 7)) === issuer.fiscalYearEndMonth;
    const crossesChange =
      mode === "ttm" && !isYearEnd && baseOf(filing.closeISO) !== baseOf(`${Number(filing.closeISO.slice(0, 4)) - 1}${filing.closeISO.slice(4)}`);
    const flows = keysOf(template, FLOW_SECTIONS);
    for (const key of flows) {
      const read = (f: CompanyFiling) => readLine(key, f);
      if (crossesChange) values[key] = null;
      else if (mode === "quarter") {
        const value = singleQuarterFlow(read, filing, byClose, issuer, ipc);
        values[key] = value === null ? null : base === "ARS" ? value * toToday : value;
      } else {
        const usd = trailingTwelveMonths(read, filing, byClose, issuer, ipc);
        values[key] = usd === null ? null : base === "ARS" ? usd * filing.fxClose * toToday : usd;
      }
    }
    for (const key of Object.keys(values) as LineKey[]) values[key] = rounded(values[key] ?? null);
    const gap: PeriodGap | null = crossesChange ? "cambio-de-moneda" : flows.every((key) => values[key] == null) ? "falta-balance" : null;
    return { closeISO: filing.closeISO, base, url: filing.url, values, ...(gap && { gap }) };
  };
  return {
    template,
    ipcMonth: joined.some((f) => baseOf(f.closeISO) === "ARS") ? ipcMonth : "",
    baseChangeISO: changed?.closeISO ?? null,
    periods: {
      ttm: joined.map((f) => periodOf(f, "ttm")),
      annual: joined.filter((f) => Number(f.closeISO.slice(5, 7)) === issuer.fiscalYearEndMonth).map((f) => periodOf(f, "annual")),
      quarter: joined.map((f) => periodOf(f, "quarter")),
    },
  };
}

/** Los costos se guardan en positivo y acá van restando, como en el resto de los estados. */
const cost = (value: number | null | undefined) => (value == null ? null : value === 0 ? 0 : -value);
const add = (a: number | null | undefined, b: number | null | undefined) => (a == null || b == null ? null : a + b);

function usFlows(f: Partial<UsFundamentalPoint>, hasFreeCashFlow: boolean): StatementPeriod["values"] {
  // Con normas de EE.UU. los intereses van siempre en el flujo operativo, y el renglón no está.
  const interestInFinancing = f.interestInFinancing === undefined ? 0 : f.interestInFinancing;
  return {
    ...(hasFreeCashFlow && {
      capex: cost(f.capex),
      interestInFinancing: cost(interestInFinancing),
      freeCashFlow: freeCashFlowOf({ operatingCashFlow: f.operatingCashFlow, capex: f.capex, interestInFinancing }),
    }),
    revenue: f.revenue ?? null,
    costOfSales: cost(f.costOfRevenue),
    grossProfit: f.grossProfit ?? null,
    operatingResult: f.operatingIncome ?? null,
    financeExpense: cost(f.interestCost),
    pretaxResult: f.pretaxIncome ?? null,
    incomeTax: cost(f.incomeTax),
    netIncome: f.netIncome ?? null,
    netIncomeOwners: minus(f.netIncome, f.preferredDividends),
    ebitda: add(f.operatingIncome ?? add(f.pretaxIncome, f.interestExpense), f.depreciation),
    operatingCashFlow: f.operatingCashFlow ?? null,
    investingCashFlow: f.investingCashFlow ?? null,
    financingCashFlow: f.financingCashFlow ?? null,
    dividendsPaid: cost(f.dividendsPaid),
    shareRepurchases: cost(f.shareRepurchases),
  };
}

/** Los balances de un ejercicio: el de EE.UU., los de afuera y el que solo trae Yahoo. */
const IS_ANNUAL = /^(10-K|20-F|40-F|anual)$/;

/** Los estados de una empresa con CEDEAR, con lo que guarda `us_financials.json` o `foreign_financials.json`. */
export function buildUsStatements(points: readonly UsFundamentalPoint[], hasFreeCashFlow = true): Statements | null {
  if (!points.some((p) => p.quarter)) return null;
  const period = (p: UsFundamentalPoint, flows: Partial<UsFundamentalPoint>): StatementPeriod => {
    const values = {
      ...usFlows(flows, hasFreeCashFlow),
      cash: p.cash,
      investments: p.shortInvestments,
      currentAssets: p.currentAssets ?? null,
      longInvestments: p.longInvestments,
      assets: p.assets,
      currentLiabilities: p.currentLiabilities ?? null,
      debtShort: minus(p.debt, p.debtLong),
      debtLong: p.debtLong ?? null,
      liabilities: minus(minus(p.assets, p.equity), p.minorityInterest),
      preferredEquity: p.preferredEquity,
      equityOwners: minus(p.equity, p.preferredEquity),
      minorityInterest: p.minorityInterest,
    };
    return { closeISO: p.closeISO, base: "USD", url: p.url, values };
  };
  return {
    template: "sec",
    ipcMonth: "",
    baseChangeISO: null,
    periods: {
      ttm: points.map((p) => period(p, p)),
      annual: points.filter((p) => IS_ANNUAL.test(p.form)).map((p) => period(p, p)),
      quarter: points.map((p) => period(p, p.quarter ?? {})),
    },
  };
}

// ---------------------------------------------------------------------------
// Lectura de la tabla
// ---------------------------------------------------------------------------

/** Un ejercicio de 52 o 53 semanas no cierra siempre el mismo día. */
const CLOSE_TOLERANCE_DAYS = 10;

/** El mismo período de un año antes. null si no está o si la empresa cambió de moneda funcional. */
export function periodYearBefore(periods: readonly StatementPeriod[], period: StatementPeriod): StatementPeriod | null {
  const before = periods.find((p) => Math.abs(daysBetween(p.closeISO, period.closeISO) - 365) <= CLOSE_TOLERANCE_DAYS);
  return before && before.base === period.base ? before : null;
}

/** Variación interanual, en %. null si cambió la base, o si alguno de los dos es cero o cambió de signo. */
export function lineChangePct(period: StatementPeriod, before: StatementPeriod | null, key: LineKey): number | null {
  const [now, then] = [period.values[key] ?? null, before?.values[key] ?? null];
  if (!before || before.base !== period.base || now === null || then === null || now * then <= 0) return null;
  return (now / then - 1) * 100;
}

/** Los renglones con algo para mostrar en estos períodos: uno vacío o siempre en cero no va. */
export const linesWithData = (template: StatementTemplate, section: StatementSection, periods: readonly StatementPeriod[]): LineSpec[] =>
  STATEMENT_LINES[template][section].filter(({ key }) => periods.some((p) => Math.abs(p.values[key] ?? 0) >= 0.05));

const MODE_TEXT: Record<StatementMode, string> = { ttm: "12 meses", annual: "Ejercicio", quarter: "Trimestre" };
const SECTION_TEXT: Record<StatementSection, string> = { resultados: "Resultados", balance: "Balance", flujo: "Flujo de efectivo" };

/** Un renglón por fila y un cierre por columna. Primero, cuatro filas que dicen el cierre, el período, la moneda y la fuente. */
export function statementsTable({ template, ipcMonth, periods: all }: Statements, mode: StatementMode, company: string, source: string): (string | number | null)[][] {
  const periods = all[mode];
  const unit = (p: StatementPeriod) => (p.base === "USD" ? "millones de USD" : `millones de ARS de ${ipcMonth}`);
  return [
    ["Estado", company, ...periods.map((p) => p.closeISO)],
    ["", "Periodo", ...periods.map(() => MODE_TEXT[mode])],
    ["", "Moneda", ...periods.map(unit)],
    ["", "Fuente", ...periods.map((p) => p.url || source)],
    ...(["resultados", "balance", "flujo"] as const).flatMap((section) =>
      linesWithData(template, section, periods).map(({ key, label }) => [SECTION_TEXT[section], label, ...periods.map((p) => p.values[key] ?? null)])
    ),
  ];
}

const cell = (value: string | number | null) => {
  const text = typeof value === "number" ? value.toFixed(1) : (value ?? "");
  return /[",\r\n;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** Los tres estados en un CSV, con punto decimal. */
export const statementsCsv = (...table: Parameters<typeof statementsTable>): string =>
  `\uFEFF${statementsTable(...table).map((r) => r.map(cell).join(",")).join("\r\n")}`;
