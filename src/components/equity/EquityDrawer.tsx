"use client";

import Link from "next/link";
import { useEffect, useRef, type KeyboardEvent } from "react";
import { ArrowRight, X } from "lucide-react";
import { useDetailSelection, type DetailSelection } from "@/lib/detailSelection";
import { SectionLink } from "./company/companyParts";
import { EquityIdentity } from "./PriceBlock";
import { PaperPrice, SummaryTab } from "./SummaryTab";
import { usePaper, type PaperProps } from "./usePaper";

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

/** El resumen de un papel, al costado de la tabla. Lo demás está en su página, en solapas. */
export function EquityDrawer({
  detail,
  onClose,
  onChangeCurrency,
  onOpenComparables,
  ...props
}: PaperProps & {
  detail: DetailSelection;
  onClose: () => void;
  /** Pasa a Fundamentales con la fila de este papel a la vista. */
  onOpenComparables: () => void;
}) {
  const { symbol, list, row, session } = props;
  const paper = usePaper(props);
  const panelRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const { ticker, issuer } = useDetailSelection(detail);
  /** La ficha de una ON o del emisor, abierta desde acá, tapa a esta. */
  const isCovered = ticker !== null || issuer !== null;
  const lastFocusRef = useRef<HTMLElement | null>(null);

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

  // Al cerrar la de arriba, el foco vuelve al botón que la abrió.
  useEffect(() => {
    if (!isCovered) return;
    return () => lastFocusRef.current?.focus({ preventScroll: true });
  }, [isCovered]);

  useEffect(() => {
    // Escape cierra una por vez. Se mira al bajar el evento: cuando llega acá, la de arriba puede haberse cerrado ya.
    let wasCovered = false;
    const notice = () => {
      const { ticker: bond, issuer: name } = detail.get();
      wasCovered = bond !== null || name !== null;
    };
    const handleKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !wasCovered) onClose();
    };
    window.addEventListener("keydown", notice, true);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", notice, true);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [detail, onClose]);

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
      {/* Sin desenfoque: el navegador lo recalcula en cada cuadro y traba el desplazamiento. */}
      <div className="fixed inset-0 bg-[var(--overlay-scrim)]" onClick={onClose} />
      <aside
        id="equity-drawer"
        ref={panelRef}
        tabIndex={-1}
        inert={isCovered}
        onFocus={(e) => {
          lastFocusRef.current = e.target;
        }}
        className="relative z-10 flex h-full w-full max-w-3xl flex-col border-l border-[var(--border-hairline)] bg-[var(--surface-canvas)] shadow-2xl outline-none"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--surface-panel)] px-4 py-3.5 sm:px-5">
          <EquityIdentity symbol={symbol} list={list} sessionISO={session.iso} isThin={row?.isThin} />
          <div className="flex shrink-0 items-center gap-1.5">
            <Link
              href={`/accion/${symbol}`}
              className="accent-solid inline-flex min-h-8 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[0.8125rem] font-semibold"
            >
              <span className="hidden sm:inline">Abrir ficha completa</span>
              <span className="sm:hidden">Ficha completa</span>
              <ArrowRight aria-hidden className="h-3.5 w-3.5" />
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
        <div ref={contentRef} className="flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5 [&_section]:scroll-mt-4">
          <div className="@container">
            <div className="grid grid-cols-1 gap-4">
              <PaperPrice paper={paper} onChangeCurrency={onChangeCurrency} />
              <SummaryTab paper={paper} />
              {list === "stocks" && paper.view.isCovered && (
                <SectionLink section="fundamentales" onOpen={onOpenComparables}>
                  Comparar con las demás
                </SectionLink>
              )}
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}
