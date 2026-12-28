import { formatNumberAR, formatPct } from "@/lib/format";
import { formatMacroValue } from "@/lib/macro/formatMacro";
import type { EquityModel } from "@/types/equityData";
import { fundamentalYearBefore, type AccountPoint, type CompanyAccounts, type ShareCount } from "./fundamentals";
import { buildShareTrend, currentRatioOf } from "./solvency";

/**
 * Los nueve controles contables de Joseph Piotroski (2000), uno por uno y con la cifra que los decide.
 *
 * Van sueltos a propósito: no se suman ni se resumen en una etiqueta. Cada uno dice una cosa distinta y un puntaje
 * escondería cuál falla y cuál no se pudo medir.
 */
export type PiotroskiId =
  | "roaPositive"
  | "ocfPositive"
  | "deltaRoaPositive"
  | "accrualsQuality"
  | "lowerLeverage"
  | "higherLiquidity"
  | "noDilution"
  | "higherGrossMargin"
  | "higherAssetTurnover";

export interface PiotroskiCheck {
  id: PiotroskiId;
  label: string;
  /** null: no se puede medir, y `missingReason` dice por qué. */
  passed: boolean | null;
  valueText: string | null;
  /** Contra qué se compara. null si el control es solo del último período. */
  comparisonText: string | null;
  missingReason: string | null;
}

/** El capital se informa redondeado al millón: una diferencia menor no es una emisión. */
const SHARES_ROUNDING = 0.001;
const NO_YEAR = "Falta el balance de un año antes.";
const BASE_CHANGED = "Cambió la moneda funcional: el año anterior está en otra moneda.";

const ratio = (a: number | null | undefined, b: number | null | undefined, scale = 1) => (a == null || b == null || b <= 0 ? null : (a / b) * scale);

/** null en bancos y en empresas de mercado o seguros: su balance no tiene deuda, costo de ventas ni liquidez en este sentido. */
export function buildPiotroski(data: CompanyAccounts, model: EquityModel, shares: readonly ShareCount[]): PiotroskiCheck[] | null {
  const { latest, issuer } = data;
  if (!latest || issuer.isBank || model === "banco" || model === "mercado" || model === "aseguradora") return null;
  const before = fundamentalYearBefore(data);
  const start = before && fundamentalYearBefore({ ...data, latest: before });
  const noBefore = data.points.some((p) => p.base !== latest.base) ? BASE_CHANGED : NO_YEAR;

  /** Piotroski mide sobre el activo del comienzo del año; acá va el promedio, el mismo del ROA de la ficha. */
  const averageAssets = (point: AccountPoint, prior: AccountPoint | null) => (point.assets === null || prior?.assets == null ? null : (point.assets + prior.assets) / 2);
  const [assetsNow, assetsThen] = [averageAssets(latest, before), before && averageAssets(before, start)];

  const TEXT = {
    pct: (v: number) => formatPct(v, 1),
    veces: (v: number) => `${formatNumberAR(v, 2)}x`,
    acciones: (v: number) => `${formatNumberAR(v, 1)} M`,
    importe: (v: number) => formatMacroValue(v, latest.base === "USD" ? "USD_M" : "ARS_M"),
  };
  type Against = { value: number | null; of: string | null };
  const check = (
    id: PiotroskiId,
    label: string,
    unit: keyof typeof TEXT,
    now: number | null,
    against: Against,
    test: (now: number, then: number) => boolean,
    reasonNow: string,
    reasonAgainst: string
  ): PiotroskiCheck => ({
    id,
    label,
    passed: now === null || against.value === null ? null : test(now, against.value),
    valueText: now === null ? null : TEXT[unit](now),
    comparisonText: against.value === null || against.of === null ? null : `${against.of} ${TEXT[unit](against.value)}`,
    missingReason: now === null ? reasonNow : against.value === null ? reasonAgainst : null,
  });
  const zero: Against = { value: 0, of: null };
  const yearAgo = (value: number | null): Against => ({ value, of: "un año antes," });
  const above = (a: number, b: number) => a > b;

  const roaNow = ratio(latest.netIncome, assetsNow, 100);
  const roaThen = ratio(before?.netIncome, assetsThen, 100);
  const debtNow = ratio(latest.detail?.debtLong, assetsNow, 100);
  const debtThen = ratio(before?.detail?.debtLong, assetsThen, 100);
  const marginNow = ratio(latest.detail?.grossProfit, latest.revenue, 100);
  const marginThen = ratio(before?.detail?.grossProfit, before?.revenue, 100);
  const trend = buildShareTrend(shares);
  const sharesNow = trend.points.at(-1)?.sharesM ?? null;
  const sharesThen = sharesNow === null || trend.yearChangePct === null ? null : sharesNow / (1 + trend.yearChangePct / 100);

  const noFlow = "Falta algún balance para sumar los 12 meses.";
  const noAssets = before ? "Falta el resultado o el activo." : noBefore;
  /** Por qué falta una medida de un año antes que divide por el activo promedio. */
  const yearAgoGap = (flow: number | null | undefined) =>
    !before ? noBefore : flow == null ? "No se pueden sumar los 12 meses de un año antes." : "Falta el balance de dos años antes para promediar el activo.";
  return [
    check("roaPositive", "Gana plata sobre sus activos", "pct", roaNow, zero, above, noAssets, ""),
    check("ocfPositive", "La operación genera caja", "importe", latest.operatingCashFlow, zero, above, noFlow, ""),
    check("deltaRoaPositive", "El ROA subió", "pct", roaNow, yearAgo(roaThen), above, noAssets, yearAgoGap(before?.netIncome)),
    check("accrualsQuality", "La caja de la operación supera al resultado", "importe", latest.operatingCashFlow, { value: latest.netIncome, of: "resultado neto," }, above, noFlow, noFlow),
    check("lowerLeverage", "La deuda larga bajó sobre el activo", "pct", debtNow, yearAgo(debtThen), (a, b) => a < b || (a === 0 && b === 0), before ? "El balance no separa la deuda de largo plazo." : noBefore, yearAgoGap(0)),
    check("higherLiquidity", "La liquidez corriente subió", "veces", currentRatioOf(latest), yearAgo(currentRatioOf(before)), above, "El balance no separa lo corriente.", noBefore),
    check("noDilution", "No emitió acciones", "acciones", sharesNow, yearAgo(sharesThen), (a, b) => a <= b * (1 + SHARES_ROUNDING), "Falta la cantidad de acciones.", "Falta la cantidad de acciones de un año antes."),
    check("higherGrossMargin", "El margen bruto subió", "pct", marginNow, yearAgo(marginThen), above, "El balance no informa el costo de ventas.", before ? "No se puede sumar el costo de ventas de un año antes." : noBefore),
    check("higherAssetTurnover", "Vende más por cada peso de activo", "veces", ratio(latest.revenue, assetsNow), yearAgo(ratio(before?.revenue, assetsThen)), above, noAssets, yearAgoGap(before?.revenue)),
  ];
}
