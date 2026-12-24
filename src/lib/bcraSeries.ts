import type { DailySeriesPoint } from "@/types/turbonos";

/**
 * Piezas puras de la API de Estadísticas del BCRA (v4.0) compartidas por
 * /api/macro (vía bcraMacro.ts) y los scripts de mantenimiento (scripts/*.ts):
 * misma URL, mismas series y mismo parseo, sin dependencias de Next.
 */
export const BCRA_BASE_URL = "https://api.bcra.gob.ar/estadisticas/v4.0/monetarias";

/** Series que ya consulta /api/macro: CER (30), TAMAR TNA (44) y A3500 (5). */
export const BCRA_SERIES = {
  CER: 30,
  TAMAR_TNA: 44,
  A3500: 5,
} as const;

/** Caché del CER en el servidor (12 h): se publica un mes entero junto. */
export const BCRA_REVALIDATE_SEC = 43_200;
/** El A3500 y la TAMAR salen cada día hábil: 15 min para no arrastrar el dato anterior. */
export const BCRA_DAILY_REVALIDATE_SEC = 900;

export type BcraSeriesId = (typeof BCRA_SERIES)[keyof typeof BCRA_SERIES];

interface BcraDetailRow {
  fecha?: string;
  valor?: number | string | null;
}

interface BcraSeriesResult {
  idVariable?: number;
  detalle?: BcraDetailRow[];
}

interface BcraSeriesResponse {
  results?: BcraSeriesResult[];
}

export function buildBcraSeriesUrl(idVariable: number, desde: string, hasta: string, limit = 1000): string {
  return `${BCRA_BASE_URL}/${idVariable}?desde=${desde}&hasta=${hasta}&limit=${limit}`;
}

function round4(val: number): number {
  return Math.round(val * 10000) / 10000;
}

function parsePositiveNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num) || num <= 0) return null;
  return round4(num);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Respuesta de /monetarias/{id} → puntos diarios ordenados por fecha (sin duplicados ni valores ≤ 0). */
export function parseBcraSeries(json: unknown): DailySeriesPoint[] {
  if (!isRecord(json)) return [];
  const results = (json as BcraSeriesResponse).results;
  const detalle = Array.isArray(results) ? results[0]?.detalle : undefined;
  if (!Array.isArray(detalle)) return [];

  const byDate = new Map<string, number>();
  for (const row of detalle) {
    if (!row || typeof row.fecha !== "string") continue;
    const date = row.fecha.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const value = parsePositiveNumber(row.valor);
    if (value === null) continue;
    byDate.set(date, value);
  }

  return Array.from(byDate.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, value]) => ({ date, value }));
}

/** Caché del CER histórico que usa Valor Relativo (1 h). */
export const CER_HISTORY_REVALIDATE_SEC = 3600;

/** CER oficial diario (serie 30) entre `desde` y `hasta`. Lanza si el BCRA falla o demora. */
export async function fetchCerHistory(desde: string, hasta: string): Promise<DailySeriesPoint[]> {
  const res = await fetch(buildBcraSeriesUrl(BCRA_SERIES.CER, desde, hasta), {
    headers: { Accept: "application/json", "User-Agent": "TURBONOS/1.0" },
    next: { revalidate: CER_HISTORY_REVALIDATE_SEC },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw new Error(`BCRA /monetarias/${BCRA_SERIES.CER} respondió HTTP ${res.status}`);
  return parseBcraSeries(await res.json());
}

/** Último punto con fecha ≤ `onOrBefore` (o null si no hay ninguno). */
export function lastPointOnOrBefore(series: DailySeriesPoint[], onOrBefore: string): DailySeriesPoint | null {
  for (let i = series.length - 1; i >= 0; i--) {
    if (series[i].date <= onOrBefore) return series[i];
  }
  return null;
}
