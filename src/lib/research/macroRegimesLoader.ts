/**
 * Carga de regímenes macroeconómicos (Investment Clock) para EE.UU. y Argentina (solo servidor).
 *
 * - EE.UU.: FRED `INDPRO` (producción industrial) + `CPIAUCSL` (CPI-U), convertidos a variación
 *   interanual, y contexto de curva `UST 10Y–2Y` del Tesoro de EE.UU.
 * - Argentina: INDEC `emae-interanual` + `inflacion-interanual`, reusando `MACRO_CATALOG` y `macroFiles.ts`.
 *
 * Cada región degrada de manera independiente y conserva la última lectura buena en memoria.
 */
import { getMacroSeriesDef, MACRO_FILES } from "@/data/macro/catalog";
import { buildMacroRegimeSeries, emptyRegimeCounts, yoyFromMonthlyIndex } from "@/engine/research/macroRegimes";
import { fetchFredSeries } from "@/lib/macro/sources/fred";
import { fetchMacroFile, pointsFromFile, type MacroFileAnswer } from "@/lib/macro/sources/macroFiles";
import { SourceBreaker, SourceError } from "@/lib/macro/sources/sourceFetch";
import { fetchTreasuryYields } from "@/lib/macro/sources/treasuryYields";
import type { MacroPoint } from "@/types/macro";
import type { MacroRegimeRegionPayload, MacroRegimesApiResponse, YieldCurveContext } from "@/types/macroRegimes";

const US_FROM_ISO = "2010-01-01";
const REGIMES_CACHE_TTL_MS = 6 * 3600 * 1000;

const FRED_INDPRO_URL = "https://fred.stlouisfed.org/series/INDPRO";
const FRED_CPI_URL = "https://fred.stlouisfed.org/series/CPIAUCSL";

const arBreaker = new SourceBreaker();
const usBreaker = new SourceBreaker();
const treasuryBreaker = new SourceBreaker();

let lastGoodUs: MacroRegimeRegionPayload | null = null;
let lastGoodAr: MacroRegimeRegionPayload | null = null;
let cachedAtMs = 0;

export interface MacroRegimesLoaderDeps {
  fetchIndpro?: () => Promise<MacroPoint[]>;
  fetchUsCpi?: () => Promise<MacroPoint[]>;
  fetchUsTreasury?: () => Promise<YieldCurveContext | null>;
  fetchIndecIpcFile?: () => Promise<MacroFileAnswer>;
  fetchIndecEmaeFile?: () => Promise<MacroFileAnswer>;
}

function emptyRegion(
  region: "us" | "ar",
  label: string,
  growthLabel: string,
  inflationLabel: string,
  sources: Array<{ name: string; url: string | null }>,
  error: string
): MacroRegimeRegionPayload {
  return {
    region,
    label,
    growthLabel,
    inflationLabel,
    sources,
    months: [],
    current: null,
    previous: null,
    streakMonths: 0,
    latestGrowthMonth: null,
    latestInflationMonth: null,
    counts: emptyRegimeCounts(),
    yieldCurve: null,
    isStored: false,
    error,
  };
}

async function defaultFetchUsTreasury(): Promise<YieldCurveContext | null> {
  const { series } = await fetchTreasuryYields(treasuryBreaker);
  const y10 = new Map(series.get("10Y") ?? []);
  const y2 = new Map(series.get("2Y") ?? []);
  const common = [...y10.keys()].filter((date) => y2.has(date)).sort();
  const asOfDate = common.at(-1);
  if (!asOfDate) return null;
  const y10Pct = y10.get(asOfDate)!;
  const y2Pct = y2.get(asOfDate)!;
  return {
    asOfDate,
    y10Pct,
    y2Pct,
    spreadBps: Math.round((y10Pct - y2Pct) * 100),
  };
}

function errorDetail(err: unknown, fallback: string): string {
  if (err instanceof SourceError) return err.message;
  if (err instanceof Error && err.message.trim()) return err.message;
  return fallback;
}

const US_SOURCES = [
  { name: "FRED · INDPRO (Reserva Federal)", url: FRED_INDPRO_URL },
  { name: "FRED · CPIAUCSL (BLS)", url: FRED_CPI_URL },
  { name: "Tesoro de EE.UU. (10Y y 2Y)", url: MACRO_FILES["us-treasury"].url },
];

const AR_SOURCES = [
  { name: MACRO_FILES["indec-emae"].name, url: MACRO_FILES["indec-emae"].url },
  { name: MACRO_FILES["indec-ipc"].name, url: MACRO_FILES["indec-ipc"].url },
];

