import { addDays } from "./dates";

/** Días corridos desde el cierre que da la RG CNV 1115/2026, vigente desde marzo de 2026. */
const ANNUAL_DAYS = 70;
const QUARTER_DAYS = 42;

/** Cuántos días tiene una empresa para presentar ese balance. El del cierre del ejercicio lleva más. */
export const balanceDeadlineDays = (closeISO: string, fiscalYearEndMonth: number): number =>
  Number(closeISO.slice(5, 7)) === fiscalYearEndMonth ? ANNUAL_DAYS : QUARTER_DAYS;

/** El balance que sigue al último presentado y hasta cuándo hay plazo. */
export function nextBalance(lastCloseISO: string, fiscalYearEndMonth: number): { closeISO: string; dueISO: string } {
  const [year, month] = lastCloseISO.split("-").map(Number);
  const closeISO = new Date(Date.UTC(year, month + 3, 0)).toISOString().slice(0, 10);
  return { closeISO, dueISO: addDays(closeISO, balanceDeadlineDays(closeISO, fiscalYearEndMonth)) };
}
