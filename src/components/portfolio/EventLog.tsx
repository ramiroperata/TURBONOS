"use client";

import { useMemo, useState } from "react";
import { Undo2 } from "lucide-react";
import { formatDateAR, formatMoney, formatNumberAR } from "@/lib/format";
import { eventName, viewOf, withLinked, type EventView } from "@/lib/portfolio/eventForms";
import type { PortfolioEvent } from "@/types/portfolioV2";
import { DialogFrame, FIELD_CLASS, PLAIN_BUTTON, PRIMARY_BUTTON } from "./AssetForm";
import type { PortfolioV2Reading } from "./context";
import { usePortfolio } from "./PortfolioProvider";
import { Card, DataTable, Segmented, type DataColumn } from "./ui";

/** Un archivo de movimientos puede traer cientos: se muestran de a tandas. */
const PAGE = 50;

type Status = "active" | "reversed" | "reversal" | "derived";
type Filter = "active" | "all" | "reversed" | "derived";
interface Row {
  ev: PortfolioEvent;
  view: EventView;
  status: Status;
}

const STATUS_TEXT: Record<Exclude<Status, "active">, string> = { reversed: "anulado", reversal: "reversión", derived: "lo calcula la app" };
const quantityText = (q: number) => formatNumberAR(q, Number.isInteger(q) ? 0 : 2);

