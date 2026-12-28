"use client";

import { isCaucionDue } from "@/engine/portfolio/cashLedger";
import { CASH_NAME, knownTotalArs } from "@/engine/portfolio/portfolioState";
import { formatDateAR, formatMoney, formatPct } from "@/lib/format";
import type { PortfolioBook } from "@/types/portfolio";
import type { CashCurrency } from "@/types/portfolioV2";
import type { PortfolioV2Reading } from "./context";
import { usePortfolio } from "./PortfolioProvider";
import { Card, DataTable } from "./ui";

const amountIn = (v: number, currency: CashCurrency, decimals = 0) => formatMoney(v, currency === "ARS" ? "ARS" : "USD", false, decimals);
/** Un cero en una columna de saldos distrae: va una raya. */
const Balance = ({ value, currency }: { value: number; currency: CashCurrency }) =>
  Math.abs(value) < 0.005 ? "—" : <span className={value < 0 ? "text-[var(--signal-neg)]" : ""}>{amountIn(value, currency)}</span>;

const KIND_NAME = { COUPON: "cupón", AMORTIZATION: "amortización", DIVIDEND: "dividendo" } as const;
const SUBTITLE = "mt-4 text-[0.8125rem] font-medium text-[var(--ink-primary)]";

/** De qué está hecho el patrimonio, y aparte lo que solo tiene un valor teórico. */
export function NavCard({ v2, book, onOpen }: { v2: PortfolioV2Reading; book: PortfolioBook; onOpen: () => void }) {
  const { snapshot, cashMode } = v2;
  const { positionsTotal, cashTotal, caucionesTotal, receivablesTotal, theoreticalTotal } = snapshot;
  const nav = knownTotalArs(snapshot, book);
  const assets = book.holdings.filter((h) => h.holdingClass !== "cash");
  const isCashKnown = !book.holdings.some((h) => h.holdingClass === "cash" && h.currency === "USD" && h.missingLiveFx);
  const rows: Array<{ label: string; value: number | null }> = [
    { label: "Activos a precio de mercado", value: assets.length > 0 && assets.every((h) => h.price === null) ? null : positionsTotal },
    ...(cashMode === "full"
      ? [
          { label: "Caja", value: isCashKnown ? cashTotal : null },
          { label: "Cauciones, con el interés corrido", value: caucionesTotal },
          { label: "Cobros con fecha de corte pasada", value: receivablesTotal },
        ]
      : []),
  ];
  return (
    <Card id="pf-patrimonio" title="De qué está hecho" note={cashMode === "full" ? "Lo que suma al valor de mercado (NAV), en pesos." : "Solo los activos: la caja está fuera de la cuenta."}>
      <dl className="text-[0.8125rem]">
        {rows.map((r) => (
          <div key={r.label} className="flex items-baseline justify-between gap-3 border-b border-[var(--border-hairline)] py-1.5">
            <dt className="text-[var(--ink-secondary)]">{r.label}</dt>
            <dd className={`font-mono tabular-nums ${r.value !== null && r.value < 0 ? "text-[var(--signal-neg)]" : "text-[var(--ink-primary)]"}`}>{r.value === null ? "sin dato" : amountIn(r.value, "ARS")}</dd>
          </div>
        ))}
        <div className="flex items-baseline justify-between gap-3 py-1.5 font-semibold">
          <dt>NAV</dt>
          <dd className="font-mono tabular-nums">{nav === null ? "sin dato" : amountIn(nav, "ARS")}</dd>
        </div>
      </dl>
      {theoreticalTotal > 0 && (
        <div className="mt-2 flex items-baseline justify-between gap-3 rounded-lg border border-dashed border-[var(--border-strong)] px-3 py-2 text-[0.8125rem]">
          <span className="text-[var(--ink-secondary)]">
            Valor teórico (DCF)
            <span className="block text-xs">Bonos sin cotización: no suma al NAV</span>
          </span>
          <span className="font-mono tabular-nums text-[var(--ink-secondary)]">{amountIn(theoreticalTotal, "ARS")}</span>
        </div>
      )}
      <div className="mt-auto pt-2">
        <button
          type="button"
          onClick={onOpen}
          className="inline-flex min-h-8 cursor-pointer items-center text-[0.8125rem] text-[var(--ink-secondary)] underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]"
        >
          Ver la caja por cuenta
        </button>
      </div>
    </Card>
  );
}

