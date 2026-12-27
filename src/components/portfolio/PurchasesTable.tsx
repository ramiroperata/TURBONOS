"use client";

import { useMemo, useState } from "react";
import { readPurchases, type OpenPurchase } from "@/engine/portfolio/fifo";
import { formatDateAR, formatMoney, formatNumberAR } from "@/lib/format";
import type { BookHolding, Ccy } from "@/types/portfolio";
import type { UnifiedPositionLot } from "@/types/portfolioV2";
import { DataTable } from "./ui";

const SHOWN = 8;

const signed = (value: number | null, currency: Ccy) =>
  value === null ? (
    "sin dato"
  ) : (
    <span className={Math.abs(value) < 0.5 ? undefined : value > 0 ? "text-[var(--signal-pos)]" : "text-[var(--signal-neg)]"}>
      {formatMoney(value, currency, true, 0)}
    </span>
  );

/** En el detalle de una tenencia: cada compra que sigue abierta, si se vende primero la más vieja. */
export function PurchasesTable({ holding: h, lots, currency }: { holding: BookHolding; lots: readonly UnifiedPositionLot[]; currency: Ccy }) {
  const [showAll, setShowAll] = useState(false);
  const reading = useMemo(() => (h.holdingClass === "cash" ? null : readPurchases(lots, h)), [lots, h]);
  if (!reading) return null;
  const pick = (r: { ars: number | null; usd: number | null }) => (currency === "ARS" ? r.ars : r.usd);
  const { open, realized } = reading;
  // Con una sola compra abierta y el mismo resultado realizado, la tabla repetiría lo que dice la fila.
  const isSame = Math.abs((realized.fifo.ars ?? 0) - (realized.average.ars ?? 0)) < 0.5;
  if (open.length < 2 && isSame) return null;
  return (
    <section className="mt-3 max-w-2xl" aria-label={`Compras abiertas de ${h.symbol}`}>
      <h4 className="text-[0.8125rem] font-semibold text-[var(--ink-primary)]">Compras abiertas (FIFO)</h4>
      <p className="text-xs leading-snug text-[var(--ink-secondary)]">Si cada venta sale de la compra más vieja. El resto de Cartera usa el precio promedio.</p>
      <DataTable<OpenPurchase & { id: number }>
        caption={`Compras abiertas de ${h.symbol}, de la más vieja a la más nueva`}
        rows={(showAll ? open : open.slice(0, SHOWN)).map((o, id) => ({ ...o, id }))}
        rowKey={(o) => String(o.id)}
        columns={[
          { key: "fecha", header: "Compra", align: "left", cell: (o) => (o.date === null ? "sin fecha" : formatDateAR(o.date)) },
          { key: "cantidad", header: h.priceUnit === 100 ? "VN" : "Cantidad", cell: (o) => formatNumberAR(o.quantity, Math.abs(o.quantity - Math.round(o.quantity)) < 1e-6 ? 0 : 2) },
          { key: "precio", header: "Costo", className: "max-md:hidden", cell: (o) => (o.unitCost === null ? "sin costo" : formatMoney(o.unitCost, h.currency)) },
          { key: "resultado", header: "Resultado", cell: (o) => signed(currency === "ARS" ? o.pnlArs : o.pnlUsd, currency) },
        ]}
      />
      {open.length > SHOWN && (
        <button
          type="button"
          onClick={() => setShowAll((v) => !v)}
          className="inline-flex min-h-8 cursor-pointer items-center text-[0.8125rem] text-[var(--ink-secondary)] underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]"
        >
          {showAll ? "Ver menos" : `Ver las ${open.length}`}
        </button>
      )}
      {reading.hasSales && (
        <p className="mt-1 text-xs leading-snug text-[var(--ink-secondary)]">
          Ya realizado: {signed(pick(realized.fifo), currency)} con FIFO y {signed(pick(realized.average), currency)} con el promedio. Entre lo realizado y lo abierto, los dos métodos suman lo mismo.
        </p>
      )}
    </section>
  );
}
