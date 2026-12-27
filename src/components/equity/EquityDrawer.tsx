"use client";

import Link from "next/link";
import { useEffect, useRef, type KeyboardEvent } from "react";
import { Maximize2, X } from "lucide-react";
import { EquityIdentity, EquityProfile, type EquityProfileProps } from "./EquityProfile";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex="0"]';

/** Deja quieta la página de atrás, sin que se corra al desaparecer la barra de desplazamiento. */
function lockScroll(): () => void {
  const { documentElement: root, body } = document;
  const before = { overflow: root.style.overflow, padding: body.style.paddingRight };
  const bar = window.innerWidth - root.clientWidth;
  root.style.overflow = "hidden";
  if (bar > 0) body.style.paddingRight = `${bar}px`;
  return () => {
    root.style.overflow = before.overflow;
    body.style.paddingRight = before.padding;
  };
}

/** La ficha de un papel, al costado de la tabla. */
export function EquityDrawer({ onClose, ...profile }: EquityProfileProps & { onClose: () => void }) {
  const { symbol, list, row, session } = profile;
  const panelRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  // El foco entra al panel y, al cerrar, vuelve a la fila que lo abrió.
  useEffect(() => {
    const opener = document.activeElement;
    panelRef.current?.focus({ preventScroll: true });
    const unlock = lockScroll();
    return () => {
      unlock();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  useEffect(() => {
    contentRef.current?.scrollTo(0, 0);
  }, [symbol]);

  /** Con Tab no se sale del panel: lo de atrás está tapado. */
  const keepFocus = (e: KeyboardEvent) => {
    if (e.key !== "Tab" || !panelRef.current) return;
    const items = [...panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0);
    const [first, last] = [items[0], items.at(-1)];
    if (!first || !last) return;
    const { activeElement } = document;
    if (e.shiftKey && (activeElement === first || activeElement === panelRef.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label={`Ficha de ${symbol}`} onKeyDown={keepFocus}>
      {/* Termina donde empieza el panel: el desenfoque se recalcula en cada cuadro al desplazarse, y abajo no se ve. */}
      <div className="fixed inset-y-0 left-0 right-[48rem] bg-[var(--overlay-scrim)] backdrop-blur-[1px]" onClick={onClose} />
      <aside
        id="equity-drawer"
        ref={panelRef}
        tabIndex={-1}
        className="relative z-10 flex h-full w-full max-w-3xl flex-col border-l border-[var(--border-hairline)] bg-[var(--surface-canvas)] shadow-2xl outline-none"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--surface-panel)] px-4 py-3.5 sm:px-5">
          <EquityIdentity symbol={symbol} list={list} sessionISO={session.iso} isThin={row?.isThin} />
          <div className="flex shrink-0 items-center gap-1.5">
            <Link
              href={`/accion/${symbol}`}
              className="inline-flex min-h-8 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--border-hairline)] px-2.5 text-[0.8125rem] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
            >
              <Maximize2 aria-hidden className="h-3.5 w-3.5" />
              <span className="sr-only sm:not-sr-only">Página propia</span>
            </Link>
            <button
              type="button"
              onClick={onClose}
              aria-label={`Cerrar la ficha de ${symbol}`}
              className="inline-flex min-h-8 min-w-8 cursor-pointer items-center justify-center rounded-lg border border-[var(--border-hairline)] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
            >
              <X aria-hidden className="h-4 w-4" />
            </button>
          </div>
        </div>
        <div ref={contentRef} className="flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5">
          <EquityProfile {...profile} />
        </div>
      </aside>
    </div>
  );
}
