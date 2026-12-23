import { getMacroSeriesDef, type MacroSeriesId } from "@/data/macro/catalog";
import { assessFreshness } from "@/engine/macro/freshness";
import {
  COMFORTABLE_PCT_OF_BASE,
  movingAverage,
  PACE_BAND,
  PACE_SESSIONS,
  readPesoLiquidity,
  readPurchases,
  readShortRate,
  readTrend,
} from "@/engine/macro/liquidity";
import { lastOnOrBefore, oneYearBefore } from "@/engine/macro/points";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { formatNumberAR } from "@/lib/format";
import { NBSP } from "@/lib/macro/formatMacro";
import type { MacroPoint } from "@/types/macro";

/**
 * Lectura del día: seis estados y una frase, con reglas fijas. Los umbrales salen de cómo se
 * movió cada serie en 2026 y están escritos en la pantalla, para que se puedan discutir. No es un
 * pronóstico: dice cómo está cada cosa contra su propia historia.
 */
export type ReadingTone = "pos" | "neutral" | "warn" | "neg";
export type DayStateId = "techo" | "compras" | "reservas" | "repo" | "tasa" | "riesgo";

export interface DayState {
  id: DayStateId;
  title: string;
  value: string;
  unit: string;
  label: string;
  tone: ReadingTone;
  context: string;
  rule: string;
  /** Fecha del dato que manda. null si no hay dato. */
  date: string | null;
  delayed: boolean;
  /** La serie en el último año, para la línea chica. */
  spark: MacroPoint[];
}

export interface DayReading {
  /** Oraciones de la frase, ya con punto final. Vacío si no hay con qué armarla. */
  sentences: string[];
  /** Siempre los seis, en orden. Al que le falta un dato lo dice. */
  states: DayState[];
}

/** Las series que usa la lectura: si una falla, la tarjeta lo dice arriba de todo. */
export const READING_SERIES: readonly MacroSeriesId[] = [
  "dolar-oficial",
  "banda-techo",
  "compras-bcra",
  "reservas",
  "repo-saldo",
  "base-monetaria",
  "baibar",
  "tamar",
  "riesgo-pais",
];

/** Distancia al techo, en %: debajo de la primera se achica y debajo de la segunda está cerca. */
const CEILING_WATCH_PCT = 10;
const CEILING_NEAR_PCT = 5;
const RESERVES_TREND_PCT = 1;
const COUNTRY_RISK_SESSIONS = 5;
const COUNTRY_RISK_BPS = 25;

const STATE_TEXT: Record<DayStateId, Pick<DayState, "title" | "rule">> = {
  techo: {
    title: "Distancia al techo de la banda",
    rule: `Se achica debajo de ${CEILING_WATCH_PCT}% y está cerca debajo de ${CEILING_NEAR_PCT}%.`,
  },
  compras: { title: "Compras del BCRA por día, US$", rule: `Cambia si se aparta ${PACE_BAND * 100}% del promedio de 12 meses.` },
  reservas: { title: "Reservas brutas, US$", rule: `Suben o bajan con ${RESERVES_TREND_PCT}% de diferencia.` },
  repo: {
    title: "Pesos que los bancos dejan en el BCRA",
    rule: `Con margen desde ${COMFORTABLE_PCT_OF_BASE}% de la base. Faltan pesos si es negativo.`,
  },
  tasa: { title: "Tasa entre bancos (BAIBAR)", rule: "Tensa si supera a la TAMAR, que es a 30 días." },
  riesgo: { title: "Riesgo país", rule: `Sube o baja con ${COUNTRY_RISK_BPS} puntos en ${COUNTRY_RISK_SESSIONS} ruedas.` },
};
const STATE_ORDER = Object.keys(STATE_TEXT) as DayStateId[];

const num = (value: number, decimals: number) => formatNumberAR(value, decimals);
/** Los últimos doce meses hasta el último dato. */
const lastYear = (points: readonly MacroPoint[]): MacroPoint[] => {
  const from = points.length > 0 ? oneYearBefore(points[points.length - 1][0]) : "";
  return points.filter(([date]) => date >= from);
};
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export interface DayReadingInput {
  series: MacroSeriesPoints;
  todayISO: string;
  /** Caución a 1 día, TNA %. */
  overnightTna?: number | null;
  /** Riesgo país estimado en vivo con los Globales, en puntos básicos. */
  liveCountryRiskBps?: number | null;
}

