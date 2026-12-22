import type { DatedValue, EmLiveData } from "@/types/turbonos";
import { isValidIsoDate } from "@/lib/catalogValidation";

/**
 * EMBIG diario del BCRP (API pública, sin credenciales) para los comparables EM. Son datos de
 * cierre: se consultan cada 6 horas. Lo que falla no se informa y el panel usa el último valor
 * fechado del JSON. El Treasury sale de src/lib/ustCurve.ts, como en el resto de la app.
 */
export const EM_LIVE_REVALIDATE_SEC = 6 * 3600;

const BCRP_BASE = "https://estadisticas.bcrp.gob.pe/estadisticas/series/api";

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

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { "User-Agent": "TURBONOS/1.0" },
    next: { revalidate: EM_LIVE_REVALIDATE_SEC },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`${new URL(url).hostname} respondió HTTP ${res.status}`);
  return res.text();
}

export async function fetchEmLiveData(todayISO: string): Promise<EmLiveData> {
  let embig: EmLiveData["embig"] = {};
  try {
    embig = parseBcrpEmbig(await fetchText(buildBcrpEmbigUrl(todayISO)));
  } catch (err) {
    console.warn("[/api/em-comparables] EMBIG:", String(err));
  }
  return { updatedAt: new Date().toISOString(), embig };
}
