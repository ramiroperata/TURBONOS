import { getMacroSeriesDef, type MacroSeriesId } from "@/data/macro/catalog";
import type { LiveCountryRisk } from "@/engine/curveAnalyticsEngine";
import { assessFreshness } from "@/engine/macro/freshness";
import { caucionLabel, type CaucionQuote } from "@/engine/macro/caucionQuote";
import { changeOverSessions, lastOnOrBefore, oneYearBefore, sessionChanges } from "@/engine/macro/points";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { formatNumberAR } from "@/lib/format";
import { formatDayMonth, formatMacroValue, liveRiskText, NBSP, signedText } from "@/lib/macro/formatMacro";
import type { MacroPoint, MacroUnit, ReleaseEvent } from "@/types/macro";
import type { MarketHistoryPoint } from "@/types/turbonos";

/**
 * Tabla de mercado del monitoreo general: nivel, cambios y dónde está cada cosa dentro de su
 * último año. Sin opinión: qué está bien o mal lo decide quien mira.
 */
export type MarketRowId =
  | "dolar"
  | "techo"
  | "mep"
  | "ccl"
  | "brecha-mep"
  | "brecha"
  | "canje"
  | "caucion"
  | "baibar"
  | "tamar"
  | "riesgo"
  | "reservas";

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

/** Los números de un renglón sin redondear, para copiarlos a una planilla. */
export interface MarketNumbers {
  value: number | null;
  moves: Record<MoveSessions, number | null>;
  min: number | null;
  max: number | null;
}

