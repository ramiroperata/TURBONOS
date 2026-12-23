import { FIRST_SELECTION, periodFor, type DeskSelection, type Drawable } from "@/engine/macro/desk";

/**
 * La pantalla de mesa vive en la URL con lo que muestra el gráfico
 * (`?view=macro&mesa=1&serie=ccl&vs=dolar&rango=12`): un enlace la abre igual. Entrar suma una entrada al
 * historial, así el "atrás" vuelve al monitoreo general; cambiar el gráfico no suma ninguna.
 */
const PARAM = { open: "mesa", row: "serie", versus: "vs", months: "rango" } as const;

export const isDeskUrl = (params: URLSearchParams): boolean => params.get(PARAM.open) === "1";

export function clearDeskParams(params: URLSearchParams): void {
  for (const name of Object.values(PARAM)) params.delete(name);
}

export function pushDesk(): void {
  const url = new URL(window.location.href);
  url.searchParams.set(PARAM.open, "1");
  window.history.pushState({ fromGeneral: true }, "", url.toString());
}

/** Vuelve al monitoreo general: retrocede si se entró desde ahí, y si se entró con el enlace solo limpia la URL. */
export function leaveDesk(): "historial" | "url" {
  if (window.history.state?.fromGeneral) {
    window.history.back();
    return "historial";
  }
  const url = new URL(window.location.href);
  clearDeskParams(url.searchParams);
  window.history.replaceState({}, "", url.toString());
  return "url";
}

/** Lo que pide el enlace. Lo que no existe se ignora. */
export function readSelection(params: URLSearchParams, rows: readonly Drawable[]): DeskSelection {
  const row = rows.find((r) => r.id === params.get(PARAM.row));
  if (!row) return FIRST_SELECTION;
  const versus = rows.find((r) => r.id === params.get(PARAM.versus) && r.id !== row.id);
  return { row: row.id, versus: versus?.id ?? null, months: periodFor(row, Number(params.get(PARAM.months)) || 12) };
}

export function writeSelection({ row, versus, months }: DeskSelection): void {
  const url = new URL(window.location.href);
  url.searchParams.set(PARAM.row, row);
  if (versus) url.searchParams.set(PARAM.versus, versus);
  else url.searchParams.delete(PARAM.versus);
  url.searchParams.set(PARAM.months, String(months));
  window.history.replaceState({ fromGeneral: window.history.state?.fromGeneral }, "", url.toString());
}
