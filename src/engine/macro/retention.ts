import { buildPeriodBridge, buildReservesBridge, lastBridgeDate, type MacroSeriesPoints, type ReservesBridge } from "@/engine/macro/reservesBridge";

/**
 * Retención: de cada dólar que compró el BCRA, cuánto quedó en las reservas brutas. Es el mismo
 * puente de reservas, dicho como proporción, y siempre hasta el último día con las cinco partes.
 */
export interface Retention {
  label: string;
  bridge: ReservesBridge;
  /** % de lo comprado. null si el BCRA vendió más de lo que compró. */
  pct: number | null;
}

export const RETENTION_SESSIONS = 60;

function retentionOf(label: string, bridge: ReservesBridge | null): Retention[] {
  if (!bridge) return [];
  const { compras } = bridge.parts;
  return [{ label, bridge, pct: compras > 0 ? (bridge.change / compras) * 100 : null }];
}

export interface AccumulationRow {
  date: string;
  /** Desde el cierre de un año antes, en millones de dólares. */
  bought: number;
  reserves: number;
}

/** Día por día en 12 meses: lo que compró el BCRA y lo que cambiaron las reservas, los dos acumulados. */
export function buildAccumulation(series: MacroSeriesPoints): AccumulationRow[] {
  const bridge = buildPeriodBridge(series, "12 meses");
  if (!bridge) return [];
  const [opening, closing] = [bridge.opening, bridge.closing[0]];
  const purchases = new Map(series["compras-bcra"]);
  let bought = 0;
  return series.reservas
    .filter(([date]) => date > opening[0] && date <= closing)
    .map(([date, balance]) => {
      bought += purchases.get(date) ?? 0;
      return { date, bought, reserves: balance - opening[1] };
    });
}

export function listRetention(series: MacroSeriesPoints): Retention[] {
  const last = lastBridgeDate(series);
  if (!last) return [];
  const sessions = series.reservas.filter(([date]) => date <= last).slice(-RETENTION_SESSIONS);
  return [
    ...retentionOf(
      `${RETENTION_SESSIONS} ruedas`,
      sessions.length === RETENTION_SESSIONS ? buildReservesBridge(series, sessions[0][0], last) : null
    ),
    ...retentionOf(`En ${last.slice(0, 4)}`, buildPeriodBridge(series, "año")),
    ...retentionOf("12 meses", buildPeriodBridge(series, "12 meses")),
  ];
}