/** Saldos por cuenta y moneda, cauciones abiertas y cobros que ya son del tenedor. */
export function CashPanel({ v2, onMature }: { v2: PortfolioV2Reading; /** Abre el formulario para registrar el vencimiento de una caución. */ onMature: (eventId: string) => void }) {
  const { state } = usePortfolio();
  const { cash } = v2.unified;
  const accountName = (id: string) => state.accounts.find((a) => a.id === id)?.label ?? "Cuenta";
  const balances = cash.balances
    .filter((b) => [b.available, b.pendingT1, b.lockedCaucion].some((v) => Math.abs(v) >= 0.005))
    .sort((a, b) => accountName(a.accountId).localeCompare(accountName(b.accountId)) || a.currency.localeCompare(b.currency));
  return (
    <Card
      id="pf-caja"
      title="Caja por cuenta"
      note={v2.cashMode === "full" ? "Sale de tus depósitos, compras, ventas y cobros." : "No suma al patrimonio: estás midiendo sobre capital invertido, sin caja."}
    >
      {balances.length === 0 ? (
        <p className="text-[0.8125rem] text-[var(--ink-secondary)]">Sin saldos. Cargá un depósito en Operaciones para seguir la caja.</p>
      ) : (
        <DataTable
          caption="Saldo por cuenta y moneda"
          rows={balances}
          rowKey={(b) => `${b.accountId}-${b.currency}`}
          columns={[
            {
              key: "cuenta",
              header: "Cuenta",
              align: "left",
              cell: (b) => (
                <>
                  {CASH_NAME[b.currency]}
                  <span className="block text-xs text-[var(--ink-secondary)]">{accountName(b.accountId)}</span>
                </>
              ),
            },
            { key: "disponible", header: "Disponible", cell: (b) => <Balance value={b.available} currency={b.currency} /> },
            { key: "t1", header: "Por liquidar", cell: (b) => <Balance value={b.pendingT1} currency={b.currency} /> },
            { key: "caucion", header: "En caución", cell: (b) => <Balance value={b.lockedCaucion} currency={b.currency} /> },
          ]}
        />
      )}
      {cash.openCauciones.length > 0 && (
        <>
          <h4 className={SUBTITLE}>Cauciones abiertas</h4>
          <DataTable
            caption="Cauciones abiertas"
            rows={cash.openCauciones}
            rowKey={(c) => c.eventId}
            columns={[
              {
                key: "vence",
                header: "Vence",
                align: "left",
                cell: (c) => (
                  <>
                    <span className="font-mono tabular-nums">{formatDateAR(c.maturityDate)}</span>
                    {isCaucionDue(c, cash.asOfDate) && (
                      <span className="block text-xs text-[var(--signal-warn)]">
                        {c.maturityDate < cash.asOfDate ? "Vencida, falta registrar" : "Vence hoy"}
                        <button
                          type="button"
                          onClick={() => onMature(c.eventId)}
                          className="ml-2 inline-flex min-h-8 cursor-pointer items-center text-[var(--ink-primary)] underline decoration-[var(--border-strong)] underline-offset-4"
                        >
                          Registrar
                        </button>
                      </span>
                    )}
                  </>
                ),
              },
              { key: "tna", header: "TNA", cell: (c) => formatPct(c.tnaPct, 2) },
              { key: "capital", header: "Capital", cell: (c) => amountIn(c.principal, c.currency) },
              { key: "interes", header: "Interés corrido", cell: (c) => amountIn(c.accruedInterest, c.currency) },
            ]}
          />
        </>
      )}
      {cash.receivables.length > 0 && (
        <>
          <h4 className={SUBTITLE}>Por cobrar, con el corte ya pasado</h4>
          <DataTable
            caption="Cobros pendientes con la fecha de corte pasada"
            rows={cash.receivables}
            rowKey={(r) => r.eventId}
            columns={[
              { key: "fecha", header: "Se cobra", align: "left", cell: (r) => <span className="font-mono tabular-nums">{formatDateAR(r.paymentDate)}</span> },
              {
                key: "activo",
                header: "Activo",
                align: "left",
                cell: (r) => (
                  <>
                    {r.symbol} <span className="text-[var(--ink-secondary)]">{KIND_NAME[r.kind]}</span>
                  </>
                ),
              },
              { key: "monto", header: "Neto", cell: (r) => amountIn(r.netAmount, r.currency) },
            ]}
          />
        </>
      )}
    </Card>
  );
}
