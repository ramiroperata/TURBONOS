import { addDaysISO } from "@/engine/curveEngine";
import { lastOnOrBefore, oneYearBefore, pointsBetween } from "@/engine/macro/points";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";

/**
 * De los pesos que emite el BCRA al comprar dólares, cuántos quedan en la base monetaria y qué
 * absorbe el resto. Sale de los factores que publica el BCRA por día, en millones de pesos.
 *
 * El renglón del Tesoro junta adelantos, utilidades y el resto de sus movimientos en pesos: cuando
 * el BCRA le gira utilidades, casi todo vuelve el mismo mes como depósito, y por separado parecerían
 * dos movimientos enormes.
 */
export type BaseFactorKey = "compras" | "divisasTesoro" | "pesosTesoro" | "otras";

export interface BaseFactorsReading {
  /** Cierre anterior al período y último día contado. */
  from: string;
  until: string;
  parts: Record<BaseFactorKey, number>;
  /** Variación de la base en el período. */
  total: number;
  /** Variación de la base sobre los pesos emitidos por compras, en %. null si el BCRA vendió más de lo que compró. */
  keptPct: number | null;
}

export type BasePeriod = "mes" | "año" | "12 meses";

const TREASURY_PESOS = ["base-adelantos", "base-utilidades", "base-tesoro"] as const;

export function readBaseFactors(series: MacroSeriesPoints, period: BasePeriod): BaseFactorsReading | null {
  const used = [series["base-factores"], series["base-compras"], series["base-divisas-tesoro"], ...TREASURY_PESOS.map((id) => series[id])];
  const lastDates = used.map((points) => points.at(-1)?.[0]);
  if (lastDates.some((date) => date === undefined)) return null;
  // Hasta el último día en que están todos: si uno falta, la suma le echaría la diferencia a "otras".
  const until = (lastDates as string[]).sort()[0];
  const start = period === "mes" ? `${until.slice(0, 7)}-01` : period === "año" ? `${until.slice(0, 4)}-01-01` : addDaysISO(oneYearBefore(until), 1);
  // El cierre desde el que se cuenta. Si la historia no llega hasta ahí, el período quedaría incompleto.
  const from = lastOnOrBefore(series["base-factores"], addDaysISO(start, -1))?.[0];
  if (!from || from === until) return null;
  const sum = (id: keyof typeof series) => pointsBetween(series[id], from, until).reduce((total, [, value]) => total + value, 0);
  const total = sum("base-factores");
  const compras = sum("base-compras");
  const divisasTesoro = sum("base-divisas-tesoro");
  const pesosTesoro = TREASURY_PESOS.reduce((acc, id) => acc + sum(id), 0);
  return {
    from,
    until,
    parts: { compras, divisasTesoro, pesosTesoro, otras: total - compras - divisasTesoro - pesosTesoro },
    total,
    keptPct: compras > 0 ? (total / compras) * 100 : null,
  };
}
