/**
 * JSON de una fuente en vivo, con su edad. El `revalidate` de Next entrega primero lo guardado, tenga
 * la edad que tenga, y recién después lo renueva: tras un rato sin uso, el primero en entrar ve
 * precios viejos. Acá lo guardado de más de `maxAgeSec` se vuelve a pedir en el momento, y queda solo
 * como respaldo si la fuente no contesta.
 */
export interface FreshJson {
  body: unknown;
  /** Hora de lo guardado. null si la fuente no la informa. */
  fetchedAtMs: number | null;
  /** La fuente no contestó: es lo último guardado. */
  isStale: boolean;
}

export interface FreshJsonOptions {
  revalidateSec: number;
  /** Mayor que `revalidateSec`: el uso seguido se atiende con lo guardado, sin pedir dos veces. */
  maxAgeSec: number;
  timeoutMs: number;
}

const HEADERS = { Accept: "application/json", "User-Agent": "TURBONOS/1.0" };

/** La hora sale del encabezado `Date`, que Next guarda junto con la respuesta. */
function responseTimeMs(res: Response): number | null {
  const ms = Date.parse(res.headers.get("date") ?? "");
  return Number.isFinite(ms) ? ms : null;
}

async function request(url: string, init: RequestInit, timeoutMs: number): Promise<Omit<FreshJson, "isStale">> {
  const res = await fetch(url, { headers: HEADERS, ...init, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`${url} HTTP ${res.status}`);
  return { body: await res.json(), fetchedAtMs: responseTimeMs(res) };
}

export async function fetchFreshJson(
  url: string,
  { revalidateSec, maxAgeSec, timeoutMs }: FreshJsonOptions
): Promise<FreshJson> {
  const stored = await request(url, { next: { revalidate: revalidateSec } }, timeoutMs);
  if (stored.fetchedAtMs !== null && Date.now() - stored.fetchedAtMs <= maxAgeSec * 1000) {
    return { ...stored, isStale: false };
  }
  try {
    return { ...(await request(url, { cache: "no-store" }, timeoutMs)), isStale: false };
  } catch (err) {
    console.warn(`[freshJson] ${url}: va lo último guardado:`, String(err));
    return { ...stored, isStale: true };
  }
}
