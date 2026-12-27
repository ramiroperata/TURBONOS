/** Junta las series pedidas a Investigación, de afuera y de TURBONOS, y la tasa sin riesgo. Solo servidor. */
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { parseFeedKey } from "@/lib/portfolio/historyPayload";
import { ResearchFeedError } from "@/lib/research/feedError";
import { loadTurbonosSeries } from "@/lib/research/turbonosFeed";
import { loadYahooSeries } from "@/lib/research/yahooFeed";
import { fetchUstCurve } from "@/lib/ustCurve";
import type { FeedKey } from "@/types/portfolio";
import {
  MAX_RESEARCH_ASSETS,
  YAHOO_SYMBOL_RE,
  type ResearchAssetId,
  type ResearchHistoryFailure,
  type ResearchHistoryResponse,
  type ResearchRiskFreeInfo,
  type ResearchSeries,
} from "@/types/research";
import type { UstCurve } from "@/types/turbonos";

const YAHOO_CONCURRENCY = 4;
const THREE_MONTHS = 0.25;
/** Lo que se devuelve de un id mal escrito: alcanza para reconocerlo. */
const ID_ECHO = 40;

type ParsedId = { id: ResearchAssetId; yahoo: string } | { id: ResearchAssetId; feedKey: FeedKey };

export function parseResearchId(raw: string): ParsedId | null {
  const at = raw.indexOf(":");
  const [source, rest] = [raw.slice(0, at).trim().toLowerCase(), raw.slice(at + 1).trim()];
  if (at < 1) return null;
  if (source === "yahoo") {
    const symbol = rest.toUpperCase();
    return YAHOO_SYMBOL_RE.test(symbol) ? { id: `yahoo:${symbol}`, yahoo: symbol } : null;
  }
  const feed = source === "turbonos" ? parseFeedKey(rest) : null;
  return feed ? { id: `turbonos:${feed.key}`, feedKey: feed.key } : null;
}

export function riskFreeFrom(curve: UstCurve): ResearchRiskFreeInfo | null {
  const point = curve.points.find((p) => Math.abs(p.years - THREE_MONTHS) < 0.01);
  return point ? { annualRate: point.yieldPct / 100, label: "UST 3M", asOfDate: curve.asOfDate, source: curve.source } : null;
}

async function mapLimited<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await run(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

const unavailable = (what: string) => (err: unknown): ResearchFeedError => {
  if (err instanceof ResearchFeedError) return err;
  console.warn(`[research] ${what}:`, err instanceof Error ? err.message : "");
  return new ResearchFeedError("SOURCE_UNAVAILABLE", `${what}: la fuente no respondió. Probá en unos minutos.`);
};

export async function loadResearchHistory(rawIds: readonly string[]): Promise<ResearchHistoryResponse> {
  const failed: ResearchHistoryFailure[] = [];
  const parsed = new Map<ResearchAssetId, ParsedId>();
  for (const raw of rawIds) {
    const asset = parseResearchId(raw);
    if (asset) parsed.set(asset.id, asset);
    else failed.push({ id: raw.slice(0, ID_ECHO), code: "INVALID_ID", message: "El símbolo no es válido." });
  }
  const assets = [...parsed.values()];
  for (const { id } of assets.slice(MAX_RESEARCH_ASSETS)) {
    failed.push({ id, code: "TOO_MANY_ASSETS", message: `Se pueden comparar hasta ${MAX_RESEARCH_ASSETS} activos a la vez.` });
  }
  const served = assets.slice(0, MAX_RESEARCH_ASSETS);
  const abroad = served.flatMap((a) => ("yahoo" in a ? [a] : []));
  const local = served.flatMap((a) => ("feedKey" in a ? [a] : []));

  const [fromAbroad, fromLocal, curve] = await Promise.all([
    mapLimited(abroad, YAHOO_CONCURRENCY, (a) => loadYahooSeries(a.yahoo).catch(unavailable(a.yahoo))),
    loadTurbonosSeries(local.map((a) => a.feedKey)).catch((err: unknown) => local.map(() => unavailable("Precios locales")(err))),
    fetchUstCurve(getTodayBuenosAiresISO()),
  ]);
  const results = new Map<ResearchAssetId, ResearchSeries | ResearchFeedError>([
    ...abroad.map((a, i) => [a.id, fromAbroad[i]] as const),
    ...local.map((a, i) => [a.id, fromLocal[i]] as const),
  ]);
  const series: ResearchSeries[] = [];
  for (const { id } of served) {
    const result = results.get(id)!;
    if (result instanceof ResearchFeedError) failed.push({ id, code: result.code, message: result.message });
    else series.push(result);
  }
  return { updatedAt: new Date().toISOString(), series, failed, riskFree: riskFreeFrom(curve) };
}
