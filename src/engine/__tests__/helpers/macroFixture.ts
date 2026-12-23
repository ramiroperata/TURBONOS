import fixture from "../fixtures/macro_2026-12-22.json";
import { MACRO_CATALOG, type MacroSeriesId } from "@/data/macro/catalog";
import type { MacroPoint } from "@/types/macro";

const values = fixture.values as Record<string, Array<number | null>>;

/** Series reales al 22/12/2026 a la noche. Las que no van al tablero quedan vacías. */
export function loadMacroSeries(): Record<MacroSeriesId, MacroPoint[]> {
  return Object.fromEntries(
    MACRO_CATALOG.map(({ id }) => [
      id,
      (values[id] ?? []).flatMap((v, i): MacroPoint[] => (v === null ? [] : [[fixture.dates[i], v]])),
    ])
  ) as Record<MacroSeriesId, MacroPoint[]>;
}

/** Los importes llevan espacios que no se cortan. Acá se comparan como espacios comunes. */
export const plain = (text: string) => text.replaceAll("\u00a0", " ");
