import type {
  MarketQuote,
  QuoteQuality,
  QuoteQualityFamily,
  QuoteQualityStatus,
} from "@/types/turbonos";
import type { MarketSessionAR } from "@/lib/calendarAR";

/**
 * Con la rueda cerrada, spread desde el que el promedio de puntas deja de servir como precio:
 * a partir de 2% puede quedar a más de 1% de cualquiera de las dos.
 */
export const CLOSED_BOOK_MAX_SPREAD = 0.02;

/** Spread sobre el promedio de puntas, en fracción (0,02 = 2%). */
const relativeSpread = (bid: number, ask: number) => (ask - bid) / ((ask + bid) / 2);

/**
 * Mid de una cotización, criterio único para todas las rutas.
 *
 * - Libro sano (bid ≤ ask): promedio de puntas.
 * - Rueda cerrada y puntas a más de 2%: el último operado. Al cierre se retiran las órdenes y
 *   quedan puntas sueltas (AL29C el 23/12/2026: 51 y 63,5, con último en 51,05), y su promedio
 *   no es un precio que haya existido. Si el último quedó fuera de las puntas, vale la más cercana.
 * - Libro cruzado (bid > ask, cualquier magnitud): las puntas no son simultáneas
 *   o una quedó vieja; el promedio no es un precio operable, se usa el último.
 *   (Antes algunas rutas toleraban hasta 5% de cruce y otras no lo controlaban.)
 * - Una sola punta: último operado si existe; si no, la punta disponible.
 */
export function computeQuoteMid(
  bid: number | null,
  ask: number | null,
  last: number | null,
  session: MarketSessionAR
): number | null {
  if (bid !== null && ask !== null) {
    if (bid > ask) return last ?? null;
    if (session === "CLOSED" && last !== null && relativeSpread(bid, ask) > CLOSED_BOOK_MAX_SPREAD) {
      return Math.min(ask, Math.max(bid, last));
    }
    return Number(((bid + ask) / 2).toFixed(4));
  }
  return last ?? ask ?? bid ?? null;
}

/** Libro completo y sano: las dos puntas y sin cruzar. */
export function hasTwoSidedBook(q: { bid: number | null; ask: number | null } | null | undefined): boolean {
  return !!q && q.bid !== null && q.ask !== null && q.bid > 0 && q.bid < q.ask;
}

/** El precio de referencia no es el promedio de las puntas sino el último operado (rueda cerrada). */
export function isMidFromLast(
  q: { bid: number | null; ask: number | null; mid: number | null } | null | undefined
): boolean {
  if (!q || !hasTwoSidedBook(q) || q.mid === null) return false;
  // Dos diezmilésimas cubren el redondeo a cuatro decimales de cada precio.
  return Math.abs(q.mid - (q.bid! + q.ask!) / 2) > 0.0002;
}

// ---------------------------------------------------------------------------
// Calidad de cotizaciones (QuoteQuality)
// ---------------------------------------------------------------------------

/** Spread bid-ask máximo antes de marcar WIDE, por familia. */
export function maxSpreadForFamily(family: QuoteQualityFamily | null | undefined): number {
  switch (family) {
    case "FIXED":
    case "HARD_DOLLAR":
      return 0.015;
    case "CER":
    case "TAMAR":
    case "DUAL_CER_TAMAR":
    case "DUAL_TAMAR_DL":
    case "DOLLAR_LINKED":
    case "BOPREAL":
      return 0.025;
    default:
      return 0.035;
  }
}

/** Escala del spread en el peso: con 50 pb el peso por spread es 0,5. */
export const QUOTE_SPREAD_SCALE = 0.005;
/** Con spread mayor a 8% la cotización no calibra curvas. */
export const QUOTE_SPREAD_HARD_CUT = 0.08;
/** Volumen nominal de referencia: a partir de este volumen el factor de volumen es 1. */
export const QUOTE_VOLUME_REF = 1_000_000;
/** Antigüedad máxima de una cotización con rueda abierta. */
export const QUOTE_STALE_AFTER_MS = 15 * 60 * 1000;

export interface AssessQuoteQualityOptions {
  /** Epoch ms de referencia para el timestamp de la cotización (default: Date.now()). */
  nowMs?: number;
  volumeRef?: number;
  staleAfterMs?: number;
}

const pos = (x: number | null | undefined): x is number =>
  typeof x === "number" && Number.isFinite(x) && x > 0;

function timestampMs(ts: number | string | null | undefined): number | null {
  if (ts === null || ts === undefined) return null;
  const ms = typeof ts === "number" ? ts : Date.parse(ts);
  return Number.isFinite(ms) ? ms : null;
}

