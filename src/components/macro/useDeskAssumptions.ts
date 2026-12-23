"use client";

import { useSyncExternalStore } from "react";
import { ASSUMPTIONS_PARAM, formatAssumptions, isEmptyAssumptions, parseAssumptions } from "@/components/macro/assumptionsLocation";
import type { DeskAssumptions } from "@/engine/macro/deskAssumptions";

/**
 * Los supuestos cargados en esta pestaña. Van fuera de React porque sobreviven a cambiar de tema o de
 * vista, y porque escribir un número tiene que redibujar una tabla y no todo Macro.
 */
export interface AssumptionsState {
  /** null con los renglones de la mesa cerrados. */
  value: DeskAssumptions | null;
  /** Llegaron por un enlace y nadie los tocó: siguen siendo de quien los mandó. */
  received: boolean;
  /** El enlace traía supuestos y no se pueden leer. */
  broken: boolean;
  /** Lo último que se quitó, por si fue sin querer. */
  removed: AssumptionsState | null;
}

const NONE: AssumptionsState = { value: null, received: false, broken: false, removed: null };
/** Safari corta a las 100 escrituras de la URL en 30 segundos. */
const URL_DELAY_MS = 300;

let state = NONE;
let isStarted = false;
let timer = 0;
let justArrived = false;
/** Lo que se cargó en esta pestaña y ya estuvo en la URL: al volver atrás sigue siendo propio. */
const own = new Set<string>();
const listeners = new Set<() => void>();

const fromUrl = () => new URLSearchParams(window.location.hash.slice(1)).get(ASSUMPTIONS_PARAM);

function show(next: AssumptionsState): void {
  state = next;
  for (const listener of listeners) listener();
}

/** Deja en la URL lo que se ve: en otro tema u otra vista los números siguen cargados, pero no van en el enlace. */
function writeUrl(): void {
  const text = listeners.size > 0 && state.value ? formatAssumptions(state.value) : null;
  if (text && !state.received) own.add(text);
  if (text === fromUrl() || (state.broken && listeners.size > 0)) return;
  const url = new URL(window.location.href);
  url.hash = text ? `${ASSUMPTIONS_PARAM}=${text}` : "";
  window.history.replaceState(window.history.state, "", url.toString());
}

function scheduleUrl(): void {
  window.clearTimeout(timer);
  timer = window.setTimeout(writeUrl, URL_DELAY_MS);
}

function load(text: string): void {
  if (state.value && text === formatAssumptions(state.value)) return;
  const value = parseAssumptions(text);
  const received = value !== null && !own.has(text);
  justArrived = received || value === null;
  show({ ...NONE, value, received, broken: value === null });
}

/** Pegar otro enlace en la misma pestaña, o volver atrás, cambia lo que sigue al # sin recargar la página. */
function onHashChange(): void {
  const text = fromUrl();
  if (text === null) scheduleUrl();
  else load(text);
}

function start(): void {
  isStarted = true;
  const text = fromUrl();
  if (text !== null) load(text);
  window.addEventListener("hashchange", onHashChange);
}

function change(next: AssumptionsState): void {
  show(next);
  scheduleUrl();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  scheduleUrl();
  return () => {
    listeners.delete(listener);
    scheduleUrl();
  };
};
const snapshot = () => {
  if (!isStarted) start();
  return state;
};

export const useDeskAssumptions = (): AssumptionsState => useSyncExternalStore(subscribe, snapshot, () => NONE);

/** Abre los renglones, vacíos. */
export const openAssumptions = () => change({ ...NONE, value: { inflation: {}, dollar: {}, by: "", at: new Date().toISOString() } });

export function editAssumptions(part: Partial<Pick<DeskAssumptions, "inflation" | "dollar" | "by">>): void {
  const { value, received } = state;
  if (!value) return;
  // Cambiados, ya no son de quien los mandó: el enlace no puede seguir llevando sus iniciales.
  change({ ...NONE, value: { ...value, by: received ? "" : value.by, ...part, at: new Date().toISOString() } });
}

export const removeAssumptions = () => change({ ...NONE, removed: state.value && !isEmptyAssumptions(state.value) ? state : null });
export const restoreAssumptions = () => state.removed && change(state.removed);

/** true una sola vez por enlace recibido, para dejar la tabla a la vista. */
export function takeArrival(): boolean {
  const arrived = justArrived;
  justArrived = false;
  return arrived;
}

/** Abre el monitoreo general con estos supuestos, sin nada más de lo que se esté viendo. */
export function assumptionsLink(value: DeskAssumptions): string {
  const url = new URL(window.location.pathname, window.location.origin);
  url.searchParams.set("view", "macro");
  url.hash = `${ASSUMPTIONS_PARAM}=${formatAssumptions(value)}`;
  return url.toString();
}
