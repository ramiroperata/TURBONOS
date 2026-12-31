"use client";

import { useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { BASE_CURRENCIES } from "@/engine/portfolio/returnSeries";
import type { BaseCurrency, BrokerId, Portfolio } from "@/types/portfolioV2";
import { DialogFrame, FIELD_CLASS, PLAIN_BUTTON, PRIMARY_BUTTON } from "./AssetForm";
import { usePortfolio } from "./PortfolioProvider";

const BROKERS: ReadonlyArray<{ value: BrokerId; label: string }> = [
  { value: "cocos", label: "Cocos" },
  { value: "iol", label: "IOL" },
  { value: "balanz", label: "Balanz" },
  { value: "bmb", label: "BMB" },
  { value: "ppi", label: "PPI" },
  { value: "manual", label: "Sin broker" },
  { value: "other", label: "Otro" },
];
const ICON_BUTTON =
  "inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]";
const SELECT =
  "h-9 min-w-0 flex-1 cursor-pointer truncate rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2 text-[0.8125rem] text-[var(--ink-primary)] hover:border-[var(--border-strong)] sm:max-w-56 sm:flex-none";
const BADGE = "inline-flex items-center rounded-md px-2 py-1 text-xs";

const PERSISTENCE = {
  persisted: { text: "Guardado en este navegador", isWarning: false },
  temporary: { text: "Guardado temporal: el navegador puede borrarlo", isWarning: true },
  unsupported: { text: "El navegador no confirma que lo conserve", isWarning: true },
} as const;

type Dialog = { kind: "portfolio"; portfolio: Portfolio | null } | { kind: "account" };

/** Qué cartera y qué cuenta se están viendo, y cómo están guardadas. */
export function PortfolioHeader() {
  const { store, state } = usePortfolio();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const active = state.portfolios.find((p) => p.id === state.activeId) ?? null;
  const open = state.portfolios.filter((p) => p.archivedAt === null);
  const saved = state.isSessionOnly
    ? { text: "Sin guardar: se pierde al cerrar la pestaña", isWarning: true }
    : active && state.persistence
      ? PERSISTENCE[state.persistence]
      : null;

  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-[var(--border-hairline)] px-1 pb-2">
      <div className="flex min-w-0 items-center gap-1.5 max-sm:w-full">
        <label htmlFor="pf-cartera" className="text-[0.8125rem] text-[var(--ink-secondary)] max-sm:w-14">
          Cartera
        </label>
        <select id="pf-cartera" value={active?.id ?? ""} onChange={(e) => void store.selectPortfolio(e.target.value)} disabled={open.length === 0} className={SELECT}>
          {open.length === 0 && <option value="">Principal</option>}
          {open.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        {active && (
          <button type="button" onClick={() => setDialog({ kind: "portfolio", portfolio: active })} aria-label={`Editar la cartera ${active.name}`} className={ICON_BUTTON}>
            <Pencil aria-hidden className="h-3.5 w-3.5" />
          </button>
        )}
        <button type="button" onClick={() => setDialog({ kind: "portfolio", portfolio: null })} aria-label="Nueva cartera" className={ICON_BUTTON}>
          <Plus aria-hidden className="h-4 w-4" />
        </button>
      </div>
      {active && (
        <div className="flex min-w-0 items-center gap-1.5 max-sm:w-full">
          <label htmlFor="pf-cuenta" className="text-[0.8125rem] text-[var(--ink-secondary)] max-sm:w-14">
            Cuenta
          </label>
          <select id="pf-cuenta" value={state.accountId ?? ""} onChange={(e) => store.selectAccount(e.target.value || null)} className={SELECT}>
            <option value="">{state.accounts.length > 1 ? "Todas" : (state.accounts[0]?.label ?? "Todas")}</option>
            {state.accounts.length > 1 &&
              state.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
          </select>
          <button type="button" onClick={() => setDialog({ kind: "account" })} aria-label="Nueva cuenta" className={ICON_BUTTON}>
            <Plus aria-hidden className="h-4 w-4" />
          </button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
        {state.cashMode === "invested_only" && (
          <span className={`${BADGE} gap-2 bg-[var(--signal-warn-soft)] text-[var(--ink-primary)]`}>
            Retorno sobre capital invertido (sin caja)
            <button type="button" onClick={() => void store.setCashMode("full")} className="inline-flex min-h-7 cursor-pointer items-center underline underline-offset-4">
              Volver a contar la caja
            </button>
          </span>
        )}
        {saved && (
          <span className={`${BADGE} ${saved.isWarning ? "bg-[var(--signal-warn-soft)] text-[var(--ink-primary)]" : "text-[var(--ink-secondary)]"}`}>{saved.text}</span>
        )}
      </div>
      {dialog?.kind === "portfolio" && <PortfolioDialog portfolio={dialog.portfolio} onClose={() => setDialog(null)} />}
      {dialog?.kind === "account" && <AccountDialog onClose={() => setDialog(null)} />}
    </div>
  );
}

function PortfolioDialog({ portfolio, onClose }: { portfolio: Portfolio | null; onClose: () => void }) {
  const { store, state } = usePortfolio();
  const [name, setName] = useState(portfolio?.name ?? "");
  const [base, setBase] = useState<BaseCurrency>(portfolio?.baseCurrency ?? "MEP");
  const archived = state.portfolios.filter((p) => p.archivedAt !== null);
  const clean = name.trim();

  const save = () => {
    if (!clean) return;
    void (portfolio ? store.updatePortfolio(portfolio.id, { name: clean, baseCurrency: base }) : store.createPortfolio(clean, base));
    onClose();
  };
  return (
    <DialogFrame
      title={portfolio ? "Editar cartera" : "Nueva cartera"}
      note="Cada cartera tiene sus cuentas, su caja y su rendimiento aparte."
      onClose={onClose}
      footer={
        <>
          {portfolio && (
            <button
              type="button"
              onClick={() => {
                void store.setArchived(portfolio.id, true);
                onClose();
              }}
              className={`${PLAIN_BUTTON} mr-auto`}
            >
              Archivar
            </button>
          )}
          <button type="button" onClick={onClose} className={PLAIN_BUTTON}>
            Cancelar
          </button>
          <button type="submit" form="pf-cartera-form" disabled={!clean} className={PRIMARY_BUTTON}>
            {portfolio ? "Guardar" : "Crear"}
          </button>
        </>
      }
    >
      <form
        id="pf-cartera-form"
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <label className="block text-xs text-[var(--ink-secondary)]">
          Nombre
          <input data-autofocus="" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} className={`${FIELD_CLASS} mt-1`} />
        </label>
        <label className="block text-xs text-[var(--ink-secondary)]">
          Moneda en la que se mide
          <select value={base} onChange={(e) => setBase(e.target.value as BaseCurrency)} className={`${FIELD_CLASS} mt-1`}>
            {BASE_CURRENCIES.map((b) => (
              <option key={b.value} value={b.value}>
                {b.label}
              </option>
            ))}
          </select>
        </label>
        {portfolio && <p className="text-[0.8125rem] text-[var(--ink-secondary)]">Archivar la saca de la lista sin borrar nada: se puede reabrir desde Nueva cartera.</p>}
      </form>
      {!portfolio && archived.length > 0 && (
        <div className="mt-4 border-t border-[var(--border-hairline)] pt-3">
          <h3 className="text-[0.8125rem] font-medium">Archivadas</h3>
          <ul className="mt-1 divide-y divide-[var(--border-hairline)]">
            {archived.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3 py-2 text-[0.8125rem]">
                <span className="min-w-0 truncate">{p.name}</span>
                <button
                  type="button"
                  onClick={() => {
                    void store.setArchived(p.id, false);
                    onClose();
                  }}
                  className={PLAIN_BUTTON}
                >
                  Reabrir
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </DialogFrame>
  );
}

function AccountDialog({ onClose }: { onClose: () => void }) {
  const { store } = usePortfolio();
  const [broker, setBroker] = useState<BrokerId>("cocos");
  const [label, setLabel] = useState("");
  const brokerName = BROKERS.find((b) => b.value === broker)!.label;
  return (
    <DialogFrame
      title="Nueva cuenta"
      note="Una por comitente. Cada una lleva su caja y sus tenencias."
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className={PLAIN_BUTTON}>
            Cancelar
          </button>
          <button type="submit" form="pf-cuenta-form" className={PRIMARY_BUTTON}>
            Crear
          </button>
        </>
      }
    >
      <form
        id="pf-cuenta-form"
        className="grid grid-cols-2 gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void store.createAccount(broker, label.trim() || brokerName);
          onClose();
        }}
      >
        <label className="block text-xs text-[var(--ink-secondary)]">
          Broker
          <select data-autofocus="" value={broker} onChange={(e) => setBroker(e.target.value as BrokerId)} className={`${FIELD_CLASS} mt-1`}>
            {BROKERS.map((b) => (
              <option key={b.value} value={b.value}>
                {b.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-xs text-[var(--ink-secondary)]">
          Nombre
          <input value={label} maxLength={40} placeholder={brokerName} onChange={(e) => setLabel(e.target.value)} className={`${FIELD_CLASS} mt-1 placeholder:text-[var(--ink-muted)]`} />
        </label>
      </form>
      <p className="mt-3 text-[0.8125rem] text-[var(--ink-secondary)]">No hace falta el número de comitente: con un nombre que reconozcas alcanza.</p>
    </DialogFrame>
  );
}
