import { getMacroSeriesDef, type MacroSeriesId } from "@/data/macro/catalog";
import type { LiveCountryRisk } from "@/engine/curveAnalyticsEngine";
import { assessFreshness } from "@/engine/macro/freshness";
import { caucionLabel, type CaucionQuote } from "@/engine/macro/caucionQuote";
import { changeOverSessions, lastOnOrBefore, oneYearBefore, sessionChanges } from "@/engine/macro/points";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { formatNumberAR } from "@/lib/format";
import { formatDayMonth, formatMacroValue, liveRiskText, NBSP, signedText } from "@/lib/macro/formatMacro";
import type { MacroPoint, ReleaseEvent } from "@/types/macro";
import type { MarketHistoryPoint } from "@/types/turbonos";

/**
 * Tabla de mercado del monitoreo general: nivel, cambios y dónde está cada cosa dentro de su
 * último año. Sin opinión: qué está bien o mal lo decide quien mira.
 */
export type MarketRowId = "dolar" | "techo" | "mep" | "ccl" | "brecha" | "caucion" | "baibar" | "tamar" | "riesgo" | "reservas";

/** Ruedas de cada columna: la última, una semana y un mes. */
export const MOVE_SESSIONS = [1, 5, 20] as const;
export type MoveSessions = (typeof MOVE_SESSIONS)[number];

/** Desde acá un movimiento se resalta: fue más grande que el 95% de los del último año. */
const UNUSUAL_QUANTILE = 0.95;
/** Un año tiene unas 240 ruedas: con menos que esto, ni el rango ni lo poco común son de 12 meses. */
const MIN_HISTORY = 200;

export interface MarketMove {
  text: string;
  unusual: boolean;
}

export interface MarketRow {
  id: MarketRowId;
  label: string;
  group: "Dólar, en pesos" | "Tasas en pesos, TNA" | "Riesgo y reservas";
  /** Un número para completar el renglón. Vacío si no hace falta. */
  note: string;
  /** null si falta el dato. */
  value: string | null;
  moves: Record<MoveSessions, MarketMove | null>;
  /**
   * Mínimo y máximo de 12 meses, y qué porcentaje de esos días estuvo más abajo que hoy. Se mide en
   * días y no en distancia: un solo salto estira el máximo y deja a todos los demás pegados al mínimo.
   */
  range: { min: string; max: string; percentile: number } | null;
  /** Fecha del dato, o "En vivo". */
  when: string;
  delayed: boolean;
}

export interface LiveFx {
  mep: number | null;
  ccl: number | null;
  mepPctChange: number | null;
  cclPctChange: number | null;
}

/** Las series que usa la pantalla general: si una falla, se avisa arriba. */
export const OVERVIEW_SERIES: readonly MacroSeriesId[] = [
  "dolar-oficial",
  "banda-techo",
  "banda-piso",
  "riesgo-pais",
  "baibar",
  "tamar",
  "reservas",
  "compras-bcra",
  "repo-saldo",
  "base-monetaria",
  "depositos-dolares",
  "inflacion-mensual",
  "inflacion-interanual",
  "ipc-nucleo",
  "rem-inflacion",
  "rem-nucleo",
  "rem-inflacion-12m",
  "exportaciones",
  "importaciones",
  "saldo-comercial",
  "emae-indice",
  "emae-interanual",
  "emae-mensual",
];

/** Cómo se escribe un valor y cómo se mide su cambio. */
interface Measure {
  value: (v: number) => string;
  /** Sin unidad, para los extremos del rango. */
  short: (v: number) => string;
  change: (from: number, to: number) => number;
  decimals: number;
  suffix: string;
}

