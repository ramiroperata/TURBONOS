import { getMacroSeriesDef, getMacroSourceInfo } from "@/data/macro/catalog";
import { applyProtectedCacheHeaders } from "@/lib/appAccess";
import { buildSeriesCsv } from "@/lib/macro/macroCsv";
import { fetchSeriesHistory } from "@/lib/macro/seriesHistory";
import { SourceError } from "@/lib/macro/sources/sourceFetch";
import { applyRateLimit } from "@/lib/rateLimit";

export const maxDuration = 30;

/** Historia completa de una serie: JSON por defecto, o un archivo con ?formato=csv. */
export async function GET(request: Request, ctx: RouteContext<"/api/macro/series/[id]">): Promise<Response> {
  const rate = await applyRateLimit(request, { routeKey: "macro-series", limit: 30, windowSec: 60 });
  if (!rate.allowed) return rate.response;

  const { id } = await ctx.params;
  const def = getMacroSeriesDef(id);
  const fail = (status: number, error: string) =>
    Response.json({ error }, { status, headers: { ...rate.headers, "Cache-Control": "no-store" } });
  if (!def) return fail(404, "No existe esa serie");

  try {
    const points = await fetchSeriesHistory(def);
    if (points.length === 0) return fail(502, "La fuente no trajo datos de esta serie");
    const headers = { ...rate.headers, "Cache-Control": "public, s-maxage=300, stale-while-revalidate=60" };
    if (new URL(request.url).searchParams.get("formato") === "csv") {
      const response = new Response(buildSeriesCsv(def, points), {
        headers: {
          ...headers,
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="turbonos_${def.id}_${points.at(-1)![0]}.csv"`,
        },
      });
      applyProtectedCacheHeaders(response.headers);
      return response;
    }
    const { label, unit, frequency, definition } = def;
    const response = Response.json(
      { id: def.id, label, unit, frequency, definition, source: getMacroSourceInfo(def, points.at(-1)![0]), points },
      { headers }
    );
    applyProtectedCacheHeaders(response.headers);
    return response;
  } catch (err) {
    return fail(502, err instanceof SourceError ? err.message : "No se pudo leer la serie");
  }
}
