"use client";

import { useEffect, useRef, useState } from "react";
import { Download, FileUp, Plug, Plus } from "lucide-react";
import { PortfolioBackupControls } from "@/components/PortfolioBackupControls";
import { OPTION_ON } from "@/components/segmented";
import { buildBookCsv, triggerCsvDownload } from "@/lib/exportCsv";
import { formatDateAR, formatMoney, formatNumberAR, formatShortDateAR } from "@/lib/format";
import { eventName, type EventKind, type ReEditPrefill } from "@/lib/portfolio/eventForms";
import type { AssetQuote, PortfolioBook, PortfolioQuotesResponse } from "@/types/portfolio";
import type { PortfolioEvent } from "@/types/portfolioV2";
import type { BondCatalogItem, BondValuation, LiveFxSnapshot, MarketQuote } from "@/types/turbonos";
import { PLAIN_BUTTON } from "./AssetForm";
import type { PortfolioV2Reading } from "./context";
import { EventForm } from "./EventForm";
import { EventLog } from "./EventLog";
import { ImportHistory } from "./ImportHistory";
import { usePortfolio } from "./PortfolioProvider";
import { TradeForm } from "./TradeForm";
import { Card, DataTable } from "./ui";

export type OperationsFormKind = "none" | "trade" | "event";