const pctText = (x: number) =>
  `${(x * 100).toLocaleString("es-AR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;

/**
 * Peso por libro y volumen: w = 1 / (1 + (s / s0)²) · f_vol, con f_vol = min(1, √(V / Vref))
 * si hay volumen informado y 0,5 si no. Corte duro: spread > 8% ⇒ 0.
 */
export function quoteCurveWeight(
  spreadPct: number,
  volume: number | null | undefined,
  volumeRef = QUOTE_VOLUME_REF
): number {
  if (!(spreadPct >= 0) || spreadPct > QUOTE_SPREAD_HARD_CUT) return 0;
  const spreadFactor = 1 / (1 + Math.pow(spreadPct / QUOTE_SPREAD_SCALE, 2));
  const volFactor = pos(volume) ? Math.min(1, Math.sqrt(volume / Math.max(1, volumeRef))) : 0.5;
  return Math.min(1, Math.max(0, spreadFactor * volFactor));
}

function result(
  status: QuoteQualityStatus,
  bidAskSpreadPct: number | null,
  curveWeight: number,
  reason: string
): QuoteQuality {
  const w = Number.isFinite(curveWeight) ? Math.min(1, Math.max(0, curveWeight)) : 0;
  return { status, bidAskSpreadPct, curveWeight: w, excludedFromCurve: w === 0, reason };
}

/**
 * Clasifica una cotización y le asigna el peso con el que entra a las curvas.
 * Con rueda cerrada no se marca STALE: el precio es de cierre (CLOSED_REF).
 */
export function assessQuoteQuality(
  quote: MarketQuote | null | undefined,
  family: QuoteQualityFamily | null | undefined,
  marketSession: MarketSessionAR,
  options: AssessQuoteQualityOptions = {}
): QuoteQuality {
  const volumeRef = options.volumeRef ?? QUOTE_VOLUME_REF;
  if (!quote) return result("MISSING", null, 0, "Sin precio");
  const { bid, ask, last, mid, volume } = quote;
  const hasBid = pos(bid);
  const hasAsk = pos(ask);
  if (!hasBid && !hasAsk && !pos(last) && !pos(mid)) return result("MISSING", null, 0, "Sin precio");

  if (hasBid && hasAsk && bid >= ask) {
    return result("CROSSED", null, 0, "Libro cruzado (bid ≥ ask): se usa el último operado");
  }

  const twoSided = hasBid && hasAsk;
  const spread = twoSided ? relativeSpread(bid, ask) : null;
  const maxSpread = maxSpreadForFamily(family);

  if (marketSession === "CLOSED") {
    if (!pos(mid) && !pos(last) && !twoSided) {
      return result("MISSING", spread, 0, "Rueda cerrada y sin precio de referencia");
    }
    const bookWeight = spread !== null ? quoteCurveWeight(spread, volume, volumeRef) : 0;
    const w = bookWeight > 0 ? Math.max(0.5, 0.75 * bookWeight) : 0.5;
    return result(
      "CLOSED_REF",
      spread,
      w,
      spread === null
        ? "Rueda cerrada: precio de cierre"
        : isMidFromLast(quote)
          ? `Rueda cerrada con puntas abiertas (spread ${pctText(spread)}): se usa el último operado`
          : `Rueda cerrada: precio de cierre (spread ${pctText(spread)})`
    );
  }

  if (hasBid !== hasAsk) {
    return result("ONE_SIDED", null, 0, hasBid ? "Solo hay punta compradora" : "Solo hay punta vendedora");
  }

  const tsMs = timestampMs(quote.quoteTimestamp);
  const staleAfter = options.staleAfterMs ?? QUOTE_STALE_AFTER_MS;
  if (tsMs !== null && (options.nowMs ?? Date.now()) - tsMs > staleAfter) {
    return result("STALE", spread, 0, "Cotización vieja (más de 15 min sin actualizar)");
  }
  if (!twoSided || spread === null) {
    return result("STALE", null, 0, volume === 0 ? "Sin volumen ni puntas activas" : "Sin puntas activas: solo último operado");
  }

  const w = quoteCurveWeight(spread, volume, volumeRef);
  if (spread > maxSpread) {
    return result(
      "WIDE",
      spread,
      w,
      `Spread bid-ask amplio (${pctText(spread)}; máximo ${pctText(maxSpread)})${w === 0 ? ": fuera de la curva" : ""}`
    );
  }
  return result("FRESH", spread, w, `Puntas activas (spread ${pctText(spread)})`);
}

/** Diagnóstico por ticker de cotización (pesos, MEP y CCL) para todo el catálogo. */
export function buildQuoteQualityMap(params: {
  quotes: Record<string, MarketQuote>;
  familyByTicker: Record<string, QuoteQualityFamily>;
  marketSession: MarketSessionAR;
  options?: AssessQuoteQualityOptions;
}): Record<string, QuoteQuality> {
  const out: Record<string, QuoteQuality> = {};
  for (const [ticker, family] of Object.entries(params.familyByTicker)) {
    out[ticker] = assessQuoteQuality(params.quotes[ticker], family, params.marketSession, params.options);
  }
  return out;
}

/**
 * Cotizaciones sobre las que no se emite una señal accionable: las de estado no confiable y
 * las de puntas tan abiertas (> 8%) que el punto medio no es un precio que alguien ofrezca.
 */
export function isUnreliableQuote(q: QuoteQuality | null | undefined): boolean {
  return (
    q !== null &&
    q !== undefined &&
    (q.status === "STALE" ||
      q.status === "CROSSED" ||
      q.status === "ONE_SIDED" ||
      q.status === "MISSING" ||
      (q.bidAskSpreadPct !== null && q.bidAskSpreadPct > QUOTE_SPREAD_HARD_CUT))
  );
}
