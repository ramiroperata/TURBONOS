import { getMacroSeriesDef, type MacroSeriesId } from "@/data/macro/catalog";
import type { LiveCountryRisk } from "@/engine/curveAnalyticsEngine";
import type { BandProjector, FutureVsBandRow } from "@/engine/macro/bandProjection";
import { extremesOf, sumByMonth } from "@/engine/macro/chartRows";
import { assessFreshness } from "@/engine/macro/freshness";
import { PACE_SESSIONS, readPesoLiquidity, readPurchases } from "@/engine/macro/liquidity";
import { endOfMonthISO, sameCutISO, shiftMonth } from "@/engine/macro/months";
import { changeOverSessions, lastOnOrBefore, oneYearBefore, pointsBetween } from "@/engine/macro/points";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { yearAgo } from "@/engine/macro/trade";
import { formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatDataDate, formatDayMonth, formatMacroChange, formatMacroValue, liveRiskText, NBSP, signedText } from "@/lib/macro/formatMacro";
import type { MacroPoint, MacroUnit, ReleaseEvent } from "@/types/macro";

/** Los temas que en la pantalla general van con un gráfico y sus números. */
export type PanelId = "dolar" | "inflacion" | "reservas" | "liquidez" | "comercio" | "actividad" | "riesgo";

export interface PanelFigure {
  label: string;
  value: string;
  /** Contra qué se compara. Vacío si no hay contra qué. */
  hint: string;
}

export interface Panel {
  /** Vacía si falta el dato principal del tema. */
  figures: PanelFigure[];
  /** Hasta cuándo llegan los datos. */
  when: string;
  /** El dato principal tendría que haber salido y no está. */
  delayed: boolean;
}

/** El dato principal de cada tema: de él depende si el panel está al día. */
const MAIN_SERIES: Record<PanelId, MacroSeriesId> = {
  dolar: "dolar-oficial",
  inflacion: "inflacion-mensual",
  reservas: "compras-bcra",
  liquidez: "repo-saldo",
  comercio: "saldo-comercial",
  actividad: "emae-indice",
  riesgo: "riesgo-pais",
};

const show = (value: number, unit: MacroUnit) => formatMacroValue(value, unit, { short: true });
const monthOf = (date: string) => formatDataDate(date, "M");
const at = (points: readonly MacroPoint[], date: string) => points.find(([d]) => d === date)?.[1] ?? null;
type Content = Omit<Panel, "delayed">;
const signedPct = (value: number) => signedText(value, 1, "%");
const EMPTY: Content = { figures: [], when: "" };

function dollarPanel(official: MacroPoint | null, band: BandProjector | null, futures: readonly FutureVsBandRow[]): Content {
  const today = official && band?.at(official[0]);
  if (!official || !today) return EMPTY;
  const distance = (limit: number) => `A ${formatNumberAR(Math.abs(limit / official[1] - 1) * 100, 1)}%`;
  const tightest = futures.length > 0 ? futures.reduce((a, b) => (b.roomPct < a.roomPct ? b : a)) : null;
  return {
    when: formatDayMonth(official[0]),
    figures: [
      { label: "Techo", value: show(today.ceiling, "ARS_PER_USD"), hint: distance(today.ceiling) },
      { label: "Piso", value: show(today.floor, "ARS_PER_USD"), hint: distance(today.floor) },
      ...(tightest
        ? [
            {
              label: "Futuro más cerca del techo",
              value: formatMonthLabel(tightest.maturityDate.slice(0, 7)),
              hint: tightest.roomPct > 0 ? `A ${formatNumberAR(tightest.roomPct, 1)}%` : "Ya está por encima",
            },
          ]
        : []),
    ],
  };
}

