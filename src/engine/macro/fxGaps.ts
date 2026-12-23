import { extremesOf, type Extremes } from "@/engine/macro/chartRows";
import { lastYear, type MarketRow, type MarketRowId } from "@/engine/macro/overview";
import { lastOnOrBefore } from "@/engine/macro/points";
import type { MacroPoint } from "@/types/macro";

export type GapId = Extract<MarketRowId, "brecha-mep" | "brecha" | "canje">;

export interface FxGapRow {
  date: string;
  /** El A3500 contra el que se comparó, con su fecha: el de esa rueda o, si no hubo, el anterior. */
  official: MacroPoint | null;
  mep: number | null;
  ccl: number | null;
  /** En %. */
  mepGap: number | null;
  cclGap: number | null;
  swap: number | null;
}

export interface FxGaps {
  /** Una por rueda del último año, de la más vieja a la más nueva. */
  rows: FxGapRow[];
  extremes: Record<GapId, Extremes | null>;
}

/**
 * Las brechas y el canje, rueda por rueda. Sale de los renglones de la tabla de mercado: la cuenta se
 * hace una sola vez, en `buildMarketRows`.
 */
export function buildFxGaps(market: readonly MarketRow[]): FxGaps {
  const pointsOf = (id: MarketRowId) => market.find((r) => r.id === id)?.points ?? [];
  const official = pointsOf("dolar");
  const [mep, ccl, mepGap, cclGap, swap] = (["mep", "ccl", "brecha-mep", "brecha", "canje"] as const).map((id) => new Map(lastYear(pointsOf(id))));
  const dates = [...new Set([...mep.keys(), ...ccl.keys()])].sort();
  return {
    rows: dates.map((date) => ({
      date,
      official: lastOnOrBefore(official, date),
      mep: mep.get(date) ?? null,
      ccl: ccl.get(date) ?? null,
      mepGap: mepGap.get(date) ?? null,
      cclGap: cclGap.get(date) ?? null,
      swap: swap.get(date) ?? null,
    })),
    extremes: { "brecha-mep": extremesOf([...mepGap]), brecha: extremesOf([...cclGap]), canje: extremesOf([...swap]) },
  };
}
