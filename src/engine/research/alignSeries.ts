/**
 * Junta las series en las ruedas que tienen todas. Una fecha que le falta a un activo sale de la muestra:
 * no se repite el precio anterior ni se completa con 0%, porque las dos cosas bajan la volatilidad y las
 * correlaciones. El retorno siguiente junta los días que quedaron en el medio, para todos por igual.
 */
import type { AlignedDataset, ResearchAssetId, ResearchSeries } from "@/types/research";

export interface AlignRange {
  from?: string;
  to?: string;
}

type AlignableSeries = Pick<ResearchSeries, "id" | "dates" | "values">;

/** Con menos ruedas en común, los ratios llevan aviso. */
const LOW_SAMPLE = 126;

export function alignSeries(series: readonly AlignableSeries[], range: AlignRange = {}): AlignedDataset {
  const levels = series.map((s) => {
    const byDate = new Map<string, number>();
    s.dates.forEach((date, i) => {
      const value = s.values[i];
      const isInRange = (!range.from || date >= range.from) && (!range.to || date <= range.to);
      if (isInRange && Number.isFinite(value) && value > 0) byDate.set(date, value);
    });
    return byDate;
  });
  const assetIds = series.map((s) => s.id);
  // Se recorre la serie más corta: ninguna fecha común puede faltarle.
  const shortest = levels.reduce<Map<string, number> | null>((min, m) => (min === null || m.size < min.size ? m : min), null);
  const dates = [...(shortest?.keys() ?? [])].filter((d) => levels.every((m) => m.has(d))).sort();

  const warnings: string[] = [];
  if (series.length > 0 && dates.length < 2) warnings.push("Los activos elegidos no tienen ruedas en común suficientes.");
  else if (dates.length > 0 && dates.length - 1 < LOW_SAMPLE) {
    warnings.push(`Muestra corta: ${dates.length} ruedas en común. Con menos de ${LOW_SAMPLE}, los resultados cambian mucho de un día a otro.`);
  }

  return {
    assetIds,
    dates,
    returns: levels.map((m) => dates.slice(1).map((d, i) => m.get(d)! / m.get(dates[i])! - 1)),
    effectiveStartDate: dates[0] ?? null,
    effectiveEndDate: dates.at(-1) ?? null,
    tradingDays: dates.length,
    limitingAssetId: latestStart(assetIds, levels),
    droppedDaysByAsset: Object.fromEntries(assetIds.map((id, i) => [id, levels[i].size - dates.length])),
    warnings,
  };
}

function latestStart(ids: readonly ResearchAssetId[], levels: ReadonlyArray<ReadonlyMap<string, number>>): ResearchAssetId | null {
  const starts = levels.map((m) => [...m.keys()].reduce<string | null>((min, d) => (min === null || d < min ? d : min), null));
  let latest = -1;
  starts.forEach((start, i) => {
    if (start !== null && (latest < 0 || start > starts[latest]!)) latest = i;
  });
  if (latest < 0 || starts.every((s) => s === starts[latest])) return null;
  return ids[latest];
}
