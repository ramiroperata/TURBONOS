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
  };
}

const getServerState = () => CLOSED;

export function useDetailSelection(detail: DetailSelection): DetailState {
  return useSyncExternalStore(detail.subscribe, detail.get, getServerState);
}
