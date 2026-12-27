/**
 * Una acción, un CEDEAR o una canasta de partes iguales, como referencia de la ficha de otro papel: un nivel en pesos
 * por rueda, con el precio solo y con los dividendos. Los retornos son los de Cartera (`returnPanel.ts`) y los
 * dividendos, los de la ficha (`totalReturn.ts`): comparado con sí mismo, un papel da lo mismo. Solo servidor.
 */
import assetInfoData from "@/data/portfolio/asset_info.json";
import { cedearTotalReturnPanel, stockDividends, stockTotalReturnPanel } from "@/engine/equity/totalReturn";
import { benchmarkReturns, buildReturnPanel, type ReturnPanel } from "@/engine/portfolio/returnPanel";
import { getLatestSessionISO } from "@/lib/calendarAR";
import { newYorkSymbol, yahooSymbol } from "@/lib/equity/cedears";
import { dividendsOf } from "@/lib/equity/companyData";
import { buildEquityHistory } from "@/lib/equity/historyFeed";
import { perShareFactor } from "@/lib/equity/splits";
import { HISTORY_MIN_DATE, parseFeedKey } from "@/lib/portfolio/historyPayload";
import { loadHistoryBundle } from "@/lib/portfolio/priceHistory";
import { loadYahooSeries } from "@/lib/research/yahooFeed";
import type { EquityReferenceResponse } from "@/types/equity";
import type { FeedKey } from "@/types/portfolio";

/** La canasta más grande que arma la ficha tiene cinco. */
export const MAX_REFERENCE_KEYS = 5;
const BASE = 100;

/** Solo papeles del catálogo. null: hay una clave que no lo es, o son demasiadas. */
export function parseReferenceKeys(raw: string): FeedKey[] | null {
  const parsed = [...new Set(raw.split(",").map((k) => k.trim()))].map(parseFeedKey);
  const isKnown = parsed.every((p) => p !== null && p.kind !== "bonds" && Object.hasOwn(assetInfoData[p.kind], p.ticker));
  return isKnown && parsed.length <= MAX_REFERENCE_KEYS ? parsed.map((p) => p!.key) : null;
}

/** El nivel de un papel es su precio. El de una canasta es un índice: vale 100 en la primera rueda en que están todos. */
export function referenceLevels(panel: ReturnPanel, keys: readonly FeedKey[]): Array<number | null> {
  if (keys.length === 1) return panel.history.prices[keys[0]] ?? panel.dates.map(() => null);
  const weightPct = 100 / keys.length;
  const returns = benchmarkReturns(panel, { id: "canasta", name: "", components: keys.map((key) => ({ ref: { kind: "feed", key }, weightPct })) }, "ARS");
  const first = returns.findIndex((r) => r !== null);
  let level = BASE;
  return returns.map((r, i) => {
    if (first < 1 || i < first - 1) return null;
    if (r !== null) level *= 1 + r;
    return level;
  });
}

const compact = (values: ReadonlyArray<number | null>) => values.map((v) => (v === null ? null : Number(v.toPrecision(8))));

/** null: falta la historia de alguno. */
export async function loadReference(keys: readonly FeedKey[], now: Date = new Date()): Promise<EquityReferenceResponse | null> {
  const bundle = await loadHistoryBundle(keys);
  const history = buildEquityHistory({ keys, fromISO: HISTORY_MIN_DATE, bundle, now, parts: 1, withTurnover: false });
  if (history.dates.length === 0 || keys.some((key) => !history.prices[key])) return null;
  const panel = buildReturnPanel(history);
  const sessionISO = getLatestSessionISO(now);

  let total: ReturnPanel | null = panel;
  const leftOut: string[] = [];
  for (const key of keys) {
    if (total === null) break;
    const symbol = key.slice(key.indexOf(":") + 1);
    if (key.startsWith("stocks:")) {
      const dividends = stockDividends(panel, dividendsOf(symbol), (date) => perShareFactor(key, date, sessionISO, history.adjustments));
      leftOut.push(...dividends.leftOut.map((d) => d.date));
      total = stockTotalReturnPanel(total, key, dividends.counted);
    } else {
      const abroad = yahooSymbol(newYorkSymbol(symbol));
      const series = abroad ? await loadYahooSeries(abroad).catch(() => null) : null;
      total = series?.returnType === "total_return" ? cedearTotalReturnPanel(total, key, series, null) : null;
    }
  }
  return {
    keys: [...keys],
    updatedAt: history.updatedAt,
    dates: history.dates,
    price: compact(referenceLevels(panel, keys)),
    total: total && compact(referenceLevels(total, keys)),
    leftOut: leftOut.sort(),
    isPartial: history.isPartial,
  };
}
