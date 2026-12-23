import daily from "../fixtures/macro_2026-12-22.json";
import monthly from "../fixtures/macro_mensual_2026-12-22.json";
import { MACRO_CATALOG, type MacroSeriesId } from "@/data/macro/catalog";
import { parsedFileFixtures } from "@/lib/__tests__/helpers/macroFixtures";
import { savedTemplateSeries } from "@/lib/macro/sources/reservesTemplates";
import type { MacroPoint } from "@/types/macro";

interface Fixture {
  dates: string[];
  values: Record<string, Array<number | null>>;
}

const pointsOf = ({ dates, values }: Fixture, id: string): MacroPoint[] | undefined =>
  values[id]?.flatMap((v, i): MacroPoint[] => (v === null ? [] : [[dates[i], v]]));

/**
 * Series reales al 22/12/2026 a la noche: las diarias, y las mensuales que salen de los archivos del
 * INDEC, del BCRA y de las planillas de reservas. Las que no van al tablero quedan vacías.
 */
export function loadMacroSeries(): Record<MacroSeriesId, MacroPoint[]> {
  const templates = savedTemplateSeries();
  const files = parsedFileFixtures();
  return Object.fromEntries(
    MACRO_CATALOG.map(({ id, source, sourceKey }) => [
      id,
      (source === "bcra-planilla" ? templates.get(sourceKey) : (pointsOf(monthly, id) ?? pointsOf(daily, id) ?? files[source]?.get(sourceKey))) ?? [],
    ])
  ) as Record<MacroSeriesId, MacroPoint[]>;
}

/** Los importes llevan espacios que no se cortan. Acá se comparan como espacios comunes. */
export const plain = (text: string) => text.replaceAll("\u00a0", " ");
