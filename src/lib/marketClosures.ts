import { applyTrasladoLey27399, easterSundayISO, isArgBusinessDay, isTradingOnlyDay, TRADING_ONLY_DAYS } from "@/lib/calendarAR";

/** Días de semana seguidos sin rueda, o uno en que se negocia y no se liquida. */
export interface MarketClosure {
  from: string;
  to: string;
  /** Cómo se llama cada feriado, sin repetir. Vacío si es un puente o uno que no está en la ley. */
  names: string[];
  /** Hora de cierre, "15:00", si hay rueda sin liquidación. null si no hay rueda. */
  tradesUntil: string | null;
}

/** No son feriados de la ley: BYMA no liquida, y si atienden los bancos lo define el BCRA cada año. */
export const NOT_IN_LAW: ReadonlySet<string> = new Set(["Día del Bancario", "Nochebuena", "Fin de año", "Jueves Santo"]);

const FIXED: Readonly<Record<string, string>> = {
  "01-01": "Año Nuevo",
  "03-24": "Día de la Memoria",
  "04-02": "Día del Veterano",
  "05-01": "Día del Trabajador",
  "05-25": "25 de Mayo",
  "06-20": "Día de la Bandera",
  "07-09": "Día de la Independencia",
  "11-06": "Día del Bancario",
  "12-08": "Inmaculada Concepción",
  "12-24": "Nochebuena",
  "12-25": "Navidad",
  "12-31": "Fin de año",
};
const MOVABLE: Readonly<Record<string, string>> = {
  "06-17": "Güemes",
  "08-17": "San Martín",
  "10-12": "Diversidad Cultural",
  "11-20": "Soberanía Nacional",
};
/** Días desde el Domingo de Pascua. */
const EASTER: Readonly<Record<number, string>> = { [-48]: "Carnaval", [-47]: "Carnaval", [-3]: "Jueves Santo", [-2]: "Viernes Santo" };

const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const nextDay = (iso: string) => new Date(Date.parse(iso) + 864e5).toISOString().slice(0, 10);

/** Nombre del feriado o del día sin liquidación. null si es un puente o un feriado de una sola vez. */
export function holidayName(iso: string): string | null {
  const year = Number(iso.slice(0, 4));
  const moved = Object.keys(MOVABLE).find((day) => applyTrasladoLey27399(`${year}-${day}`) === iso);
  return FIXED[iso.slice(5)] ?? EASTER[daysBetween(easterSundayISO(year), iso)] ?? (moved ? MOVABLE[moved] : null);
}

/** Días de semana de `fromISO` a `untilISO` en que BYMA no negocia o negocia sin liquidar. */
export function listMarketClosures(fromISO: string, untilISO: string): MarketClosure[] {
  const out: MarketClosure[] = [];
  for (let day = fromISO; day <= untilISO; day = nextDay(day)) {
    const weekday = new Date(day).getUTCDay();
    if (weekday === 0 || weekday === 6 || isArgBusinessDay(day)) continue;
    const name = holidayName(day);
    const names = name ? [name] : [];
    if (isTradingOnlyDay(day)) {
      const close = TRADING_ONLY_DAYS.get(day)!;
      out.push({ from: day, to: day, names, tradesUntil: `${Math.floor(close / 60)}:${String(close % 60).padStart(2, "0")}` });
      continue;
    }
    const last = out.at(-1);
    if (last && last.tradesUntil === null && nextDay(last.to) === day) {
      last.to = day;
      last.names = [...new Set([...last.names, ...names])];
    } else out.push({ from: day, to: day, names, tradesUntil: null });
  }
  return out;
}
