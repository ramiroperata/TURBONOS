/**
 * Historia de precios de acciones y CEDEARs para la vista Acciones: la misma de Cartera, con lo que opera cada
 * papel en una rueda normal. Los CEDEARs son más de 400 y van en partes, para que cada una conteste rápido.
 */
import { format, parseISO, subDays } from "date-fns";
import assetInfoData from "@/data/portfolio/asset_info.json";
import { normalTurnover } from "@/engine/equity/liquidity";
import { carryForward } from "@/engine/portfolio/returnPanel";
import { getLatestSessionISO, isArgTradingDay } from "@/lib/calendarAR";
import { liveSymbols } from "@/lib/equity/panelFeed";
import { HISTORY_MIN_DATE, buildHistoryPayload } from "@/lib/portfolio/historyPayload";
import { loadHistoryBundle, type HistoryBundle } from "@/lib/portfolio/priceHistory";
import type { EquityHistoryResponse, EquityList } from "@/types/equity";
import type { FeedKey } from "@/types/portfolio";
import type { DailySeriesPoint } from "@/types/turbonos";

/** Días corridos de las listas: los 12 meses, y un mes más por si el papel no operó justo hace un año. */
const LIST_DAYS = 400;
/** Data912 contesta unos 20 papeles por segundo. */
const PART_SIZE = 140;

export type EquityHistoryRequest = { key: FeedKey } | { list: EquityList; part: number };

const KNOWN: Record<EquityList, readonly string[]> = {
  stocks: Object.keys(assetInfoData.stocks).sort(),
  cedears: Object.keys(assetInfoData.cedears).sort(),
};

export const historyParts = (list: EquityList): number => Math.ceil(KNOWN[list].length / PART_SIZE);

/**
 * Los papeles de una parte. Los que todavía no están en el catálogo van al final de la última: si corrieran al
 * resto, dos partes pedidas en momentos distintos podrían repetir un papel o saltear otro.
 */
export function partSymbols(list: EquityList, part: number, live: readonly string[]): string[] {
  const known = KNOWN[list];
  const own = known.slice(part * PART_SIZE, (part + 1) * PART_SIZE);
  if (part !== historyParts(list) - 1) return own;
  const listed = new Set(known);
  return [...own, ...live.filter((symbol) => !listed.has(symbol)).sort()];
}

/** Último dato publicado hasta `date`: el oficial no sale los días sin bancos. */
const valueAt = (points: readonly DailySeriesPoint[], date: string, digits: number): number | null => {
  const value = carryForward(points.filter((p) => p.date <= date).map((p) => p.value)).at(-1) ?? null;
  return value === null ? null : Number(value.toFixed(digits));
};

/** Lo que opera cada papel en una rueda normal, con las ruedas anteriores a `latestISO`. */
export function normalByKey(
  keys: readonly FeedKey[],
  { histories, sessions }: Pick<HistoryBundle, "histories" | "sessions">,
  latestISO: string
): EquityHistoryResponse["normal"] {
  const previous = sessions.map((s) => s.date).filter((date) => date < latestISO && isArgTradingDay(date)).sort();
  return Object.fromEntries(
    keys.flatMap((key) => {
      const byDate = histories[key]?.turnoverArs;
      const normal = byDate ? normalTurnover(byDate, previous) : null;
      return normal ? [[key, { ...normal, medianArs: Math.round(normal.medianArs) }]] : [];
    })
  );
}

export function buildEquityHistory(input: {
  keys: readonly FeedKey[];
  fromISO: string;
  bundle: HistoryBundle;
  now: Date;
  parts: number;
  withTurnover: boolean;
}): EquityHistoryResponse {
  const { keys, bundle, now } = input;
  const { histories, sessions, isPartial, ...series } = bundle;
  const latestISO = getLatestSessionISO(now);
  const payload = buildHistoryPayload({ keys, fromISO: input.fromISO, histories, axis: sessions, ...series, updatedAt: now.toISOString() });
  const turnover: EquityHistoryResponse["turnover"] = {};
  for (const key of input.withTurnover ? keys : []) {
    const byDate = histories[key]?.turnoverArs;
    if (byDate) turnover[key] = payload.dates.map((date) => (byDate.has(date) ? Math.round(byDate.get(date)!) : null));
  }
  return {
    ...payload,
    today: { date: latestISO, cer: valueAt(bundle.cer, latestISO, 4), official: valueAt(bundle.official, latestISO, 2) },
    normal: normalByKey(keys, bundle, latestISO),
    turnover,
    parts: input.parts,
    isPartial,
  };
}

async function symbolsOf({ list, part }: { list: EquityList; part: number }): Promise<string[]> {
  if (part !== historyParts(list) - 1) return partSymbols(list, part, []);
  const live = await liveSymbols(list).catch(() => []);
  return partSymbols(list, part, live);
}

/** null: la historia no está disponible. */
export async function loadEquityHistory(request: EquityHistoryRequest, now: Date = new Date()): Promise<EquityHistoryResponse | null> {
  const isSingle = "key" in request;
  const keys = isSingle ? [request.key] : (await symbolsOf(request)).map((symbol): FeedKey => `${request.list}:${symbol}`);
  const bundle = await loadHistoryBundle(keys);
  const payload = buildEquityHistory({
    keys,
    fromISO: isSingle ? HISTORY_MIN_DATE : format(subDays(parseISO(getLatestSessionISO(now)), LIST_DAYS), "yyyy-MM-dd"),
    bundle,
    now,
    parts: isSingle ? 1 : historyParts(request.list),
    withTurnover: isSingle,
  });
  if (payload.dates.length === 0 || (!isSingle && Object.keys(payload.prices).length === 0)) return null;
  return payload;
}
