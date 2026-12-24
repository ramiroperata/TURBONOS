import { NEXT_GOVERNMENT_DATE } from "@/engine/argLawCurve";
import globalEvents from "@/data/calendar/global_events.json";
import marketDays from "@/data/calendar/market_days.json";
import regulatory from "@/data/calendar/regulatory.json";
import { ELECTION } from "@/data/macro/election";
import { CALENDAR_PAGES, getReleaseDef, indecCalendarUrl, type ReleaseOrg } from "@/data/macro/releases";
import cronograma from "@/data/macro/treasury_calendar.json";
import auctionResults from "@/data/treasury_auctions.json";
import { addDays, dayRange, isWeekend, lastDayOfMonth, toBuenosAires, weekdayOf } from "@/engine/calendar/dates";
import { assessImpact } from "@/engine/calendar/impact";
import { getDayStatus, listSpecialDays, type NewHolidays } from "@/engine/calendar/marketStatus";
import { ALL_LOCAL, GLOBAL, PESOS, releaseProfile, score, source, type EventProfile, type GlobalKind } from "@/engine/calendar/profiles";
import { subArgBusinessDays } from "@/lib/calendarAR";
import { formatDateAR, formatMonthLabel, formatNumberAR } from "@/lib/format";
import type { CalendarChange, CalendarEvent, CalendarSource, Confirmation, DayStatus, ImpactScores } from "@/types/calendar";
import type { ReleaseEvent, TreasuryAuction } from "@/types/macro";

/** Arma los eventos de cada fuente con la misma ficha. Los pagos salen de las valuaciones: ver payments.ts. */

export interface Range {
  from: string;
  until: string;
}

type Draft = Omit<CalendarEvent, "impact" | "history" | "instruments" | "markets" | "operational" | "relevance"> &
  Partial<Pick<CalendarEvent, "history" | "operational" | "relevance" | "instruments" | "markets">>;

/** Completa la ficha con lo del tipo de evento y calcula la importancia. */
export function makeEvent(profile: EventProfile, draft: Draft): CalendarEvent {
  const { scores, ...shared } = profile;
  const event = { history: [], ...shared, ...draft };
  return { ...event, impact: assessImpact(scores, event.instruments) };
}

const inRange = ({ from, until }: Range) => (e: { date: string; endDate?: string }) => (e.endDate ?? e.date) >= from && e.date <= until;
const monthsOf = ({ from, until }: Range) => {
  const out: string[] = [];
  for (let m = from.slice(0, 7); m <= until.slice(0, 7); m = addDays(lastDayOfMonth(m), 1).slice(0, 7)) out.push(m);
  return out;
};
const slug = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

// ---------------------------------------------------------------------------
// Mercado
// ---------------------------------------------------------------------------

const MARKET_TEXT = {
  SIN_RUEDA: "Sin rueda",
  RUEDA_SIN_LIQUIDACION: "Rueda sin liquidación",
  PENDIENTE: "Operatoria por confirmar",
  HORARIO_ESPECIAL: "Rueda con horario especial",
} as const;

const MARKET_SCORES: Readonly<Record<keyof typeof MARKET_TEXT, ImpactScores>> = {
  SIN_RUEDA: score(3, 0, 2, 0, 1),
  RUEDA_SIN_LIQUIDACION: score(3, 0, 2, 0, 1),
  PENDIENTE: score(2, 0, 1, 0, 1),
  HORARIO_ESPECIAL: score(2, 0, 1, 0, 0),
};
/** Varias ruedas seguidas sin mercado: las posiciones quedan expuestas sin poder tocarlas. */
const LONG_CLOSURE = score(3, 0, 3, 2, 2);