const difference = (from: number, to: number) => to - from;
const PRICE: Measure = {
  value: (v) => formatNumberAR(v, 2),
  short: (v) => formatNumberAR(v, 0),
  change: (from, to) => (to / from - 1) * 100,
  decimals: 2,
  suffix: "%",
};
const RATE: Measure = {
  value: (v) => formatMacroValue(v, "PCT"),
  short: (v) => formatNumberAR(v, 1),
  change: difference,
  decimals: 1,
  suffix: `${NBSP}pp`,
};
const whole = (v: number) => formatNumberAR(v, 0);
const WHOLE: Measure = { value: whole, short: whole, change: difference, decimals: 0, suffix: "" };

/** Si un cambio de `sessions` ruedas supera al 95% de los del último año. */
function isUnusual(year: readonly MacroPoint[], sessions: number, measure: Measure, change: number): boolean {
  const sizes = sessionChanges(year, sessions).map(({ from, to }) => Math.abs(measure.change(from[1], to[1])));
  if (sizes.length < MIN_HISTORY) return false;
  const threshold = sizes.sort((a, b) => a - b)[Math.floor(UNUSUAL_QUANTILE * (sizes.length - 1))];
  return Math.abs(change) > threshold;
}

const lastYear = (points: readonly MacroPoint[]): MacroPoint[] => {
  const from = points.length > 0 ? oneYearBefore(points[points.length - 1][0]) : "";
  return points.filter(([date]) => date >= from);
};

function describe(points: readonly MacroPoint[], measure: Measure): Pick<MarketRow, "value" | "moves" | "range"> {
  const last = points.at(-1);
  if (!last) return { value: null, moves: { 1: null, 5: null, 20: null }, range: null };
  const year = lastYear(points);
  const move = (sessions: MoveSessions): MarketMove | null => {
    const step = changeOverSessions(points, sessions);
    if (!step) return null;
    const change = measure.change(step.from[1], step.to[1]);
    return { text: signedText(change, measure.decimals, measure.suffix), unusual: isUnusual(year, sessions, measure, change) };
  };
  const values = year.map(([, v]) => v);
  const min = Math.min(...values);
  const max = Math.max(...values);
  return {
    value: measure.value(last[1]),
    moves: { 1: move(1), 5: move(5), 20: move(20) },
    range:
      year.length >= MIN_HISTORY && max > min
        ? {
            min: measure.short(min),
            max: measure.short(max),
            percentile: (values.filter((v) => v < last[1]).length / (values.length - 1)) * 100,
          }
        : null,
  };
}

