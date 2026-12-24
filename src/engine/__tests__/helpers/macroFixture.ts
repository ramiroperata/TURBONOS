import daily from "../fixtures/macro_2026-12-22.json";
import monthly from "../fixtures/macro_mensual_2026-12-22.json";
import { MACRO_CATALOG, type MacroSeriesId } from "@/data/macro/catalog";
import { parsedFileFixtures } from "@/lib/__tests__/helpers/macroFixtures";
import { savedFiscalSeries } from "@/lib/macro/sources/fiscalResult";
import { savedTemplateSeries } from "@/lib/macro/sources/reservesTemplates";
import type { FileSeries } from "@/lib/macro/sources/files/parsers";
import type { MacroPoint } from "@/types/macro";

interface Fixture {
  dates: string[];
  values: Record<string, Array<number | null>>;
}

const pointsOf = ({ dates, values }: Fixture, id: string): MacroPoint[] | undefined =>
  values[id]?.flatMap((v, i): MacroPoint[] => (v === null ? [] : [[dates[i], v]]));

/**
 * Series reales al 22/12/2026 a la noche: las diarias, y las mensuales que salen de los archivos del
 * INDEC, del BCRA, de Hacienda y de las planillas de reservas. Las que no van al tablero quedan vacías.
 */
export function loadMacroSeries(): Record<MacroSeriesId, MacroPoint[]> {
  const templates = savedTemplateSeries();
  // El archivo del repositorio sigue creciendo: acá, sólo lo que se conocía ese día.
  const fiscal = new Map([...savedFiscalSeries()].map(([key, points]) => [key, points.filter(([date]) => date <= "2026-11-30")]));
  const files: Record<string, FileSeries> = { ...parsedFileFixtures(), "hacienda-imig": fiscal };
  return Object.fromEntries(
    MACRO_CATALOG.map(({ id, source, sourceKey }) => [
      id,
      (source === "bcra-planilla" ? templates.get(sourceKey) : (pointsOf(monthly, id) ?? pointsOf(daily, id) ?? files[source]?.get(sourceKey))) ?? [],
    ])
  ) as Record<MacroSeriesId, MacroPoint[]>;
}

/** Los importes llevan espacios que no se cortan. Acá se comparan como espacios comunes. */
export const plain = (text: string) => text.replaceAll("\u00a0", " ");
