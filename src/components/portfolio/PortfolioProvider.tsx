"use client";

import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import corporateBondsCatalogData from "@/data/corporate_bonds_catalog.json";
import provincialesCatalogData from "@/data/provinciales_catalog.json";
import { corporateBondsWithSchedule } from "@/lib/corporateBonds";
import { MATURED_PORTFOLIO_CATALOG } from "@/lib/maturedBonds";
import { provincialBondsWithSchedule } from "@/lib/provincialBonds";
import { projectLegacy, type LegacyPortfolio } from "@/lib/portfolio/eventAdapters";
import type { LegacyStorageAccess } from "@/lib/portfolio/migrationV1";
import { INITIAL_STORE_STATE, PortfolioStore, type PortfolioStoreState } from "@/lib/portfolio/portfolioStore";
import { getDefaultPortfolioRepository, type PersistenceStatus } from "@/lib/portfolio/repository";
import { PORTFOLIO_EXTRA_PREFIX, PORTFOLIO_PREF_PREFIX, PORTFOLIO_PREFS, readRawKey, writeKey } from "@/lib/storage";
import type { PortfolioEvent } from "@/types/portfolioV2";
import type { BondCatalogItem, CorporateBondsFile, ProvincialBondItem } from "@/types/turbonos";

const CHANNEL = "turbonos-cartera";

const browserStorage: LegacyStorageAccess = {
  getItem: readRawKey,
  removeItem: (key) => void writeKey(key, null),
};

async function readPersistence(): Promise<PersistenceStatus> {
  if (typeof navigator.storage?.persisted !== "function") return "unsupported";
  try {
    return (await navigator.storage.persisted()) ? "persisted" : "temporary";
  } catch {
    return "temporary";
  }
}

/** Los benchmarks, escenarios, alias y splits de v1 pasan a su clave nueva antes de limpiar la vieja. */
const keepPrefs = () =>
  PORTFOLIO_PREFS.every((name) => {
    const old = readRawKey(`${PORTFOLIO_EXTRA_PREFIX}${name}`);
    const key = `${PORTFOLIO_PREF_PREFIX}${name}`;
    return old === null || readRawKey(key) !== null || writeKey(key, old);
  });

const withLock = async <T,>(run: () => Promise<T>): Promise<T> =>
  navigator.locks ? ((await navigator.locks.request("turbonos-cartera-migracion", run)) as T) : run();

interface PortfolioContextValue {
  store: PortfolioStore;
  state: PortfolioStoreState;
  /** Los eventos de la cuenta elegida, con los anulados. */
  events: PortfolioEvent[];
  /** Toda la cartera activa, sin filtrar por cuenta: la usan Macro y el menú. */
  whole: LegacyPortfolio;
}

const PortfolioContext = createContext<PortfolioContextValue | null>(null);

/** Dueño de la cartera guardada: la lee de IndexedDB, migra la de v1 y la reparte a toda la app. */
export function PortfolioProvider({ catalog, children }: { catalog: BondCatalogItem[]; children: ReactNode }) {
  const [store] = useState(() => {
    let channel: BroadcastChannel | null = null;
    return new PortfolioStore({
      repo: getDefaultPortfolioRepository(),
      catalog: [...catalog, ...provincialBondsWithSchedule(provincialesCatalogData as ProvincialBondItem[]), ...corporateBondsWithSchedule((corporateBondsCatalogData as CorporateBondsFile).bonds), ...MATURED_PORTFOLIO_CATALOG],
      storage: browserStorage,
      readPersistence,
      keepPrefs,
      withLock,
      onWrite: () => {
        if (typeof BroadcastChannel === "undefined") return;
        channel ??= new BroadcastChannel(CHANNEL);
        channel.postMessage("cambio");
      },
    });
  });
  const state = useSyncExternalStore(store.subscribe, store.getState, () => INITIAL_STORE_STATE);

  useEffect(() => {
    void store.start();
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(CHANNEL);
    // Otra pestaña guardó algo: lo que se ve acá quedó viejo.
    channel.onmessage = () => void store.start().then(() => store.load());
    return () => channel.close();
  }, [store]);

  const whole = useMemo(() => projectLegacy(state.events), [state.events]);
  const value = useMemo(() => ({ store, state, events: PortfolioStore.scopeOf(state), whole }), [store, state, whole]);
  return <PortfolioContext.Provider value={value}>{children}</PortfolioContext.Provider>;
}

export function usePortfolio(): PortfolioContextValue {
  const value = useContext(PortfolioContext);
  if (!value) throw new Error("usePortfolio se usa dentro de PortfolioProvider");
  return value;
}
