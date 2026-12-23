import type { ShockInputs } from "@/engine/macro/bondImpact";

/**
 * Los movimientos elegidos van en la URL (`&choque=0.3,1,2,100,50`): así un escenario se le pasa a otro
 * de la mesa con el enlace, sin cuentas ni nada guardado en el servidor.
 */
export const SHOCK_PARAM = "choque";

/** Límites de cada campo: más allá la cuenta deja de decir algo. */
export const SHOCK_LIMITS: Record<keyof ShockInputs, readonly [number, number]> = {
  ipcPp: [-10, 30],
  ipcMonths: [1, 12],
  fxPct: [-50, 300],
  arsRateBps: [-5000, 10_000],
  countryRiskBps: [-2000, 5000],
};
const ORDER = ["ipcPp", "ipcMonths", "fxPct", "arsRateBps", "countryRiskBps"] as const satisfies ReadonlyArray<keyof ShockInputs>;

export const formatShock = (inputs: ShockInputs): string => ORDER.map((key) => String(inputs[key])).join(",");

/** null si no son cinco números dentro de los límites: un enlace mal copiado no cambia la pantalla. */
export function parseShock(text: string | null): ShockInputs | null {
  const parts = text?.split(",") ?? [];
  if (parts.length !== ORDER.length || parts.some((p) => p.trim() === "")) return null;
  const values = parts.map(Number);
  const valid = ORDER.every((key, i) => {
    const [min, max] = SHOCK_LIMITS[key];
    return Number.isFinite(values[i]) && values[i] >= min && values[i] <= max;
  });
  if (!valid || !Number.isInteger(values[1])) return null;
  return Object.fromEntries(ORDER.map((key, i) => [key, values[i]])) as unknown as ShockInputs;
}

export function shockFromUrl(): ShockInputs | null {
  return typeof window === "undefined" ? null : parseShock(new URLSearchParams(window.location.search).get(SHOCK_PARAM));
}

/** null borra los movimientos de la URL. No suma entradas al historial. */
export function writeShockToUrl(inputs: ShockInputs | null): void {
  const url = new URL(window.location.href);
  if (inputs) url.searchParams.set(SHOCK_PARAM, formatShock(inputs));
  else url.searchParams.delete(SHOCK_PARAM);
  window.history.replaceState(window.history.state, "", url.toString());
}
