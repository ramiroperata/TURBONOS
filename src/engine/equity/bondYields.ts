import type { CorporateBondRow, UsdYieldConvention } from "@/types/turbonos";

export const bondYieldPct = (row: CorporateBondRow, convention: UsdYieldConvention): number | null =>
  convention === "sa" ? row.impliedTirSaPct : row.impliedTirTeaPct;

/** La menor y la mayor TIR de las ONs de una empresa. null: ninguna tiene precio. */
export function bondYieldRange(rows: readonly CorporateBondRow[], convention: UsdYieldConvention): { low: number; high: number; count: number } | null {
  const yields = rows.map((r) => bondYieldPct(r, convention)).filter((y): y is number => y !== null);
  return yields.length === 0 ? null : { low: Math.min(...yields), high: Math.max(...yields), count: yields.length };
}
