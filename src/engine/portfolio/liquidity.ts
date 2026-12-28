/**
 * Liquidez, en dos preguntas distintas: qué parte de la cartera es plata disponible, y cuánto se
 * tardaría en vender cada tenencia sin mover el precio.
 */
import type { NormalTurnover } from "@/types/equity";
import type { BookHolding } from "@/types/portfolio";

export type AvailabilityId = "today" | "nextDay" | "dated" | "fund" | "none";

export interface AvailabilityBucket {
  id: AvailabilityId;
  valueArs: number;
  valueUsd: number | null;
  weightPct: number;
  members: BookHolding[];
}

const AVAILABILITY_ORDER: readonly AvailabilityId[] = ["today", "nextDay", "dated", "fund", "none"];

function availabilityOf(h: BookHolding, moneyMarketFunds: ReadonlySet<string>, nextDayISO: string): AvailabilityId {
  // Una caución o un cupón por cobrar no se venden: se usan cuando entran.
  if (h.cashKind === "caucion" || h.cashKind === "receivable") return h.availableISO && h.availableISO <= nextDayISO ? "nextDay" : "dated";
  if (h.holdingClass === "cash") return "today";
  if (h.holdingClass === "fci") return moneyMarketFunds.has(h.symbol) ? "today" : "fund";
  return h.priceSource === "live" && h.price !== null ? "nextDay" : "none";
}

/**
 * Hoy: efectivo y fondos de mercado de dinero. A 24 hs: lo que cotiza en rueda y lo que vence hasta
 * `nextDayISO`. Con fecha: las cauciones y los cobros que entran después. Fondos: los que no
 * informan rescate en el día. Sin mercado: lo que se valúa con un precio guardado o no tiene precio.
 */
export function availability(holdings: readonly BookHolding[], nextDayISO: string, moneyMarketFunds: ReadonlySet<string> = new Set()): AvailabilityBucket[] {
  const valued = holdings.filter((h) => h.valueArs > 0);
  const total = valued.reduce((s, h) => s + h.valueArs, 0);
  return AVAILABILITY_ORDER.flatMap((id) => {
    const members = valued.filter((h) => availabilityOf(h, moneyMarketFunds, nextDayISO) === id);
    if (members.length === 0) return [];
    const valueArs = members.reduce((s, h) => s + h.valueArs, 0);
    const hasAllUsd = members.every((h) => h.valueUsd !== null);
    return [
      {
        id,
        valueArs,
        valueUsd: hasAllUsd ? members.reduce((s, h) => s + (h.valueUsd ?? 0), 0) : null,
        weightPct: total > 0 ? (valueArs / total) * 100 : 0,
        members,
      },
    ];
  });
}

export const VOLUME_SHARES = [10, 20, 30] as const;
export type VolumeShare = (typeof VOLUME_SHARES)[number];

export interface ExitRow {
  /** `clase:símbolo`: las especies de un mismo bono se venden contra el mismo volumen. */
  key: string;
  symbol: string;
  familyLabel: string;
  valueArs: number;
  /** Operado de referencia (mediana 20 ruedas o última rueda). null: no operó o no hay dato. */
  tradedArs: number | null;
  /** `20r`: mediana de hasta 20 ruedas; `1r`: última rueda; `null`: sin volumen. */
  volumeBasis: "20r" | "1r" | null;
  /** Cantidad de ruedas incluidas en el cálculo del volumen de referencia. */
  volumeSessions: number | null;
  /** Ruedas para vender todo. null sin volumen. */
  sessions: number | null;
}

/** De la que más tarda a la que menos, con las que no tienen volumen arriba: son las que hay que mirar. */
export function exitRows(
  holdings: readonly BookHolding[],
  sharePct: number,
  normalByKey?: Readonly<Record<string, NormalTurnover>>
): ExitRow[] {
  const merged = new Map<string, ExitRow>();
  for (const h of holdings) {
    if (h.holdingClass === "cash" || h.holdingClass === "fci" || !(h.valueArs > 0)) continue;
    const key = `${h.holdingClass}:${h.symbol}`;
    const row = merged.get(key) ?? {
      key,
      symbol: h.symbol,
      familyLabel: h.familyLabel,
      valueArs: 0,
      tradedArs: null,
      volumeBasis: null,
      volumeSessions: null,
      sessions: null,
    };
    row.valueArs += h.valueArs;
    const normal = h.feedKey ? normalByKey?.[h.feedKey] : undefined;
    if (normal && normal.medianArs > 0) {
      // La mediana de 20 ruedas prevalece sobre el dato puntual de 1 rueda.
      if (row.volumeBasis !== "20r") {
        row.tradedArs = normal.medianArs;
        row.volumeBasis = "20r";
        row.volumeSessions = normal.sessions;
      }
    } else if (row.volumeBasis === null && h.tradedArs !== null && h.tradedArs > 0) {
      // El volumen ya junta todas las especies: no se suma.
      row.tradedArs = h.tradedArs;
      row.volumeBasis = "1r";
      row.volumeSessions = 1;
    }
    merged.set(key, row);
  }
  return [...merged.values()]
    .map((r) => ({ ...r, sessions: r.tradedArs === null ? null : r.valueArs / (r.tradedArs * (sharePct / 100)) }))
    .sort((a, b) => (b.sessions ?? Infinity) - (a.sessions ?? Infinity) || b.valueArs - a.valueArs);
}

export interface ExitSummary {
  /** Qué parte de lo que tiene volumen se vende en una rueda, en %. null si nada tiene volumen. */
  inOneSessionPct: number | null;
  /** Ruedas de la tenencia que más tarda. */
  longest: ExitRow | null;
  withoutVolume: string[];
}

export function exitSummary(rows: readonly ExitRow[]): ExitSummary {
  const measured = rows.filter((r): r is ExitRow & { sessions: number } => r.sessions !== null);
  const value = measured.reduce((s, r) => s + r.valueArs, 0);
  const sold = measured.reduce((s, r) => s + r.valueArs / Math.max(1, r.sessions), 0);
  return {
    inOneSessionPct: value > 0 ? (sold / value) * 100 : null,
    longest: measured[0] ?? null,
    withoutVolume: rows.filter((r) => r.sessions === null).map((r) => r.symbol),
  };
}
