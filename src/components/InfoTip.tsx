"use client";

import { createContext, useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Info } from "lucide-react";
import { placePopover } from "@/lib/popoverPosition";

const OPEN_DELAY_MS = 80;
/** Alcanza para llevar el cursor del ícono al cartel, que puede tener enlaces. */
const CLOSE_DELAY_MS = 180;

/** Hay uno solo abierto por vez. */
let closeOpenTip: (() => void) | null = null;

/**
 * Una explicación escondida detrás de un ícono, al lado del título o de la métrica. Se abre al pasar el
 * cursor, al tocarlo o con Enter; con un clic queda fija. Es para cómo se lee o se calcula algo: un dato
 * que falta o una fuente caída van siempre a la vista.
 */
export function InfoTip({ label, children, className = "" }: { label: string; children: ReactNode; className?: string }) {
  const id = useId();
  const rootRef = useRef<HTMLSpanElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const pinnedRef = useRef(false);
  const [isOpen, setIsOpen] = useState(false);

  const close = useCallback(() => {
    window.clearTimeout(timerRef.current);
    pinnedRef.current = false;
    setIsOpen(false);
  }, []);

  const open = useCallback(() => {
    window.clearTimeout(timerRef.current);
    if (closeOpenTip !== close) closeOpenTip?.();
    closeOpenTip = close;
    setIsOpen(true);
  }, [close]);

  useEffect(() => {
    const popover = popoverRef.current;
    const button = buttonRef.current;
    if (!isOpen || !popover || !button) return;

    popover.showPopover();
    popover.style.maxHeight = "";
    const { left, top, maxHeight } = placePopover(
      button.getBoundingClientRect(),
      { width: popover.offsetWidth, height: popover.offsetHeight },
      { width: document.documentElement.clientWidth, height: window.innerHeight }
    );
    Object.assign(popover.style, { left: `${left}px`, top: `${top}px`, maxHeight: `${maxHeight}px` });

    const isInside = (target: EventTarget | null) => target instanceof Node && rootRef.current!.contains(target);
    const onPointerDown = (e: PointerEvent) => {
      if (!isInside(e.target)) close();
    };
    const onScroll = (e: Event) => {
      if (!isInside(e.target)) close();
    };
    // Escape cierra solo el cartel: no llega a la ficha o al tema que está abajo.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (popover.contains(document.activeElement)) button.focus({ preventScroll: true });
      close();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKeyDown, true);
      if (popover.isConnected) popover.hidePopover();
    };
  }, [isOpen, close]);

  useEffect(() => {
    const root = rootRef.current!;
    // Eventos del navegador y no de React: el texto que llega por `HelpSlot` está adentro del cartel en
    // la página, pero para React sigue siendo de la tarjeta, y al tocarlo daría que el cursor salió.
    const onEnter = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(open, OPEN_DELAY_MS);
    };
    const onLeave = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      window.clearTimeout(timerRef.current);
      if (!pinnedRef.current) timerRef.current = window.setTimeout(close, CLOSE_DELAY_MS);
    };
    const onFocusOut = (e: FocusEvent) => {
      if (e.relatedTarget instanceof Node && !root.contains(e.relatedTarget)) close();
    };
    root.addEventListener("pointerenter", onEnter);
    root.addEventListener("pointerleave", onLeave);
    root.addEventListener("focusout", onFocusOut);
    return () => {
      root.removeEventListener("pointerenter", onEnter);
      root.removeEventListener("pointerleave", onLeave);
      root.removeEventListener("focusout", onFocusOut);
      window.clearTimeout(timerRef.current);
      if (closeOpenTip === close) closeOpenTip = null;
    };
  }, [open, close]);

  const onClick = () => {
    if (isOpen && pinnedRef.current) return close();
    open();
    pinnedRef.current = true;
  };
  return (
    <span
      ref={rootRef}
      // Adentro de una tarjeta que se abre con un clic, este clic no la abre.
      onClick={(e) => e.stopPropagation()}
      className={`inline-flex shrink-0 align-middle has-[[data-help]:empty]:hidden ${className}`}
    >
      <button
        ref={buttonRef}
        type="button"
        aria-label={`Cómo se lee: ${label}`}
        aria-expanded={isOpen}
        aria-controls={id}
        onClick={onClick}
        className={`-my-1 inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-full hover:text-[var(--ink-primary)] pointer-coarse:-mx-1.5 pointer-coarse:-my-2.5 pointer-coarse:h-9 pointer-coarse:w-9 ${
          isOpen ? "text-[var(--ink-primary)]" : "text-[var(--ink-secondary)]"
        }`}
      >
        <Info aria-hidden className="h-3.5 w-3.5" />
      </button>
      <div
        ref={popoverRef}
        id={id}
        popover="manual"
        role="note"
        aria-label={label}
        className="info-tip fixed inset-auto m-0 w-max max-w-[min(26rem,calc(100vw-1rem))] cursor-auto overflow-y-auto overscroll-contain whitespace-normal rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-3.5 py-3 text-left font-sans text-[0.8125rem] font-normal normal-case leading-snug tracking-normal text-[var(--ink-primary)] shadow-[var(--shadow-popover)]"
      >
        {children}
      </div>
    </span>
  );
}

/**
 * El lugar del cartel de una tarjeta donde `HowItWorks` escribe su texto. undefined: no está en una
 * tarjeta. null: la tarjeta todavía no se montó.
 */
export const HelpSlot = createContext<HTMLElement | null | undefined>(undefined);
