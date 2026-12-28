import type { ClosingRow } from "@/lib/matbaRofex";
import type { ContractActivity, FuturesSession } from "@/types/turbonos";

/** Ruedas con las que se mide lo normal, sin contar la última. */
export const NORMAL_SESSIONS = 20;

const sumOrNull = (values: ReadonlyArray<number | null>) =>
  values.some((v) => v === null) ? null : values.reduce<number>((sum, v) => sum + v!, 0);

/** Lo operado y los contratos abiertos de la última rueda, contra las anteriores. null si no hay cierres de esa rueda. */
export function summarizeSession(rows: readonly ClosingRow[], sessionISO: string): FuturesSession | null {
  const byDate = new Map<string, Map<string, ClosingRow>>();
  for (const r of rows) {
    if (r.date > sessionISO) continue;
    byDate.set(r.date, (byDate.get(r.date) ?? new Map<string, ClosingRow>()).set(r.symbol, r));
  }
  const last = byDate.get(sessionISO);
  if (!last) return null;
  const dates = [...byDate.keys()].sort();
  const before = dates.slice(0, -1);
  const previousDate = before.at(-1) ?? null;
  const previous = previousDate ? byDate.get(previousDate)! : null;

  const contracts = [...last.values()]
    .sort((a, b) => a.maturityDate.localeCompare(b.maturityDate))
    .map((row): ContractActivity => {
      const volumes = before.slice(-NORMAL_SESSIONS).flatMap((d) => byDate.get(d)!.get(row.symbol)?.volume ?? []);
      const prior = previous?.get(row.symbol) ?? null;
      return {
        symbol: row.symbol,
        previousSettlement: prior?.settlement ?? null,
        volume: row.volume,
        normalVolume: volumes.length > 0 ? volumes.reduce((sum, v) => sum + v, 0) / volumes.length : null,
        normalSessions: volumes.length,
        openInterest: row.openInterest,
        openInterestChange: row.openInterest === null || prior?.openInterest == null ? null : row.openInterest - prior.openInterest,
      };
    });

  return {
    previousDate,
    contracts,
    daily: dates.slice(-(NORMAL_SESSIONS + 1)).map((date) => {
      const all = [...byDate.get(date)!.values()];
      return { date, volume: sumOrNull(all.map((r) => r.volume)), openInterest: sumOrNull(all.map((r) => r.openInterest)) };
    }),
  };
}