export function buildMarketDays(range: Range, added: NewHolidays, checkedAt: string): CalendarEvent[] {
  const runs: DayStatus[][] = [];
  for (const day of listSpecialDays(range.from, range.until, added)) {
    const last = runs.at(-1);
    if (last && day.kind === "SIN_RUEDA" && last[0].kind === "SIN_RUEDA" && addDays(last.at(-1)!.date, 1) === day.date) last.push(day);
    else runs.push([day]);
  }
  return runs.map((run) => {
    const [first] = run;
    const last = run.at(-1)!;
    const kind = first.kind as keyof typeof MARKET_TEXT;
    const names = [...new Set(run.map((d) => d.reason).filter((r): r is string => r !== null))];
    const hours = first.restrictedHours ? ` ${first.restrictedHours}` : "";
    // Un cierre puede cruzar de un año publicado a otro sin publicar: la nota dice qué día es el estimado.
    const weakest = run.find((d) => d.confirmation !== "CONFIRMADO") ?? first;
    const weakVenue = weakest.venues[weakest.canTrade === false ? "BYMA_RUEDA" : "BYMA_LIQUIDACION"];
    const note = weakVenue.confirmation !== "CONFIRMADO" ? weakVenue.note : null;
    const venue = first.venues[first.canTrade === false ? "BYMA_RUEDA" : "BYMA_LIQUIDACION"];
    return makeEvent(
      {
        scores: run.length > 1 ? LONG_CLOSURE : MARKET_SCORES[kind],
        instruments: ALL_LOCAL,
        markets: ["BYMA", "Caja de Valores"],
        operational: describeOperation(run),
        relevance: kind === "SIN_RUEDA" ? "Lo que pase afuera mientras el mercado está cerrado se ve recién en la rueda siguiente." : null,
      },
      {
        id: `mercado-${slug(names[0] ?? kind)}-${first.date.slice(0, 7)}`,
        title: `${kind === "RUEDA_SIN_LIQUIDACION" && hours ? `Rueda${hours}, sin liquidación` : MARKET_TEXT[kind]}${names.length ? `: ${names.join(", ")}` : ""}`,
        description: first.confirmation !== "CONFIRMADO" ? "Según la ley de feriados y lo que hizo BYMA en 2026." : (first.venues.BYMA_RUEDA.note ?? "Según el calendario de BYMA."),
        category: "MERCADO",
        subcategory: MARKET_TEXT[kind],
        org: "BYMA",
        date: first.date,
        ...(last !== first ? { endDate: last.date } : {}),
        time: null,
        confirmation: first.confirmation,
        ...(note ? { confirmationNote: weakest === first ? note : `El ${formatDateAR(weakest.date)} es estimado. ${note}` } : {}),
        source: venue.source,
        checkedAt,
      }
    );
  });
}

/** Qué se puede hacer y qué liquidaciones se corren, en frases cortas. */
function describeOperation(run: readonly DayStatus[]): string {
  const [first] = run;
  const last = run.at(-1)!;
  if (first.kind === "PENDIENTE") return "Todavía no se sabe si hay rueda ni si se liquida: no des por hecha una liquidación para este día.";
  const parts = [first.canTrade ? `Se puede operar${first.restrictedHours ? ` ${first.restrictedHours}` : ""}.` : "No se puede operar ni concertar en BYMA."];
  if (first.canTrade && !first.canSettle) {
    parts.push("No se liquida: no hay contado inmediato ese día.");
    if (first.settlement?.h24) parts.push(`Lo que se concierte a 24 hs liquida el ${formatDateAR(first.settlement.h24)}.`);
  }
  const delayed = last.delayed.filter((d) => d.tradeDate < first.date);
  if (delayed.length > 0) {
    const { settles } = delayed[0];
    parts.push(`Lo concertado a 24 hs el ${delayed.map((d) => formatDateAR(d.tradeDate)).join(" y el ")} liquida el ${formatDateAR(settles)}.`);
  }
  return parts.join(" ");
}

