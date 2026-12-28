import { addArgBusinessDays } from "@/lib/calendarAR";
import type { PortfolioPosition, PortfolioTrade } from "@/types/turbonos";

/**
 * Liquidación de operaciones y derecho al cobro (puro). Lo comparten el libro de cartera
 * (cobros pasados) y el calendario de cobros futuros, para que ambos usen la misma regla.
 */

/** Fecha de liquidación de una operación: explícita, o CI = día de la operación y 24 hs = T+1 hábil. */
export function tradeSettlementDate(
  trade: Pick<PortfolioTrade, "date" | "settlementTerm" | "settlementDate">
): string {
  if (trade.settlementDate && /^\d{4}-\d{2}-\d{2}$/.test(trade.settlementDate)) {
    return trade.settlementDate;
  }
  return trade.settlementTerm === "24H" ? addArgBusinessDays(trade.date, 1) : trade.date;
}

export interface LotMove {
  settlementDate: string;
  order: number;
  side: "BUY" | "SELL";
  nominalVN: number;
}

/** Movimientos por ticker → especie, ordenados por liquidación (a igual fecha, por operación). */
export function buildLotMoves(trades: readonly PortfolioTrade[]): Map<string, Map<string, LotMove[]>> {
  const movesByTicker = new Map<string, Map<string, LotMove[]>>();
  const sorted = [...trades].sort((a, b) => a.date.localeCompare(b.date));
  sorted.forEach((t, order) => {
    if (!(t.nominalVN > 0)) return;
    const byLot = movesByTicker.get(t.ticker) ?? new Map<string, LotMove[]>();
    const list = byLot.get(t.species) ?? [];
    list.push({ settlementDate: tradeSettlementDate(t), order, side: t.side, nominalVN: t.nominalVN });
    byLot.set(t.species, list);
    movesByTicker.set(t.ticker, byLot);
  });
  for (const byLot of movesByTicker.values()) {
    for (const list of byLot.values()) {
      list.sort((a, b) => a.settlementDate.localeCompare(b.settlementDate) || a.order - b.order);
    }
  }
  return movesByTicker;
}

/** Una tenencia sin fecha de compra, como entrada del día en que se cargó: desde ahí cobra. Sin ese día, ninguna. */
export const positionsAsTrades = (positions: readonly PortfolioPosition[]): PortfolioTrade[] =>
  positions.flatMap((p) =>
    p.asOfISO
      ? [{ id: p.id, date: p.asOfISO, side: "BUY" as const, ticker: p.ticker, species: p.species, nominalVN: p.nominalVN, pricePer100: 0, feePct: 0, fxMepAtTrade: null }]
      : []
  );

/** Nominales de un lote liquidados hasta la fecha de registro, con piso 0 en cada venta. */
export function lotNominalsAtRecord(moves: readonly LotMove[], recordDate: string): number {
  let open = 0;
  for (const m of moves) {
    if (m.settlementDate > recordDate) break;
    open = m.side === "BUY" ? open + m.nominalVN : Math.max(0, open - m.nominalVN);
  }
  return open;
}
