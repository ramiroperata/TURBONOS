import type { EquityHistoryResponse } from "@/types/equity";

type Values = ReadonlyArray<number | null>;

/**
 * Junta las partes de una lista larga en una sola historia. Las partes pueden venir de momentos distintos: se
 * alinean por fecha y se corta en la última rueda que tienen todas. Si no, a los papeles de la parte más vieja
 * les faltaría la última rueda y parecería que no operaron. Los precios en vivo completan esa rueda.
 */
export function mergeEquityHistories(parts: readonly EquityHistoryResponse[]): EquityHistoryResponse | null {
  if (parts.length <= 1) return parts[0] ?? null;
  const newest = parts.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a));
  const end = parts.map((p) => p.dates.at(-1) ?? "").reduce((a, b) => (b < a ? b : a));
  const dates = [...new Set(parts.flatMap((p) => p.dates))].filter((d) => d <= end).sort();

  const aligned = (part: EquityHistoryResponse) => {
    const isSame = part.dates.length === dates.length && part.dates.every((d, i) => d === dates[i]);
    if (isSame) return (values: Values) => [...values];
    const at = new Map(part.dates.map((d, i) => [d, i]));
    return (values: Values) => dates.map((d) => values[at.get(d) ?? -1] ?? null);
  };
  const align = new Map(parts.map((p) => [p, aligned(p)]));
  /** Dólar, CER y tasas son los mismos en todas las partes: manda la más nueva y las otras llenan huecos. */
  const order = [newest, ...parts.filter((p) => p !== newest)];
  const shared = (pick: (p: EquityHistoryResponse) => Values) => {
    const columns = order.map((p) => align.get(p)!(pick(p)));
    return dates.map((_, i) => columns.find((c) => c[i] !== null)?.[i] ?? null);
  };
  const merged = <T>(pick: (p: EquityHistoryResponse) => Record<string, T>): Record<string, T> => Object.assign({}, ...parts.map(pick));
  const mergedSeries = (pick: (p: EquityHistoryResponse) => Record<string, Array<number | null>>) =>
    Object.fromEntries(parts.flatMap((p) => Object.entries(pick(p)).map(([key, values]) => [key, align.get(p)!(values)])));

  return {
    ...newest,
    dates,
    prices: mergedSeries((p) => p.prices),
    turnover: mergedSeries((p) => p.turnover),
    currency: merged((p) => p.currency),
    payments: merged((p) => p.payments),
    lastTrades: merged((p) => p.lastTrades),
    normal: merged((p) => p.normal),
    adjustments: parts.flatMap((p) => p.adjustments),
    missing: parts.flatMap((p) => p.missing),
    fx: { mep: shared((p) => p.fx.mep), ccl: shared((p) => p.fx.ccl), official: shared((p) => p.fx.official) },
    cer: shared((p) => p.cer),
    rates: { plazoFijo: shared((p) => p.rates.plazoFijo), tamar: shared((p) => p.rates.tamar) },
    isPartial: parts.some((p) => p.isPartial),
  };
}
