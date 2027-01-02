"use client";

import { useState } from "react";
import { decisionName, draftOf, RATIONALE_MAX_LENGTH, readRationaleDraft, type DecisionEvent, type RationaleDraft } from "@/engine/portfolio/rationale";
import { formatDateAR } from "@/lib/format";
import type { TradeRationale } from "@/types/portfolioV2";
import { DialogFrame, FIELD_CLASS, PLAIN_BUTTON, PRIMARY_BUTTON } from "./AssetForm";
import { usePortfolio } from "./PortfolioProvider";

const LABEL_CLASS = "mb-1 block text-xs text-[var(--ink-secondary)]";

/** Los tres campos, todos optativos: por qué, qué haría cambiar de idea y cuándo revisarla. */
export function RationaleFields({
  idPrefix,
  draft,
  onChange,
  todayISO,
  isStacked = false,
}: {
  idPrefix: string;
  draft: RationaleDraft;
  onChange: (next: RationaleDraft) => void;
  todayISO: string;
  /** En una ventana, uno debajo del otro. */
  isStacked?: boolean;
}) {
  const text = (key: "reason" | "invalidation", label: string) => (
    <div className="min-w-0">
      <label htmlFor={`${idPrefix}-${key}`} className={LABEL_CLASS}>
        {label}
      </label>
      <textarea
        id={`${idPrefix}-${key}`}
        data-autofocus={key === "reason" ? "" : undefined}
        rows={2}
        value={draft[key]}
        maxLength={RATIONALE_MAX_LENGTH}
        onChange={(e) => onChange({ ...draft, [key]: e.target.value })}
        className={`${FIELD_CLASS} block resize-y py-1.5 leading-snug`}
      />
    </div>
  );
  return (
    <div className={`grid gap-3 ${isStacked ? "" : "md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_11rem]"}`}>
      {text("reason", "Por qué (opcional)")}
      {text("invalidation", "Qué te haría cambiar de idea (opcional)")}
      <div className="min-w-0">
        <label htmlFor={`${idPrefix}-review`} className={LABEL_CLASS}>
          Revisarla el (opcional)
        </label>
        <input
          id={`${idPrefix}-review`}
          type="date"
          value={draft.reviewDate}
          min={todayISO}
          onChange={(e) => onChange({ ...draft, reviewDate: e.target.value })}
          className={FIELD_CLASS}
        />
        {draft.reviewDate && (
          <button
            type="button"
            onClick={() => onChange({ ...draft, reviewDate: "" })}
            className="mt-1 inline-flex min-h-8 cursor-pointer items-center text-xs text-[var(--ink-secondary)] underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]"
          >
            Quitar la fecha
          </button>
        )}
      </div>
    </div>
  );
}

/** Lo anotado, debajo de la operación. */
export function RationaleText({ rationale: r, withReview = true }: { rationale: TradeRationale | undefined; withReview?: boolean }) {
  if (!r) return null;
  const lines = [
    { name: "Por qué", text: r.reason },
    { name: "Cambio de idea si", text: r.invalidation },
    { name: "Revisarla el", text: withReview && r.reviewDate ? formatDateAR(r.reviewDate) : undefined },
  ].filter((l) => l.text);
  return (
    <>
      {lines.map((l) => (
        <span key={l.name} className="block text-xs leading-snug [overflow-wrap:anywhere] text-[var(--ink-secondary)]">
          {l.name}: <span className="text-[var(--ink-primary)]">{l.text}</span>
        </span>
      ))}
    </>
  );
}

/** Anota o cambia el motivo de una operación ya cargada, también de una importada. */
export function RationaleDialog({ event, todayISO, onClose }: { event: DecisionEvent; todayISO: string; onClose: () => void }) {
  const { store } = usePortfolio();
  const [draft, setDraft] = useState(() => draftOf(event.rationale));
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    const read = readRationaleDraft(draft, todayISO, event.rationale);
    if (!read.ok) return setError(read.error);
    if (!(await store.setRationale(event.id, read.rationale))) return setError("No se pudo guardar en este navegador. Lo anotado antes quedó como estaba.");
    onClose();
  };
  const name = decisionName(event);
  return (
    <DialogFrame
      title={`${name[0].toUpperCase()}${name.slice(1)}${event.snapshot ? "" : ` del ${formatDateAR(event.tradeDate)}`}`}
      note="Cambiarlo no anula la operación ni mueve ninguna cuenta."
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className={PLAIN_BUTTON}>
            Cancelar
          </button>
          <button type="submit" form="pf-motivo" className={PRIMARY_BUTTON}>
            Guardar
          </button>
        </>
      }
    >
      <form
        id="pf-motivo"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <RationaleFields idPrefix="pf-motivo" draft={draft} onChange={setDraft} todayISO={todayISO} isStacked />
        {error && (
          <p role="alert" className="mt-3 text-[0.8125rem] text-[var(--signal-neg)]">
            {error}
          </p>
        )}
      </form>
    </DialogFrame>
  );
}
