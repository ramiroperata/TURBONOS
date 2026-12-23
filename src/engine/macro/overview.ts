import { getMacroSeriesDef, type MacroSeriesId } from "@/data/macro/catalog";
import { assessFreshness } from "@/engine/macro/freshness";
import { movingAverage, PACE_SESSIONS, readPesoLiquidity, readPurchases } from "@/engine/macro/liquidity";
import { changeOverSessions, lastOnOrBefore, oneYearBefore } from "@/engine/macro/points";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { yearAgo } from "@/engine/macro/trade";
import { formatNumberAR } from "@/lib/format";
import { formatDataDate, formatDayMonth, formatMacroValue, NBSP } from "@/lib/macro/formatMacro";
import type { MacroPoint, ReleaseEvent } from "@/types/macro";

/**
 * Monitoreo general: los indicadores que resumen cada tema, con su último dato y un número para
 * compararlo. Sin opinión: qué está bien o mal lo decide quien mira.
 */
export type OverviewId =
  | "dolar"
  | "techo"
  | "riesgo"
  | "caucion"
  | "inflacion"
  | "inflacion-12m"
  | "reservas"
  | "compras"
  | "pesos"
  | "baibar"
  | "comercio"
  | "actividad";

/** La caución más corta con cotización: no todas las noches hay a 1 día. */
export interface CaucionQuote {
  days: number;
  /** TNA %. */
  tna: number;
  /** Fecha y fuente, ya escritas. */
  when: string;
}
export const caucionLabel = (days: number) => `Caución a ${days} día${days === 1 ? "" : "s"}`;

export interface OverviewTile {
  id: OverviewId;
  label: string;
  /** null si falta el dato. */
  value: string | null;
  unit: string;
  /** Un número para comparar. Vacío si no hay contra qué. */
  detail: string;
  /** A qué fecha corresponde, ya escrita. */
  when: string;
  delayed: boolean;
  /** Serie para la línea chica. Vacía si no hay historia. */
  spark: MacroPoint[];
}

/** Las series que usa: si una falla, se avisa arriba de los indicadores. */
export const OVERVIEW_SERIES: readonly MacroSeriesId[] = [
  "dolar-oficial",
  "banda-techo",
  "riesgo-pais",
  "inflacion-mensual",
  "inflacion-interanual",
  "rem-inflacion",
  "rem-inflacion-12m",
  "reservas",
  "compras-bcra",
  "repo-saldo",
  "base-monetaria",
  "baibar",
  "tamar",
  "saldo-comercial",
  "emae-interanual",
  "emae-mensual",
];

const RISK_SESSIONS = 5;
/** Las mensuales, con dos años: doce puntos dibujan una línea demasiado corta. */
const MONTHLY_SPARK_POINTS = 24;

const LABELS: Record<OverviewId, string> = {
  dolar: "Dólar oficial",
  techo: "Distancia al techo de la banda",
  riesgo: "Riesgo país",
  caucion: caucionLabel(1),
  inflacion: "Inflación del mes",
  "inflacion-12m": "Inflación en 12 meses",
  reservas: "Reservas brutas",
  compras: "Compras del BCRA por día",
  pesos: "Pesos de los bancos en el BCRA",
  baibar: "Tasa entre bancos (BAIBAR)",
  comercio: "Balanza comercial",
  actividad: "Actividad en 12 meses",
};
const ORDER = Object.keys(LABELS) as OverviewId[];

const num = (value: number, decimals: number) => formatNumberAR(value, decimals);
const lastYear = (points: readonly MacroPoint[]): MacroPoint[] => {
  const from = points.length > 0 ? oneYearBefore(points[points.length - 1][0]) : "";
  return points.filter(([date]) => date >= from);
};
const signedUsd = (value: number, decimals: number) => `${value < 0 ? "-" : ""}US$${NBSP}${num(Math.abs(value), decimals)}`;
/** "+1,2%" o "sin cambios": lo que redondea a cero no lleva signo. */
function signedText(value: number, decimals: number, suffix = ""): string {
  const digits = num(Math.abs(value), decimals);
  return /[1-9]/.test(digits) ? `${value > 0 ? "+" : "-"}${digits}${suffix}` : "Sin cambios";
}

