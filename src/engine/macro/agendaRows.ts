import type { AgendaItem } from "@/engine/macro/agenda";
import type { Payer, PaymentGroup } from "@/engine/macro/payments";
import type { MarketClosure } from "@/lib/marketClosures";
import type { TreasuryAuction } from "@/types/macro";

/** Un renglón de la agenda. `main` dice si va en la lista corta. */
export type AgendaRow = { id: string; date: string; main: boolean } & (
  | { kind: "dato"; item: AgendaItem }
  | { kind: "licitacion"; auction: TreasuryAuction }
  | { kind: "pago"; group: PaymentGroup }
  | { kind: "feriado"; closure: MarketClosure }
);

/**
 * Desde cuánto un pago va en la lista corta, en millones de su moneda: cerca de US$ 300 millones. Debajo
 * quedan los cupones mensuales y los bonos chicos, que no cambian la liquidez de la rueda.
 */
const MAIN_FROM: Readonly<Record<Payer, number>> = { TESORO_USD: 300, BCRA: 300, TESORO_ARS: 500_000 };

/** En un mismo día: feriado, licitación, pagos y datos por hora. */
const ORDER: Readonly<Record<AgendaRow["kind"], number>> = { feriado: 0, licitacion: 1, pago: 2, dato: 3 };

export function buildAgendaRows(input: {
  releases: readonly AgendaItem[];
  auctions: readonly TreasuryAuction[];
  payments: readonly PaymentGroup[];
  closures: readonly MarketClosure[];
  untilISO: string;
}): AgendaRow[] {
  const rows: AgendaRow[] = [
    ...input.closures.map((closure): AgendaRow => ({ kind: "feriado", id: `feriado-${closure.from}`, date: closure.from, main: true, closure })),
    ...input.auctions.map((auction): AgendaRow => ({ kind: "licitacion", id: `licitacion-${auction.date}`, date: auction.date, main: true, auction })),
    ...input.payments.map((group): AgendaRow => ({
      kind: "pago",
      id: `pago-${group.date}-${group.payer}`,
      date: group.date,
      // Sin dato de circulación no se sabe si es chico: se muestra.
      main: group.amountM === null || group.amountM >= MAIN_FROM[group.payer],
      group,
    })),
    ...input.releases.map((item): AgendaRow => ({
      kind: "dato",
      id: `${item.event.release}-${item.event.period}`,
      date: item.event.date,
      main: item.def.main,
      item,
    })),
  ];
  const time = (row: AgendaRow) => (row.kind === "dato" ? (row.item.event.time ?? "99") : "");
  return rows
    .filter((row) => row.date <= input.untilISO)
    .sort((a, b) => a.date.localeCompare(b.date) || ORDER[a.kind] - ORDER[b.kind] || time(a).localeCompare(time(b)));
}
