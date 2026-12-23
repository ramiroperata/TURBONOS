import { isMacroTopic, type MacroTopicId } from "./sections";
import { SHOCK_PARAM } from "./shockLocation";

/**
 * El tema abierto de la vista Macro vive en la URL (`?view=macro&tema=inflacion`), con una entrada
 * propia en el historial: así el "atrás" del navegador o del celular vuelve al monitoreo general, igual
 * que la flecha, y el enlace de un tema se puede guardar o compartir.
 */
const PARAM = "tema";

const urlWith = (topic: MacroTopicId | null): string => {
  const url = new URL(window.location.href);
  if (topic) url.searchParams.set(PARAM, topic);
  else url.searchParams.delete(PARAM);
  if (topic !== "bonos") url.searchParams.delete(SHOCK_PARAM);
  return url.toString();
};

export function topicFromUrl(params: URLSearchParams): MacroTopicId | null {
  const topic = params.get(PARAM);
  return isMacroTopic(topic) ? topic : null;
}

/** De un tema a otro no suma entradas: volver siempre lleva al monitoreo general. */
export function pushTopic(topic: MacroTopicId): void {
  const isOpen = topicFromUrl(new URLSearchParams(window.location.search)) !== null;
  if (isOpen) window.history.replaceState({ fromOverview: window.history.state?.fromOverview }, "", urlWith(topic));
  else window.history.pushState({ fromOverview: true }, "", urlWith(topic));
}

/**
 * Vuelve al monitoreo general. Si el tema se abrió desde ahí, retrocede en el historial y el cambio
 * llega por `popstate`; si se entró directo con el enlace, solo limpia la URL.
 */
export function leaveTopic(): "historial" | "url" {
  if (window.history.state?.fromOverview) {
    window.history.back();
    return "historial";
  }
  window.history.replaceState({}, "", urlWith(null));
  return "url";
}
