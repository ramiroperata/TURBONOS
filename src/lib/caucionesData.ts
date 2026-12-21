import type { CaucionRates } from "@/types/turbonos";

/** Cauciones de Data912: fetch y parseo compartidos por /api/market-extra y /api/cron/snapshot. */
export const DATA912_CAUCIONES_URL = "https://data912.com/live/cauciones";

export interface RawCaucionRow {
  days_to_maturity?: number | string | null;
  tna?: number | string | null;
  c?: number | string | null;
}

/** Tasas por plazo tal como las informa la fuente (null = plazo sin dato). */
export interface ObservedCaucionRates {
  d1: number | null;
  d7: number | null;
  d30: number | null;
}

function posOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** 1 día incluye hasta 3 corridos: la caución más corta de un viernes vence el lunes. */
export function parseCaucionRates(rows: unknown): ObservedCaucionRates {
  const out: ObservedCaucionRates = { d1: null, d7: null, d30: null };
  if (!Array.isArray(rows)) return out;
  for (const r of rows as Array<RawCaucionRow | null>) {
    const days = posOrNull(r?.days_to_maturity);
    const rate = posOrNull(r?.tna) ?? posOrNull(r?.c);
    if (days === null || rate === null || rate > 250) continue;
    if (days <= 3 && out.d1 === null) out.d1 = rate;
    else if (days >= 5 && days <= 10 && out.d7 === null) out.d7 = rate;
    else if (days >= 25 && days <= 35 && out.d30 === null) out.d30 = rate;
  }
  return out;
}

/** Tasas para mostrar: completa plazos faltantes con vecinos y, sin datos, estima desde TAMAR. */
export function buildCaucionRates(rows: unknown, fallbackTna: number): CaucionRates {
  const { d1, d7, d30 } = parseCaucionRates(rows);
  if (d1 !== null || d7 !== null || d30 !== null) {
    return {
      d1Tna: d1 ?? d7,
      d7Tna: d7 ?? d1,
      d30Tna: d30 ?? d7 ?? d1,
      source: "data912",
    };
  }

  // Fallback conservador estimado desde TAMAR - 3,0 / 2,4 / 1,8 pp
  return {
    d1Tna: Number(Math.max(12, fallbackTna - 3.0).toFixed(2)),
    d7Tna: Number(Math.max(12, fallbackTna - 2.4).toFixed(2)),
    d30Tna: Number(Math.max(12, fallbackTna - 1.8).toFixed(2)),
    source: "estimated",
  };
}

export async function fetchCaucionRows(
  init: RequestInit & { next?: { revalidate?: number } },
  timeoutMs = 6000
): Promise<unknown> {
  const res = await fetch(DATA912_CAUCIONES_URL, {
    headers: { Accept: "application/json", "User-Agent": "TURBONOS/1.0" },
    signal: AbortSignal.timeout(timeoutMs),
    ...init,
  });
  if (!res.ok) throw new Error(`${DATA912_CAUCIONES_URL} HTTP ${res.status}`);
  return res.json();
}

/**
 * TNA de caución a 1 día realmente observada, para guardar en el histórico: sin
 * estimaciones ni plazos vecinos. Nunca lanza: ante cualquier falla devuelve null.
 */
export async function fetchCaucion1dTna(timeoutMs = 5000): Promise<number | null> {
  try {
    return parseCaucionRates(await fetchCaucionRows({ cache: "no-store" }, timeoutMs)).d1;
  } catch {
    return null;
  }
}
