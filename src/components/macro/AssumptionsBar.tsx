"use client";

import { Link2, PencilLine, RotateCcw, X } from "lucide-react";
import { assumptionsLink, editAssumptions, openAssumptions, removeAssumptions, restoreAssumptions, type AssumptionsState } from "@/components/macro/useDeskAssumptions";
import { isEmptyAssumptions, MAX_INITIALS, toInitials } from "@/components/macro/assumptionsLocation";
import { CopyButton, DESK_BUTTON } from "@/components/macro/CopyButton";
import type { DeskAssumptions } from "@/engine/macro/deskAssumptions";
import { formatDateTimeAR } from "@/lib/macro/formatMacro";

/** "Supuestos de AB, 23/12 a las 08:40" */
export const assumptionsAuthor = ({ by, at }: DeskAssumptions) => `Supuestos ${by ? `de ${by}, ` : "del "}${formatDateTimeAR(at)}`;

/** Cargar los supuestos de la mesa, pasarlos y quitarlos. */
export function AssumptionsBar({ value, received, broken, removed, outdated, onOpened }: AssumptionsState & { outdated: boolean; onOpened: () => void }) {
  const problem = broken
    ? "El enlace de los supuestos llegó cortado: pedilo de nuevo."
    : outdated
      ? "Los supuestos del enlace son de meses que ya pasaron."
      : null;
  return (
    <>
      {problem && <p className="text-[0.8125rem] text-[var(--signal-warn)]">{problem}</p>}
      {value ? (
        <>
          {received ? (
            <p className="text-[0.8125rem] text-[var(--ink-primary)]">{assumptionsAuthor(value)}</p>
          ) : (
            <label className="inline-flex items-center gap-1.5 text-[0.8125rem] text-[var(--ink-secondary)]">
              Iniciales
              <input
                type="text"
                value={value.by}
                maxLength={MAX_INITIALS}
                autoComplete="off"
                title="Van en el enlace, para que se sepa de quién son"
                onChange={(e) => editAssumptions({ by: toInitials(e.target.value) })}
                className="h-8 w-14 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2 text-center uppercase text-[var(--ink-primary)] hover:border-[var(--border-strong)]"
              />
            </label>
          )}
          {!isEmptyAssumptions(value) && (
            <CopyButton
              label="Copiar enlace"
              title="Quien lo abre ve estos supuestos contra los precios de ese momento"
              icon={Link2}
              onCopy={() => navigator.clipboard.writeText(assumptionsLink(value)).then(() => "Copiado")}
            />
          )}
          <button type="button" onClick={removeAssumptions} className={DESK_BUTTON}>
            <X aria-hidden className="h-3.5 w-3.5" />
            Quitar
          </button>
        </>
      ) : (
        <>
          {removed && (
            <button type="button" onClick={restoreAssumptions} className={DESK_BUTTON}>
              <RotateCcw aria-hidden className="h-3.5 w-3.5" />
              Deshacer
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              openAssumptions();
              onOpened();
            }}
            title="Tu inflación y tu dólar, contra lo que descuenta el precio"
            className={DESK_BUTTON}
          >
            <PencilLine aria-hidden className="h-3.5 w-3.5" />
            Cargar supuestos de la mesa
          </button>
        </>
      )}
    </>
  );
}
