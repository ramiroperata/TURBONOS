"use client";

import type { MouseEvent } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";

/**
 * Lo que comparten las tablas de papeles: encabezado y primera columna fijos, orden por columna y una ficha que se
 * abre con un clic en la fila. Van adentro de un `@container`: manda el ancho de la tabla y no el de la pantalla,
 * porque el menú lateral le saca lugar. Hasta 40rem van pocas columnas; hasta 62rem, todas dentro de un recuadro
 * que se desplaza; de ahí en más entran enteras.
 */
export const TABLE_BOX =
  "@min-[40rem]:@max-[62rem]:max-h-[calc(100dvh-var(--app-header-height,3rem)-2rem)] @min-[40rem]:@max-[62rem]:overflow-auto";
export const TABLE_HEAD =
  "sticky top-[var(--app-header-height,3rem)] @min-[40rem]:@max-[62rem]:top-0 border-b border-[var(--border-strong)] bg-[var(--surface-panel)]";
export const TABLE_NUMBER = "pl-2 @min-[40rem]:pl-3 last:pr-3";
/** La letra de los números. */
export const TABLE_DIGITS =
  "whitespace-nowrap text-right font-mono text-xs leading-tight tabular-nums text-[var(--ink-primary)] @min-[40rem]:text-[0.8125rem]";

/** Al llegar con el teclado, que no quede atrás del encabezado ni de la mediana, que van fijos. */
export const CLEAR_OF_STICKY = "scroll-mt-[calc(var(--app-header-height,3rem)+4rem)] scroll-mb-16";

/** El fondo de una fila va en cada celda: las fijas tapan a las que pasan por atrás. */
export const rowSurface = (isOpen: boolean) => (isOpen ? "bg-[var(--surface-hover)]" : "bg-[var(--surface-panel)] group-hover:bg-[var(--surface-hover)]");

export const ariaSort = (isActive: boolean, desc: boolean) => (!isActive ? "none" : desc ? "descending" : "ascending");

/** El título de una columna, que ordena por ella. */
export function SortButton({
  label,
  unit,
  isActive,
  desc,
  align = "right",
  onSort,
}: {
  label: string;
  /** En un segundo renglón, más tenue. */
  unit?: string;
  isActive: boolean;
  desc: boolean;
  align?: "left" | "right";
  onSort: () => void;
}) {
  const Arrow = desc ? ArrowDown : ArrowUp;
  const [first, ...rest] = label.split(" ");
  const arrow = isActive && <Arrow aria-hidden className={`mb-0.5 inline h-3 w-3 ${align === "left" ? "ml-0.5" : "mr-0.5"}`} />;
  return (
    <button
      type="button"
      onClick={onSort}
      className={`inline-flex min-h-10 cursor-pointer items-center text-xs font-medium leading-tight hover:text-[var(--ink-primary)] ${
        align === "left" ? "text-left" : "text-right"
      } ${isActive ? "text-[var(--ink-primary)]" : "text-[var(--ink-secondary)]"}`}
    >
      <span>
        {/* La flecha no se separa de la primera palabra. */}
        <span className="whitespace-nowrap">
          {align === "right" && arrow}
          {first}
          {align === "left" && arrow}
        </span>
        {rest.length > 0 && ` ${rest.join(" ")}`}
        {unit && <span className="block whitespace-nowrap text-[0.6875rem] font-normal text-[var(--ink-secondary)]">{unit}</span>}
      </span>
    </button>
  );
}

/** El código del papel. Sin acción propia: el clic, o Enter en el teclado, llega a la fila. */
export function PaperButton({ symbol }: { symbol: string }) {
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      className={`${CLEAR_OF_STICKY} cursor-pointer font-mono text-[0.8125rem] font-bold leading-tight text-[var(--ink-primary)] underline-offset-4 group-hover:underline`}
    >
      <span className="sr-only">Abrir la ficha de </span>
      {symbol}
    </button>
  );
}

/** Abre la ficha con un clic en cualquier parte de la fila. */
export function openFromRow(event: MouseEvent, open: () => void): void {
  // Quien arrastra para copiar un número, o toca un enlace de la fila, no quiere abrir la ficha.
  if (event.detail > 0 && window.getSelection()?.toString()) return;
  if (event.target instanceof Element && event.target.closest("a")) return;
  open();
}