export function buildDayReading({ series, todayISO, overnightTna, liveCountryRiskBps }: DayReadingInput): DayReading {
  const delayed = (id: MacroSeriesId) =>
    assessFreshness(getMacroSeriesDef(id)!, series[id], todayISO).state === "demorado";
  const found: Partial<Record<DayStateId, Omit<DayState, "id" | "title" | "rule">>> = {};

  // Dólar contra el techo -----------------------------------------------------
  const fx = lastOnOrBefore(series["dolar-oficial"], todayISO);
  const ceilingAt = (date: string) => lastOnOrBefore(series["banda-techo"], date)?.[1] ?? null;
  const ceiling = fx && ceilingAt(fx[0]);
  const room = fx && ceiling ? (ceiling / fx[1] - 1) * 100 : null;
  if (fx && ceiling && room !== null) {
    const near = room < CEILING_NEAR_PCT;
    const watch = room < CEILING_WATCH_PCT;
    found.techo = {
      value: num(room, 1),
      unit: "%",
      label: near ? "Cerca" : watch ? "Se achica" : "Holgada",
      tone: near ? "neg" : watch ? "warn" : "pos",
      context: `Dólar oficial a $${NBSP}${num(fx[1], 2)} y techo a $${NBSP}${num(ceiling, 2)}.`,
      date: fx[0],
      delayed: delayed("dolar-oficial"),
      spark: lastYear(series["dolar-oficial"]).flatMap(([date, value]): MacroPoint[] => {
        const top = ceilingAt(date);
        return top ? [[date, (top / value - 1) * 100]] : [];
      }),
    };
  }

  // Compras del BCRA ------------------------------------------------------------
  const purchases = readPurchases(series["compras-bcra"]);
  if (purchases) {
    const labels = {
      vende: ["Vende", "neg"],
      "no compra": ["No compra", "warn"],
      "más lentas": ["Más lentas", "warn"],
      parejas: ["Al ritmo del año", "pos"],
      "más rápidas": ["Más rápidas", "pos"],
    } as const satisfies Record<typeof purchases.state, readonly [string, ReadingTone]>;
    const [label, tone] = labels[purchases.state];
    found.compras = {
      value: num(purchases.avgRecent, 1),
      unit: "M",
      label,
      tone,
      context: `Promedio de ${PACE_SESSIONS} ruedas. En 12 meses, ${num(purchases.avgYear, 1)}${NBSP}M por día.`,
      date: purchases.last[0],
      delayed: delayed("compras-bcra"),
      spark: lastYear(movingAverage(series["compras-bcra"], PACE_SESSIONS)),
    };
  }

  // Reservas brutas -------------------------------------------------------------
  const reserves = readTrend(series.reservas, PACE_SESSIONS, { pct: RESERVES_TREND_PCT });
  if (reserves) {
    const labels = { sube: ["Suben", "pos"], estable: ["Estables", "neutral"], baja: ["Bajan", "neg"] } as const;
    const [label, tone] = labels[reserves.state];
    found.reservas = {
      value: num(reserves.to[1], 0),
      unit: "M",
      label,
      tone,
      context:
        reserves.change === 0
          ? `Igual que hace ${PACE_SESSIONS} ruedas.`
          : `${num(Math.abs(reserves.change), 0)}${NBSP}M ${reserves.change > 0 ? "más" : "menos"} que hace ${PACE_SESSIONS} ruedas.`,
      date: reserves.to[0],
      delayed: delayed("reservas"),
      spark: lastYear(series.reservas),
    };
  }

  // Pesos en el BCRA ------------------------------------------------------------
  const pesos = readPesoLiquidity(series["repo-saldo"], series["base-monetaria"]);
  if (pesos) {
    const labels = {
      "con margen": ["Con margen", "pos"],
      justo: ["Justo", "warn"],
      "faltan pesos": ["Faltan pesos", "neg"],
    } as const satisfies Record<typeof pesos.state, readonly [string, ReadingTone]>;
    const [label, tone] = labels[pesos.state];
    const share = pesos.pctOfBase === null ? "" : `${num(pesos.pctOfBase, 1)}% de la base monetaria. `;
    found.repo = {
      value: num(pesos.balance[1] / 1e6, 2),
      unit: "billones",
      label,
      tone,
      context: `${share}Negativo en ${plural(pesos.negativeDays, "rueda", "ruedas")} de las últimas ${PACE_SESSIONS}.`,
      date: pesos.balance[0],
      delayed: delayed("repo-saldo"),
      spark: lastYear(series["repo-saldo"]),
    };
  }

  // Tasa corta ------------------------------------------------------------------
  const shortRate = readShortRate(series.baibar, series.tamar);
  if (shortRate) {
    const tense = shortRate.state === "tensa";
    const gap = `${num(Math.abs(shortRate.gapPp), 1)} puntos ${shortRate.gapPp > 0 ? "arriba" : "debajo"} de la TAMAR.`;
    found.tasa = {
      value: num(shortRate.rate[1], 1),
      unit: "%",
      label: tense ? "Tensa" : "Tranquila",
      tone: tense ? "neg" : "pos",
      context: overnightTna ? `${gap} Caución a 1 día: ${num(overnightTna, 1)}%.` : gap,
      date: shortRate.rate[0],
      delayed: delayed("baibar"),
      spark: lastYear(series.baibar),
    };
  }

  // Riesgo país -----------------------------------------------------------------
  const risk = readTrend(series["riesgo-pais"], COUNTRY_RISK_SESSIONS, { units: COUNTRY_RISK_BPS });
  if (risk) {
    const labels = { sube: ["Sube", "neg"], estable: ["Estable", "neutral"], baja: ["Baja", "pos"] } as const;
    const [label, tone] = labels[risk.state];
    const moved =
      risk.change === 0
        ? `Igual que hace ${COUNTRY_RISK_SESSIONS} ruedas.`
        : `${num(Math.abs(risk.change), 0)} ${risk.change > 0 ? "más" : "menos"} que hace ${COUNTRY_RISK_SESSIONS} ruedas.`;
    found.riesgo = {
      value: num(risk.to[1], 0),
      unit: "puntos",
      label,
      tone,
      context: liveCountryRiskBps ? `${moved} En vivo estimamos ${num(liveCountryRiskBps, 0)}.` : moved,
      date: risk.to[0],
      delayed: delayed("riesgo-pais"),
      spark: lastYear(series["riesgo-pais"]),
    };
  }

  // Frase -------------------------------------------------------------------------
  const sentences: string[] = [];
  if (room !== null && room < CEILING_WATCH_PCT) {
    sentences.push(
      room <= 0 ? "El dólar oficial está en el techo de la banda." : `El dólar oficial está a ${num(room, 1)}% del techo de la banda.`
    );
  }
  const dollars = describeDollars(purchases?.state ?? null, reserves?.state ?? null);
  if (dollars) sentences.push(`${dollars}.`);

  const pesosClause = describePesos(pesos?.state ?? null, shortRate?.state ?? null);
  const riskClause = !risk
    ? null
    : risk.state === "estable"
      ? "el riesgo país casi no se movió en cinco ruedas"
      : `el riesgo país ${risk.state === "baja" ? "bajó" : "subió"} ${num(Math.abs(risk.change), 0)} puntos en cinco ruedas`;
  const joinable = pesosClause && riskClause && !pesosClause.compound;
  if (joinable) sentences.push(`${upperFirst(pesosClause.text)} y ${riskClause}.`);
  else {
    if (pesosClause) sentences.push(`${upperFirst(pesosClause.text)}.`);
    if (riskClause) sentences.push(`${upperFirst(riskClause)}.`);
  }
  return { sentences, states: STATE_ORDER.map((id) => ({ id, ...STATE_TEXT[id], ...(found[id] ?? NO_DATA) })) };
}

