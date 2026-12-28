import { isArgBusinessDay } from "@/lib/calendarAR";

/**
 * Ruedas de futuros de dólar en A3. No son las de BYMA: el 24/12 y los puentes turísticos BYMA abre y
 * A3 no.
 *
 * A3 opera los días hábiles bancarios y además el Día del Bancario. Salió de los cierres publicados:
 * entre el 2/1/2022 y el 23/12/2026 no falta ni sobra otra rueda.
 */
const BANK_HOLIDAYS_WITH_SESSION: ReadonlySet<string> = new Set(["2025-11-06", "2026-11-06"]);

export const isA3TradingDay = (isoDate: string) => isArgBusinessDay(isoDate) || BANK_HOLIDAYS_WITH_SESSION.has(isoDate);
