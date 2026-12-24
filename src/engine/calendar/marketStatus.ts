import marketDays from "@/data/calendar/market_days.json";
import { addDays, dayRange, isWeekend } from "@/engine/calendar/dates";
import { isArgBusinessDay, isTradingOnlyDay, marketCloseMinutesAR } from "@/lib/calendarAR";
import { BANK_HOLIDAY, holidayName } from "@/lib/marketClosures";
import type {
  CalendarSource,
  Confirmation,
  DayStatus,
  DayStatusKind,
  OfficialHoliday,
  Venue,
  VenueState,
  VenueStatus,
} from "@/types/calendar";

/**
 * Estado de cada día, por infraestructura. La rueda de BYMA, su liquidación, Caja de Valores, los
 * bancos, A3 y el cable no cierran los mismos días: el 24/12/2026 hay rueda, bancos y Caja, y BYMA no
 * liquida; en un feriado de EE.UU. se opera y se liquida todo menos el cable.
 *
 * Con el calendario oficial del año manda ese calendario. Sin él, los feriados salen de la ley
 * (`calendarAR.ts`, el mismo que usa la valuación) y van como estimados; el 24 y el 31 de diciembre
 * dependen de lo que resuelvan BYMA y el BCRA cada año, así que quedan pendientes.
 */

export const VENUES: readonly Venue[] = ["BYMA_RUEDA", "BYMA_LIQUIDACION", "CAJA", "BANCOS", "A3", "CABLE"];

const LAW: CalendarSource = { name: "Ley 27.399", url: "https://www.argentina.gob.ar/normativa/nacional/ley-27399-281835" };
const A3_SOURCE: CalendarSource = {
  name: "A3 Mercados, Calendario 2026",
  url: "https://matbarofex.com.ar/index.php/documentos/legales/calendario-2026",
};
/** Dependen de lo que BYMA y el BCRA resuelvan cada año. */
const YEAR_END = new Set(["12-24", "12-31"]);

const bymaClosed = new Map(marketDays.byma.noTrading as Array<[string, string]>);
const bymaNoSettlement = new Map(marketDays.byma.noSettlement as Array<[string, string]>);
const bankClosed = new Set(marketDays.bcra.closed);
const fedClosed = new Map(marketDays.fed.closed as Array<[string, string]>);

interface Override {
  date: string;
  venue: Venue;
  state: VenueState;
  confirmation: Confirmation;
  hours: string | null;
  note: string | null;
  source: CalendarSource;
}
const OVERRIDES = marketDays.overrides as Override[];

const hasBymaCalendar = (iso: string) => marketDays.byma.years.includes(Number(iso.slice(0, 4)));
const hasBankCalendar = (iso: string) => marketDays.bcra.years.includes(Number(iso.slice(0, 4)));

/** Feriados oficiales que la tabla de la app todavía no tiene, como un puente turístico nuevo. */
export type NewHolidays = ReadonlyMap<string, OfficialHoliday>;
const NONE: NewHolidays = new Map();

/** Los feriados y puentes de argentina.gob.ar en días de semana que la app cuenta como hábiles. */
export function findNewHolidays(days: readonly OfficialHoliday[]): NewHolidays {
  return new Map(
    days
      // Los no laborables de cada religión no cierran el mercado; los especiales, solo si son de todo el país.
      .filter((d) => d.type !== "no_laborable" && !(d.type === "especial" && /provincia/i.test(d.name)))
      .filter((d) => !isWeekend(d.date) && isArgBusinessDay(d.date) && !hasBymaCalendar(d.date))
      .map((d) => [d.date, d])
  );
}

type Base = Pick<VenueStatus, "state" | "confirmation" | "note" | "source"> & { hours?: string | null };

const open = (source: CalendarSource, confirmation: Confirmation = "CONFIRMADO", note: string | null = null): Base => ({ state: "ABIERTO", confirmation, note, source });
const closed = (source: CalendarSource, confirmation: Confirmation = "CONFIRMADO", note: string | null = null): Base => ({ state: "CERRADO", confirmation, note, source });
const pending = (source: CalendarSource, note: string): Base => ({ state: "PENDIENTE", confirmation: "TENTATIVO", note, source });

