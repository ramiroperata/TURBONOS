import type { EquityModel } from "@/types/equityData";
import { asOfYearBefore, buildBankMetrics, returnOnEquityPct } from "./bankMetrics";
import { fundamentalYearBefore, yearGrowthPct, type AccountPoint, type CompanyAccounts, type FlowKey } from "./fundamentals";

/**
 * Los resultados de 12 meses de una empresa, contra un año antes. En las que ajustan por inflación todo está en
 * pesos del mismo mes, así que la variación es real; en las que miden en dólares, es en dólares.
 */

/** Cómo cambió un renglón. `sign`: pasó de positivo a negativo o al revés, y un porcentaje no diría nada. */
export type ResultChange =
  | { kind: "pct"; value: number }
  | { kind: "points"; value: number }
  | { kind: "veces"; value: number }
  | { kind: "sign"; text: string }
  | null;

export interface ResultRow {
  key: string;
  label: string;
  /** Importe en millones en la base de la empresa, un porcentaje o una cantidad de veces. */
  unit: "amount" | "pct" | "times";
  now: number | null;
  before: number | null;
  change: ResultChange;
}

const FLOW_LABEL: Record<FlowKey, string> = {
  revenue: "Ventas",
  ebitda: "EBITDA",
  operatingResult: "Resultado operativo",
  netIncomeOwners: "Resultado de los accionistas",
  operatingCashFlow: "Flujo de las operaciones",
};

/** Desde diez veces, el porcentaje ya no se lee. */
const TIMES_FROM = 10;

function flowChange(data: CompanyAccounts, key: FlowKey): ResultChange {
  const now = data.latest?.[key] ?? null;
  const before = fundamentalYearBefore(data)?.[key] ?? null;
  if (now === null || before === null) return null;
  const pct = yearGrowthPct(data, key);
  if (pct === null) {
    return { kind: "sign", text: now > 0 ? "pasó a positivo" : before > 0 ? "pasó a negativo" : "negativo en los dos" };
  }
  return pct >= (TIMES_FROM - 1) * 100 ? { kind: "veces", value: pct / 100 + 1 } : { kind: "pct", value: pct };
}

const pointsChange = (now: number | null, before: number | null): ResultChange => (now === null || before === null ? null : { kind: "points", value: now - before });
const share = (part: number | null | undefined, whole: number | null | undefined) => (part == null || whole == null || whole <= 0 ? null : (part / whole) * 100);

/** Un resultado de 12 meses sobre las ventas, en %. */
export const marginPct = (point: AccountPoint | null, key: "ebitda" | "operatingResult"): number | null => share(point?.[key], point?.revenue);

/** El EBITDA que informa un mercado incluye lo que rinden sus inversiones: va el resultado operativo. También si no hay EBITDA. */
const profitKey = ({ latest }: CompanyAccounts, model: EquityModel): "ebitda" | "operatingResult" =>
  model === "mercado" || latest?.ebitda == null ? "operatingResult" : "ebitda";

export function companyResults(data: CompanyAccounts, model: EquityModel): ResultRow[] {
  const { latest } = data;
  if (!latest) return [];
  const before = fundamentalYearBefore(data);
  const past = asOfYearBefore(data);
  const flow = (key: FlowKey): ResultRow => ({ key, label: FLOW_LABEL[key], unit: "amount", now: latest[key], before: before?.[key] ?? null, change: flowChange(data, key) });
  const ratio = (key: string, label: string, now: number | null, then: number | null): ResultRow => ({ key, label, unit: "pct", now, before: then, change: pointsChange(now, then) });
  const roe = ratio("roe", "ROE", returnOnEquityPct(data), past && returnOnEquityPct(past));

  let rows: ResultRow[];
  if (model === "banco") {
    const [now, then] = [buildBankMetrics(data), past && buildBankMetrics(past)];
    rows = [
      flow("netIncomeOwners"),
      roe,
      ratio("roa", "ROA", now?.roaPct ?? null, then?.roaPct ?? null),
      { key: "leverage", label: "Activo / patrimonio", unit: "times", now: now?.leverage ?? null, before: then?.leverage ?? null, change: null },
    ];
  } else {
    const profit = profitKey(data, model);
    rows = [
      flow("revenue"),
      flow(profit),
      // El de una inmobiliaria suma el cambio de valor de sus inmuebles, que no es parte de las ventas.
      ...(model === "inmobiliaria" ? [] : [ratio("margin", profit === "ebitda" ? "Margen de EBITDA" : "Margen operativo", marginPct(latest, profit), marginPct(before, profit))]),
      flow("netIncomeOwners"),
      roe,
      flow("operatingCashFlow"),
    ];
  }
  // Dos ceros son un renglón que la empresa no tiene: las ventas de una que todavía no produce.
  return rows.filter((r) => (r.now !== null || r.before !== null) && !(r.now === 0 && !r.before));
}

export interface TrailingSeries {
  key: FlowKey;
  label: string;
  points: Array<{ closeISO: string; value: number | null }>;
}

const MIN_BARS = 3;

/**
 * Totales de 12 meses en cada cierre trimestral, para dibujar la evolución. Solo los de la base actual: antes de
 * cambiar de moneda funcional, los importes no se pueden comparar. Los que no llegan a tres puntos no van.
 */
export function trailingSeries(data: CompanyAccounts, model: EquityModel): TrailingSeries[] {
  const points = data.points.filter((p) => p.base === data.latest?.base);
  const keys: FlowKey[] = model === "banco" ? ["netIncomeOwners"] : ["revenue", profitKey(data, model), "netIncomeOwners"];
  return keys.flatMap((key) => {
    const from = points.findIndex((p) => p[key] !== null);
    const own = from < 0 ? [] : points.slice(from).map((p) => ({ closeISO: p.closeISO, value: p[key] }));
    // Una empresa que todavía no vende tiene ventas en cero: no hay evolución que dibujar.
    return own.filter((p) => p.value !== null).length < MIN_BARS || own.every((p) => !p.value) ? [] : [{ key, label: FLOW_LABEL[key], points: own }];
  });
}
