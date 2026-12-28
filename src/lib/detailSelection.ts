import { useSyncExternalStore } from "react";

/** Ficha abierta en el panel lateral: un bono u ON, y la de un emisor. */
export interface DetailState {
  ticker: string | null;
  issuer: string | null;
}

/** Selección con suscriptores propios: solo se vuelve a dibujar quien la lee con `useDetailSelection`. */
export interface DetailSelection {
  subscribe: (listener: () => void) => () => void;
  get: () => DetailState;
  openBond: (ticker: string) => void;
  closeBond: () => void;
  openIssuer: (issuer: string) => void;
  closeIssuer: () => void;
  /** Deja abierto justo lo que se pide. Es lo que usa el historial del navegador. */
  show: (next: DetailState) => void;
}

const CLOSED: DetailState = { ticker: null, issuer: null };

export function createDetailSelection(): DetailSelection {
  let state = CLOSED;
  const listeners = new Set<() => void>();
  const set = (change: Partial<DetailState>) => {
    state = { ...state, ...change };
    listeners.forEach((notify) => notify());
  };
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get: () => state,
    openBond: (ticker) => set({ ticker }),
    closeBond: () => set({ ticker: null }),
    openIssuer: (issuer) => set({ issuer }),
    closeIssuer: () => set({ issuer: null }),
    show: (next) => {
      if (next.ticker !== state.ticker || next.issuer !== state.issuer) set(next);
    },
  };
}

/** Dónde queda anotada la ficha en la entrada del historial. No va en la URL: el enlace es el de la vista. */
const HISTORY_KEY = "ficha";

const inHistory = (): DetailState => window.history.state?.[HISTORY_KEY] ?? CLOSED;
const isOpen = ({ ticker, issuer }: DetailState) => ticker !== null || issuer !== null;

/**
 * Abrir una ficha suma una entrada al historial, así el "atrás" del celular la cierra en vez de salir de la
 * vista. De una ficha a otra no suma ninguna. Devuelve cómo dejar de seguirlo.
 */
export function followHistory(detail: DetailSelection): () => void {
  let isPending = false;
  const write = () => {
    isPending = false;
    const [now, saved] = [detail.get(), inHistory()];
    if (now.ticker === saved.ticker && now.issuer === saved.issuer) return;
    if (!isOpen(now)) window.history.back();
    else if (isOpen(saved)) window.history.replaceState({ ...window.history.state, [HISTORY_KEY]: now }, "");
    else window.history.pushState({ [HISTORY_KEY]: now }, "");
  };
  // Se espera al final del clic: pasar de un emisor a su bono es cerrar una ficha y abrir otra.
  const unsubscribe = detail.subscribe(() => {
    if (isPending) return;
    isPending = true;
    queueMicrotask(write);
  });
  const read = () => detail.show(inHistory());
  read();
  window.addEventListener("popstate", read);
  return () => {
    unsubscribe();
    window.removeEventListener("popstate", read);
  };
}

const getServerState = () => CLOSED;

export function useDetailSelection(detail: DetailSelection): DetailState {
  return useSyncExternalStore(detail.subscribe, detail.get, getServerState);
}
