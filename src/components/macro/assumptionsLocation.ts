import type { ByMonth, DeskAssumptions } from "@/engine/macro/deskAssumptions";
import { shiftMonth } from "@/engine/macro/months";

/**
 * Los supuestos de la mesa van en la parte del enlace que sigue al `#`: es la única que el navegador no
 * le manda al servidor, así que los números no salen de la mesa. Quedan en la pestaña y en el enlace, y
 * no se guardan en ningún otro lado.
 *
 * `#supuestos=202612.210_200__180.150_150.AB.202612231540`: primer mes, inflación y dólar en centésimos
 * (un mes vacío no lleva nada), iniciales y hora de Buenos Aires. La hora cierra el texto y tiene largo
 * fijo: un enlace cortado no se lee como otros números.
 */
export const ASSUMPTIONS_PARAM = "supuestos";

export const ASSUMPTION_LIMITS = { min: -50, max: 100 } as const;
export const MAX_INITIALS = 4;
/** Más de esto no entra en la tabla ni en un enlace cómodo. */
const MAX_MONTHS = 24;

const inLimits = (value: number) => value >= ASSUMPTION_LIMITS.min && value <= ASSUMPTION_LIMITS.max;

/** Buenos Aires está tres horas atrás de UTC todo el año. */
const OFFSET_MS = 3 * 3_600_000;
const formatStamp = (iso: string) => new Date(Date.parse(iso) - OFFSET_MS).toISOString().replace(/\D/g, "").slice(0, 12);
function parseStamp(text: string): string | null {
  const [, year, month, day, hour, minute] = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)$/.exec(text) ?? [];
  const time = Date.parse(`${year}-${month}-${day}T${hour}:${minute}:00-03:00`);
  if (!Number.isFinite(time)) return null;
  const iso = new Date(time).toISOString();
  // El 31/02 no falla al leerlo: se corre a marzo.
  return formatStamp(iso) === text ? iso : null;
}

export const toInitials = (text: string) => text.toLocaleUpperCase("es-AR").replace(/[^\p{L}]/gu, "").slice(0, MAX_INITIALS);

export const isEmptyAssumptions = ({ inflation, dollar }: Pick<DeskAssumptions, "inflation" | "dollar">) =>
  Object.keys(inflation).length + Object.keys(dollar).length === 0;

/** null si no hay ningún número para pasar. */
export function formatAssumptions(assumptions: DeskAssumptions): string | null {
  if (isEmptyAssumptions(assumptions)) return null;
  const { inflation, dollar, by, at } = assumptions;
  const loaded = [...Object.keys(inflation), ...Object.keys(dollar)].sort();
  // Si se siguió sobre un enlace muy viejo, lo del principio ya no entra.
  const first = [loaded[0], shiftMonth(loaded.at(-1)!, 1 - MAX_MONTHS)].sort()[1];
  const list = (values: ByMonth) => {
    const last = Object.keys(values).sort().at(-1) ?? "";
    const cells: string[] = [];
    for (let month = first; month <= last; month = shiftMonth(month, 1)) cells.push(values[month] === undefined ? "" : String(Math.round(values[month] * 100)));
    return cells.join("_");
  };
  return [first.replace("-", ""), list(inflation), list(dollar), by, formatStamp(at)].join(".");
}

/** null si le falta una parte o trae algo que no puede ser. */
export function parseAssumptions(text: string): DeskAssumptions | null {
  const parts = text.split(".");
  if (parts.length !== 5) return null;
  const [first, inflationText, dollarText, by, stamp] = parts;
  const at = parseStamp(stamp);
  if (!at || !/^\d{4}(0[1-9]|1[0-2])$/.test(first) || by !== toInitials(by)) return null;
  const read = (list: string): ByMonth | null => {
    const values = list === "" ? [] : list.split("_");
    if (values.length > MAX_MONTHS || values.some((v) => !/^(-?\d{1,5})?$/.test(v) || !inLimits(Number(v) / 100))) return null;
    return Object.fromEntries(values.flatMap((v, i) => (v === "" ? [] : [[shiftMonth(`${first.slice(0, 4)}-${first.slice(4)}`, i), Number(v) / 100]])));
  };
  const inflation = read(inflationText);
  const dollar = read(dollarText);
  if (!inflation || !dollar || isEmptyAssumptions({ inflation, dollar })) return null;
  return { inflation, dollar, by, at };
}

/**
 * Lo que se copia de una planilla: una fila o una columna de números, con o sin %. Una celda vacía es un
 * mes sin cargar. null si hay algo que no es un número posible: ahí no se cambia nada.
 */
export function parsePasted(text: string): Array<number | null> | null {
  const rows = text.replace(/[\r\n]+$/, "").split(/\r?\n/);
  const cells = (rows[0].includes("\t") ? rows[0].split("\t") : rows).map((cell) => cell.replace(/[%\s]/g, "").replace(",", "."));
  // "1.627" es mil seiscientos veintisiete, no 1,63%: es un precio pegado donde va una suba.
  const values = cells.map((cell) => (cell === "" ? null : /\.\d{3}$/.test(cell) ? NaN : Number(cell)));
  return values.some((v) => v !== null) && values.every((v) => v === null || (Number.isFinite(v) && inLimits(v))) ? values : null;
}
