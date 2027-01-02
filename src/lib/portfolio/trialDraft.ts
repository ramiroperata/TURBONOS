import { useSyncExternalStore } from "react";
import type { TrialLeg } from "@/engine/portfolio/tradeTrial";

/**
 * La operación que se está probando. Vive en la memoria de la pestaña: dura al cambiar de vista, se borra al
 * recargar y nunca se guarda con la cartera. Así Estrategias puede dejarla armada y Cartera mostrarla.
 */
export interface TrialDraft {
  legs: TrialLeg[];
  /** Cambiar de moneda lo que haga falta para pagar la compra. */
  convert: boolean;
}

let nextId = 1;
export const newLeg = (patch: Partial<Omit<TrialLeg, "id">> & Pick<TrialLeg, "side">): TrialLeg => ({
  id: `p${nextId++}`,
  assetClass: "bond",
  symbol: "",
  species: null,
  currency: "ARS",
  quantity: null,
  usesProceeds: false,
  price: null,
  feePct: null,
  ...patch,
});

const emptyDraft = (): TrialDraft => ({ legs: [newLeg({ side: "SELL" }), newLeg({ side: "BUY", usesProceeds: true })], convert: true });

const SERVER: TrialDraft = { legs: [], convert: true };
let draft = emptyDraft();
const listeners = new Set<() => void>();
const set = (next: TrialDraft) => {
  draft = next;
  listeners.forEach((notify) => notify());
};

export const trialDraft = {
  get: () => draft,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  add: (side: TrialLeg["side"]) => set({ ...draft, legs: [...draft.legs, newLeg({ side })] }),
  remove: (id: string) => set({ ...draft, legs: draft.legs.filter((l) => l.id !== id) }),
  /** Una sola compra a la vez usa lo que entra. */
  update: (id: string, patch: Partial<Omit<TrialLeg, "id">>) =>
    set({ ...draft, legs: draft.legs.map((l) => (l.id === id ? { ...l, ...patch } : patch.usesProceeds ? { ...l, usesProceeds: false } : l)) }),
  setConvert: (convert: boolean) => set({ ...draft, convert }),
  reset: () => set(emptyDraft()),
  /** Una rotación armada en otra vista. Sin `buyVN`, se compra con lo que entra. */
  startSwitch: (p: { sell: string; buy: string; sellVN: number; buyVN?: number }) =>
    set({
      convert: true,
      legs: [
        newLeg({ side: "SELL", symbol: p.sell, quantity: Math.round(p.sellVN) }),
        newLeg({ side: "BUY", symbol: p.buy, ...(p.buyVN === undefined ? { usesProceeds: true } : { quantity: Math.round(p.buyVN) }) }),
      ],
    }),
};

export const useTrialDraft = (): TrialDraft => useSyncExternalStore(trialDraft.subscribe, trialDraft.get, () => SERVER);
