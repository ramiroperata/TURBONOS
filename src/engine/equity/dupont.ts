import { returnOnEquityPct } from "./bankMetrics";
import { fundamentalYearBefore, type CompanyAccounts } from "./fundamentals";

/**
 * El ROE abierto en sus tres factores: cuánto queda de cada venta, cuánto vende por cada peso de activo y cuánto activo
 * mueve por cada peso de los accionistas. Los tres salen del mismo cierre y de la misma moneda, así que su producto es
 * el ROE de la ficha.
 */
export interface DuPont {
  closeISO: string;
  /** Resultado de los accionistas sobre ventas, en %. */
  marginPct: number;
  /** Ventas sobre activo promedio, en veces. */
  turnover: number;
  /** Activo promedio sobre patrimonio promedio de los accionistas, en veces. */
  leverage: number;
  /** El mismo de `returnOnEquityPct`. */
  roePct: number;
}

export const DUPONT_GAPS = {
  banco: "No se aplica a un banco: su activo son préstamos y títulos, y las ventas no miden lo mismo.",
  "cambio-de-moneda": "Cambio de moneda funcional: no hay un cierre de un año antes en la misma moneda para promediar.",
  "sin-anterior": "Falta el balance de un año antes para promediar el activo y el patrimonio.",
  "sin-datos": "Falta algún dato de los últimos 12 meses: ventas, resultado de los accionistas, activo o patrimonio.",
  "patrimonio-negativo": "El patrimonio de los accionistas es cero o negativo: el ROE no dice nada.",
} as const;
export type DuPontGap = keyof typeof DUPONT_GAPS;

export function buildDuPont(data: CompanyAccounts): { value: DuPont; gap: null } | { value: null; gap: DuPontGap } {
  const { issuer, latest } = data;
  const none = (gap: DuPontGap) => ({ value: null, gap });
  if (issuer.isBank) return none("banco");
  if (!latest) return none("sin-datos");
  const before = fundamentalYearBefore(data);
  if (!before) return none(data.points.some((p) => p.base !== latest.base) ? "cambio-de-moneda" : "sin-anterior");
  const { revenue, netIncomeOwners, assets, equityOwners } = latest;
  if (revenue === null || revenue <= 0 || netIncomeOwners === null || assets === null || before.assets === null || equityOwners === null || before.equityOwners === null) {
    return none("sin-datos");
  }
  const averageAssets = (assets + before.assets) / 2;
  const averageEquity = (equityOwners + before.equityOwners) / 2;
  const roePct = returnOnEquityPct(data);
  if (equityOwners <= 0 || averageEquity <= 0 || roePct === null) return none("patrimonio-negativo");
  return {
    value: { closeISO: latest.closeISO, marginPct: (netIncomeOwners / revenue) * 100, turnover: revenue / averageAssets, leverage: averageAssets / averageEquity, roePct },
    gap: null,
  };
}