/** Feriados de EE.UU. en días en que acá hay rueda: sin cable, sin Nueva York o las dos cosas. */
export function buildUsHolidays(range: Range, added: NewHolidays, checkedAt: string): CalendarEvent[] {
  const fed = new Map(marketDays.fed.closed as Array<[string, string]>);
  const nyse = new Map(marketDays.nyse.closed as Array<[string, string]>);
  const early = marketDays.nyse.earlyClose as Array<[string, string, string]>;
  const opensHere = (date: string) => getDayStatus(date, added).canTrade !== false;
  const holidays = [...new Set([...fed.keys(), ...nyse.keys()])].filter(opensHere).map((date) => {
    const noCable = fed.has(date);
    const noNyse = nyse.has(date);
    const name = (nyse.get(date) ?? fed.get(date)!).replace(" (trasladado)", "");
    return makeEvent(
      {
        scores: score(noCable ? 2 : 1, 0, 2, 0, 1),
        instruments: ["Soberanos en dólares", "BOPREAL", "ONs", "CEDEARs"],
        markets: noCable ? ["EE.UU.", "Cable"] : ["EE.UU."],
        operational: [
          noCable ? "No se liquida dólar cable (especies C)." : "El sistema de pagos de EE.UU. funciona: el cable se liquida.",
          noNyse ? "Nueva York está cerrada: los CEDEARs y los Globales operan sin referencia de afuera." : "Nueva York opera acciones; el mercado de bonos suele cerrar.",
        ].join(" "),
        relevance: "Suele haber menos volumen en los títulos en dólares.",
      },
      {
        id: `eeuu-${slug(name)}-${date.slice(0, 7)}`,
        title: `Feriado en EE.UU.: ${name}`,
        description: noNyse && noCable ? "Cierran la bolsa de Nueva York y el sistema de pagos." : noNyse ? "Cierra la bolsa de Nueva York." : "Cierra el sistema de pagos en dólares.",
        category: "INTERNACIONAL",
        subcategory: "Feriado de EE.UU.",
        org: noNyse ? "NYSE" : "Reserva Federal",
        date,
        time: null,
        confirmation: "CONFIRMADO",
        source: noNyse ? marketDays.nyse.source : marketDays.fed.source,
        checkedAt,
      }
    );
  });
  const closes = early.filter(([date]) => opensHere(date)).map(([date, time, name]) => {
    const local = toBuenosAires(date, time, "America/New_York").time;
    return makeEvent(
      {
        scores: score(1, 0, 1, 0, 0),
        instruments: ["CEDEARs", "Acciones"],
        markets: ["EE.UU."],
        operational: `Desde las ${local} los CEDEARs operan sin referencia de Nueva York.`,
        relevance: null,
      },
      {
        id: `eeuu-cierre-${date}`,
        title: `Nueva York cierra a las ${local}: ${name}`,
        description: "Media rueda en la bolsa de Nueva York.",
        category: "INTERNACIONAL",
        subcategory: "Horario especial",
        org: "NYSE",
        date,
        time: local,
        sourceTime: `${time} ET`,
        confirmation: "CONFIRMADO",
        source: marketDays.nyse.source,
        checkedAt,
      }
    );
  });
  return [...holidays, ...closes].filter(inRange(range));
}

// ---------------------------------------------------------------------------
// INDEC, BCRA, Hacienda y Tesoro
// ---------------------------------------------------------------------------

const ORDINALS = ["primer", "segundo", "tercer", "cuarto"];
function periodText(period: string, months: 1 | 3 | 6): string {
  if (months === 1) return formatMonthLabel(period);
  return `${ORDINALS[Number(period.slice(5, 7)) / months - 1]} ${months === 3 ? "trimestre" : "semestre"} de ${period.slice(0, 4)}`;
}

const PUBLISHER: Record<ReleaseOrg, { name: string; of: string }> = {
  INDEC: { name: "El INDEC", of: "del INDEC" },
  BCRA: { name: "El BCRA", of: "del BCRA" },
  Hacienda: { name: "La Secretaría de Hacienda", of: "de la Secretaría de Hacienda" },
};

function releaseSource({ release, date }: ReleaseEvent): CalendarSource {
  const { org } = getReleaseDef(release);
  if (org === "INDEC") return source("INDEC, Calendario de difusión", indecCalendarUrl(date.slice(0, 7)));
  if (org === "Hacienda") return source("Secretaría de Hacienda, Calendario de publicación", CALENDAR_PAGES.hacienda);
  return source("BCRA, Calendario de informes", release === "planilla-reservas" ? CALENDAR_PAGES.bcraReservas : CALENDAR_PAGES.bcra);
}