const NO_DATA: Omit<DayState, "id" | "title" | "rule"> = {
  value: "—",
  unit: "",
  label: "Sin datos",
  tone: "neutral",
  context: "Falta un dato de la fuente para leerlo.",
  date: null,
  delayed: false,
  spark: [],
};

const upperFirst = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

type PurchasesState = NonNullable<ReturnType<typeof readPurchases>>["state"];
type TrendState = NonNullable<ReturnType<typeof readTrend>>["state"];

function describeDollars(purchases: PurchasesState | null, reserves: TrendState | null): string | null {
  const buying: Record<PurchasesState, string> = {
    vende: "El BCRA vende dólares",
    "no compra": "El BCRA no compra dólares",
    "más lentas": "El BCRA compra menos dólares que en el último año",
    parejas: "El BCRA compra dólares",
    "más rápidas": "El BCRA compra más dólares que en el último año",
  };
  const stock: Record<TrendState, string> = {
    sube: "las reservas suben",
    estable: "las reservas casi no se mueven",
    baja: "las reservas bajan",
  };
  if (!purchases) return reserves ? upperFirst(stock[reserves]) : null;
  if (!reserves) return buying[purchases];
  // "pero" cuando compras y reservas van para lados distintos.
  const buys = purchases === "parejas" || purchases === "más rápidas";
  const opposed = buys ? reserves !== "sube" : reserves === "sube";
  return `${buying[purchases]}${opposed ? ", pero " : " y "}${stock[reserves]}`;
}

type PesosState = NonNullable<ReturnType<typeof readPesoLiquidity>>["state"];
type ShortRateState = NonNullable<ReturnType<typeof readShortRate>>["state"];

function describePesos(
  pesos: PesosState | null,
  rate: ShortRateState | null
): { text: string; compound: boolean } | null {
  if (!pesos) return rate === "tensa" ? { text: "la tasa entre bancos supera a la TAMAR", compound: false } : null;
  const texts: Record<PesosState, string> = {
    "con margen": "a los bancos les sobran pesos",
    justo: "a los bancos les quedan pocos pesos libres",
    "faltan pesos": "a los bancos les faltan pesos y se los piden al BCRA",
  };
  if (rate !== "tensa") return { text: texts[pesos], compound: pesos === "faltan pesos" };
  return pesos === "con margen"
    ? { text: `${texts[pesos]}, pero la tasa entre ellos supera a la TAMAR`, compound: true }
    : pesos === "justo"
      ? { text: `${texts[pesos]} y la tasa entre ellos supera a la TAMAR`, compound: true }
      : { text: "a los bancos les faltan pesos y la tasa entre ellos supera a la TAMAR", compound: true };
}