function inflationPanel(series: MacroSeriesPoints): Content {
  const last = series["inflacion-mensual"].at(-1);
  if (!last) return EMPTY;
  const expected = (id: MacroSeriesId) => {
    const value = at(series[id], last[0]);
    return value === null ? "" : `REM: ${show(value, "PCT")}`;
  };
  const core = at(series["ipc-nucleo"], last[0]);
  const yearly = series["inflacion-interanual"].at(-1);
  const ahead = series["rem-inflacion-12m"].at(-1);
  return {
    when: monthOf(last[0]),
    figures: [
      { label: "General", value: show(last[1], "PCT"), hint: expected("rem-inflacion") },
      ...(core === null ? [] : [{ label: "Núcleo", value: show(core, "PCT"), hint: expected("rem-nucleo") }]),
      ...(yearly ? [{ label: "En 12 meses", value: show(yearly[1], "PCT"), hint: ahead ? `REM a 12 meses: ${show(ahead[1], "PCT")}` : "" }] : []),
    ],
  };
}

function reservesPanel(series: MacroSeriesPoints): Content {
  const purchases = readPurchases(series["compras-bcra"]);
  if (!purchases) return EMPTY;
  const [date] = purchases.last;
  const total = (afterISO: string, untilISO: string) =>
    pointsBetween(series["compras-bcra"], afterISO, untilISO).reduce((sum, [, v]) => sum + v, 0);
  const [month] = sumByMonth(series["compras-bcra"], 1);
  const previous = shiftMonth(month.month, -1);
  const start = endOfMonthISO(shiftMonth(previous, -1));
  // Un mes en curso se compara con el anterior hasta el mismo día.
  const cut = sameCutISO(month.until, previous);
  const upTo = month.closed ? "" : `, al ${Number(cut.slice(8))}`;
  const hasPrevious = series["compras-bcra"][0][0] <= start;
  const year = total(oneYearBefore(date), date);
  const reserves = lastOnOrBefore(series.reservas, date);
  const reservesBefore = reserves && lastOnOrBefore(series.reservas, oneYearBefore(date));
  return {
    when: formatDayMonth(date),
    figures: [
      {
        label: `Por día, ${PACE_SESSIONS} ruedas`,
        value: show(purchases.avgRecent, "USD_M"),
        hint: `En 12 meses: ${formatNumberAR(purchases.avgYear, 1)}`,
      },
      {
        label: `En ${monthOf(month.month).toLowerCase()}`,
        value: show(month.total, "USD_M"),
        hint: hasPrevious ? `${monthOf(previous)}${upTo}: ${formatNumberAR(total(start, cut), 0)}` : "",
      },
      {
        label: "En 12 meses",
        value: show(year, "USD_M"),
        hint: reserves && reservesBefore ? `Reservas: ${formatMacroChange(reservesBefore[1], reserves[1], "USD_M")}` : "",
      },
    ],
  };
}

function liquidityPanel(series: MacroSeriesPoints): Content {
  const pesos = readPesoLiquidity(series["repo-saldo"], series["base-monetaria"]);
  if (!pesos) return EMPTY;
  const baibar = series.baibar.at(-1);
  const tamar = baibar && lastOnOrBefore(series.tamar, baibar[0]);
  const deposits = series["depositos-dolares"].at(-1);
  const move = changeOverSessions(series["depositos-dolares"], PACE_SESSIONS);
  return {
    when: formatDayMonth(pesos.balance[0]),
    figures: [
      {
        label: "Pesos en el BCRA",
        value: show(pesos.balance[1], "ARS_M"),
        hint: pesos.pctOfBase === null ? "" : `${formatNumberAR(pesos.pctOfBase, 1)}% de la base`,
      },
      ...(baibar && tamar
        ? [
            {
              label: "BAIBAR menos TAMAR",
              value: signedText(baibar[1] - tamar[1], 1, `${NBSP}pp`),
              hint: `${show(baibar[1], "PCT")} y ${show(tamar[1], "PCT")}`,
            },
          ]
        : []),
      ...(deposits
        ? [
            {
              label: "Depósitos en US$",
              value: show(deposits[1], "USD_M"),
              hint: move ? `${formatMacroChange(move.from[1], move.to[1], "USD_M")} en ${PACE_SESSIONS} ruedas` : "",
            },
          ]
        : []),
    ],
  };
}

