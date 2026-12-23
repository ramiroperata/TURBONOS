import { FAILSAFE_NODE_WEIGHT } from "@/engine/zeroCurve";
import type {
  BondCatalogItem,
  CurveCalibrationReport,
  MarketQuote,
  PriceMode,
  QuoteQuality,
  QuoteQualityStatus,
} from "@/types/turbonos";

/** LECAP/BONCAP: un único pago (capital capitalizado) al vencimiento. */
export function isZeroCouponFixed(bond: BondCatalogItem): boolean {
  return bond.type === "FIXED" && bond.cashflows.length === 1;
}

/**
 * Precio y peso de liquidez de un bono para ajustar curvas de mercado.
 *
 * - Con libro de dos puntas sano (bid ≤ ask) se usa la punta pedida o el mid (`computeQuoteMid`).
 * - Sin libro, solo se acepta el último si hubo volumen hoy: un `last` sin
 *   operaciones es el cierre de otra rueda y no debe mover la curva.
 * - El peso es el monto operado (VN × precio / 100), crudo: fitYieldCurve ya
 *   le aplica log10 (pasarle un logaritmo lo aplanaba a ~1 para todos).
 */
export function curveSamplePrice(
  quote: MarketQuote | undefined,
  priceMode: PriceMode
): { price: number; weight: number } | null {
  if (!quote) return null;
  const volume = quote.volume !== null && quote.volume !== undefined && quote.volume > 0 ? quote.volume : 0;
  const { bid, ask } = quote;
  const twoSided = bid !== null && ask !== null && bid > 0 && ask > 0 && ask >= bid;
  let price: number | null = null;
  if (twoSided) {
    price = priceMode === "bid" ? bid : priceMode === "ask" ? ask : (quote.mid ?? (bid + ask) / 2);
  } else if (volume > 0 && quote.last !== null && quote.last > 0) {
    price = quote.last;
  }
  if (price === null || !(price > 0)) return null;
  return { price, weight: (volume * price) / 100 };
}

/** Mínimo de LECAP/BONCAP elegibles para no degradar la curva en pesos. */
export const MIN_ARS_CURVE_NODES = 3;
/** Desvío máximo (en puntos de TEA) de un nodo no FRESH contra la interpolación de sus vecinos. */
export const CURVE_OUTLIER_THRESHOLD_PCT = 5;
const RELAXABLE_STATUSES: ReadonlySet<QuoteQualityStatus> = new Set(["WIDE", "CLOSED_REF", "ONE_SIDED"]);

export interface CurveNodeCandidate {
  ticker: string;
  x: number;
  y: number;
  weight?: number;
  quality?: QuoteQuality;
}

/** "TAMAR fwd + 143 pb", con el signo de la prima efectiva. */
export function formatTamarPlusSpread(spreadBps: number): string {
  return `TAMAR fwd ${spreadBps >= 0 ? "+" : "−"} ${Math.round(Math.abs(spreadBps))} pb`;
}

const fmtBps = (pp: number) => `${Math.round(Math.abs(pp) * 100)} pb`;

/**
 * Selecciona los nodos de una curva por calidad de cotización:
 * 1. Excluye curveWeight = 0 (sin diagnóstico el nodo pesa 1).
 * 2. Excluye un nodo no FRESH que se desvía más de 500 pb de la interpolación lineal
 *    de sus dos vecinos inmediatos.
 * 3. Failsafe: con menos de minNodes elegibles reingresan los WIDE / CLOSED_REF /
 *    ONE_SIDED excluidos por peso, con peso 0,25, y la curva queda DEGRADED.
 */
export function selectCurveNodes(
  candidates: CurveNodeCandidate[],
  minNodes: number
): {
  nodes: Array<{ ticker: string; x: number; y: number; weight?: number; qualityWeight: number }>;
  report: CurveCalibrationReport;
} {
  const excludedTickers: Array<{ ticker: string; reason: string }> = [];
  const qOf = (c: CurveNodeCandidate) => (c.quality ? c.quality.curveWeight : 1);
  const sorted = [...candidates].sort((a, b) => a.x - b.x);
  const eligible = sorted.filter((c) => qOf(c) > 0);
  const zeroWeight = sorted.filter((c) => qOf(c) <= 0);

  const outliers = new Set<string>();
  for (let i = 1; i < eligible.length - 1; i++) {
    const prev = eligible[i - 1];
    const next = eligible[i + 1];
    const cur = eligible[i];
    if (next.x === prev.x) continue;
    const interp = prev.y + ((next.y - prev.y) * (cur.x - prev.x)) / (next.x - prev.x);
    const dev = cur.y - interp;
    const status = cur.quality?.status ?? "FRESH";
    if (Math.abs(dev) > CURVE_OUTLIER_THRESHOLD_PCT && status !== "FRESH") {
      outliers.add(cur.ticker);
      excludedTickers.push({
        ticker: cur.ticker,
        reason: `Desvío de ${fmtBps(dev)} contra sus vecinos con cotización ${status}`,
      });
    }
  }
  const kept = eligible.filter((c) => !outliers.has(c.ticker));
  let degraded = kept.length < minNodes;
  const nodes = kept.map((c) => ({ ticker: c.ticker, x: c.x, y: c.y, weight: c.weight, qualityWeight: qOf(c) }));
  for (const c of zeroWeight) {
    const status = c.quality?.status;
    if (degraded && status !== undefined && RELAXABLE_STATUSES.has(status)) {
      nodes.push({ ticker: c.ticker, x: c.x, y: c.y, weight: c.weight, qualityWeight: FAILSAFE_NODE_WEIGHT });
    } else {
      excludedTickers.push({
        ticker: c.ticker,
        reason: c.quality?.reason ?? "Peso de calibración 0",
      });
    }
  }
  if (nodes.length < minNodes) degraded = true;
  nodes.sort((a, b) => a.x - b.x);
  return {
    nodes,
    report: {
      calibrationQuality: degraded ? "DEGRADED" : "OK",
      usedTickers: nodes.map((n) => n.ticker),
      excludedTickers,
    },
  };
}