/** Operaciones: carga a mano, el libro completo, cobros que calcula la app y copias de la cartera. */
export function OperationsTab({
  book,
  v2,
  catalog,
  valuations,
  quotes,
  assetQuotes,
  universe,
  liveFx,
  sessionISO,
  todayISO,
  eventKind,
  caucionId,
  onEventKind,
  focusEvent,
  focusTrade,
  openForm,
  onOpenForm,
  formNonce = 0,
  onImport,
  onOpenSettings,
}: {
  book: PortfolioBook;
  v2: PortfolioV2Reading;
  catalog: BondCatalogItem[];
  valuations: BondValuation[];
  quotes: Record<string, MarketQuote>;
  assetQuotes: Record<string, AssetQuote>;
  universe: PortfolioQuotesResponse["universe"];
  liveFx: LiveFxSnapshot;
  sessionISO: string;
  todayISO: string;
  eventKind: EventKind;
  caucionId?: string;
  onEventKind: (kind: EventKind) => void;
  /** Se llegó desde el aviso de caja negativa: se abre en el depósito. */
  focusEvent: boolean;
  /** Se llegó desde "Cargar operación": enfoca el formulario de compra/venta. */
  focusTrade?: boolean;
  openForm?: OperationsFormKind;
  onOpenForm?: (next: OperationsFormKind) => void;
  formNonce?: number;
  onImport: () => void;
  onOpenSettings?: () => void;
}) {
  const { state } = usePortfolio();
  const { ledger } = book;
  const [localOpenForm, setLocalOpenForm] = useState<OperationsFormKind>(() => (v2.unified.auditLog.length === 0 ? "trade" : "none"));
  const [reEdit, setReEdit] = useState<{ nonce: number; notice: string; prefill: ReEditPrefill } | null>(null);
  const currentForm = openForm ?? localOpenForm;
  const setOpenForm = onOpenForm ?? setLocalOpenForm;
  const tradeRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const wantsEvent = reEdit?.prefill.target === "event" || focusEvent;
    const wantsTrade = reEdit?.prefill.target === "trade" || focusTrade;
    if (wantsEvent && currentForm === "event") {
      formRef.current?.scrollIntoView({ block: "center" });
      formRef.current?.querySelector<HTMLElement>("#pf-ev-amount, #pf-ev-quantity, #pf-ev-delta")?.focus();
    } else if (wantsTrade && currentForm === "trade") {
      tradeRef.current?.scrollIntoView({ block: "center" });
      tradeRef.current?.querySelector<HTMLElement>("#pf-ticker, #pf-symbol")?.focus();
    }
  }, [focusEvent, focusTrade, formNonce, reEdit?.nonce, reEdit?.prefill.target, currentForm]);

  const toggleForm = (target: "trade" | "event") => {
    const next = currentForm === target ? "none" : target;
    if (next === "none" || reEdit?.prefill.target !== target) setReEdit(null);
    setOpenForm(next);
  };

  const handleReEdit = (ev: PortfolioEvent, prefill: ReEditPrefill) => {
    setReEdit({
      nonce: Date.now(),
      notice: `Editando copia del registro anulado (${eventName(ev)} del ${formatDateAR(ev.tradeDate)}): corregí lo que haga falta y guardá.`,
      prefill,
    });
    if (prefill.target === "event") {
      onEventKind(prefill.draft.kind);
      setOpenForm("event");
    } else {
      setOpenForm("trade");
    }
  };

  const isMixed = state.accountId === null && state.accounts.length > 1;
  const tradePrefill = reEdit?.prefill.target === "trade" ? reEdit.prefill.draft : undefined;
  const eventPrefill = reEdit?.prefill.target === "event" ? reEdit.prefill.draft : undefined;
  const toggleClass = (isActive: boolean) =>
    isActive
      ? `${OPTION_ON} inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-transparent px-3 text-[0.8125rem] font-medium`
      : PLAIN_BUTTON;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-2.5 shadow-[var(--shadow-card)]">
        <button type="button" aria-expanded={currentForm === "trade"} onClick={() => toggleForm("trade")} className={toggleClass(currentForm === "trade")}>
          <Plus aria-hidden className="h-4 w-4" />
          Compra, venta o cobro
        </button>
        <button type="button" aria-expanded={currentForm === "event"} onClick={() => toggleForm("event")} className={toggleClass(currentForm === "event")}>
          <Plus aria-hidden className="h-4 w-4" />
          Depósito, caución u otro movimiento
        </button>
        <button type="button" onClick={onImport} className={PLAIN_BUTTON}>
          <FileUp aria-hidden className="h-4 w-4" />
          Importar archivo
        </button>
      </div>
      {isMixed && currentForm !== "none" && (
        <p className="text-[0.8125rem] text-[var(--ink-secondary)]">
          Las operaciones entran en <strong className="font-semibold text-[var(--ink-primary)]">{state.accounts[0].label}</strong>. Para otra cuenta,
          elegila arriba.
        </p>
      )}
      {currentForm === "trade" && (
        <div ref={tradeRef}>
          <TradeForm
            key={tradePrefill ? `reedit-${reEdit?.nonce}` : "new-trade"}
            catalog={catalog}
            valuations={valuations}
            quotes={quotes}
            assetQuotes={assetQuotes}
            universe={universe}
            liveFx={liveFx}
            sessionISO={sessionISO}
            todayISO={todayISO}
            initialDraft={tradePrefill}
            editNotice={tradePrefill ? reEdit?.notice : null}
            onCancelEdit={() => {
              setReEdit(null);
              setOpenForm("none");
            }}
            onSaved={() => {
              if (tradePrefill) setReEdit(null);
            }}
          />
        </div>
      )}
      {currentForm === "event" && (
        <div ref={formRef}>
          <EventForm
            key={eventPrefill ? `reedit-${reEdit?.nonce}` : (caucionId ?? "new-event")}
            v2={v2}
            catalog={catalog}
            liveFx={liveFx}
            sessionISO={sessionISO}
            todayISO={todayISO}
            kind={eventKind}
            onKind={onEventKind}
            initialCaucionId={caucionId}
            initialDraft={eventPrefill}
            editNotice={eventPrefill ? reEdit?.notice : null}
            onCancelEdit={() => {
              setReEdit(null);
              setOpenForm("none");
            }}
            onSaved={() => {
              if (eventPrefill) setReEdit(null);
            }}
          />
        </div>
      )}

      <EventLog todayISO={todayISO} v2={v2} feesUsd={book.feesUsd} catalog={catalog} onReEdit={handleReEdit} />

      <ImportHistory />

      <div className="grid items-start gap-4 xl:grid-cols-2">
        <Card
          id="cartera-cobrado"
          title="Cupones y amortizaciones cobrados"
          note="Los calcula la app con el flujo de cada bono y la fecha de tus compras."
        >
          {ledger.pendingIndexCashflows.length > 0 && (
            <p className="mb-3 text-[0.8125rem] text-[var(--ink-secondary)]">
              Sin sumar, porque falta el índice publicado o el monto de un pago viejo:{" "}
              {ledger.pendingIndexCashflows.map((p) => `${p.ticker} ${formatShortDateAR(p.date)}`).join(", ")}.
            </p>
          )}
          {ledger.collectedCashflows.length === 0 ? (
            <p className="text-[0.8125rem] text-[var(--ink-secondary)]">
              Ningún pago todavía. Una tenencia sin fecha de compra cobra desde el día en que la cargaste.
            </p>
          ) : (
            <DataTable
              caption="Cupones y amortizaciones cobrados"
              rows={ledger.collectedCashflows.map((c, i) => ({ ...c, id: `${c.date}-${c.ticker}-${i}` }))}
              rowKey={(c) => c.id}
              columns={[
                { key: "fecha", header: "Fecha", align: "left", cell: (c) => <span className="font-mono tabular-nums">{formatDateAR(c.date)}</span> },
                { key: "bono", header: "Bono", align: "left", cell: (c) => <span title={c.detail}>{c.ticker}</span> },
                { key: "monto", header: "Monto", cell: (c) => formatMoney(c.totalAmount, c.currency, false, 0) },
                { key: "usd", header: "En US$", cell: (c) => formatNumberAR(c.amountUsd, 0) },
              ]}
            />
          )}
        </Card>

        <Card
          id="cartera-copias"
          title="Copias y conexiones"
          note="La cartera se guarda solo en este navegador: bajá un respaldo si vas a cambiar de equipo o a borrar los datos."
        >
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={onImport} className={PLAIN_BUTTON}>
              <FileUp aria-hidden className="h-4 w-4" />
              Importar un archivo
            </button>
            {book.holdings.length > 0 && (
              <button
                type="button"
                onClick={() => triggerCsvDownload(`turbonos-cartera-${book.dateISO}.csv`, buildBookCsv(book))}
                className={PLAIN_BUTTON}
              >
                <Download aria-hidden className="h-4 w-4" />
                Bajar tenencias (CSV)
              </button>
            )}
            <PortfolioBackupControls />
            {onOpenSettings && (
              <button type="button" onClick={onOpenSettings} className={PLAIN_BUTTON}>
                <Plug aria-hidden className="h-4 w-4" />
                Conectar Primary
              </button>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