export function buildMarketRows(input: {
  series: MacroSeriesPoints;
  todayISO: string;
  calendar?: readonly ReleaseEvent[];
  /** Rueda de los precios de bonos, y si sigue abierta. */
  session: { date: string; open: boolean };
  fx: LiveFx;
  /** Cierres guardados del MEP, el CCL y la caución. */
  history: readonly MarketHistoryPoint[];
  /** null si no hay dato de mercado. */
  caucion: CaucionQuote | null;
  /** Riesgo país de la rueda en curso, estimado con los Globales. null si ya se publicó. */
  liveRisk: LiveCountryRisk | null;
}): MarketRow[] {
  const { series, todayISO, calendar = [], session, fx, history, caucion, liveRisk } = input;

  const macro = (id: MacroSeriesId, points: readonly MacroPoint[], measure: Measure) => {
    const last = points.at(-1);
    return {
      ...describe(points, measure),
      when: last ? formatDayMonth(last[0]) : "Sin dato",
      delayed: last !== undefined && assessFreshness(getMacroSeriesDef(id)!, series[id], todayISO, calendar).state === "demorado",
    };
  };
  const official = series["dolar-oficial"].filter(([date]) => date <= todayISO);
  const ceilingAt = (date: string) => lastOnOrBefore(series["banda-techo"], date)?.[1] ?? null;
  const room = official.flatMap(([date, value]): MacroPoint[] => {
    const ceiling = ceilingAt(date);
    return ceiling === null ? [] : [[date, (ceiling / value - 1) * 100]];
  });
  const ceilingNow = room.length > 0 ? ceilingAt(room[room.length - 1][0]) : null;

  /** Los cierres guardados y, al final, el precio de ahora en su rueda. */
  const withLive = (key: "mep" | "ccl" | "caucion1dTna", live: number | null, date = session.date): MacroPoint[] => {
    const closes = history.flatMap((h): MacroPoint[] => (h[key] === null ? [] : [[h.date, h[key]]]));
    return live === null ? closes : [...closes.filter(([day]) => day < date), [date, live]];
  };
  const market = (points: readonly MacroPoint[], live: boolean, measure: Measure) => {
    const last = points.at(-1);
    return {
      ...describe(points, measure),
      when: !last ? "Sin dato" : live && session.open ? "En vivo" : formatDayMonth(last[0]),
      delayed: false,
    };
  };
  // El cambio de la rueda es el mismo que muestra la barra de arriba: sale de los mismos precios.
  const dollar = (points: readonly MacroPoint[], live: number | null, sessionPct: number | null) => {
    const row = market(points, live !== null, PRICE);
    if (live === null || sessionPct === null) return row;
    const move = { text: signedText(sessionPct, PRICE.decimals, PRICE.suffix), unusual: isUnusual(lastYear(points), 1, PRICE, sessionPct) };
    return { ...row, moves: { ...row.moves, 1: move } };
  };
  const mep = withLive("mep", fx.mep);
  const ccl = withLive("ccl", fx.ccl);
  const gap = ccl.flatMap(([date, value]): MacroPoint[] => {
    const then = lastOnOrBefore(official, date);
    return then ? [[date, (value / then[1] - 1) * 100]] : [];
  });
  // Los cierres guardados son a 1 día: con otro plazo no se comparan.
  const overnight = caucion?.days === 1 ? withLive("caucion1dTna", caucion.tna, caucion.date ?? undefined) : [];

  const fxGroup = "Dólar, en pesos" as const;
  const rates = "Tasas en pesos, TNA" as const;
  const risk = "Riesgo y reservas" as const;
  return [
    { id: "dolar", label: "Oficial", group: fxGroup, note: "", ...macro("dolar-oficial", official, PRICE) },
    {
      id: "techo",
      label: "Distancia al techo",
      group: fxGroup,
      note: ceilingNow === null ? "" : `Techo: ${PRICE.value(ceilingNow)}`,
      ...macro("dolar-oficial", room, RATE),
    },
    { id: "mep", label: "MEP", group: fxGroup, note: "", ...dollar(mep, fx.mep, fx.mepPctChange) },
    { id: "ccl", label: "CCL", group: fxGroup, note: "", ...dollar(ccl, fx.ccl, fx.cclPctChange) },
    { id: "brecha", label: "Brecha del CCL", group: fxGroup, note: "", ...market(gap, fx.ccl !== null, RATE) },
    {
      id: "caucion",
      label: caucionLabel(caucion?.days ?? 1),
      group: rates,
      note: caucion && caucion.days > 1 ? "No hay a 1 día" : "",
      ...describe(overnight, RATE),
      value: caucion ? RATE.value(caucion.tna) : null,
      when: !caucion ? "Sin dato" : caucion.date ? formatDayMonth(caucion.date) : "Sin fecha",
      delayed: false,
    },
    { id: "baibar", label: "BAIBAR", group: rates, note: "Entre bancos", ...macro("baibar", series.baibar, RATE) },
    { id: "tamar", label: "TAMAR", group: rates, note: "Plazo fijo mayorista", ...macro("tamar", series.tamar, RATE) },
    {
      id: "riesgo",
      label: "Riesgo país",
      group: risk,
      note: liveRisk ? `Estimado en vivo: ${liveRiskText(liveRisk)}` : "",
      ...macro("riesgo-pais", series["riesgo-pais"], WHOLE),
    },
    { id: "reservas", label: "Reservas brutas", group: risk, note: "US$ M", ...macro("reservas", series.reservas, WHOLE) },
  ];
}
