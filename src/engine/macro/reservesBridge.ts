import type { MacroSeriesId } from "@/data/macro/catalog";
import { lastOnOrBefore, oneYearBefore, pointsBetween } from "@/engine/macro/points";
import { formatNumberAR } from "@/lib/format";
import { NBSP } from "@/lib/macro/formatMacro";
import type { MacroPoint } from "@/types/macro";

/**
 * Puente de reservas: de un saldo a otro, cuánto fue por compras del BCRA y cuánto por el resto.
 *
 *   saldo final = saldo inicial + compras + organismos + sector público + encajes + otras
 *
 * El BCRA publica las cinco partes por día (series 78 a 82) y el saldo por separado (serie 1), así
 * que la suma se puede controlar. En 2026 cierra todos los meses con menos de US$ 1 M.
 */
export type BridgeKey = "compras" | "organismos" | "sectorPublico" | "encajes" | "otras";

interface BridgePart {
  key: BridgeKey;
  seriesId: MacroSeriesId;
  label: string;
  /** Para encabezados de tabla. */
  shortLabel: string;
  /** Cómo se cuenta en una frase cuando suma y cuando resta. */
  inflow: (amount: string) => string;
  outflow: (amount: string) => string;
  /** Nombre corto para "el resto se fue en…". */
  outflowName: string;
}

export const BRIDGE_PARTS: readonly BridgePart[] = [
  {
    key: "compras",
    seriesId: "compras-bcra",
    label: "Compras del BCRA",
    shortLabel: "Compras",
    inflow: (x) => `${x} son compras`,
    outflow: (x) => `${x} en ventas del BCRA`,
    outflowName: "ventas del BCRA",
  },
  {
    key: "organismos",
    seriesId: "reservas-organismos",
    label: "Organismos",
    shortLabel: "Organismos",
    inflow: (x) => `${x} entraron de organismos`,
    outflow: (x) => `${x} en pagos a organismos`,
    outflowName: "pagos a organismos",
  },
  {
    key: "sectorPublico",
    seriesId: "reservas-sector-publico",
    label: "Resto del sector público",
    shortLabel: "Sector público",
    inflow: (x) => `${x} entraron por el sector público`,
    outflow: (x) => `${x} en pagos del sector público`,
    outflowName: "pagos del sector público",
  },
  {
    key: "encajes",
    seriesId: "reservas-encajes",
    label: "Encajes de los bancos",
    shortLabel: "Encajes",
    inflow: (x) => `${x} son encajes de los bancos`,
    outflow: (x) => `${x} de encajes que retiraron los bancos`,
    outflowName: "encajes que retiraron los bancos",
  },
  {
    key: "otras",
    seriesId: "reservas-otras",
    label: "Otras",
    shortLabel: "Otras",
    inflow: (x) => `${x} vienen de otras operaciones`,
    outflow: (x) => `${x} por otras operaciones`,
    outflowName: "otras operaciones",
  },
];

/** Diferencia aceptable entre la suma y el saldo publicado, en millones de dólares. */
export const BRIDGE_TOLERANCE_USD_M = 2;

export type MacroSeriesPoints = Readonly<Record<MacroSeriesId, readonly MacroPoint[]>>;

export interface ReservesBridge {
  opening: MacroPoint;
  closing: MacroPoint;
  change: number;
  parts: Record<BridgeKey, number>;
  /** Saldo publicado menos la suma. Ronda cero: el BCRA publica el saldo sin decimales. */
  unexplained: number;
  closes: boolean;
}

/** Última fecha con saldo y con las cinco partes. El saldo suele salir un día antes. */
export function lastBridgeDate(series: MacroSeriesPoints): string | null {
  const lastDates = [series.reservas, ...BRIDGE_PARTS.map((p) => series[p.seriesId])].map((s) => s.at(-1)?.[0]);
  if (lastDates.some((d) => d === undefined)) return null;
  const limit = (lastDates as string[]).sort()[0];
  return lastOnOrBefore(series.reservas, limit)?.[0] ?? null;
}

/** Puente entre el cierre anterior a `fromISO` y el último dato completo hasta `untilISO`. */
export function buildReservesBridge(series: MacroSeriesPoints, fromISO: string, untilISO: string): ReservesBridge | null {
  const lastComplete = lastBridgeDate(series);
  if (!lastComplete) return null;
  const closing = lastOnOrBefore(series.reservas, untilISO < lastComplete ? untilISO : lastComplete);
  const opening = [...series.reservas].reverse().find(([date]) => date < fromISO) ?? null;
  if (!closing || !opening || closing[0] <= opening[0]) return null;

  const parts = Object.fromEntries(
    BRIDGE_PARTS.map(({ key, seriesId }) => [
      key,
      pointsBetween(series[seriesId], opening[0], closing[0]).reduce((sum, [, value]) => sum + value, 0),
    ])
  ) as Record<BridgeKey, number>;
  const change = closing[1] - opening[1];
  const unexplained = change - Object.values(parts).reduce((a, b) => a + b, 0);
  return { opening, closing, change, parts, unexplained, closes: Math.abs(unexplained) <= BRIDGE_TOLERANCE_USD_M };
}

