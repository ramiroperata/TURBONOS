/** La vista y la familia que se abren sin pedir ninguna: en la URL pueden estar escritas o no. */
const IMPLIED: Record<string, string> = { view: "monitor", family: "all", strat: "signals" };

/** Los parámetros de la URL sin lo que ya se da por supuesto, para comparar lugares y no textos. */
function placeKey(search: string): string {
  const params = new URLSearchParams(search);
  for (const [name, value] of Object.entries(IMPLIED)) {
    if (params.get(name)?.toLowerCase() === value) params.delete(name);
  }
  params.sort();
  return params.toString().toLowerCase();
}

/**
 * Pasa a otra vista. Suma una entrada al historial, así el "atrás" del navegador o del celular vuelve a la
 * anterior; tocar el menú de la vista en la que ya se está no suma ninguna.
 */
export function goToPlace(url: URL): void {
  if (placeKey(url.search) === placeKey(window.location.search)) window.history.replaceState(window.history.state, "", url.toString());
  else window.history.pushState({}, "", url.toString());
}