export function buildReleases(events: readonly ReleaseEvent[], checkedAt: string): CalendarEvent[] {
  return events.map((event) => {
    const def = getReleaseDef(event.release);
    const period = periodText(event.period, def.covers);
    return makeEvent(releaseProfile(event.release), {
      id: `macro-${event.release}-${event.period}`,
      title: `${def.label}: ${period}`,
      description: `Publicación ${PUBLISHER[def.org].of}. Dato de ${period}.`,
      category: "MACRO",
      subcategory: def.label,
      org: def.org,
      date: event.date,
      time: event.time,
      ...(event.time ? {} : { confirmationNote: `${PUBLISHER[def.org].name} informa el día y no la hora.` }),
      confirmation: "CONFIRMADO",
      source: releaseSource(event),
      checkedAt,
    });
  });
}

type AuctionRow = [call: string, date: string, settlement: string];
interface AuctionResult {
  date: string;
  settlementDate: string;
  offeredBillionsArs: number;
  awardedBillionsArs: number;
  maturingBillionsArs: number;
  sourceUrl: string;
}

const AUCTION: EventProfile = {
  scores: score(1, 2, 3, 1, 2),
  instruments: PESOS,
  markets: ["Mercado primario", "BYMA"],
  operational: "Las ofertas se presentan a través de un agente, que puede cerrar antes que el Tesoro.",
  relevance: "La tasa de corte es referencia para la curva en pesos. Lo que el Tesoro no renueva vuelve al mercado como pesos.",
};
const billions = (n: number) => `$\u00a0${formatNumberAR(n, 2)} billones`;

/** Llamado, licitación y liquidación. `upcoming` trae las de hoy en adelante, con el llamado si ya salió. */
export function buildAuctions(upcoming: readonly TreasuryAuction[], todayISO: string, checkedAt: string): CalendarEvent[] {
  const rows = cronograma.auctions as AuctionRow[];
  const results = auctionResults.auctions as AuctionResult[];
  const plannedRow = (a: { date: string; settlement: string }) => rows.find(([, date, settlement]) => date === a.date || settlement === a.settlement);
  const planned = source(cronograma.source, cronograma.sourceUrl);
  const past = rows
    .filter(([, date]) => date < todayISO && !upcoming.some((a) => plannedRow(a)?.[1] === date))
    .map(([, date, settlement]): TreasuryAuction => ({ date, settlement, closes: null, instruments: [], url: cronograma.sourceUrl }));
  // Las que se licitaron fuera del cronograma, o cuando el cronograma del año todavía no está.
  const unplanned = results
    .filter((r) => r.date < todayISO && !plannedRow({ date: r.date, settlement: r.settlementDate }))
    .map((r): TreasuryAuction => ({ date: r.date, settlement: r.settlementDate, closes: null, instruments: [], url: r.sourceUrl }));

  return [...past, ...unplanned, ...upcoming].flatMap((auction) => {
    const row = plannedRow(auction);
    // El día previsto identifica a la licitación: si el llamado la corre, sigue siendo la misma.
    const id = `licitacion-${row?.[1] ?? auction.date}`;
    const result = results.find((r) => r.date === auction.date);
    const called = auction.closes !== null;
    const confirmation: Confirmation = called || result ? "CONFIRMADO" : "TENTATIVO";
    const note = confirmation === "TENTATIVO" ? { confirmationNote: "Fecha del cronograma anual, que la Secretaría de Finanzas puede cambiar en el llamado." } : {};
    const from: CalendarSource = result
      ? source("Secretaría de Finanzas, resultado", result.sourceUrl)
      : called
        ? source("Secretaría de Finanzas, llamado", auction.url)
        : planned;
    const shared = { category: "TESORO" as const, org: "Secretaría de Finanzas", confirmation, ...note, source: from, checkedAt };
    const tickers = auction.instruments.flatMap((i) => (i.ticker ? [i.ticker] : []));
    const facts = [
      { label: "Liquidación", value: formatDateAR(auction.settlement) },
      ...(result
        ? [
            { label: "Ofertado", value: billions(result.offeredBillionsArs) },
            { label: "Adjudicado", value: billions(result.awardedBillionsArs) },
            { label: "Vencía", value: billions(result.maturingBillionsArs) },
            { label: "Renovado", value: `${formatNumberAR((100 * result.awardedBillionsArs) / result.maturingBillionsArs, 0)}%` },
          ]
        : []),
      ...(auction.instruments.length > 0
        ? [{ label: "Ofrece", value: auction.instruments.map((i) => i.ticker ?? `nuevo ${formatDateAR(i.maturity)}`).join(", ") }]
        : []),
    ];
    const events = [
      makeEvent(AUCTION, {
        ...shared,
        id,
        title: "Licitación del Tesoro en pesos",
        description: result ? "Ya se adjudicó." : called
            ? "Llamado publicado, con los títulos que se ofrecen."
            : auction.date < todayISO
              ? "Fecha del cronograma. No tenemos cargado el resultado."
              : "Todavía no salió el llamado con los títulos que se ofrecen.",
        subcategory: "Licitación",
        date: auction.date,
        time: auction.closes,
        ...(called ? {} : { confirmationNote: result ? "No tenemos cargada la hora de cierre." : note.confirmationNote }),
        ...(tickers.length > 0 ? { tickers } : {}),
        facts,
      }),
      makeEvent(
        {
          ...AUCTION,
          scores: score(1, 0, 3, 0, 1),
          operational: "Quien compró en la licitación tiene que tener los pesos ese día.",
          relevance: "Sale plata del mercado, o vuelve si el Tesoro no renovó todo lo que vencía.",
        },
        {
          ...shared,
          id: `${id}-liquidacion`,
          title: `Liquida la licitación del ${formatDateAR(auction.date)}`,
          description: "Entrega de los títulos adjudicados contra el pago.",
          subcategory: "Liquidación",
          date: auction.settlement,
          time: null,
        }
      ),
    ];
    if (row) {
      events.push(
        makeEvent(
          {
            ...AUCTION,
            scores: score(1, 1, 1, 0, 1),
            operational: "Ahí se sabe qué títulos se ofrecen y hasta qué hora se reciben ofertas.",
            relevance: "El menú de títulos adelanta qué parte de la curva busca financiar el Tesoro.",
          },
          {
            ...shared,
            confirmation: row[0] < todayISO && called ? "CONFIRMADO" : "TENTATIVO",
            id: `${id}-llamado`,
            title: `Llamado a la licitación del ${formatDateAR(auction.date)}`,
            description: "La Secretaría de Finanzas publica las condiciones.",
            subcategory: "Llamado",
            confirmationNote: "Día previsto en el cronograma anual.",
            source: planned,
            date: row[0],
            time: null,
          }
        )
      );
    }
    return events;
  });
}

