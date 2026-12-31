/**
 * Presentaciones recientes ante la SEC (EDGAR) para un CIK dado. Solo servidor: lee `SEC_USER_AGENT`
 * desde variables de entorno para cumplir la política de acceso justo de la SEC y cachea la última
 * lectura buena en memoria ante caídas o cambios de formato.
 */
import { parseSecFilings } from "@/engine/portfolio/corporateRadar";
import { submissionsUrl } from "@/lib/equity/secFacts";
import type { SecFilingItem } from "@/types/corporateRadar";

export const SEC_FILINGS_REVALIDATE_SEC = 1800;
const TIMEOUT_MS = 8_000;

const getSecUserAgent = () =>
  process.env.SEC_USER_AGENT?.trim() || "TURBONOS/1.0 (+https://turbonos.vercel.app; contacto@turbonos.app)";

/** Página pública del emisor en EDGAR. */
export const secCompanyPageUrl = (cik: number): string =>
  `https://www.sec.gov/edgar/browse/?CIK=${String(cik).padStart(10, "0")}`;

export interface SecFilingsRead {
  filings: SecFilingItem[];
  readAt: string;
  isStored: boolean;
  url: string;
}

const lastGood = new Map<number, { filings: SecFilingItem[]; readAt: string; sinceISO: string }>();

/** null si la SEC falla o cambia el formato y no hubo ninguna lectura buena previa para ese CIK. */
export async function loadSecFilings(cik: number, sinceISO: string): Promise<SecFilingsRead | null> {
  if (!Number.isInteger(cik) || cik <= 0) return null;
  const pageUrl = secCompanyPageUrl(cik);
  try {
    const res = await fetch(submissionsUrl(cik), {
      headers: {
        Accept: "application/json",
        "User-Agent": getSecUserAgent(),
      },
      next: { revalidate: SEC_FILINGS_REVALIDATE_SEC },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const filings = parseSecFilings(await res.json(), cik, sinceISO);
    const readAt = new Date().toISOString();
    lastGood.set(cik, { filings, readAt, sinceISO });
    return { filings, readAt, isStored: false, url: pageUrl };
  } catch (err) {
    console.warn(`[portfolio/sec-filings] CIK ${cik}:`, String(err));
    const saved = lastGood.get(cik);
    if (!saved) return null;
    return {
      filings: saved.filings.filter((f) => f.filedDate >= sinceISO),
      readAt: saved.readAt,
      isStored: true,
      url: pageUrl,
    };
  }
}
