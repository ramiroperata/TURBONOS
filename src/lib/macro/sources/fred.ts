import { fetchFromSource, SourceError, type SourceBreaker } from "@/lib/macro/sources/sourceFetch";
import type { MacroPoint } from "@/types/macro";

/**
 * Spread de bonos corporativos emergentes de alto rendimiento (ICE BofA), por FRED, el sitio de datos
 * de la Reserva Federal de St. Louis. ICE no deja republicar la serie: no va al catálogo, al tablero
 * ni a los CSV. Sólo sale del servidor lo que se calcula con ella.
 *
 * Con FRED_API_KEY va por la API oficial. Sin clave baja el .csv público, que no contesta desde Vercel.
 */
const SERIES_ID = "BAMLEMHBHYCRPIOAS";
const SOURCE = "FRED";
/** Publica un dato por día hábil. */
const REVALIDATE_SEC = 6 * 3600;
const TIMEOUT_MS = 8_000;

export const emergingSpreadUrl = (desde: string) => `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${SERIES_ID}&cosd=${desde}`;

const emergingSpreadApiUrl = (desde: string, key: string) =>
  `https://api.stlouisfed.org/fred/series/observations?series_id=${SERIES_ID}&file_type=json&observation_start=${desde}&api_key=${encodeURIComponent(key)}`;

const pointOf = (date: unknown, raw: unknown): MacroPoint[] => {
  const pct = typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
  return typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(pct) && pct > 0 ? [[date, Math.round(pct * 100)]] : [];
};

/** Lo mismo que el .csv, en la respuesta de la API. Un feriado viene con un punto. */
export function parseFredObservations(json: unknown): MacroPoint[] {
  const observations = (json as { observations?: unknown } | null)?.observations;
  if (!Array.isArray(observations)) throw new SourceError(`${SOURCE} cambió el formato de la respuesta`, false);
  return observations.flatMap((o: { date?: unknown; value?: unknown } | null) => pointOf(o?.date, o?.value));
}

/** Fecha y spread en puntos básicos. Un feriado viene con la celda vacía o con un punto. */
export function parseFredCsv(csv: string): MacroPoint[] {
  const [header, ...lines] = csv.trim().split(/\r?\n/);
  if (!header?.endsWith(`,${SERIES_ID}`)) throw new SourceError(`${SOURCE} cambió el formato del archivo`, false);
  return lines.flatMap((line): MacroPoint[] => {
    const [date, raw] = line.split(",");
    return pointOf(date, raw);
  });
}

export function fetchEmergingSpread(breaker: SourceBreaker, desde: string): Promise<MacroPoint[]> {
  const key = process.env.FRED_API_KEY?.trim();
  return fetchFromSource(
    key ? emergingSpreadApiUrl(desde, key) : emergingSpreadUrl(desde),
    SOURCE,
    breaker,
    { next: { revalidate: REVALIDATE_SEC } },
    async (res) => {
      const points = key ? parseFredObservations(await res.json()) : parseFredCsv(await res.text());
      if (points.length === 0) throw new SourceError(`${SOURCE} no trajo datos`, false);
      return points;
    },
    TIMEOUT_MS
  );
}