// ---------------------------------------------------------------------------
// Internacional
// ---------------------------------------------------------------------------

export interface UsAuction {
  term: "10-Year" | "30-Year";
  reopening: boolean;
  announced: string;
  date: string;
  settlement: string;
}

export const UST_SCHEDULE_URL = "https://home.treasury.gov/system/files/221/Tentative-Auction-Schedule.xml";

export function buildUsAuctions(auctions: readonly UsAuction[], todayISO: string, checkedAt: string): CalendarEvent[] {
  return auctions.map((a) => {
    const years = a.term === "10-Year" ? 10 : 30;
    const announced = a.announced <= todayISO;
    return makeEvent(
      {
        scores: score(0, 2, 0, 1, 0),
        instruments: ["Soberanos en dólares", "BOPREAL", "ONs"],
        markets: ["EE.UU."],
        operational: null,
        relevance: "Una demanda floja puede subir los rendimientos contra los que se mide el riesgo país.",
      },
      {
        // Hay una por mes de cada plazo: el mes la identifica aunque se corra el día.
        id: `ust-${years}-${a.date.slice(0, 7)}`,
        title: `Licitación del bono de EE.UU. a ${years} años`,
        description: a.reopening ? "Reapertura del título vigente." : "Título nuevo.",
        category: "INTERNACIONAL",
        subcategory: "Licitación de EE.UU.",
        org: "Tesoro de EE.UU.",
        date: a.date,
        time: null,
        confirmation: announced ? "CONFIRMADO" : "TENTATIVO",
        confirmationNote: announced ? "El calendario del Tesoro no trae la hora." : `El Tesoro de EE.UU. la anuncia el ${formatDateAR(a.announced)}.`,
        facts: [{ label: "Liquidación", value: formatDateAR(a.settlement) }],
        source: source("Tesoro de EE.UU., calendario tentativo", UST_SCHEDULE_URL),
        checkedAt,
      }
    );
  });
}