function tradePanel(series: MacroSeriesPoints): Content {
  const last = series["saldo-comercial"].at(-1);
  if (!last) return EMPTY;
  const before = yearAgo(series["saldo-comercial"], last[0]);
  const sameMonthBefore = monthOf(oneYearBefore(last[0])).toLowerCase();
  const flow = (label: string, points: readonly MacroPoint[]): PanelFigure[] => {
    const value = at(points, last[0]);
    const then = yearAgo(points, last[0]);
    if (value === null) return [];
    return [{ label, value: show(value, "USD_M"), hint: then ? `${signedPct((value / then - 1) * 100)} contra ${sameMonthBefore}` : "" }];
  };
  return {
    when: monthOf(last[0]),
    figures: [
      { label: "Saldo", value: show(last[1], "USD_M"), hint: before === null ? "" : `Un año antes: ${formatNumberAR(before, 0)}` },
      ...flow("Exportaciones", series.exportaciones),
      ...flow("Importaciones", series.importaciones),
    ],
  };
}

function activityPanel(series: MacroSeriesPoints): Content {
  const last = series["emae-indice"].at(-1);
  if (!last) return EMPTY;
  const month = at(series["emae-mensual"], last[0]);
  const year = at(series["emae-interanual"], last[0]);
  const { max } = extremesOf(series["emae-indice"])!;
  return {
    when: monthOf(last[0]),
    figures: [
      ...(month === null ? [] : [{ label: "Mensual", value: signedPct(month), hint: "" }]),
      ...(year === null ? [] : [{ label: "Interanual", value: signedPct(year), hint: "" }]),
      { label: "Contra el máximo", value: signedPct((last[1] / max[1] - 1) * 100), hint: monthOf(max[0]) },
    ],
  };
}

function riskPanel(points: readonly MacroPoint[], live: LiveCountryRisk | null): Content {
  const last = points.at(-1);
  if (!last) return EMPTY;
  const year = extremesOf(points.filter(([date]) => date >= oneYearBefore(last[0])))!;
  const extreme = (label: string, [date, value]: MacroPoint) => ({ label, value: formatNumberAR(value, 0), hint: formatDayMonth(date) });
  return {
    when: formatDayMonth(last[0]),
    figures: [
      { label: "Último", value: formatNumberAR(last[1], 0), hint: live ? `Estimado en vivo: ${liveRiskText(live)}` : "" },
      extreme("Mínimo, 12 meses", year.min),
      extreme("Máximo, 12 meses", year.max),
    ],
  };
}

/** Los números de cada panel. Un tema sin su dato principal queda vacío, sin tapar a los demás. */
export function buildPanels(input: {
  series: MacroSeriesPoints;
  todayISO: string;
  calendar?: readonly ReleaseEvent[];
  band: BandProjector | null;
  futures: readonly FutureVsBandRow[];
  liveRisk: LiveCountryRisk | null;
}): Record<PanelId, Panel> {
  const { series, todayISO, calendar = [], band, futures, liveRisk } = input;
  const withStatus = (id: PanelId, content: Content): Panel => ({
    ...content,
    delayed:
      content.figures.length > 0 &&
      assessFreshness(getMacroSeriesDef(MAIN_SERIES[id])!, series[MAIN_SERIES[id]], todayISO, calendar).state === "demorado",
  });
  return {
    dolar: withStatus("dolar", dollarPanel(lastOnOrBefore(series["dolar-oficial"], todayISO), band, futures)),
    inflacion: withStatus("inflacion", inflationPanel(series)),
    reservas: withStatus("reservas", reservesPanel(series)),
    liquidez: withStatus("liquidez", liquidityPanel(series)),
    comercio: withStatus("comercio", tradePanel(series)),
    actividad: withStatus("actividad", activityPanel(series)),
    riesgo: withStatus("riesgo", riskPanel(series["riesgo-pais"], liveRisk)),
  };
}
