import { DAYS_PER_MONTH } from "@/lib/dayCount";

/**
 * Con menos días que esto no se anualiza: a tres días del vencimiento, un peso en el dólar mueve la
 * TNA más de 7 puntos.
 */
export const MIN_ANNUALIZED_DAYS = 10;

export interface TermRates {
  /** Simple sobre 365 días corridos: es la que publica A3. No es la TNA de los bonos en pesos (12 × TEM). */
  tnaPct: number;
  teaPct: number;
  /** Por mes de 30,4 días. */
  temPct: number;
}

/** Las tres tasas de un crecimiento (`ratio` = final / inicial) en `days` días corridos. null si es muy corto. */
export function ratesFromRatio(ratio: number, days: number): TermRates | null {
  if (!(ratio > 0) || !Number.isFinite(ratio) || days < MIN_ANNUALIZED_DAYS) return null;
  return {
    tnaPct: (ratio - 1) * (365 / days) * 100,
    teaPct: (Math.pow(ratio, 365 / days) - 1) * 100,
    temPct: (Math.pow(ratio, DAYS_PER_MONTH / days) - 1) * 100,
  };
}
