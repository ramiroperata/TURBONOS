/** Lo que se busca de cada opción del buscador. */
export interface Searchable {
  label: string;
  subtitle?: string;
  keywords?: string;
}

/** Sin mayúsculas ni acentos: en el teléfono casi nadie los escribe. */
const normalize = (text: string) => text.trim().toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");

/** Cuánto coincide el nombre: el que empieza con lo buscado va antes que el que lo menciona. */
function rankLabel(label: string, words: readonly string[]): number {
  if (label.startsWith(words.join(" "))) return 3;
  const starts = label.split(/[^\p{L}\p{N}]+/u);
  if (words.every((w) => starts.some((s) => s.startsWith(w)))) return 2;
  return words.every((w) => label.includes(w)) ? 1 : 0;
}

/**
 * Las opciones que tienen todas las palabras, en cualquier orden, con las que coinciden en el nombre
 * primero. A igual coincidencia queda el orden de la lista.
 */
export function searchPalette<T extends Searchable>(options: readonly T[], query: string, limit: number): T[] {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return options
    .flatMap((option) => {
      const text = normalize(`${option.label} ${option.subtitle ?? ""} ${option.keywords ?? ""}`);
      return words.every((w) => text.includes(w)) ? [{ option, rank: rankLabel(normalize(option.label), words) }] : [];
    })
    .sort((a, b) => b.rank - a.rank)
    .slice(0, limit)
    .map(({ option }) => option);
}
