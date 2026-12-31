"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { ariaSort } from "./equity/paperTable";

/**
 * En el celular, la primera columna queda fija y la tasa va al lado, para verla sin desplazar. La celda de la tasa
 * se dibuja dos veces: `PHONE_CELL` es la que va al lado del bono y `DESKTOP_CELL` la de su lugar de siempre.
 */
export const PHONE_CELL = "md:hidden";
export const DESKTOP_CELL = "max-md:hidden";
/** Celda fija de la primera columna. La fila lleva `group`; el título, `pinned` en `SortTh` o `data-corner` y `max-md:left-0`. */
export const PINNED_CELL = "max-md:sticky max-md:left-0 max-md:z-10 max-md:bg-[var(--surface-panel)] max-md:group-hover:bg-[var(--surface-hover)]";

/**
 * Recuadro de una tabla de bonos, con el encabezado siempre a la vista. Si la tabla entra a lo ancho, el
 * encabezado queda fijo debajo del de la app; si no entra, la tabla se desplaza adentro del recuadro en los dos
 * sentidos y el borde derecho se desvanece mientras queden columnas por ver. Los estilos están en `.data-table` de `globals.css`. La tarjeta que lo contiene lleva `overflow-clip`
 * y no `overflow-hidden`, que dejaría el encabezado quieto.
 */
export function DataTableBox({ className = "", children }: { className?: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    const table = el?.querySelector("table");
    if (!el || !table) return;
    const measure = () => {
      const hidden = table.offsetWidth - el.clientWidth;
      el.dataset.fit = hidden > 1 ? "scroll" : "whole";
      el.dataset.more = String(hidden - el.scrollLeft > 1);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(table);
    el.addEventListener("scroll", measure, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", measure);
    };
  }, []);
  return (
    <div ref={box} className={`data-table relative ${className}`}>
      {children}
    </div>
  );
}

export interface ColumnSort<K extends string> {
  key: K;
  desc: boolean;
}

/** Título de una columna que ordena. El primer toque va de mayor a menor, salvo `ascendingFirst`. */
export function SortTh<K extends string>({
  column,
  sort,
  onSort,
  ascendingFirst = false,
  align = "right",
  pinned = false,
  className = "px-1.5 py-2",
  title,
  children,
}: {
  column: K;
  sort: ColumnSort<K> | null;
  onSort: (next: ColumnSort<K>) => void;
  ascendingFirst?: boolean;
  align?: "left" | "right";
  /** Primera columna, que en el celular queda fija. */
  pinned?: boolean;
  className?: string;
  title?: string;
  children: ReactNode;
}) {
  const isActive = sort?.key === column;
  const desc = sort?.desc ?? false;
  return (
    <th
      aria-sort={ariaSort(isActive, desc)}
      title={title}
      data-corner={pinned || undefined}
      className={`${className} ${pinned ? "max-md:left-0" : ""} ${align === "right" ? "text-right" : "text-left"}`}
    >
      <button
        type="button"
        onClick={() => onSort({ key: column, desc: isActive ? !desc : !ascendingFirst })}
        className={`cursor-pointer uppercase tracking-wider hover:text-[var(--ink-primary)] ${align === "right" ? "text-right" : "text-left"} ${isActive ? "text-[var(--ink-primary)]" : ""}`}
      >
        {children}
        {isActive && <span aria-hidden>{desc ? " ↓" : " ↑"}</span>}
      </button>
    </th>
  );
}

const FLASH_MS = 1200;

/**
 * Marca un instante la cifra que cambió porque se movió el precio: verde si subió y rojo si bajó, también en la
 * tasa. `series` dice qué precio es: pasar de MEP a CCL o de TNA a TEM cambia el número y no es un movimiento.
 */
export function PriceFlash({ price, series, children }: { price: number | null | undefined; series: string; children: ReactNode }) {
  const el = useRef<HTMLSpanElement>(null);
  const last = useRef({ price, series });
  useEffect(() => {
    const before = last.current;
    last.current = { price, series };
    if (before.series !== series || before.price == null || price == null || before.price === price) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const color = price > before.price ? "var(--signal-pos-soft)" : "var(--signal-neg-soft)";
    el.current?.animate([{ backgroundColor: color }, { backgroundColor: color, offset: 0.4 }, { backgroundColor: "transparent" }], FLASH_MS);
  }, [price, series]);
  return (
    <span ref={el} className="-mx-0.5 rounded px-0.5">
      {children}
    </span>
  );
}
