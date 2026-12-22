"use client";

import { useSyncExternalStore } from "react";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";

const subscribe = () => () => {};

/**
 * Fecha de hoy en Buenos Aires para textos que dependen del día ("Corta mañana").
 * null en el HTML del servidor y durante la hidratación: las páginas se generan en el
 * build, así que una fecha calculada ahí puede ser de otro día que la del navegador.
 */
export function useTodayISO(): string | null {
  return useSyncExternalStore<string | null>(subscribe, () => getTodayBuenosAiresISO(), () => null);
}
