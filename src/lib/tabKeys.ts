import type { KeyboardEvent } from "react";

/** Flechas, Inicio y Fin entre solapas: abre la que corresponde y le pasa el foco. Va en el `tablist`. */
export function moveTab<K extends string>(e: KeyboardEvent<HTMLElement>, keys: readonly K[], current: K, onOpen: (key: K) => void): void {
  const at = keys.indexOf(current);
  const next = e.key === "ArrowRight" ? at + 1 : e.key === "ArrowLeft" ? at - 1 : e.key === "Home" ? 0 : e.key === "End" ? keys.length - 1 : null;
  if (next === null) return;
  e.preventDefault();
  const to = (next + keys.length) % keys.length;
  onOpen(keys[to]);
  e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[to]?.focus();
}
