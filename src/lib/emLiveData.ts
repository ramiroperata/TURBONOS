import type { DatedValue, EmLiveData } from "@/types/turbonos";
import { isValidIsoDate } from "@/lib/catalogValidation";

/**
 * Datos en vivo de los comparables EM: EMBIG diario del BCRP (API pública, sin credenciales)
 * y Treasury a 5 años de la curva par del Tesoro de EE.UU. Son datos de cierre: se consultan
 * cada 6 horas. Lo que falla no se informa y el panel usa el último valor fechado del JSON.
 */
export const EM_LIVE_REVALIDATE_SEC = 6 * 3600;

const BCRP_BASE = "https://estadisticas.bcrp.gob.pe/estadisticas/series/api";
const TREASURY_BASE =
  "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv";

/** Series EMBIG vigentes. El nombre identifica la columna: la API no garantiza el orden pedido. */
export const BCRP_EMBIG_SERIES: ReadonlyArray<{ code: string; country: string }> = [
  { code: "PD43664XD", country: "Argentina" },
  { code: "PD43665XD", country: "Brasil" },
  { code: "PD43666XD", country: "Ecuador" },
];

const MONTHS: Record<string, string> = {
  ene: "01", feb: "02", mar: "03", abr: "04", may: "05", jun: "06",
  jul: "07", ago: "08", set: "09", sep: "09", oct: "10", nov: "11", dic: "12",
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** "18.Dic.26" → "2026-12-18". */
export function parseBcrpDay(label: string): string | null {
  const m = /^(\d{1,2})\.([a-z]{3})\.(\d{2})$/i.exec(label.trim());
  const month = m ? MONTHS[m[2].toLowerCase()] : undefined;
  if (!m || !month) return null;
  const iso = `20${m[3]}-${month}-${m[1].padStart(2, "0")}`;
  return isValidIsoDate(iso) ? iso : null;
}

/** El rango arranca el mes anterior y queda fijo todo el mes, para reutilizar la caché. */
export function buildBcrpEmbigUrl(todayISO: string): string {
  const [year, month] = todayISO.split("-").map(Number);
  const from = month === 1 ? `${year - 1}-12-1` : `${year}-${month - 1}-1`;
  const to = `${year}-${month}-${new Date(Date.UTC(year, month, 0)).getUTCDate()}`;
  return `${BCRP_BASE}/${BCRP_EMBIG_SERIES.map((s) => s.code).join("-")}/json/${from}/${to}/esp`;
}

/** Último valor numérico de cada serie. Los días sin dato vienen como "n.d.". */
export function parseBcrpEmbig(body: string): Record<string, DatedValue> {
  // La API puede agregar avisos en HTML después del JSON.
  const cut = body.indexOf("<");
  const parsed: unknown = JSON.parse(cut === -1 ? body : body.slice(0, cut));
  const config = isRecord(parsed) && isRecord(parsed.config) ? parsed.config : null;
  const series = config && Array.isArray(config.series) ? config.series : [];
  const periods = isRecord(parsed) && Array.isArray(parsed.periods) ? parsed.periods : [];

  const out: Record<string, DatedValue> = {};
  for (const { code, country } of BCRP_EMBIG_SERIES) {
    const col = series.findIndex(
      (s) => isRecord(s) && typeof s.name === "string" && s.name.includes(country)
    );
    if (col < 0) continue;
    for (const period of periods) {
      if (!isRecord(period) || typeof period.name !== "string" || !Array.isArray(period.values)) continue;
      const asOf = parseBcrpDay(period.name);
      const value = Number.parseFloat(String(period.values[col]));
      if (!asOf || !(value > 0 && value < 20_000)) continue;
      if (!out[code] || asOf > out[code].asOf) out[code] = { value: Math.round(value), asOf };
    }
  }
  return out;
}

export function buildTreasuryCsvUrl(year: number): string {
  return `${TREASURY_BASE}/${year}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${year}&page&_format=csv`;
}

/** Último "5 Yr" del CSV de la curva par (fechas MM/DD/YYYY). */
export function parseTreasury5y(csv: string): DatedValue | null {
  const [header, ...lines] = csv.trim().split(/\r?\n/);
  const cols = header.split(",").map((c) => c.replace(/"/g, "").trim());
  const dateCol = cols.indexOf("Date");
  const col = cols.indexOf("5 Yr");
  if (dateCol < 0 || col < 0) return null;
  let latest: DatedValue | null = null;
  for (const line of lines) {
    const cells = line.split(",").map((c) => c.replace(/"/g, "").trim());
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(cells[dateCol] ?? "");
    const value = Number.parseFloat(cells[col] ?? "");
    if (!m || !(value > 0 && value < 25)) continue;
    const asOf = `${m[3]}-${m[1]}-${m[2]}`;
    if (!latest || asOf > latest.asOf) latest = { value, asOf };
  }
  return latest;
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { "User-Agent": "TURBONOS/1.0" },
    next: { revalidate: EM_LIVE_REVALIDATE_SEC },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`${new URL(url).hostname} respondió HTTP ${res.status}`);
  return res.text();
}

async function fetchTreasury5y(year: number): Promise<DatedValue | null> {
  const current = parseTreasury5y(await fetchText(buildTreasuryCsvUrl(year)));
  // Los primeros días de enero el archivo del año todavía no tiene ruedas.
  return current ?? parseTreasury5y(await fetchText(buildTreasuryCsvUrl(year - 1)));
}

export async function fetchEmLiveData(todayISO: string): Promise<EmLiveData> {
  const [embig, ust5y] = await Promise.allSettled([
    fetchText(buildBcrpEmbigUrl(todayISO)).then(parseBcrpEmbig),
    fetchTreasury5y(Number(todayISO.slice(0, 4))),
  ]);
  if (embig.status === "rejected") console.warn("[/api/em-comparables] EMBIG:", String(embig.reason));
  if (ust5y.status === "rejected") console.warn("[/api/em-comparables] Treasury:", String(ust5y.reason));
  return {
    updatedAt: new Date().toISOString(),
    embig: embig.status === "fulfilled" ? embig.value : {},
    ust5y: ust5y.status === "fulfilled" ? ust5y.value : null,
  };
}
