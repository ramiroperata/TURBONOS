import { fetchFromSource, SourceError, type SourceBreaker } from "@/lib/macro/sources/sourceFetch";
import type { MacroPoint } from "@/types/macro";

/**
 * Spread de bonos corporativos emergentes de alto rendimiento (ICE BofA), por FRED, el sitio de datos
 * de la Reserva Federal de St. Louis. ICE no deja republicar la serie: no va al catálogo, al tablero
 * ni a los CSV. Sólo sale del servidor lo que se calcula con ella.
 */
const SERIES_ID = "BAMLEMHBHYCRPIOAS";
const SOURCE = "FRED";
/** Publica un dato por día hábil. */
const REVALIDATE_SEC = 6 * 3600;
const TIMEOUT_MS = 8_000;

export const emergingSpreadUrl = (desde: string) => `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${SERIES_ID}&cosd=${desde}`;

/** Fecha y spread en puntos básicos. Un feriado viene con la celda vacía o con un punto. */
export function parseFredCsv(csv: string): MacroPoint[] {
  const [header, ...lines] = csv.trim().split(/\r?\n/);
  if (!header?.endsWith(`,${SERIES_ID}`)) throw new SourceError(`${SOURCE} cambió el formato del archivo`, false);
  return lines.flatMap((line): MacroPoint[] => {
    const [date, raw] = line.split(",");
    const pct = raw?.trim() ? Number(raw) : NaN;
    return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(pct) && pct > 0 ? [[date, Math.round(pct * 100)]] : [];
  });
}

export function fetchEmergingSpread(breaker: SourceBreaker, desde: string): Promise<MacroPoint[]> {
  return fetchFromSource(
    emergingSpreadUrl(desde),
    SOURCE,
    breaker,
    { next: { revalidate: REVALIDATE_SEC } },
    async (res) => {
      const points = parseFredCsv(await res.text());
      if (points.length === 0) throw new SourceError(`${SOURCE} no trajo datos`, false);
      return points;
    },
    TIMEOUT_MS
  );
}
