import { addDays, format, parseISO, subDays } from "date-fns";
import remDefaultsData from "@/data/rem_defaults.json";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import type {
  DailySeriesPoint,
  MacroApiResponse,
  MacroIndicator,
  RemDefaults,
} from "@/types/turbonos";

/**
 * Consulta compartida a la API de Estadísticas del BCRA (v4.0): CER, TAMAR y A3500
 * con sus series históricas. La usan /api/macro (cliente), el cron de snapshots y
 * /api/history, para que todos valúen con el mismo ancla macro en vivo.
 */
const BCRA_BASE_URL = "https://api.bcra.gob.ar/estadisticas/v4.0/monetarias";

/**
 * Inicio fijo de las series históricas de CER y A3500: un mes antes del corte del
 * catálogo (los flujos anteriores ya no figuran en bonds_catalog.json). Cartera las usa
 * para liquidar cupones/amortizaciones vencidos con el índice efectivamente publicado.
 * Con limit=1000, la serie diaria de CER alcanza hasta ~mediados de 2029.
 */
const INDEX_HISTORY_START = "2026-11-15";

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

function round4(val: number): number {
  return Math.round(val * 10000) / 10000;
}

function parsePositiveNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num) || num <= 0) return null;
  return round4(num);
}

function shiftIsoDate(isoDate: string, days: number): string {
  const base = parseISO(`${isoDate}T12:00:00`);
  return format(days >= 0 ? addDays(base, days) : subDays(base, -days), "yyyy-MM-dd");
}

function parseSeries(json: BcraSeriesResponse): DailySeriesPoint[] {
  const detalle = json.results?.[0]?.detalle;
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

async function fetchBcraSeries(
  idVariable: number,
  desde: string,
  hasta: string
): Promise<DailySeriesPoint[]> {
  const url = `${BCRA_BASE_URL}/${idVariable}?desde=${desde}&hasta=${hasta}&limit=1000`;
  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
      "User-Agent": "TURBONOS/1.0 (+https://turbonos.vercel.app)",
    },
    next: { revalidate: 43200 },
    signal: AbortSignal.timeout(8000),
  });

  if (!response.ok) {
    throw new Error(`BCRA /monetarias/${idVariable} respondió HTTP ${response.status}`);
  }

  const json = (await response.json()) as BcraSeriesResponse;
  return parseSeries(json);
}

function pickSpotAtOrBefore(
  series: DailySeriesPoint[],
  todayBA: string,
  fallback: MacroIndicator
): MacroIndicator {
  if (series.length === 0) return fallback;
  const exact = series.find((p) => p.date === todayBA);
  if (exact) return { value: exact.value, date: exact.date };

  for (let i = series.length - 1; i >= 0; i--) {
    if (series[i].date <= todayBA) {
      return { value: series[i].value, date: series[i].date };
    }
  }

  // Solo si no existe ningún registro <= hoy, usar el más antiguo disponible.
  return { value: series[0].value, date: series[0].date };
}

export function buildFallbackPayload(): MacroApiResponse {
  const rem = remDefaultsData as RemDefaults;
  return {
    cer: {
      value: round4(rem.cerCurrent),
      date: rem.asOfDate,
    },
    tamarTNA: {
      value: round4(rem.monthly[0]?.tamarTNA ?? 25.0),
      date: rem.asOfDate,
    },
    fxA3500: {
      value: round4(rem.fxA3500Current),
      date: rem.asOfDate,
    },
    updatedAt: new Date().toISOString(),
    source: "fallback",
  };
}


export interface LiveMacroResult {
  payload: MacroApiResponse;
  hasLiveData: boolean;
}

export async function fetchLiveMacro(
  todayBA: string = getTodayBuenosAiresISO()
): Promise<LiveMacroResult> {
  const fallback = buildFallbackPayload();

  const minIso = (a: string, b: string) => (a < b ? a : b);
  const cerFrom = minIso(shiftIsoDate(todayBA, -45), INDEX_HISTORY_START);
  const cerTo = shiftIsoDate(todayBA, 45);
  const fxFrom = minIso(shiftIsoDate(todayBA, -20), INDEX_HISTORY_START);

  const [cerResult, tamarResult, fxResult] = await Promise.allSettled([
    fetchBcraSeries(30, cerFrom, cerTo),
    fetchBcraSeries(44, "2026-01-01", todayBA),
    fetchBcraSeries(5, fxFrom, todayBA),
  ]);

  const cerSeries = cerResult.status === "fulfilled" ? cerResult.value : [];
  const tamarSeries = tamarResult.status === "fulfilled" ? tamarResult.value : [];
  const fxSeries = fxResult.status === "fulfilled" ? fxResult.value : [];

  if (cerResult.status === "rejected") {
    console.warn("[/api/macro] CER fallback:", String(cerResult.reason));
  }
  if (tamarResult.status === "rejected") {
    console.warn("[/api/macro] TAMAR fallback:", String(tamarResult.reason));
  }
  if (fxResult.status === "rejected") {
    console.warn("[/api/macro] A3500 fallback:", String(fxResult.reason));
  }

  let cerByDate: Record<string, number> | undefined;
  let cerLastPublishedDate: string | undefined;
  if (cerSeries.length > 0) {
    cerByDate = {};
    for (const point of cerSeries) {
      cerByDate[point.date] = point.value;
    }
    cerLastPublishedDate = cerSeries[cerSeries.length - 1].date;
  }

  const cerSpot = pickSpotAtOrBefore(cerSeries, todayBA, fallback.cer);
  const tamarSpot = pickSpotAtOrBefore(tamarSeries, todayBA, fallback.tamarTNA);
  const fxSpot = pickSpotAtOrBefore(
    fxSeries,
    todayBA,
    fallback.fxA3500 ?? { value: 1622.943, date: fallback.cer.date }
  );

  const hasLiveData = cerSeries.length > 0 && tamarSeries.length > 0;

  const payload: MacroApiResponse = {
    cer: cerSpot,
    tamarTNA: tamarSpot,
    fxA3500: fxSpot,
    ...(cerByDate ? { cerByDate, cerLastPublishedDate } : {}),
    ...(tamarSeries.length > 0 ? { tamarHistory: tamarSeries } : {}),
    ...(fxSeries.length > 0
      ? { fxA3500ByDate: Object.fromEntries(fxSeries.map((p) => [p.date, p.value])) }
      : {}),
    updatedAt: new Date().toISOString(),
    source: hasLiveData ? "bcra" : "fallback",
  };

  return { payload, hasLiveData };
}
