import { after } from "next/server";
import { macroFeed } from "@/lib/macro/macroFeed";
import { withRateLimit } from "@/lib/rateLimit";

/** Con el BCRA colgado, entre el listado y los detalles se van unos diez segundos. */
export const maxDuration = 30;

async function handleGet(): Promise<Response> {
  const { board, novelties } = await macroFeed.load();
  if (novelties) {
    // Lo nuevo se guarda después de responder: la pantalla no espera a Redis.
    after(async () => {
      try {
        await novelties.save();
      } catch (err) {
        console.warn("[macro] No se pudo guardar lo nuevo:", String(err));
      }
    });
  }
  const hasData = Object.values(board.series).some((s) => s.points.length > 0);
  return Response.json(board, {
    status: hasData ? 200 : 503,
    headers: {
      "Cache-Control": !hasData
        ? "no-store"
        : board.complete
          ? "public, s-maxage=300, stale-while-revalidate=300"
          : "public, s-maxage=30, stale-while-revalidate=60",
    },
  });
}

/** Rate limit por IP: 30 consultas cada 60 s (ver src/lib/rateLimit.ts). */
export const GET = withRateLimit({ routeKey: "macro-board", limit: 30, windowSec: 60 }, handleGet);
