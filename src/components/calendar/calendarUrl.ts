/** Lo que se está viendo va en la dirección, para volver o compartirlo: ?view=calendar&modo=mes&fecha=2027-01-04&evento=… */

export const CALENDAR_MODES = ["proximos", "mes", "semana", "dia", "ano"] as const;
export type CalendarMode = (typeof CALENDAR_MODES)[number];

export interface CalendarPlace {
  mode: CalendarMode;
  /** null: hoy. */
  date: string | null;
  eventId: string | null;
}

export const CALENDAR_PARAMS = ["modo", "fecha", "evento"] as const;

const isDate = (text: string | null): text is string =>
  text !== null && /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text)) && new Date(text).toISOString().startsWith(text);

export function readPlace(params: URLSearchParams): CalendarPlace {
  const mode = params.get("modo");
  const date = params.get("fecha");
  return {
    mode: CALENDAR_MODES.find((m) => m === mode) ?? "proximos",
    date: isDate(date) ? date : null,
    eventId: params.get("evento"),
  };
}

export function writePlace(params: URLSearchParams, place: CalendarPlace): void {
  const values = { modo: place.mode === "proximos" ? null : place.mode, fecha: place.date, evento: place.eventId };
  for (const key of CALENDAR_PARAMS) {
    if (values[key]) params.set(key, values[key]);
    else params.delete(key);
  }
}

export const clearCalendarParams = (params: URLSearchParams) => CALENDAR_PARAMS.forEach((key) => params.delete(key));