interface GlobalRow {
  kind: GlobalKind;
  key: string;
  date: string;
  start?: string;
  time: string | null;
  detail?: string;
  history?: CalendarChange[];
}

export function buildGlobal(range: Range): CalendarEvent[] {
  return (globalEvents.events as GlobalRow[])
    .map((row) => {
      const { title, org, subcategory, description, hasPeriod, tentative, ...profile } = GLOBAL[row.kind];
      const local = row.time ? toBuenosAires(row.date, row.time, globalEvents.timeZone) : null;
      return makeEvent(profile, {
        id: `global-${row.kind}-${row.key}`,
        title: hasPeriod ? `${title}: ${formatMonthLabel(row.key)}` : title,
        description: [description, row.detail].filter(Boolean).join(" "),
        category: "INTERNACIONAL",
        subcategory,
        org,
        date: local?.date ?? row.date,
        time: local?.time ?? null,
        ...(row.time ? { sourceTime: `${Number(row.time.slice(0, 2))}${row.time.slice(2)} ET` } : {}),
        confirmation: tentative ? "TENTATIVO" : "CONFIRMADO",
        ...(tentative ? { confirmationNote: tentative } : {}),
        source: globalEvents.sources[row.kind === "fomc-estrategia" ? "fomc" : row.kind],
        checkedAt: globalEvents.readOn,
        history: row.history ?? [],
      });
    })
    .filter(inRange(range));
}

// ---------------------------------------------------------------------------
// Derivados
// ---------------------------------------------------------------------------

const BYMA_EXPIRY = source("BYMA, Calendario bursátil 2026", marketDays.byma.source.url);
const A3_RULES = source("A3 Mercados, contratos", "https://matbarofex.com.ar/index.php/documentos/legales/calendario-2026");

const lastSessionOnOrBefore = (iso: string, added: NewHolidays) => {
  let day = iso;
  while (getDayStatus(day, added).canTrade === false) day = addDays(day, -1);
  return day;
};