async function loadUs(deps: MacroRegimesLoaderDeps, useCache: boolean): Promise<MacroRegimeRegionPayload> {
  const fetchIndpro = deps.fetchIndpro ?? (() => fetchFredSeries("INDPRO", usBreaker, US_FROM_ISO));
  const fetchCpi = deps.fetchUsCpi ?? (() => fetchFredSeries("CPIAUCSL", usBreaker, US_FROM_ISO));
  const fetchCurve = deps.fetchUsTreasury ?? defaultFetchUsTreasury;

  try {
    const [indproRes, cpiRes, curveRes] = await Promise.allSettled([fetchIndpro(), fetchCpi(), fetchCurve()]);
    if (indproRes.status === "rejected") throw indproRes.reason;
    if (cpiRes.status === "rejected") throw cpiRes.reason;

    const growthYoY = yoyFromMonthlyIndex(indproRes.value);
    const inflationYoY = yoyFromMonthlyIndex(cpiRes.value);
    const yieldCurve = curveRes.status === "fulfilled" ? curveRes.value : (useCache ? lastGoodUs?.yieldCurve ?? null : null);

    const payload = buildMacroRegimeSeries({
      region: "us",
      label: "Estados Unidos",
      growthLabel: "Producción industrial (INDPRO)",
      inflationLabel: "IPC EE.UU. (CPI-U)",
      sources: US_SOURCES,
      growthYoY,
      inflationYoY,
      yieldCurve,
      isStored: false,
      error: null,
    });
    if (payload.months.length === 0) throw new SourceError("FRED no devolvió meses suficientes para calcular regímenes", false);
    if (useCache) lastGoodUs = payload;
    return payload;
  } catch (err) {
    const hasKey = Boolean(process.env.FRED_API_KEY?.trim());
    const keyHint = !hasKey ? " (si estás en servidor, revisá la variable FRED_API_KEY)" : "";
    const msg = `${errorDetail(err, "FRED no respondió")}${keyHint}.`;
    if (useCache && lastGoodUs) {
      return { ...lastGoodUs, isStored: true, error: `FRED no respondió: se muestra la última lectura guardada. ${msg}` };
    }
    return emptyRegion("us", "Estados Unidos", "Producción industrial (INDPRO)", "IPC EE.UU. (CPI-U)", US_SOURCES, msg);
  }
}

async function loadAr(deps: MacroRegimesLoaderDeps, useCache: boolean): Promise<MacroRegimeRegionPayload> {
  const fetchIpc = deps.fetchIndecIpcFile ?? (() => fetchMacroFile("indec-ipc", arBreaker));
  const fetchEmae = deps.fetchIndecEmaeFile ?? (() => fetchMacroFile("indec-emae", arBreaker));

  try {
    const ipcDef = getMacroSeriesDef("inflacion-interanual");
    const emaeDef = getMacroSeriesDef("emae-interanual");
    if (!ipcDef || !emaeDef) throw new SourceError("Faltan las definiciones de IPC o EMAE en el catálogo macro", false);

    const [ipcRes, emaeRes] = await Promise.allSettled([fetchIpc(), fetchEmae()]);
    if (ipcRes.status === "rejected") throw ipcRes.reason;
    if (emaeRes.status === "rejected") throw emaeRes.reason;
    if (ipcRes.value === "sin cambios" || emaeRes.value === "sin cambios") {
      if (useCache && lastGoodAr) return { ...lastGoodAr, isStored: false, error: null };
      throw new SourceError("Los archivos del INDEC llegaron incompletos", false);
    }

    const inflationYoY = pointsFromFile(ipcDef, ipcRes.value);
    const growthYoY = pointsFromFile(emaeDef, emaeRes.value);

    const payload = buildMacroRegimeSeries({
      region: "ar",
      label: "Argentina",
      growthLabel: "Actividad económica (EMAE)",
      inflationLabel: "IPC Nacional (INDEC)",
      sources: AR_SOURCES,
      growthYoY,
      inflationYoY,
      yieldCurve: null,
      isStored: false,
      error: null,
    });
    if (payload.months.length === 0) throw new SourceError("El INDEC no devolvió meses suficientes para calcular regímenes", false);
    if (useCache) lastGoodAr = payload;
    return payload;
  } catch (err) {
    const msg = `${errorDetail(err, "El INDEC no respondió")}.`;
    if (useCache && lastGoodAr) {
      return { ...lastGoodAr, isStored: true, error: `El INDEC no respondió: se muestra la última lectura guardada. ${msg}` };
    }
    return emptyRegion("ar", "Argentina", "Actividad económica (EMAE)", "IPC Nacional (INDEC)", AR_SOURCES, msg);
  }
}

/**
 * Carga regímenes macro de EE.UU. y Argentina en paralelo con degradación independiente.
 * Cuando se pasan `deps` (en tests), no lee ni modifica la caché global del proceso.
 */
export async function loadMacroRegimes(deps?: MacroRegimesLoaderDeps): Promise<MacroRegimesApiResponse> {
  const useCache = deps === undefined;
  const now = Date.now();
  if (
    useCache &&
    lastGoodUs &&
    !lastGoodUs.error &&
    lastGoodAr &&
    !lastGoodAr.error &&
    now - cachedAtMs < REGIMES_CACHE_TTL_MS
  ) {
    return {
      updatedAt: new Date(cachedAtMs).toISOString(),
      us: lastGoodUs,
      ar: lastGoodAr,
    };
  }

  const effectiveDeps = deps ?? {};
  const [us, ar] = await Promise.all([loadUs(effectiveDeps, useCache), loadAr(effectiveDeps, useCache)]);
  if (useCache && (!us.error || !ar.error)) {
    cachedAtMs = Date.now();
  }
  return {
    updatedAt: new Date().toISOString(),
    us,
    ar,
  };
}