export interface MarketRow {
  id: MarketRowId;
  label: string;
  group: "Dólar, en pesos" | "Tasas en pesos, TNA" | "Riesgo y reservas";
  /** Un número para completar el renglón. Vacío si no hace falta. */
  note: string;
  unit: MacroUnit;
  /** La historia que hay detrás de los cambios y del rango, para dibujarla. */
  points: readonly MacroPoint[];
  measure: Measure;
  numbers: MarketNumbers;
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

/**
 * Las series que usan la pantalla general y la de mesa: si una falla, se avisa arriba. De la planilla de
 * reservas y del REM va una por archivo: el resto falla junto.
 */
export const OVERVIEW_SERIES: readonly MacroSeriesId[] = [
  "dolar-oficial",
  "banda-techo",
  "riesgo-pais",
  "baibar",
  "tamar",
  "reservas",
  "reservas-netas",
  "encajes-dolares",
  "tesoro-dolares",
  "yuan",
  "compras-bcra",
  "repo-saldo",
  "depositos-dolares",
  "inflacion-mensual",
  "inflacion-interanual",
  "ipc-nucleo",
  "rem-inflacion",
  "rem-nucleo",
  "rem-dolar",
  "rem-exportaciones",
  "rem-importaciones",
  "exportaciones",
  "importaciones",
  "saldo-comercial",
  "emae-interanual",
  "emae-mensual",
];

/** Cómo se escribe un valor y cómo se mide su cambio. */
export interface Measure {
  value: (v: number) => string;
  /** Sin unidad, para los extremos del rango. */
  short: (v: number) => string;
  change: (from: number, to: number) => number;
  decimals: number;
  suffix: string;
  /** Por cuánto se divide el cambio al escribirlo: los pesos van en billones. */
  divisor?: number;
}

export const difference = (from: number, to: number) => to - from;
export const PRICE: Measure = {
  value: (v) => formatNumberAR(v, 2),
  short: (v) => formatNumberAR(v, 0),
  change: (from, to) => (to / from - 1) * 100,
  decimals: 2,
  suffix: "%",
};
export const RATE: Measure = {
  value: (v) => formatMacroValue(v, "PCT"),
  short: (v) => formatNumberAR(v, 1),
  change: difference,
  decimals: 1,
  suffix: `${NBSP}pp`,
};
const whole = (v: number) => formatNumberAR(v, 0);
export const WHOLE: Measure = { value: whole, short: whole, change: difference, decimals: 0, suffix: "" };

/** Una tasa que se sigue en puntos básicos. */
export const yieldMeasure = (decimals: number): Measure => ({
  value: (v) => `${formatNumberAR(v, decimals)}%`,
  short: (v) => formatNumberAR(v, 1),
  change: (from, to) => (to - from) * 100,
  decimals: 0,
  suffix: `${NBSP}pb`,
});

/** Un cambio ya medido, con su signo y su unidad. */
export const writeChange = (change: number, { divisor = 1, decimals, suffix }: Measure) => signedText(change / divisor, decimals, suffix);

/** Si un cambio de `sessions` ruedas supera al 95% de los del último año. */
function isUnusual(year: readonly MacroPoint[], sessions: number, measure: Measure, change: number): boolean {
  const sizes = sessionChanges(year, sessions).map(({ from, to }) => Math.abs(measure.change(from[1], to[1])));
  if (sizes.length < MIN_HISTORY) return false;
  const threshold = sizes.sort((a, b) => a - b)[Math.floor(UNUSUAL_QUANTILE * (sizes.length - 1))];
  return Math.abs(change) > threshold;
}

export const lastYear = (points: readonly MacroPoint[]): MacroPoint[] => {
  const from = points.length > 0 ? oneYearBefore(points[points.length - 1][0]) : "";
  return points.filter(([date]) => date >= from);
};

const perMove = <T>(read: (sessions: MoveSessions) => T): Record<MoveSessions, T> => ({ 1: read(1), 5: read(5), 20: read(20) });

export type Described = Pick<MarketRow, "value" | "moves" | "range" | "points" | "measure" | "numbers">;

/** Nivel, cambios y rango de una serie, escritos y en número. */
export function describePoints(points: readonly MacroPoint[], measure: Measure): Described {
  const last = points.at(-1);
  if (!last) {
    const none = perMove(() => null);
    return { value: null, moves: none, range: null, points, measure, numbers: { value: null, moves: none, min: null, max: null } };
  }
  const year = lastYear(points);
  const changes = perMove((sessions) => {
    const step = changeOverSessions(points, sessions);
    return step && measure.change(step.from[1], step.to[1]);
  });
  const move = (sessions: MoveSessions): MarketMove | null => {
    const change = changes[sessions];
    return change === null ? null : { text: writeChange(change, measure), unusual: isUnusual(year, sessions, measure, change) };
  };
  const values = year.map(([, v]) => v);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const hasRange = year.length >= MIN_HISTORY && max > min;
  return {
    value: measure.value(last[1]),
    moves: perMove(move),
    points,
    measure,
    numbers: { value: last[1], moves: changes, min: hasRange ? min : null, max: hasRange ? max : null },
    range: hasRange
      ? {
          min: measure.short(min),
          max: measure.short(max),
          percentile: (values.filter((v) => v < last[1]).length / (values.length - 1)) * 100,
        }
      : null,
  };
}

/**
 * El cambio de la rueda sale del cierre anterior que informan los precios, no de lo guardado: así está
 * aunque falte la historia. null deja el que ya tenía.
 */
export function withSessionMove<Row extends Described>(row: Row, change: number | null): Row {
  if (change === null) return row;
  const move = { text: writeChange(change, row.measure), unusual: isUnusual(lastYear(row.points), 1, row.measure, change) };
  return { ...row, moves: { ...row.moves, 1: move }, numbers: { ...row.numbers, moves: { ...row.numbers.moves, 1: change } } };
}

/** Lo que hace falta para describir una serie del tablero en la tabla. */
export interface SeriesRowContext {
  series: MacroSeriesPoints;
  todayISO: string;
  calendar?: readonly ReleaseEvent[];
}

/** Un renglón que sale de una serie del tablero: sus números, de qué fecha son y si está demorada. */
export function describeSeries(id: MacroSeriesId, points: readonly MacroPoint[], measure: Measure, { series, todayISO, calendar = [] }: SeriesRowContext) {
  const last = points.at(-1);
  return {
    ...describePoints(points, measure),
    when: last ? formatDayMonth(last[0]) : "Sin dato",
    delayed: last !== undefined && assessFreshness(getMacroSeriesDef(id)!, series[id], todayISO, calendar).state === "demorado",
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

  const macro = (id: MacroSeriesId, points: readonly MacroPoint[], measure: Measure) => describeSeries(id, points, measure, { series, todayISO, calendar });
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
      ...describePoints(points, measure),
      when: !last ? "Sin dato" : live && session.open ? "En vivo" : formatDayMonth(last[0]),
      delayed: false,
    };
  };
  // El cambio de la rueda es el mismo que muestra la barra de arriba: sale de los mismos precios.
  const dollar = (points: readonly MacroPoint[], live: number | null, sessionPct: number | null) =>
    withSessionMove(market(points, live !== null, PRICE), live === null ? null : sessionPct);
  const mep = withLive("mep", fx.mep);
  const ccl = withLive("ccl", fx.ccl);
  /** Cuánto más caro está que el oficial. Sin el A3500 de esa rueda va el anterior, y el renglón dice de cuándo es. */
  const gap = (points: readonly MacroPoint[], live: number | null) => {
    const pct = points.flatMap(([date, value]): MacroPoint[] => {
      const then = lastOnOrBefore(official, date);
      return then ? [[date, (value / then[1] - 1) * 100]] : [];
    });
    const last = pct.at(-1);
    const used = last && lastOnOrBefore(official, last[0]);
    return { note: used && used[0] < last[0] ? `Oficial del ${formatDayMonth(used[0])}` : "", unit: "PCT" as const, ...market(pct, live !== null, RATE) };
  };
  const mepByDate = new Map(mep);
  const swap = ccl.flatMap(([date, value]): MacroPoint[] => {
    const then = mepByDate.get(date);
    return then ? [[date, (value / then - 1) * 100]] : [];
  });
  // Los cierres guardados son a 1 día: con otro plazo no se comparan.
  const overnight = caucion?.days === 1 ? withLive("caucion1dTna", caucion.tna, caucion.date ?? undefined) : [];

