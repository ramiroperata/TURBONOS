/** Cuentas con meses escritos como YYYY-MM. */

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

export function shiftMonth(month: string, delta: number): string {
  const index = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + delta;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** Último día del mes: así van fechadas las series mensuales. */
export function endOfMonthISO(month: string): string {
  return new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
}

/** Mes por su nombre, 1 a 12. null si no es un mes. */
export function monthNumber(name: string): number | null {
  const index = MONTHS.indexOf(name.trim().toLowerCase().replace("setiembre", "septiembre"));
  return index >= 0 ? index + 1 : null;
}
