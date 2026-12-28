import { MARKET_EPISODES } from "@/data/portfolio/episodes";
import { episodeReturn, type PortfolioEpisodesResponse } from "@/engine/portfolio/stress";
import { MAX_EPISODE_KEYS } from "@/lib/portfolio/marketRequests";
import { loadCleanHistories } from "@/lib/portfolio/priceHistory";
import { withRateLimit } from "@/lib/rateLimit";
import type { FeedKey } from "@/types/portfolio";

export const maxDuration = 60;

const FEED_KEY = /^(bonds|stocks|cedears):[A-Z0-9.]{1,12}$/;

/** Qué hizo cada papel en los episodios de `episodes.ts`, con sus precios reales. */
async function handleGet(request: Request): Promise<Response> {
  const asked = new URL(request.url).searchParams.get("keys")?.split(",") ?? [];
  const keys = [...new Set(asked.map((k) => k.trim()).filter((k) => FEED_KEY.test(k)))] as FeedKey[];
  if (keys.length === 0 || keys.length > MAX_EPISODE_KEYS) {
    return Response.json({ error: `Pedí entre 1 y ${MAX_EPISODE_KEYS} claves, por ejemplo keys=stocks:GGAL.` }, { status: 400 });
  }
  let histories: Awaited<ReturnType<typeof loadCleanHistories>>;
  try {
    histories = await loadCleanHistories(keys);
  } catch (err) {
    console.warn("[portfolio/episodes] No se pudo leer la historia de precios:", err);
    return Response.json({ error: "No se pudo leer la historia de precios." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  const body: PortfolioEpisodesResponse = { updatedAt: new Date().toISOString(), episodes: {}, missing: [] };
  for (const episode of MARKET_EPISODES) {
    const returns: PortfolioEpisodesResponse["episodes"][string] = {};
    for (const key of keys) {
      const history = histories[key];
      if (history) returns[key] = episodeReturn(key, history, episode);
    }
    body.episodes[episode.id] = returns;
  }
  body.missing = keys.filter((key) => !histories[key]);
  // Lo que falta puede ser una caída de la fuente: esa respuesta dura poco.
  const seconds = body.missing.length === 0 ? 86_400 : 1_800;
  return Response.json(body, {
    headers: { "Cache-Control": `public, s-maxage=${seconds}, stale-while-revalidate=${seconds}` },
  });
}

/** Rate limit por IP: 30 consultas cada 60 s (ver src/lib/rateLimit.ts). */
export const GET = withRateLimit({ routeKey: "portfolio-episodes", limit: 30, windowSec: 60 }, handleGet);