export function buildDerivatives(range: Range, added: NewHolidays): CalendarEvent[] {
  const checkedAt = marketDays.byma.readOn;
  return monthsOf(range)
    .flatMap((month) => {
      const label = formatMonthLabel(month);
      const last = lastDayOfMonth(month);
      const official = marketDays.byma.years.includes(Number(month.slice(0, 4)));
      const thirdFriday = dayRange(`${month}-15`, `${month}-21`).find((d) => weekdayOf(d) === 5)!;
      const lastBusiness = subArgBusinessDays(addDays(last, 1), 1);
      const sessions = dayRange(`${month}-01`, last).filter((d) => !isWeekend(d) && getDayStatus(d, added).canTrade !== false);
      const rule = "Se calcula con la regla del contrato.";
      const evenMonth = Number(month.slice(5)) % 2 === 0;
      return [
        makeEvent(
          {
            scores: score(2, 0, 1, 1, 3),
            instruments: ["Opciones", "Acciones"],
            markets: ["BYMA"],
            operational: "La serie que vence se opera hasta las 15:30 y se ejerce hasta las 15:59.",
            relevance: "Puede haber más movimiento en las acciones con mucho interés abierto cerca del precio de ejercicio.",
          },
          {
            id: `opciones-byma-${month}`,
            title: `Vencen las opciones sobre acciones: ${label}`,
            description: "Tercer viernes del mes.",
            category: "DERIVADOS",
            subcategory: "Opciones",
            org: "BYMA",
            date: lastSessionOnOrBefore(thirdFriday, added),
            time: "15:30",
            confirmation: official ? "CONFIRMADO" : "ESTIMADO",
            ...(official ? {} : { confirmationNote: `${rule} BYMA todavía no publicó los vencimientos de ese año.` }),
            source: BYMA_EXPIRY,
            checkedAt,
          }
        ),
        makeEvent(
          {
            scores: score(2, 1, 2, 2, 3),
            instruments: ["Futuros de dólar", "Dólar linked", ...(evenMonth ? (["Futuros de índice"] as const) : [])],
            markets: ["A3"],
            operational: "Hay que cerrar la posición o pasarla al mes siguiente: a los que quedan abiertos se les paga la diferencia contra el A3500 de ese día.",
            relevance: "Los pases al mes siguiente concentran volumen en los últimos días.",
          },
          {
            id: `dlr-a3-${month}`,
            title: `Vence el dólar futuro de A3: ${label}`,
            description: `Último día hábil del mes.${evenMonth ? " También vence el futuro del índice A3 500, que tiene contratos en los meses pares." : ""}`,
            category: "DERIVADOS",
            subcategory: "Futuros",
            org: "A3 Mercados",
            date: lastBusiness,
            time: null,
            confirmation: "ESTIMADO",
            confirmationNote:
              month.endsWith("-12") ? `${rule} El 31/12 no lo contamos como hábil: confirmá con A3 si opera ese día.` : rule,
            source: A3_RULES,
            checkedAt,
          }
        ),
        makeEvent(
          {
            scores: score(1, 0, 1, 1, 2),
            instruments: ["Futuros de índice", "Futuros de tasa y bonos", "Futuros de dólar", "Opciones"],
            markets: ["BYMA"],
            operational: "Vencen los futuros de índice, títulos públicos, caución y dólar, y las opciones sobre bonos. El de dólar opera ese día hasta las 14:00.",
            relevance: null,
          },
          {
            id: `futuros-byma-${month}`,
            title: `Vencen los futuros de BYMA: ${label}`,
            description: "Último día hábil del mes.",
            category: "DERIVADOS",
            subcategory: "Futuros",
            org: "BYMA",
            date: lastBusiness,
            time: null,
            confirmation: official ? "CONFIRMADO" : "ESTIMADO",
            ...(official ? {} : { confirmationNote: `${rule} BYMA todavía no publicó los vencimientos de ese año.` }),
            source: BYMA_EXPIRY,
            checkedAt,
          }
        ),
        makeEvent(
          {
            scores: score(1, 0, 1, 1, 2),
            instruments: ["Agro"],
            markets: ["A3"],
            operational: "Desde la rueda siguiente, el futuro del mes ya no se negocia y va a entrega.",
            relevance: null,
          },
          {
            id: `agro-a3-${month}`,
            title: `Última rueda del futuro agro: ${label}`,
            description: "La rueda anterior a las últimas cinco del mes. Ese día también vencen las opciones del mes siguiente.",
            category: "DERIVADOS",
            subcategory: "Agro",
            org: "A3 Mercados",
            date: sessions.at(-6)!,
            time: null,
            confirmation: "ESTIMADO",
            confirmationNote: rule,
            source: A3_RULES,
            checkedAt,
          }
        ),
      ];
    })
    .filter(inRange(range));
}

// ---------------------------------------------------------------------------
// Política, empresas y normas
// ---------------------------------------------------------------------------

export function buildPolitics(range: Range, checkedAt: string): CalendarEvent[] {
  const vote: EventProfile = {
    scores: score(1, 3, 2, 3, 3),
    instruments: ["Soberanos en dólares", "BOPREAL", "Acciones", "Futuros de dólar", "Tasa fija", "CER"],
    markets: ["BYMA", "A3"],
    operational: "Se vota un domingo: el resultado se refleja en la rueda siguiente.",
    relevance: "Cambia lo que se espera de la política económica y de los pagos de deuda posteriores.",
  };
  const shared = { category: "REGULACION" as const, subcategory: "Elecciones", time: null, checkedAt };
  return [
    makeEvent(vote, {
      ...shared,
      id: `eleccion-${ELECTION.year}`,
      title: `Elección presidencial ${ELECTION.year}`,
      description: "Primera vuelta: cuarto domingo de octubre.",
      org: "Poder Ejecutivo",
      date: ELECTION.firstRound,
      confirmation: "ESTIMADO",
      confirmationNote: "Sale del Código Electoral. Falta el decreto que convoca.",
      source: source("Código Electoral Nacional, art. 53", ELECTION.firstRoundSource),
    }),
    makeEvent(vote, {
      ...shared,
      id: `balotaje-${ELECTION.year}`,
      title: `Balotaje ${ELECTION.year}`,
      description: "Segunda vuelta, solo si ninguna fórmula gana en la primera.",
      org: "Poder Ejecutivo",
      date: ELECTION.runoff,
      confirmation: ELECTION.runoffConfirmed ? "CONFIRMADO" : "TENTATIVO",
      confirmationNote: "Fecha de la prensa. La Constitución da hasta 30 días después de la primera vuelta.",
      source: source("Constitución Nacional, art. 96", "https://www.argentina.gob.ar/normativa/nacional/ley-24430-804/texto"),
    }),
    makeEvent(
      { ...vote, scores: score(0, 3, 1, 2, 2), operational: null },
      {
        ...shared,
        id: `gobierno-${ELECTION.year}`,
        title: "Cambio de gobierno",
        description: "Termina el mandato presidencial de cuatro años.",
        org: "Poder Ejecutivo",
        date: NEXT_GOVERNMENT_DATE,
        confirmation: "CONFIRMADO",
        source: source("Constitución Nacional, art. 91", "https://www.argentina.gob.ar/normativa/nacional/ley-24430-804/texto"),
      }
    ),
  ].filter(inRange(range));
}

