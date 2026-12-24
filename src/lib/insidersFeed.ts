import { isValidIsoDate } from "@/lib/catalogValidation";
import type { InsiderIssuer, InsidersApiResponse, InsiderTrade } from "@/types/insiders";

/**
 * Compras y ventas de directores, ejecutivos y grandes accionistas de empresas argentinas que
 * cotizan en EE.UU. Las lee de los Form 4 de la SEC el proyecto Insider Intelligence, que publica
 * este archivo cada día hábil. Allá los formularios corregidos reemplazan al original y los precios en pesos
 * quedan sin monto en dólares: acá solo se valida, se filtra y se achica.
 */
export const INSIDERS_URL = "https://insider-intelligence-gules.vercel.app/data/argentina.json";
export const INSIDERS_REVALIDATE_SEC = 1800;
const SCHEMA_VERSION = 1;
const SEC_ORIGIN = "https://www.sec.gov/";

const ROLE_LABEL: Record<string, string> = {
  Director: "Director",
  Officer: "Ejecutivo",
  "10% Owner": "Accionista +10%",
};

/** Ningún papel de la lista se acerca: MercadoLibre, el más caro, ronda los US$ 1.500. */
const MAX_PLAUSIBLE_PRICE_USD = 10_000;

/**
 * El punto de miles cargado como decimal: el 04/12/2026 una compra de 319.031 ADR de Loma Negra se
 * presentó como 319,031 a US$ 90.900, y sumaba US$ 29 M. No se corrige acá: se marca y no suma.
 * Los decimales en la cantidad no alcanzan para sospechar: hay compras reales de fracciones de MELI.
 */
const looksMistyped = (price: number, currency: string) => currency === "USD" && price >= MAX_PLAUSIBLE_PRICE_USD;

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const isPositive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter(isText) : []);

function parseRoles(row: Json): string[] {
  // "See Remarks" manda a leer una nota: no es un cargo.
  const titles = texts(row.officer_titles).filter((t) => !/^see remarks$/i.test(t.trim()));
  return texts(row.roles).flatMap((role) =>
    role === "Officer" && titles.length > 0 ? titles : [ROLE_LABEL[role] ?? role]
  );
}

/** null si le falta algo de lo que se muestra. */
export function parseInsiderTrade(row: Json): InsiderTrade | null {
  const { row_key, ticker, company, owner_cik, owner_name, transaction_date, filing_date, security_title, sec_url } = row;
  if (!isText(row_key) || !isText(ticker) || !isText(company) || !isText(owner_cik) || !isText(owner_name)) return null;
  if (!isText(transaction_date) || !isValidIsoDate(transaction_date)) return null;
  if (!isText(filing_date) || !isValidIsoDate(filing_date)) return null;
  if (!isText(security_title) || !isPositive(row.shares) || !isPositive(row.price)) return null;
  if (row.price_currency !== "USD" && row.price_currency !== "ARS") return null;
  if (!isText(sec_url) || !sec_url.startsWith(SEC_ORIGIN)) return null;
  const valueUsd = isPositive(row.value_usd) ? row.value_usd : null;
  if (row.price_currency === "USD" && valueUsd === null) return null;
  const isSuspect = looksMistyped(row.price, row.price_currency);
  return {
    id: row_key,
    ticker,
    company,
    personId: owner_cik,
    person: owner_name,
    roles: parseRoles(row),
    side: row.transaction_code === "P" ? "COMPRA" : "VENTA",
    tradeDate: transaction_date,
    filingDate: filing_date,
    securityKind: /american depositary|\bADSs?\b|\bADRs?\b/i.test(security_title) ? "ADR" : "ACCION",
    securityTitle: security_title,
    shares: row.shares,
    price: row.price,
    priceCurrency: row.price_currency,
    valueUsd: row.price_currency === "USD" && !isSuspect ? valueUsd : null,
    isSuspect,
    isAmended: row.is_amended_4a === true,
    isPlanned: row.is_10b5_1 === true,
    secUrl: sec_url,
  };
}

/** Lanza si el archivo no es el que se espera: es preferible la última lectura buena. */
export function parseInsiders(body: unknown): Omit<InsidersApiResponse, "source"> {
  if (!isRecord(body)) throw new Error("no es un objeto JSON");
  if (body.schema_version !== SCHEMA_VERSION) throw new Error(`schema_version ${String(body.schema_version)}`);
  if (body.status !== "ok") throw new Error(`status ${String(body.status)}`);
  const { generated_at_utc, window_start, window_end, transactions, watchlist } = body;
  if (!isText(generated_at_utc) || Number.isNaN(Date.parse(generated_at_utc))) throw new Error("sin fecha de lectura");
  if (!isText(window_start) || !isValidIsoDate(window_start) || !isText(window_end) || !isValidIsoDate(window_end)) {
    throw new Error("sin período");
  }
  if (!Array.isArray(transactions) || !Array.isArray(watchlist)) throw new Error("sin operaciones o sin empresas");

  // P y S son compra y venta. El resto son premios en acciones, impuestos, donaciones y conversiones.
  const market = transactions.filter((t) => isRecord(t) && (t.transaction_code === "P" || t.transaction_code === "S"));
  const trades = market.map((t) => parseInsiderTrade(t as Json)).filter((t) => t !== null);
  if (market.length > 0 && trades.length === 0) throw new Error("ninguna operación tiene el formato esperado");

  const issuers = watchlist.flatMap((w): InsiderIssuer[] =>
    isRecord(w) && isText(w.ticker) && isText(w.display_name) && typeof w.n_form4_filings === "number"
      ? [{ ticker: w.ticker, company: w.display_name, filings: w.n_form4_filings }]
      : []
  );
  return {
    generatedAt: generated_at_utc,
    windowStart: window_start,
    windowEnd: window_end,
    issuers,
    trades,
    discarded: market.length - trades.length,
  };
}

/** Última lectura buena de esta instancia. La caché de Next cubre las caídas; esto, un archivo mal armado. */
let lastGood: Omit<InsidersApiResponse, "source"> | null = null;

/** null si la fuente falla y todavía no hubo ninguna lectura buena. */
export async function fetchInsiders(): Promise<InsidersApiResponse | null> {
  try {
    const res = await fetch(INSIDERS_URL, {
      headers: { Accept: "application/json", "User-Agent": "TURBONOS/1.0" },
      next: { revalidate: INSIDERS_REVALIDATE_SEC },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    lastGood = parseInsiders(await res.json());
    if (lastGood.discarded > 0) console.warn(`[/api/insiders-ar] ${lastGood.discarded} operaciones incompletas`);
    return { source: "vivo", ...lastGood };
  } catch (err) {
    console.warn("[/api/insiders-ar]", String(err));
    return lastGood && { source: "guardado", ...lastGood };
  }
}