  const overnightRow = describePoints(overnight, RATE);

  const fxGroup = "Dólar, en pesos" as const;
  const rates = "Tasas en pesos, TNA" as const;
  const risk = "Riesgo y reservas" as const;
  return [
    { id: "dolar", label: "Oficial", group: fxGroup, note: "", unit: "ARS_PER_USD", ...macro("dolar-oficial", official, PRICE) },
    {
      id: "techo",
      label: "Distancia al techo",
      group: fxGroup,
      note: ceilingNow === null ? "" : `Techo: ${PRICE.value(ceilingNow)}`,
      unit: "PCT",
      ...macro("dolar-oficial", room, RATE),
    },
    { id: "mep", label: "MEP", group: fxGroup, note: "", unit: "ARS_PER_USD", ...dollar(mep, fx.mep, fx.mepPctChange) },
    { id: "ccl", label: "CCL", group: fxGroup, note: "", unit: "ARS_PER_USD", ...dollar(ccl, fx.ccl, fx.cclPctChange) },
    { id: "brecha-mep", label: "Brecha del MEP", group: fxGroup, ...gap(mep, fx.mep) },
    { id: "brecha", label: "Brecha del CCL", group: fxGroup, ...gap(ccl, fx.ccl) },
    { id: "canje", label: "Canje CCL/MEP", group: fxGroup, note: "", unit: "PCT", ...market(swap, fx.mep !== null && fx.ccl !== null, RATE) },
    {
      id: "caucion",
      label: caucionLabel(caucion?.days ?? 1),
      group: rates,
      note: caucion && caucion.days > 1 ? "No hay a 1 día" : "",
      unit: "PCT",
      ...overnightRow,
      value: caucion ? RATE.value(caucion.tna) : null,
      numbers: { ...overnightRow.numbers, value: caucion?.tna ?? null },
      when: !caucion ? "Sin dato" : caucion.date ? formatDayMonth(caucion.date) : "Sin fecha",
      delayed: false,
    },
    { id: "baibar", label: "BAIBAR", group: rates, note: "Entre bancos", unit: "PCT", ...macro("baibar", series.baibar, RATE) },
    { id: "tamar", label: "TAMAR", group: rates, note: "Plazo fijo mayorista", unit: "PCT", ...macro("tamar", series.tamar, RATE) },
    {
      id: "riesgo",
      label: "Riesgo país",
      group: risk,
      note: liveRisk ? `Estimado: ${liveRiskText(liveRisk)}` : "",
      unit: "BPS",
      ...macro("riesgo-pais", series["riesgo-pais"], WHOLE),
    },
    { id: "reservas", label: "Reservas brutas", group: risk, note: "US$ M", unit: "USD_M", ...macro("reservas", series.reservas, WHOLE) },
  ];
}
