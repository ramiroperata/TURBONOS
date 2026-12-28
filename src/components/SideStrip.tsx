"use client";

import { useEffect, useRef, type ReactNode } from "react";

/**
 * Menú de un renglón que se corre de costado cuando no entra. Deja a la vista la opción abierta, la que lleva
 * `aria-current="page"`, y desvanece el borde del lado donde quedan otras.
 */
export function SideStrip({ label, active, className = "", children }: { label: string; active: string; className?: string; children: ReactNode }) {
  const strip = useRef<HTMLElement>(null);

  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    const markEdges = () => {
      el.toggleAttribute("data-more-left", el.scrollLeft > 1);
      el.toggleAttribute("data-more-right", el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
    };
    markEdges();
    el.addEventListener("scroll", markEdges, { passive: true });
    const observer = new ResizeObserver(() => {
      centerCurrent(el);
      markEdges();
    });
    observer.observe(el);
    return () => {
      el.removeEventListener("scroll", markEdges);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    if (strip.current) centerCurrent(strip.current);
  }, [active]);

  return (
    <nav ref={strip} aria-label={label} className={`side-strip no-scrollbar relative flex overflow-x-auto ${className}`}>
      {children}
    </nav>
  );
}

/** Centra la opción abierta. Solo de costado: `scrollIntoView` movería también la página. */
export function centerCurrent(strip: HTMLElement): void {
  const current = strip.querySelector<HTMLElement>('[aria-current="page"]');
  if (current) strip.scrollLeft = current.offsetLeft - (strip.clientWidth - current.offsetWidth) / 2;
}
