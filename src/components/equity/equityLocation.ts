import { stockListing } from "@/lib/equity/catalog";
import { assetInfo } from "@/lib/portfolio/assetInfo";

/**
 * Lo que se ve en Acciones vive en la URL (`?view=equity&sec=cedears&papel=AAPL`). Abrir la ficha de un papel
 * suma una entrada al historial, así el "atrás" del navegador o del celular la cierra y vuelve a la tabla.
 */
export const EQUITY_SECTIONS = [
  { id: "panel", label: "Panel", desc: "Panel líder y general: precio, retornos, operado y dólar implícito" },
  { id: "cedears", label: "CEDEARs", desc: "Acciones y ETFs de afuera que se operan en pesos" },
  { id: "buscador", label: "Buscador", desc: "Filtrar acciones y CEDEARs por múltiplos, rentabilidad, caja, tamaño o liquidez" },
  { id: "estrategias", label: "Estrategias", desc: "Arbitraje y canje, pares cointegrados, macro EMBI, acción vs ON, factores, régimen y opciones BYMA" },
  { id: "fundamentales", label: "Fundamentales", desc: "Múltiplos, rentabilidad y deuda de las empresas argentinas, una al lado de la otra" },
  { id: "dolar", label: "Dólar implícito", desc: "El CCL que sale de comparar cada acción con su ADR" },
  { id: "insiders", label: "Insiders", desc: "Compras y ventas de directores y ejecutivos de empresas argentinas" },
] as const;
export type EquitySection = (typeof EQUITY_SECTIONS)[number]["id"];

export interface EquityPlace {
  section: EquitySection;
  /** Papel con la ficha abierta. */
  symbol: string | null;
}

const PARAM = { section: "sec", symbol: "papel" } as const;

/** Son solo de acciones argentinas: la ficha se abre encima y al cerrarla se vuelve a la misma sección. */
const STOCK_ONLY: readonly EquitySection[] = ["fundamentales", "dolar"];

/** Mezcla las dos listas: cualquier ficha se abre encima. */
const ANY_LIST: readonly EquitySection[] = ["buscador", "estrategias"];

const isStock = (symbol: string) => stockListing(symbol) !== null || assetInfo("stock", symbol) !== null;
const isCedear = (symbol: string) => assetInfo("cedear", symbol) !== null;

/** En qué sección se ve la ficha de un papel. null: no está en ninguna lista. */
export const sectionOfSymbol = (symbol: string): EquitySection | null =>
  isStock(symbol) ? "panel" : isCedear(symbol) ? "cedears" : null;

/** Lo que pide el enlace. Un papel que no existe se ignora y uno de la otra lista abre la suya. */
export function readEquityPlace(params: URLSearchParams): EquityPlace {
  const asked = EQUITY_SECTIONS.find((s) => s.id === params.get(PARAM.section))?.id ?? "panel";
  const symbol = params.get(PARAM.symbol)?.trim().toUpperCase() ?? "";
  const home = sectionOfSymbol(symbol);
  if (!home) return { section: asked, symbol: null };
  return { section: ANY_LIST.includes(asked) || (home === "panel" && STOCK_ONLY.includes(asked)) ? asked : home, symbol };
}

export function writeEquityPlace(params: URLSearchParams, { section, symbol }: EquityPlace): void {
  if (section === "panel") params.delete(PARAM.section);
  else params.set(PARAM.section, section);
  if (symbol) params.set(PARAM.symbol, symbol);
  else params.delete(PARAM.symbol);
}

export const clearEquityParams = (params: URLSearchParams) =>
  Object.values(PARAM).forEach((name) => params.delete(name));

/** Insiders era una vista propia: sus enlaces abren la sección de Acciones. */
export function redirectInsiders(params: URLSearchParams): boolean {
  if (params.get("view")?.toLowerCase() !== "insiders") return false;
  params.set("view", "equity");
  writeEquityPlace(params, { section: "insiders", symbol: null });
  return true;
}

const urlWith = (place: EquityPlace): string => {
  const url = new URL(window.location.href);
  writeEquityPlace(url.searchParams, place);
  return url.toString();
};

/** De un papel a otro no suma entradas: volver siempre lleva a la tabla. */
export function pushSymbol(place: EquityPlace): void {
  const isOpen = new URLSearchParams(window.location.search).has(PARAM.symbol);
  if (isOpen) window.history.replaceState(window.history.state, "", urlWith(place));
  else window.history.pushState({ fromTable: true }, "", urlWith(place));
}

/** Cierra la ficha: retrocede si se abrió desde la tabla, y si se entró con el enlace solo limpia la URL. */
export function leaveSymbol(section: EquitySection): "historial" | "url" {
  if (window.history.state?.fromTable) {
    window.history.back();
    return "historial";
  }
  window.history.replaceState({}, "", urlWith({ section, symbol: null }));
  return "url";
}
