"use client";

import { useCallback, useSyncExternalStore } from "react";
import { foreignCompanyOf, insiderCodeOf, issuerOf, isCovered, usCompanyOf } from "@/lib/equity/companies";
import { stockListing } from "@/lib/equity/catalog";
import { readRawEquityTab, saveEquityTab } from "@/lib/equity/viewPrefs";
import { subscribeStorage } from "@/lib/storage";
import type { EquityList } from "@/types/equity";

/** Las solapas de la página de un papel, siempre en este orden. */
export const PROFILE_TABS = [
  { id: "resumen", label: "Resumen" },
  { id: "valuacion", label: "Valuación" },
  { id: "resultados", label: "Resultados y caja" },
  { id: "deuda", label: "Deuda y dividendos" },
  { id: "precio", label: "Precio y riesgo" },
  { id: "eventos", label: "Eventos y ejecución" },
] as const;
export type ProfileTab = (typeof PROFILE_TABS)[number]["id"];

const TAB_PARAM = "solapa";

const isTab = (raw: string | null): raw is ProfileTab => PROFILE_TABS.some((t) => t.id === raw);

/** Las que tienen algo para mostrar en ese papel. Sin balances cargados no hay valuación ni resultados. */
export function tabsFor(list: EquityList, symbol: string): Array<{ id: ProfileTab; label: string }> {
  const hasBalance = isCovered(list, symbol);
  const issuer = issuerOf(list, symbol);
  const hasDebt = hasBalance || (issuer !== null && stockListing(symbol)?.model !== "mercado");
  const hasEvents = list === "stocks" || (usCompanyOf(list, symbol) !== null && foreignCompanyOf(list, symbol) === null) || insiderCodeOf(list, symbol) !== null;
  return PROFILE_TABS.filter(({ id }) => hasBalance || (id !== "valuacion" && id !== "resultados")).map(({ id, label }) => ({
    id,
    label: id === "deuda" && !hasDebt ? "Dividendos" : id === "eventos" && !hasEvents ? "Ejecución" : label,
  }));
}

/** La del enlace; si no trae, la última elegida; y si ese papel no la tiene, el resumen. */
export function pickTab(asked: string | null, remembered: string | null, available: readonly { id: ProfileTab }[]): ProfileTab {
  const has = (id: string | null): id is ProfileTab => isTab(id) && available.some((t) => t.id === id);
  return has(asked) ? asked : has(remembered) ? remembered : "resumen";
}

/** `replaceState` no avisa: sin esto, con el guardado bloqueado la solapa no cambiaría. */
const CHANGED = "turbonos:solapa";
const subscribe = (onChange: () => void) => {
  const stop = subscribeStorage(onChange);
  window.addEventListener("popstate", onChange);
  window.addEventListener(CHANGED, onChange);
  return () => {
    stop();
    window.removeEventListener("popstate", onChange);
    window.removeEventListener(CHANGED, onChange);
  };
};
const readAsked = () => new URLSearchParams(window.location.search).get(TAB_PARAM);
const none = () => null;

/** La solapa abierta vive en la URL, así el enlace la comparte, y se recuerda en el navegador para el próximo papel. */
export function useProfileTab(available: readonly { id: ProfileTab }[]): [ProfileTab, (tab: ProfileTab) => void] {
  const asked = useSyncExternalStore(subscribe, readAsked, none);
  const remembered = useSyncExternalStore(subscribe, readRawEquityTab, none);
  const choose = useCallback((tab: ProfileTab) => {
    const url = new URL(window.location.href);
    url.searchParams.set(TAB_PARAM, tab);
    // No suma una entrada: el "atrás" sale de la ficha, no recorre las solapas.
    window.history.replaceState(window.history.state, "", url);
    saveEquityTab(tab);
    window.dispatchEvent(new Event(CHANGED));
  }, []);
  return [pickTab(asked, remembered, available), choose];
}