export function buildOverview(input: {
  series: MacroSeriesPoints;
  todayISO: string;
  calendar?: readonly ReleaseEvent[];
  /** null si no hay dato de mercado. */
  caucion: CaucionQuote | null;
  /** Riesgo país estimado en vivo con los Globales, en puntos básicos. */
  liveCountryRiskBps: number | null;
}): OverviewTile[] {
  const { series, todayISO, calendar = [], caucion, liveCountryRiskBps } = input;
  const delayed = (id: MacroSeriesId) =>
    assessFreshness(getMacroSeriesDef(id)!, series[id], todayISO, calendar).state === "demorado";
  const found: Partial<Record<OverviewId, Omit<OverviewTile, "id" | "label">>> = {};
  const month = (date: string) => formatDataDate(date, "M");

  const fx = lastOnOrBefore(series["dolar-oficial"], todayISO);
  if (fx) {
    const move = changeOverSessions(series["dolar-oficial"], PACE_SESSIONS);
    found.dolar = {
      value: `$${NBSP}${num(fx[1], 2)}`,
      unit: "",
      detail: move ? `${signedText((move.change / move.from[1]) * 100, 1, "%")} en ${PACE_SESSIONS} ruedas` : "",
      when: formatDayMonth(fx[0]),
      delayed: delayed("dolar-oficial"),
      spark: lastYear(series["dolar-oficial"]),
    };
    const ceilingAt = (date: string) => lastOnOrBefore(series["banda-techo"], date)?.[1] ?? null;
    const ceiling = ceilingAt(fx[0]);
    if (ceiling) {
      found.techo = {
        value: num((ceiling / fx[1] - 1) * 100, 1),
        unit: "%",
        detail: `Techo: $${NBSP}${num(ceiling, 2)}`,
        when: formatDayMonth(fx[0]),
        delayed: delayed("dolar-oficial"),
        spark: lastYear(series["dolar-oficial"]).flatMap(([date, value]): MacroPoint[] => {
          const top = ceilingAt(date);
          return top ? [[date, (top / value - 1) * 100]] : [];
        }),
      };
    }
  }

  const risk = series["riesgo-pais"].at(-1);
  if (risk) {
    const move = changeOverSessions(series["riesgo-pais"], RISK_SESSIONS);
    found.riesgo = {
      value: num(risk[1], 0),
      unit: "puntos",
      detail: liveCountryRiskBps
        ? `En vivo, estimado: ${num(liveCountryRiskBps, 0)}`
        : move
          ? `${signedText(move.change, 0)} en ${RISK_SESSIONS} ruedas`
          : "",
      when: formatDayMonth(risk[0]),
      delayed: delayed("riesgo-pais"),
      spark: lastYear(series["riesgo-pais"]),
    };
  }

  const baibar = series.baibar.at(-1);
  if (caucion) {
    found.caucion = {
      value: num(caucion.tna, 1),
      unit: "% TNA",
      detail: caucion.days > 1 ? "Sin cotización a 1 día" : baibar ? `BAIBAR: ${num(baibar[1], 1)}%` : "",
      when: caucion.when,
      delayed: false,
      spark: [],
    };
  }
  if (baibar) {
    const tamar = lastOnOrBefore(series.tamar, baibar[0]);
    found.baibar = {
      value: num(baibar[1], 1),
      unit: "% TNA",
      detail: tamar ? `TAMAR: ${num(tamar[1], 1)}%` : "",
      when: formatDayMonth(baibar[0]),
      delayed: delayed("baibar"),
      spark: lastYear(series.baibar),
    };
  }

  const inflation = series["inflacion-mensual"].at(-1);
  if (inflation) {
    const expected = series["rem-inflacion"].find(([date]) => date === inflation[0]);
    found.inflacion = {
      value: num(inflation[1], 1),
      unit: "%",
      detail: expected ? `El REM esperaba ${num(expected[1], 1)}%` : "",
      when: month(inflation[0]),
      delayed: delayed("inflacion-mensual"),
      spark: series["inflacion-mensual"].slice(-MONTHLY_SPARK_POINTS),
    };
  }
  const yearly = series["inflacion-interanual"].at(-1);
  if (yearly) {
    const ahead = series["rem-inflacion-12m"].at(-1);
    found["inflacion-12m"] = {
      value: num(yearly[1], 1),
      unit: "%",
      detail: ahead ? `REM, próximos 12: ${num(ahead[1], 1)}%` : "",
      when: month(yearly[0]),
      delayed: delayed("inflacion-interanual"),
      spark: series["inflacion-interanual"].slice(-MONTHLY_SPARK_POINTS),
    };
  }

  const reserves = series.reservas.at(-1);
  if (reserves) {
    const move = changeOverSessions(series.reservas, PACE_SESSIONS);
    found.reservas = {
      value: `US$${NBSP}${num(reserves[1], 0)}`,
      unit: "M",
      detail: move ? `${signedText(move.change, 0)} en ${PACE_SESSIONS} ruedas` : "",
      when: formatDayMonth(reserves[0]),
      delayed: delayed("reservas"),
      spark: lastYear(series.reservas),
    };
  }
  const purchases = readPurchases(series["compras-bcra"]);
  if (purchases) {
    found.compras = {
      value: signedUsd(purchases.avgRecent, 1),
      unit: "M",
      detail: `Promedio de ${PACE_SESSIONS} ruedas. En 12 meses: ${num(purchases.avgYear, 1)}`,
      when: formatDayMonth(purchases.last[0]),
      delayed: delayed("compras-bcra"),
      spark: lastYear(movingAverage(series["compras-bcra"], PACE_SESSIONS)),
    };
  }
  const pesos = readPesoLiquidity(series["repo-saldo"], series["base-monetaria"]);
  if (pesos) {
    found.pesos = {
      value: `${pesos.balance[1] < 0 ? "-" : ""}$${NBSP}${num(Math.abs(pesos.balance[1]) / 1e6, 2)}`,
      unit: "billones",
      detail: pesos.pctOfBase === null ? "" : `${num(pesos.pctOfBase, 1)}% de la base monetaria`,
      when: formatDayMonth(pesos.balance[0]),
      delayed: delayed("repo-saldo"),
      spark: lastYear(series["repo-saldo"]),
    };
  }

  const trade = series["saldo-comercial"].at(-1);
  if (trade) {
    const before = yearAgo(series["saldo-comercial"], trade[0]);
    found.comercio = {
      value: signedUsd(trade[1], 0),
      unit: "M",
      detail: before === null ? "" : `Un año antes: ${num(before, 0)}`,
      when: month(trade[0]),
      delayed: delayed("saldo-comercial"),
      spark: series["saldo-comercial"].slice(-MONTHLY_SPARK_POINTS),
    };
  }
  const activity = series["emae-interanual"].at(-1);
  if (activity) {
    const inMonth = series["emae-mensual"].find(([date]) => date === activity[0]);
    found.actividad = {
      value: formatMacroValue(activity[1], "PCT").replace("%", ""),
      unit: "%",
      detail: inMonth ? `Contra el mes anterior: ${formatMacroValue(inMonth[1], "PCT")}` : "",
      when: month(activity[0]),
      delayed: delayed("emae-interanual"),
      spark: series["emae-interanual"].slice(-MONTHLY_SPARK_POINTS),
    };
  }

  return ORDER.map((id) => ({
    id,
    label: id === "caucion" && caucion ? caucionLabel(caucion.days) : LABELS[id],
    ...(found[id] ?? { value: null, unit: "", detail: "", when: "Sin dato", delayed: false, spark: [] }),
  }));
}
