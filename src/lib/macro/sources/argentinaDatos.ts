import { fetchSourceJson, SourceError, type SourceBreaker } from "@/lib/macro/sources/sourceFetch";
import type { MacroPoint } from "@/types/macro";

const SOURCE = "ArgentinaDatos";
const BASE_URL = "https://api.argentinadatos.com/v1/finanzas/indices";
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function parsePoint(row: unknown): MacroPoint | null {
  if (typeof row !== "object" || row === null) return null;
  const { fecha, valor } = row as { fecha?: unknown; valor?: unknown };
  const date = typeof fecha === "string" ? fecha.slice(0, 10) : "";
  if (!ISO_DATE.test(date) || typeof valor !== "number" || !Number.isFinite(valor) || valor <= 0) return null;
  return [date, valor];
}

export function parseIndexPoints(json: unknown): MacroPoint[] {
  if (!Array.isArray(json)) return [];
  const byDate = new Map<string, number>();
  for (const row of json) {
    const point = parsePoint(row);
    if (point) byDate.set(point[0], point[1]);
  }
  return [...byDate].sort(([a], [b]) => a.localeCompare(b));
}

/**
 * Historia de un índice. El último dato se pide aparte y su fecha va en la dirección de la
 * historia: mientras no haya uno nuevo, los 400 KB salen de la caché.
 */
export async function fetchIndexPoints(key: string, breaker: SourceBreaker, desde = ""): Promise<MacroPoint[]> {
  let latest: MacroPoint | null = null;
  try {
    latest = parsePoint(await fetchSourceJson(`${BASE_URL}/${key}/ultimo`, SOURCE, breaker, { cache: "no-store" }));
  } catch {
    // La historia alcanza sola.
  }
  const history = parseIndexPoints(
    await fetchSourceJson(`${BASE_URL}/${key}${latest ? `?hasta=${latest[0]}` : ""}`, SOURCE, breaker, {
      next: { revalidate: latest ? 86_400 : 3_600 },
    })
  );
  const last = history.at(-1);
  if (latest && last && latest[0] >= last[0]) {
    if (latest[0] === last[0]) history.pop();
    history.push(latest);
  }
  if (history.length === 0) throw new SourceError(`${SOURCE} no trajo datos`, false);
  return history.filter(([date]) => date >= desde);
}