const closeTime = (iso: string) => {
  const minutes = marketCloseMinutesAR(iso);
  return minutes === null ? null : `hasta las ${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
};

/** Rueda y liquidación de BYMA. */
function bymaState(iso: string, added: NewHolidays): { trading: Base; settlement: Base; reason: string | null } {
  const { source } = marketDays.byma;
  if (hasBymaCalendar(iso)) {
    const closedName = bymaClosed.get(iso);
    const noSettlementName = bymaNoSettlement.get(iso);
    if (closedName) return { trading: closed(source), settlement: closed(source), reason: closedName };
    if (noSettlementName) return { trading: open(source), settlement: closed(source), reason: noSettlementName };
    return { trading: open(source), settlement: open(source), reason: null };
  }
  const year = iso.slice(0, 4);
  const unpublished = `BYMA todavía no publicó su calendario ${year}.`;
  const holiday = added.get(iso);
  if (holiday) {
    const note = `${unpublished} En 2026, los puentes turísticos tuvieron rueda sin liquidación.`;
    return { trading: pending(source, note), settlement: pending(source, note), reason: holiday.name };
  }
  // Un 24/12 ya cargado en calendarAR.ts tiene comunicado de BYMA.
  if (isTradingOnlyDay(iso)) return { trading: { ...open(source), hours: closeTime(iso) }, settlement: closed(source), reason: holidayName(iso) };
  if (isArgBusinessDay(iso)) return { trading: open(source, "ESTIMADO", unpublished), settlement: open(source, "ESTIMADO", unpublished), reason: null };
  const name = holidayName(iso);
  if (YEAR_END.has(iso.slice(5))) {
    const note = `${unpublished} En 2026 el 24/12 tuvo rueda sin liquidación y el 31/12 no tuvo rueda.`;
    return { trading: pending(source, note), settlement: pending(source, note), reason: iso.slice(5) === "12-24" ? "Nochebuena" : "Fin de año" };
  }
  const byLaw = closed(name === "Jueves Santo" ? source : LAW, "ESTIMADO", `${unpublished} Los feriados nacionales no tienen rueda.`);
  return { trading: byLaw, settlement: byLaw, reason: name ?? "Feriado" };
}

function bankState(iso: string, added: NewHolidays): Base {
  const { source } = marketDays.bcra;
  if (hasBankCalendar(iso)) {
    if (iso === "2026-11-06") return pending(source, "Día del Bancario: el BCRA no lo incluye en su lista de feriados, y BYMA no liquidó.");
    return bankClosed.has(iso) ? closed(source) : open(source);
  }
  const unpublished = `El BCRA todavía no publicó los feriados bancarios de ${iso.slice(0, 4)}.`;
  if (added.has(iso) || YEAR_END.has(iso.slice(5))) return pending(source, unpublished);
  if (isArgBusinessDay(iso)) return open(source, "ESTIMADO", unpublished);
  const name = holidayName(iso);
  return name && name !== BANK_HOLIDAY && name !== "Jueves Santo" ? closed(LAW) : closed(source, "ESTIMADO", unpublished);
}

function a3State(iso: string, trading: Base): Base {
  // Su calendario marca los días con colores, sin texto: no se puede leer con seguridad.
  const note = "Supuesto: cierra los feriados nacionales. Confirmalo en su calendario.";
  if (trading.state === "ABIERTO") return open(A3_SOURCE, "ESTIMADO", isArgBusinessDay(iso) ? null : note);
  return trading.state === "CERRADO" ? closed(A3_SOURCE, "ESTIMADO", note) : pending(A3_SOURCE, note);
}

function cableState(iso: string, settlement: Base): Base {
  const { source, years } = marketDays.fed;
  const holiday = fedClosed.get(iso);
  if (holiday) return closed(source, "CONFIRMADO", `Feriado en EE.UU.: ${holiday}. No se liquida cable.`);
  if (settlement.state !== "ABIERTO") return { ...settlement, note: "Sin liquidación en BYMA tampoco se liquida cable." };
  return open(source, years.includes(Number(iso.slice(0, 4))) ? "CONFIRMADO" : "ESTIMADO");
}

function readVenues(iso: string, added: NewHolidays): { venues: Record<Venue, VenueStatus>; reason: string | null } {
  let bases: Record<Venue, Base>;
  let reason: string | null = null;
  if (isWeekend(iso)) {
    const off = closed({ name: "Fin de semana", url: null });
    bases = { BYMA_RUEDA: off, BYMA_LIQUIDACION: off, CAJA: off, BANCOS: off, A3: off, CABLE: off };
  } else {
    const byma = bymaState(iso, added);
    reason = byma.reason;
    bases = {
      BYMA_RUEDA: byma.trading,
      BYMA_LIQUIDACION: byma.settlement,
      CAJA: byma.settlement.state === "ABIERTO" ? byma.settlement : { ...byma.settlement, note: byma.settlement.note ?? "Sin liquidación de BYMA." },
      BANCOS: bankState(iso, added),
      A3: a3State(iso, byma.trading),
      CABLE: cableState(iso, byma.settlement),
    };
  }
  const venues = Object.fromEntries(
    VENUES.map((venue) => {
      const override = OVERRIDES.find((o) => o.date === iso && o.venue === venue);
      return [venue, override ?? { hours: null, ...bases[venue], venue }];
    })
  ) as Record<Venue, VenueStatus>;
  return { venues, reason };
}

/** null: no se sabe. */
const works = (state: VenueState): boolean | null => (state === "PENDIENTE" ? null : state !== "CERRADO");

/** Primer día en que BYMA liquida después de `iso`. null si en el medio hay un día sin definir. */
function nextSettlement(iso: string, added: NewHolidays): string | null {
  for (let day = addDays(iso, 1), i = 0; i < 15; day = addDays(day, 1), i++) {
    const settles = works(readVenues(day, added).venues.BYMA_LIQUIDACION.state);
    if (settles === null) return null;
    if (settles) return day;
  }
  return null;
}

function kindOf(iso: string, canTrade: boolean | null, canSettle: boolean | null, hours: string | null): DayStatusKind {
  if (isWeekend(iso)) return "FIN_DE_SEMANA";
  if (canTrade === null || canSettle === null) return "PENDIENTE";
  if (!canTrade) return "SIN_RUEDA";
  if (!canSettle) return "RUEDA_SIN_LIQUIDACION";
  return hours ? "HORARIO_ESPECIAL" : "NORMAL";
}

const weekdayAfter = (iso: string) => {
  let day = addDays(iso, 1);
  while (isWeekend(day)) day = addDays(day, 1);
  return day;
};

export function getDayStatus(iso: string, added: NewHolidays = NONE): DayStatus {
  const { venues, reason } = readVenues(iso, added);
  const canTrade = works(venues.BYMA_RUEDA.state);
  const canSettle = works(venues.BYMA_LIQUIDACION.state);
  const restrictedHours = canTrade ? venues.BYMA_RUEDA.hours : null;
  const kind = kindOf(iso, canTrade, canSettle, restrictedHours);

  const delayed: DayStatus["delayed"] = [];
  if (canSettle === false && !isWeekend(iso)) {
    for (const tradeDate of dayRange(addDays(iso, -7), addDays(iso, -1))) {
      if (weekdayAfter(tradeDate) > iso || !works(readVenues(tradeDate, added).venues.BYMA_RUEDA.state)) continue;
      const settles = nextSettlement(tradeDate, added);
      if (settles && settles > iso) delayed.push({ tradeDate, settles });
    }
  }
  return {
    date: iso,
    kind,
    reason,
    confirmation: canTrade === false ? venues.BYMA_RUEDA.confirmation : venues.BYMA_LIQUIDACION.confirmation,
    venues,
    canTrade,
    canSettle,
    restrictedHours,
    // Contado inmediato es T+0 y 24 hs es T+1 hábil, para todo lo que se negocia al contado en BYMA.
    settlement: canTrade ? { ci: canSettle ? iso : null, h24: nextSettlement(iso, added) } : null,
    delayed,
  };
}

/** Días de semana entre dos fechas que no son una jornada común, o en que no se liquida cable. */
export function listSpecialDays(fromISO: string, untilISO: string, added: NewHolidays = NONE): DayStatus[] {
  return dayRange(fromISO, untilISO)
    .filter((iso) => !isWeekend(iso))
    .map((iso) => getDayStatus(iso, added))
    .filter((s) => s.kind !== "NORMAL");
}
