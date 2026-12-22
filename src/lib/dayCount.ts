/** Bases de devengamiento de los cupones: 30/360 (ley NY) y ACT/365 (ley argentina). */
export type CouponDayCount = "30/360" | "ACT/365";

function days30360(a: string, b: string): number {
  const [y1, m1, d1raw] = a.split("-").map(Number);
  const [y2, m2, d2raw] = b.split("-").map(Number);
  const d1 = Math.min(d1raw, 30);
  const d2 = d2raw === 31 && d1 === 30 ? 30 : d2raw;
  return (y2 - y1) * 360 + (m2 - m1) * 30 + (d2 - d1);
}

function daysActual(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** Fracción de año devengada entre dos fechas ISO. */
export function accrualFraction(dayCount: CouponDayCount, a: string, b: string): number {
  return dayCount === "30/360" ? days30360(a, b) / 360 : daysActual(a, b) / 365;
}

/**
 * Días de un mes promedio (365/12). Con este mes, TEM = (1 + TEA)^(1/12) − 1, que es como la
 * publica la Secretaría de Finanzas: corte del 11/12/2026, 2,36% TEM ↔ 32,30% TIREA y
 * 2,60% ↔ 36,07%. Con 30/365 la misma letra daba 3 pb menos por mes.
 */
export const DAYS_PER_MONTH = 365 / 12;