/** Días corridos desde el cierre que da la RG CNV 1115/2026, vigente desde marzo de 2026. */
const ANNUAL_DAYS = 70;
const QUARTER_DAYS = 42;

export function buildBalanceDeadlines(range: Range): CalendarEvent[] {
  const norm = regulatory.events.find((e) => e.id === "cnv-rg-1115")!;
  const years = [...new Set([range.from, range.until].map((d) => Number(d.slice(0, 4))))];
  return Array.from({ length: years.at(-1)! - years[0] + 2 }, (_, i) => years[0] - 1 + i)
    .flatMap((year) => [
      { end: `${year}-03-31`, name: "primer trimestre", days: QUARTER_DAYS },
      { end: `${year}-06-30`, name: "segundo trimestre", days: QUARTER_DAYS },
      { end: `${year}-09-30`, name: "tercer trimestre", days: QUARTER_DAYS },
      { end: `${year}-12-31`, name: "año", days: ANNUAL_DAYS },
    ])
    .filter(({ end }) => end >= norm.date)
    .map(({ end, name, days }) =>
      makeEvent(
        {
          scores: score(1, 0, 0, 2, 1),
          instruments: ["Acciones", "ONs"],
          markets: ["BYMA"],
          operational: "Es el último día para presentar: cada empresa puede publicar antes.",
          relevance: "Los resultados pueden mover la acción y el riesgo de crédito de sus ONs.",
        },
        {
          id: `balances-${end}`,
          title: `Vence el plazo de los balances: ${name === "año" ? `año ${end.slice(0, 4)}` : `${name} de ${end.slice(0, 4)}`}`,
          description: `Para las empresas que cierran ejercicio en diciembre: ${days} días corridos desde el ${formatDateAR(end)}. También hay que presentarlo dentro de los dos días hábiles de que lo apruebe el directorio.`,
          category: "CORPORATIVO",
          subcategory: "Balances",
          org: "CNV",
          date: addDays(end, days),
          time: null,
          confirmation: "ESTIMADO",
          confirmationNote: "Se calcula con el plazo de la RG 1115/2026. Las empresas con otro cierre tienen otras fechas.",
          source: norm.source,
          checkedAt: regulatory.readOn,
        }
      )
    )
    .filter(inRange(range));
}

export function buildRegulatory(range: Range): CalendarEvent[] {
  return regulatory.events
    .map(({ scores, dateMeans, instruments, markets, operational, relevance, ...rest }) =>
      makeEvent({ scores, instruments, markets, operational, relevance } as EventProfile, {
        ...rest,
        category: "REGULACION",
        subcategory: "Norma",
        time: null,
        confirmation: "CONFIRMADO",
        facts: [{ label: "La fecha es", value: dateMeans }],
        checkedAt: regulatory.readOn,
      })
    )
    .filter(inRange(range));
}

/** Por día; en cada uno, primero cómo opera el mercado, después lo que tiene hora y al final el resto por importancia. */
export const sortEvents = (events: readonly CalendarEvent[]) =>
  events.toSorted(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      Number(b.category === "MERCADO") - Number(a.category === "MERCADO") ||
      (a.time ?? "99").localeCompare(b.time ?? "99") ||
      b.impact.total - a.impact.total ||
      a.id.localeCompare(b.id)
  );