/** El libro completo: lo vigente, lo anulado y lo que deduce la app. Nada se borra: se anula con un registro inverso. */
export function EventLog({ v2, feesUsd }: { v2: PortfolioV2Reading; feesUsd: number }) {
  const { store, state } = usePortfolio();
  const [filter, setFilter] = useState<Filter>("active");
  const [visible, setVisible] = useState(PAGE);
  const [target, setTarget] = useState<PortfolioEvent | null>(null);

  const rows = useMemo(() => {
    const { auditLog, reversedIds } = v2.unified;
    const reversed = new Set(reversedIds);
    const statusOf = (ev: PortfolioEvent): Status =>
      ev.source === "system_flow" ? "derived" : ev.reversesEventId !== null ? "reversal" : reversed.has(ev.id) ? "reversed" : "active";
    return auditLog
      .map((ev): Row => ({ ev, view: viewOf(ev), status: statusOf(ev) }))
      .sort((a, b) => b.ev.tradeDate.localeCompare(a.ev.tradeDate) || b.ev.createdAt.localeCompare(a.ev.createdAt) || b.ev.id.localeCompare(a.ev.id));
  }, [v2.unified]);
  const matches: Record<Filter, (r: Row) => boolean> = {
    active: (r) => r.status === "active",
    all: () => true,
    reversed: (r) => r.status === "reversed" || r.status === "reversal",
    derived: (r) => r.status === "derived",
  };
  const shown = rows.filter(matches[filter]);
  const own = rows.filter((r) => r.status === "active").length;
  const accountName = (id: string) => state.accounts.find((a) => a.id === id)?.label ?? "";
  const muted = (r: Row) => (r.status === "reversed" ? "line-through decoration-[var(--ink-muted)] text-[var(--ink-secondary)]" : "");

  const columns: DataColumn<Row>[] = [
    { key: "fecha", header: "Fecha", align: "left", cell: (r) => r.ev.snapshot && r.ev.reversesEventId === null ? <span className="whitespace-nowrap text-[var(--ink-secondary)]">sin fecha</span> : <span className="whitespace-nowrap font-mono tabular-nums">{formatDateAR(r.ev.tradeDate)}</span> },
    {
      key: "movimiento",
      header: "Movimiento",
      align: "left",
      cell: (r) => (
        <>
          <span className={muted(r)}>
            {r.view.symbol && <span className="font-medium">{r.view.symbol} </span>}
            <span className={r.view.symbol ? "text-[var(--ink-secondary)]" : "font-medium"}>{r.view.symbol ? eventName(r.ev).toLowerCase() : eventName(r.ev)}</span>
          </span>
          <span className="block text-xs [overflow-wrap:anywhere] text-[var(--ink-secondary)]">
            {[
              r.status === "active" ? "" : STATUS_TEXT[r.status],
              r.view.detail,
              r.ev.settlementDate !== r.ev.tradeDate ? `liquida ${formatDateAR(r.ev.settlementDate)}` : "",
              state.accounts.length > 1 ? accountName(r.ev.accountId) : "",
              r.ev.note && !r.ev.snapshot && r.ev.note !== r.view.detail ? r.ev.note : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </>
      ),
    },
    { key: "cantidad", header: "Cantidad", className: "max-sm:hidden", cell: (r) => (r.view.quantity === null ? "" : <span className={muted(r)}>{quantityText(r.view.quantity)}</span>) },
    { key: "precio", header: "Precio", className: "max-md:hidden", cell: (r) => (r.view.price === null ? "" : <span className={muted(r)}>{formatMoney(r.view.price, r.view.currency)}</span>) },
    { key: "gastos", header: "Gastos", className: "max-lg:hidden", cell: (r) => (r.view.fees === 0 ? "" : formatMoney(r.view.fees, r.view.currency)) },
    {
      key: "fx",
      header: "MEP / CCL",
      className: "max-lg:hidden",
      cell: (r) => {
        const { mep, ccl } = r.ev.fxRefs;
        if (r.ev.snapshot || r.ev.type === "SPLIT") return "";
        if (mep === null && ccl === null) return <span className="whitespace-nowrap text-[var(--signal-warn)]">sin dato</span>;
        return (
          <span className="whitespace-nowrap">
            {mep === null ? "—" : formatNumberAR(mep, 0)} / {ccl === null ? "—" : formatNumberAR(ccl, 0)}
          </span>
        );
      },
    },
    { key: "importe", header: "Importe", cell: (r) => (r.view.amount === null ? "" : <span className={muted(r)}>{formatMoney(r.view.amount, r.view.currency, false, 0)}</span>) },
    {
      key: "anular",
      header: <span className="sr-only">Anular</span>,
      cell: (r) =>
        r.status === "active" && (
          <button
            type="button"
            onClick={() => setTarget(r.ev)}
            title="Anular"
            aria-label={`Anular ${eventName(r.ev).toLowerCase()} ${r.view.symbol} del ${formatDateAR(r.ev.tradeDate)}`}
            className="cursor-pointer rounded p-1 text-[var(--ink-secondary)] hover:text-[var(--signal-neg)]"
          >
            <Undo2 aria-hidden className="h-3.5 w-3.5" />
          </button>
        ),
    },
  ];

  return (
    <Card
      id="cartera-historial"
      title="Libro de operaciones"
      note={
        own === 0
          ? "Todavía no hay registros."
          : `${formatNumberAR(own, 0)} ${own === 1 ? "registro vigente" : "registros vigentes"}. Gastos de operaciones: US$ ${formatNumberAR(feesUsd, 2)}. Nada se borra: lo que está mal se anula y queda a la vista.`
      }
    >
      {rows.length > 0 && (
        <div className="macro-scroll mb-2 max-w-full overflow-x-auto">
          <Segmented
            label="Qué mostrar"
            value={filter}
            onChange={(next) => {
              setFilter(next);
              setVisible(PAGE);
            }}
            options={[
              { value: "active", label: "Vigentes" },
              { value: "derived", label: "Cupones y splits" },
              { value: "reversed", label: "Anulados" },
              { value: "all", label: "Todo" },
            ]}
          />
        </div>
      )}
      {shown.length > 0 ? (
        <div tabIndex={0} role="region" aria-label="Libro de operaciones" className="overflow-x-auto">
          <div className="min-w-[34rem]">
            <DataTable caption="Libro de operaciones" columns={columns} rows={shown.slice(0, visible)} rowKey={(r) => r.ev.id} />
          </div>
        </div>
      ) : (
        <p className="text-[0.8125rem] text-[var(--ink-secondary)]">{rows.length === 0 ? "Cargá una operación arriba o importá los movimientos de tu broker." : "No hay registros de este tipo."}</p>
      )}
      {shown.length > visible && (
        <button type="button" onClick={() => setVisible((n) => n + PAGE)} className={`${PLAIN_BUTTON} mt-3 self-start`}>
          Ver {formatNumberAR(Math.min(PAGE, shown.length - visible), 0)} más
        </button>
      )}
      {target && (
        <ReverseDialog
          events={withLinked(target, state.events)}
          onClose={() => setTarget(null)}
          onConfirm={(reason) => {
            void store.reverse(withLinked(target, state.events).map((ev) => ev.id), reason);
            setTarget(null);
          }}
        />
      )}
    </Card>
  );
}

function ReverseDialog({ events, onClose, onConfirm }: { events: PortfolioEvent[]; onClose: () => void; onConfirm: (reason: string) => void }) {
  const [reason, setReason] = useState("");
  return (
    <DialogFrame
      title="Anular un registro"
      note="Se agrega un registro inverso con la fecha de hoy. El original queda en el libro, marcado como anulado."
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className={PLAIN_BUTTON}>
            Cancelar
          </button>
          <button type="submit" form="pf-anular" className={PRIMARY_BUTTON}>
            Anular
          </button>
        </>
      }
    >
      <form
        id="pf-anular"
        onSubmit={(e) => {
          e.preventDefault();
          onConfirm(reason.trim() || "Anulado a mano");
        }}
      >
        <ul className="space-y-1 text-[0.8125rem]">
          {events.map((ev) => {
            const view = viewOf(ev);
            return (
              <li key={ev.id}>
                <strong className="font-semibold">
                  {eventName(ev)} {view.symbol}
                </strong>{" "}
                del {formatDateAR(ev.tradeDate)}
                {view.quantity !== null && `, ${quantityText(view.quantity)}`}
                {view.amount !== null && `, ${formatMoney(view.amount, view.currency, false, 0)}`}
              </li>
            );
          })}
        </ul>
        {events.length > 1 && <p className="mt-2 text-[0.8125rem] text-[var(--ink-secondary)]">Van juntos: anular uno solo dejaría el libro descuadrado.</p>}
        <label className="mt-3 block text-xs text-[var(--ink-secondary)]">
          Motivo (opcional)
          <input data-autofocus="" value={reason} maxLength={140} onChange={(e) => setReason(e.target.value)} className={`${FIELD_CLASS} mt-1`} />
        </label>
      </form>
    </DialogFrame>
  );
}
