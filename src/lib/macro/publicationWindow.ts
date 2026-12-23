import { addArgBusinessDays, isArgBusinessDay } from "@/lib/calendarAR";

/** El BCRA y los índices publican en días hábiles, entre la mañana y la noche. */
const WINDOW_START_MIN = 8 * 60;
const WINDOW_END_MIN = 22 * 60;
const BUSY_TTL_MS = 10 * 60_000;
const IDLE_TTL_MS = 6 * 60 * 60_000;
const DAY_MIN = 24 * 60;

/**
 * Cuánto vale lo ya consultado: diez minutos mientras pueden salir datos y hasta seis horas de
 * noche, los fines de semana y los feriados, sin pasarse de la próxima apertura.
 */
export function macroTtlMs(now: Date): number {
  const ba = new Date(now.getTime() - 3 * 60 * 60_000); // Buenos Aires, UTC−3 todo el año
  const iso = ba.toISOString().slice(0, 10);
  const minutes = ba.getUTCHours() * 60 + ba.getUTCMinutes();
  const businessDay = isArgBusinessDay(iso);
  if (businessDay && minutes >= WINDOW_START_MIN && minutes < WINDOW_END_MIN) return BUSY_TTL_MS;

  const nextOpenDay = businessDay && minutes < WINDOW_START_MIN ? iso : addArgBusinessDays(iso, 1);
  const days = Math.round((Date.parse(nextOpenDay) - Date.parse(iso)) / 86_400_000);
  const untilOpenMs = (days * DAY_MIN + WINDOW_START_MIN - minutes) * 60_000;
  return Math.min(IDLE_TTL_MS, untilOpenMs);
}