export interface MonthlyBridge {
  /** YYYY-MM */
  month: string;
  bridge: ReservesBridge;
}

/** Un puente por mes, del más nuevo al más viejo. */
export function listMonthlyBridges(series: MacroSeriesPoints, maxMonths = 13): MonthlyBridge[] {
  const last = lastBridgeDate(series);
  if (!last) return [];
  const months = [...new Set(series.reservas.filter(([d]) => d <= last).map(([d]) => d.slice(0, 7)))].reverse();
  return months.slice(0, maxMonths).flatMap((month) => {
    const bridge = buildReservesBridge(series, `${month}-01`, `${month}-31`);
    return bridge ? [{ month, bridge }] : [];
  });
}

export type BridgePeriod = "mes" | "año" | "12 meses";

/** Períodos del selector, contados desde el último dato completo y no desde hoy. */
export function buildPeriodBridge(series: MacroSeriesPoints, period: BridgePeriod): ReservesBridge | null {
  const last = lastBridgeDate(series);
  if (!last) return null;
  const from =
    period === "mes" ? `${last.slice(0, 7)}-01` : period === "año" ? `${last.slice(0, 4)}-01-01` : nextDay(oneYearBefore(last));
  return buildReservesBridge(series, from, last);
}

function nextDay(dateISO: string): string {
  return new Date(Date.parse(`${dateISO}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

const usd = (millions: number) => `US$${NBSP}${formatNumberAR(Math.abs(millions), 0)}${NBSP}M`;

/**
 * El puente contado en una o dos frases. Los asteriscos dobles marcan lo que va en negrita.
 */
export function describeBridge({ change, parts }: ReservesBridge): string {
  const others = BRIDGE_PARTS.filter((p) => p.key !== "compras")
    .map((part) => ({ part, amount: parts[part.key] }))
    .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
  /** Las dos partes que más explican en un sentido; la segunda, sólo si pesa. */
  const main = (sign: 1 | -1) => {
    const same = others.filter((o) => o.amount * sign >= 0.5);
    return same.filter((o, i) => i === 0 || (i === 1 && Math.abs(o.amount) >= Math.abs(same[0].amount) * 0.25));
  };
  /** Lo que explica el cambio, con su introducción. Vacío si ninguna parte llega a medio millón. */
  const because = (intro: string, items: string[]) => (items.length > 0 ? `${intro}${items.join(" y ")}` : "");
  const bought = parts.compras;
  const moved =
    change === 0 ? "**las reservas no cambiaron**" : `**las reservas ${change > 0 ? "subieron" : "bajaron"} ${usd(change)}**`;

  if (Math.abs(bought) < 0.5) {
    const drivers =
      change > 0 ? main(1).map((o) => o.part.inflow(usd(o.amount))) : change < 0 ? main(-1).map((o) => o.part.outflow(usd(o.amount))) : [];
    return `El BCRA no compró dólares y ${moved}${because(change > 0 ? ": " : ": salieron ", drivers)}.`;
  }
  if (bought < 0) return `El BCRA vendió ${usd(bought)} y ${moved}.`;

  if (change <= 0) {
    const drivers = main(-1).map((o) => o.part.outflow(usd(o.amount)));
    return `El BCRA compró ${usd(bought)} y aun así ${moved}${because(": salieron ", drivers)}.`;
  }
  if (change > bought) {
    const drivers = main(1).map((o) => o.part.inflow(usd(o.amount)));
    return bought / change < 0.5
      ? `Las reservas subieron ${usd(change)}, pero **sólo ${usd(bought)} son compras**${because(": ", drivers)}.`
      : `Las reservas subieron ${usd(change)}: **${usd(bought)} son compras**${because(" y ", drivers)}.`;
  }
  const kept = Math.round((change / bought) * 100);
  const drivers = kept < 100 ? main(-1).map((o) => o.part.outflowName) : [];
  return `De cada US$${NBSP}100 que compró el BCRA, **US$${NBSP}${kept} quedaron en las reservas**.${because(" El resto se fue sobre todo en ", drivers)}${drivers.length > 0 ? "." : ""}`;
}
