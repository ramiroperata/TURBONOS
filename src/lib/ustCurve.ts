import historyAnchorsData from "@/data/history_anchors.json";
import type { UstCurve, UstCurvePoint } from "@/types/turbonos";
import { isValidIsoDate } from "@/lib/catalogValidation";

/**
 * Curva par del Tesoro de EE.UU. (Daily Treasury Par Yield Curve Rates), única fuente de la
 * curva libre de riesgo en toda la app: spreads, Z-spread, probabilidad de default y
 * comparables EM. Los rendimientos son par con capitalización semestral.
 */
const TREASURY_BASE =
  "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv";

/** El Tesoro publica una vez por día hábil, a la tarde de Nueva York. */
export const UST_REVALIDATE_SEC = 6 * 3600;

/** Respaldo: última curva oficial guardada en history_anchors.json, con su fecha. */
export const STATIC_UST_CURVE: UstCurve = {
  points: historyAnchorsData.ustCurve,
  source: "STATIC_FALLBACK",
  asOfDate: historyAnchorsData.ustCurveAsOf,
};

export function buildTreasuryCsvUrl(year: number): string {
  return `${TREASURY_BASE}/${year}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${year}&page&_format=csv`;
}

export const TREASURY_HEADERS = { "User-Agent": "TURBONOS/1.0" };

/** "1.5 Month" → 0,125 años; "10 Yr" → 10. Null para columnas que no son un plazo. */
function parseTenor(header: string): Omit<UstCurvePoint, "yieldPct"> | null {
  const m = /^(\d+(?:\.\d+)?)\s*(Mo|Month|Yr|Year)s?$/i.exec(header);
  if (!m) return null;
  const n = Number(m[1]);
  return m[2].toLowerCase().startsWith("m") ? { years: n / 12, label: `${m[1]}M` } : { years: n, label: `${m[1]}Y` };
}

/** Sin un tramo corto y uno largo, interpolar y hacer el bootstrap daría una curva engañosa. */
function isUsable(points: UstCurvePoint[]): boolean {
  return (
    points.length >= 5 && points[0].years <= 1 && points[points.length - 1].years >= 20
  );
}

/**
 * Última rueda utilizable del CSV anual. Lee los plazos del encabezado, así que tolera que el
 * Tesoro agregue u omita nodos; las celdas vacías se saltean.
 */
export function parseTreasuryCurve(csv: string): UstCurve | null {
  return parseTreasuryCurves(csv).at(-1) ?? null;
}

/** Todas las ruedas utilizables del CSV anual, de la más vieja a la más nueva. */
export function parseTreasuryCurves(csv: string): UstCurve[] {
  const [header, ...lines] = csv.trim().split(/\r?\n/);
  const split = (line: string) => line.split(",").map((c) => c.replace(/"/g, "").trim());
  const cols = split(header);
  const dateCol = cols.indexOf("Date");
  if (dateCol < 0) return [];
  const tenors = cols.map(parseTenor);

  const curves = new Map<string, UstCurve>();
  for (const line of lines) {
    const cells = split(line);
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(cells[dateCol] ?? "");
    const asOfDate = m ? `${m[3]}-${m[1]}-${m[2]}` : "";
    if (!isValidIsoDate(asOfDate) ) continue;
    const points = tenors
      .flatMap((tenor, i) => {
        const cell = cells[i] ?? "";
        const yieldPct = Number(cell);
        return tenor && cell !== "" && yieldPct > -2 && yieldPct < 25 ? [{ ...tenor, yieldPct }] : [];
      })
      .sort((a, b) => a.years - b.years);
    if (isUsable(points)) curves.set(asOfDate, { points, source: "US_TREASURY_OFFICIAL", asOfDate });
  }
  return [...curves.values()].sort((a, b) => a.asOfDate.localeCompare(b.asOfDate));
}

async function fetchYear(year: number): Promise<UstCurve | null> {
  const res = await fetch(buildTreasuryCsvUrl(year), {
    headers: TREASURY_HEADERS,
    next: { revalidate: UST_REVALIDATE_SEC },
    signal: AbortSignal.timeout(6000),
  });
  // Los primeros días de enero el archivo del año todavía no existe: sirve el del año anterior.
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`home.treasury.gov respondió HTTP ${res.status}`);
  return parseTreasuryCurve(await res.text());
}

/** Curva oficial vigente; si la descarga falla o no trae una curva utilizable, el respaldo. */
export async function fetchUstCurve(todayISO: string): Promise<UstCurve> {
  const year = Number(todayISO.slice(0, 4));
  try {
    // También puede existir y no tener ninguna rueda.
    const official = (await fetchYear(year)) ?? (await fetchYear(year - 1));
    if (official) return official;
    console.warn("[ustCurve] El CSV del Tesoro no trae una curva utilizable: uso el respaldo.");
  } catch (err) {
    console.warn("[ustCurve] Uso el respaldo:", String(err));
  }
  return STATIC_UST_CURVE;
}
