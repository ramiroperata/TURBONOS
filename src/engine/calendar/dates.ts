/** Fechas sueltas en ISO, sin hora ni huso. */

const DAY_MS = 86_400_000;

export const addDays = (iso: string, n: number) => new Date(Date.parse(iso) + n * DAY_MS).toISOString().slice(0, 10);
/** 0 = domingo … 6 = sábado. */
export const weekdayOf = (iso: string) => new Date(iso).getUTCDay();
export const isWeekend = (iso: string) => weekdayOf(iso) % 6 === 0;
/** Lunes de esa semana. */
export const mondayOf = (iso: string) => addDays(iso, -((weekdayOf(iso) + 6) % 7));
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
/** Días de `from` a `to`, los dos incluidos. */
export const dayRange = (from: string, to: string): string[] =>
  Array.from({ length: Math.max(0, daysBetween(from, to) + 1) }, (_, i) => addDays(from, i));
export const lastDayOfMonth = (month: string) =>
  new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);

/** Fecha y hora de Buenos Aires de una hora local de otro huso. Contempla el horario de verano de ese huso. */
export function toBuenosAires(date: string, time: string, timeZone: string): { date: string; time: string } {
  const asUtc = Date.parse(`${date}T${time}:00Z`);
  const wallClock = (t: number) => {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-CA", {
        timeZone,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
        .formatToParts(new Date(t))
        .map((p) => [p.type, p.value])
    );
    return Date.parse(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:00Z`);
  };
  // El corrimiento del huso, medido cerca de esa hora: ningún dato sale en la madrugada del cambio.
  const instant = asUtc - (wallClock(asUtc) - asUtc);
  const ba = new Date(instant - 3 * 60 * 60_000).toISOString();
  return { date: ba.slice(0, 10), time: ba.slice(11, 16) };
}
