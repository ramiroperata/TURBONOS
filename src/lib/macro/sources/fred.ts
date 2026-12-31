import { fetchFromSource, SourceError, type SourceBreaker } from "@/lib/macro/sources/sourceFetch";
import type { MacroPoint } from "@/types/macro";

/**
 * Series económicas de FRED (Reserva Federal de St. Louis).
 *
 * - `fetchEmergingSpread` consulta `BAMLEMHBHYCRPIOAS` (ICE BofA). ICE no deja republicar la serie:
 *   no va al catálogo, al tablero ni a los CSV; solo sale del servidor el resultado calculado.
 * - `fetchFredSeries` permite leer series públicas de la Reserva Federal y BLS (ej. `INDPRO`, `CPIAUCSL`)
 *   para el reloj de regímenes macro de Investigación.
 *
 * Con `FRED_API_KEY` va por la API oficial. Sin clave baja el .csv público, que no contesta desde Vercel.
 */
const SERIES_ID = "BAMLEMHBHYCRPIOAS";
const SOURCE = "FRED";
/** Publica un dato por día hábil. */
const REVALIDATE_SEC = 6 * 3600;
const TIMEOUT_MS = 8_000;

export interface FredParseOptions {
  /** Factor multiplicador (ej. 100 para pasar % a puntos básicos). Default: 1. */
  scale?: number;
  /** Redondea el resultado al entero más cercano. Default: false. */
  round?: boolean;
  /** Permite valores <= 0. Default: false. */
  allowsNonPositive?: boolean;
}

export const fredCsvUrl = (seriesId: string, desde: string) =>
  `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${encodeURIComponent(seriesId)}&cosd=${desde}`;

export const fredApiUrl = (seriesId: string, desde: string, key: string) =>
  `https://api.stlouisfed.org/fred/series/observations?series_id=${encodeURIComponent(seriesId)}&file_type=json&observation_start=${desde}&api_key=${encodeURIComponent(key)}`;

export const emergingSpreadUrl = (desde: string) => fredCsvUrl(SERIES_ID, desde);

const parsePoint = (date: unknown, raw: unknown, opts: FredParseOptions = {}): MacroPoint[] => {
  const num = typeof raw === "string" && raw.trim() && raw.trim() !== "." ? Number(raw) : NaN;
  const allowNonPos = opts.allowsNonPositive ?? false;
  if (
    typeof date !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(num) ||
    (!allowNonPos && !(num > 0))
  ) {
    return [];
  }
  const scaled = num * (opts.scale ?? 1);
  return [[date, opts.round ? Math.round(scaled) : scaled]];
};

/** Parser genérico para observaciones JSON de la API oficial de FRED. */
export function parseFredSeriesObservations(json: unknown, opts: FredParseOptions = {}): MacroPoint[] {
  const observations = (json as { observations?: unknown } | null)?.observations;
  if (!Array.isArray(observations)) throw new SourceError(`${SOURCE} cambió el formato de la respuesta`, false);
  return observations.flatMap((o: { date?: unknown; value?: unknown } | null) => parsePoint(o?.date, o?.value, opts));
}

/** Parser genérico para archivos CSV de `fredgraph.csv`. */
export function parseFredSeriesCsv(csv: string, seriesId: string, opts: FredParseOptions = {}): MacroPoint[] {
  const [header, ...lines] = csv.trim().split(/\r?\n/);
  if (!header?.endsWith(`,${seriesId}`)) throw new SourceError(`${SOURCE} cambió el formato del archivo`, false);
  return lines.flatMap((line): MacroPoint[] => {
    const [date, raw] = line.split(",");
    return parsePoint(date, raw, opts);
  });
}

/** Lo mismo que el .csv, en la respuesta de la API. Un feriado viene con un punto. */
export function parseFredObservations(json: unknown): MacroPoint[] {
  return parseFredSeriesObservations(json, { scale: 100, round: true });
}

/** Fecha y spread en puntos básicos. Un feriado viene con la celda vacía o con un punto. */
export function parseFredCsv(csv: string): MacroPoint[] {
  return parseFredSeriesCsv(csv, SERIES_ID, { scale: 100, round: true });
}

export function fetchFredSeries(
  seriesId: string,
  breaker: SourceBreaker,
  desde: string,
  opts: FredParseOptions & { revalidateSec?: number } = {}
): Promise<MacroPoint[]> {
  const key = process.env.FRED_API_KEY?.trim();
  const revalidate = opts.revalidateSec ?? REVALIDATE_SEC;
  return fetchFromSource(
    key ? fredApiUrl(seriesId, desde, key) : fredCsvUrl(seriesId, desde),
    SOURCE,
    breaker,
    { next: { revalidate } },
    async (res) => {
      const points = key
        ? parseFredSeriesObservations(await res.json(), opts)
        : parseFredSeriesCsv(await res.text(), seriesId, opts);
      if (points.length === 0) throw new SourceError(`${SOURCE} no trajo datos`, false);
      return points;
    },
    TIMEOUT_MS
  );
}

export function fetchEmergingSpread(breaker: SourceBreaker, desde: string): Promise<MacroPoint[]> {
  return fetchFredSeries(SERIES_ID, breaker, desde, { scale: 100, round: true, revalidateSec: REVALIDATE_SEC });
}
