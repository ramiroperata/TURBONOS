import type {
  BondCatalogItem,
  BondValuation,
  HistoricalPoint,
  MarketQuote,
} from "@/types/turbonos";
import { hasTwoSidedBook, isUnreliableQuote } from "@/lib/quoteMid";
import { priceChangeAtYield } from "./dcfEngine";

/**
 * Señales de mesa para soberanos hard dollar:
 * - Fallback de cotización Cable (especie C) cuando el feed no la trae.
 * - Spread de legislación Ley NY vs Ley ARG: señal y percentil sobre el spread de TIR (pb);
 *   el % de precio se informa pero no decide (escala con la duration).
 * - Ratios de precio vs ratios de paridad entre nodos de la curva.
 * - Dispersión de MEP / CCL implícito por especie.
 * - Compresión a TIR objetivo.
 */

function refPrice(q: MarketQuote | undefined | null): number | null {
  if (!q) return null;
  if (q.last !== null && q.last > 0) return q.last;
  if (q.mid !== null && q.mid > 0) return q.mid;
  if (q.bid !== null && q.ask !== null && q.bid > 0 && q.ask > 0) return (q.bid + q.ask) / 2;
  return null;
}

function hasAnyPrice(q: MarketQuote | undefined | null): boolean {
  if (!q) return false;
  return [q.last, q.mid, q.bid, q.ask].some((x) => x !== null && x !== undefined && x > 0);
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[m - 1] + s[m]) / 2 : s[m];
}

/**
 * Ratio C/D de referencia (precio Cable / precio MEP) tomado del par más líquido (AL30, luego GD30).
 * Equivale a MEP / CCL, es decir 1 / (1 + canje).
 */
export function referenceCableToMepRatio(
  quotes: Record<string, MarketQuote>
): number | null {
  for (const [d, c] of [
    ["AL30D", "AL30C"],
    ["GD30D", "GD30C"],
  ]) {
    const pd = refPrice(quotes[d]);
    const pc = refPrice(quotes[c]);
    if (pd !== null && pc !== null && pd > 0) {
      const r = pc / pd;
      if (r > 0.8 && r < 1.1) return r;
    }
  }
  return null;
}

/**
 * Completa la especie C de cada bono USD cuando el feed no trae precio, derivándola de la especie D
 * por el canje de referencia. Las especies C secundarias operan muy poco (ej. AL35C, AN29C), y sin
 * este fallback la vista en Cable quedaría con huecos. La cotización derivada se marca `isDerived`.
 */
export function withCableFallbackQuotes(
  quotes: Record<string, MarketQuote>,
  catalog: BondCatalogItem[]
): Record<string, MarketQuote> {
  const ratio = referenceCableToMepRatio(quotes);
  if (ratio === null) return quotes;
  let out: Record<string, MarketQuote> | null = null;
  for (const bond of catalog) {
    if (bond.type !== "HARD_DOLLAR" && bond.type !== "BOPREAL") continue;
    if (!bond.tickerCCL || !bond.tickerMEP) continue;
    if (hasAnyPrice(quotes[bond.tickerCCL])) continue;
    const qd = quotes[bond.tickerMEP];
    if (!hasAnyPrice(qd)) continue;
    const scale = (x: number | null) => (x !== null && x > 0 ? Number((x * ratio).toFixed(4)) : null);
    if (!out) out = { ...quotes };
    out[bond.tickerCCL] = {
      ticker: bond.tickerCCL,
      bid: scale(qd.bid),
      ask: scale(qd.ask),
      last: scale(qd.last),
      mid: scale(qd.mid),
      bidSize: null,
      askSize: null,
      volume: null,
      pctChange: qd.pctChange ?? null,
      operationsCount: null,
      isDerived: true,
    };
  }
  return out ?? quotes;
}

// ---------------------------------------------------------------------------
// Spread de legislación
// ---------------------------------------------------------------------------

export const LEGISLATION_PAIRS: Array<{ arg: string; ny: string }> = [
  { arg: "AL29", ny: "GD29" },
  { arg: "AL30", ny: "GD30" },
  { arg: "AL35", ny: "GD35" },
  { arg: "AE38", ny: "GD38" },
  { arg: "AL41", ny: "GD41" },
];

/**
 * Umbrales de mesa (spread de TIR Ley ARG − Ley NY, en pb) para el arbitraje de
 * legislación. Antes eran % de precio: con la misma diferencia de riesgo, la prima en
 * precio de un bono corto (AL29/GD29, MD baja) es mucho menor que la de uno largo, así
 * que los cortos casi nunca daban "a Ley ARG" y siempre daban "a Ley NY".
 */
export const LEGISLATION_THRESHOLDS = {
  /** Spread alto: conviene sumar nominales en Ley ARG (vender GD, comprar AL). */
  toArgBps: 150,
  /** Spread bajo: conviene pasar a Ley NY a costo mínimo (vender AL, comprar GD). */
  toNyBps: 50,
};

export type LegislationSignal = "to_arg" | "to_ny" | "neutral";

export interface LegislationSpreadRow {
  arg: string;
  ny: string;
  argPrice: number;
  nyPrice: number;
  /** (P_NY / P_ARG − 1) × 100. Prima que se paga por Ley NY. */
  priceSpreadPct: number;
  /** TIR AL − TIR GD en pb (TEA). */
  tirSpreadBps: number | null;
  /** Percentil del spread de TIR actual contra la historia real (0–100). null sin 20 ruedas reales. */
  percentile: number | null;
  historyPoints: number;
  signal: LegislationSignal;
  /**
   * Ganancia de nominales del swap sugerido, neta de costos por punta (en %). Vende a la
   * punta compradora y compra a la vendedora; sin libro completo usa el precio de referencia.
   */
  nominalGainPct: number | null;
  /** Alguna de las dos patas no tiene un precio operable: el spread es informativo. */
  isUnreliable: boolean;
}

/** Precio al que se puede vender (bid) o comprar (ask); sin libro sano, el de referencia. */
function executablePrice(v: BondValuation, side: "sell" | "buy"): number | null {
  if (v.quote && hasTwoSidedBook(v.quote)) return side === "sell" ? v.quote.bid : v.quote.ask;
  return v.marketPrice;
}

/**
 * Ganancia de nominales al vender `sellPrice` y comprar `buyPrice` pagando `costPerLegPct` en cada punta.
 * Fórmula del canje neto: VN_B / VN_A − 1 = P_A·(1−c) / (P_B·(1+c)) − 1.
 */
export function netNominalSwapGainPct(
  sellPrice: number,
  buyPrice: number,
  costPerLegPct: number
): number | null {
  if (!(sellPrice > 0) || !(buyPrice > 0)) return null;
  const c = Math.max(0, costPerLegPct) / 100;
  return ((sellPrice * (1 - c)) / (buyPrice * (1 + c)) - 1) * 100;
}

function realYieldSeries(series: HistoricalPoint[] | undefined): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of series ?? []) {
    if (p.isReal === false) continue;
    if (p.yieldPct !== null && Number.isFinite(p.yieldPct)) out.set(p.date, p.yieldPct);
  }
  return out;
}

export function computeLegislationSpreads(params: {
  valuations: BondValuation[];
  seriesByTicker?: Record<string, HistoricalPoint[]>;
  costPerLegPct?: number;
  thresholds?: { toArgBps: number; toNyBps: number };
}): LegislationSpreadRow[] {
  const {
    valuations,
    seriesByTicker,
    costPerLegPct = 0.25,
    thresholds = LEGISLATION_THRESHOLDS,
  } = params;
  const byTicker = new Map(valuations.map((v) => [v.bond.ticker, v]));
  const rows: LegislationSpreadRow[] = [];

  for (const { arg, ny } of LEGISLATION_PAIRS) {
    const a = byTicker.get(arg);
    const n = byTicker.get(ny);
    if (!a || !n || a.isAnomalousQuote || n.isAnomalousQuote) continue;
    const pa = a.marketPrice;
    const pn = n.marketPrice;
    if (pa === null || pn === null || !(pa > 0) || !(pn > 0)) continue;

    const priceSpreadPct = (pn / pa - 1) * 100;
    const tirSpreadBps =
      a.impliedTEA !== null && n.impliedTEA !== null
        ? (a.impliedTEA - n.impliedTEA) * 100
        : null;

    // Percentil del spread de TIR contra historia real (fechas con TIR en ambos bonos).
    const sa = realYieldSeries(seriesByTicker?.[arg]);
    const sn = realYieldSeries(seriesByTicker?.[ny]);
    const hist: number[] = [];
    for (const [date, yA] of sa) {
      const yN = sn.get(date);
      if (yN !== undefined) hist.push((yA - yN) * 100);
    }
    const percentile =
      hist.length >= 20 && tirSpreadBps !== null
        ? (hist.filter((x) => x < tirSpreadBps).length / hist.length) * 100
        : null;

    const isUnreliable = isUnreliableQuote(a.quoteQuality) || isUnreliableQuote(n.quoteQuality);
    const signal: LegislationSignal =
      tirSpreadBps === null
        ? "neutral"
        : tirSpreadBps >= thresholds.toArgBps
          ? "to_arg"
          : tirSpreadBps <= thresholds.toNyBps
            ? "to_ny"
            : "neutral";

    const nominalGainPct =
      signal === "to_ny"
        ? netNominalSwapGainPct(executablePrice(a, "sell") ?? pa, executablePrice(n, "buy") ?? pn, costPerLegPct)
        : netNominalSwapGainPct(executablePrice(n, "sell") ?? pn, executablePrice(a, "buy") ?? pa, costPerLegPct);

    rows.push({
      arg,
      ny,
      argPrice: pa,
      nyPrice: pn,
      priceSpreadPct,
      tirSpreadBps,
      percentile,
      historyPoints: hist.length,
      signal,
      nominalGainPct,
      isUnreliable,
    });
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Ratios de precio vs paridad
// ---------------------------------------------------------------------------

export const PARITY_RATIO_PAIRS: Array<[string, string]> = [
  ["AL29", "AL30"],
  ["GD30", "GD35"],
  ["AL30", "GD35"],
  ["GD30", "GD41"],
  ["AL30", "AL35"],
  ["GD35", "GD46"],
];

export interface ParityRatioRow {
  a: string;
  b: string;
  priceRatio: number;
  parityRatio: number;
  parityA: number;
  parityB: number;
  /** (ratio paridad / ratio precio − 1) × 100: cuánto engaña mirar solo precios. */
  distortionPct: number;
}

/**
 * En bonos amortizables el ratio de precios engaña: un bono que ya devolvió capital parece "barato".
 * El ratio de paridades corrige por valor residual + intereses corridos.
 */
export function computeParityRatios(valuations: BondValuation[]): ParityRatioRow[] {
  const byTicker = new Map(valuations.map((v) => [v.bond.ticker, v]));
  const rows: ParityRatioRow[] = [];
  for (const [ta, tb] of PARITY_RATIO_PAIRS) {
    const a = byTicker.get(ta);
    const b = byTicker.get(tb);
    if (!a || !b) continue;
    if (
      a.marketPrice === null ||
      b.marketPrice === null ||
      a.parityPct === null ||
      b.parityPct === null ||
      !(a.marketPrice > 0) ||
      !(b.marketPrice > 0) ||
      !(a.parityPct > 0) ||
      !(b.parityPct > 0)
    ) {
      continue;
    }
    const priceRatio = a.marketPrice / b.marketPrice;
    const parityRatio = a.parityPct / b.parityPct;
    rows.push({
      a: ta,
      b: tb,
      priceRatio,
      parityRatio,
      parityA: a.parityPct,
      parityB: b.parityPct,
      distortionPct: (parityRatio / priceRatio - 1) * 100,
    });
  }
  return rows;
}

// ---------------------------------------------------------------------------
// MEP / CCL implícito por especie
// ---------------------------------------------------------------------------

export interface ImpliedFxRow {
  ticker: string;
  mep: number | null;
  ccl: number | null;
  /** Desvío vs la mediana (en %). Negativo = dólar más barato por esa especie. */
  mepVsMedianPct: number | null;
  cclVsMedianPct: number | null;
  /** Volumen operado en pesos de la especie ARS (para juzgar si el precio es ejecutable). */
  volumeArs: number | null;
  /** Pesos que se pagan hoy por cada dólar: compra al ask en pesos y vende al bid en D. */
  mepBuy: number | null;
  /** Pesos que se cobran hoy por cada dólar: compra al ask en D y vende al bid en pesos. */
  mepSell: number | null;
}

export interface ImpliedFxDispersion {
  rows: ImpliedFxRow[];
  medianMep: number | null;
  medianCcl: number | null;
  cheapestMep: string | null;
  priciestMep: string | null;
  cheapestCcl: string | null;
  priciestCcl: string | null;
  /** Diferencia entre el MEP más caro y el más barato (en %), a precios de referencia. */
  mepRangePct: number | null;
  /** Especie con el dólar MEP más barato para comprar a puntas reales. */
  bestBuyMep: { ticker: string; mep: number } | null;
  /** Especie que mejor paga el dólar MEP a puntas reales. */
  bestSellMep: { ticker: string; mep: number } | null;
  /** Cuánto se ahorra comprando por la más barata en vez de AL30 (en %), a puntas reales. */
  buySavingVsAl30Pct: number | null;
  /** Resultado bruto de comprar por la más barata y vender por la que mejor paga (en %). */
  roundTripPct: number | null;
}

/**
 * MEP = precio en pesos / precio especie D; CCL = precio en pesos / precio especie C, bono por bono.
 * Comprar dólares por la especie de MEP más bajo y venderlos por la de MEP más alto.
 * Solo usa cotizaciones reales del feed (ignora las derivadas por canje).
 */
export function computeImpliedFxDispersion(
  quotes: Record<string, MarketQuote>,
  catalog: BondCatalogItem[]
): ImpliedFxDispersion {
  const rows: ImpliedFxRow[] = [];
  for (const bond of catalog) {
    if (bond.type !== "HARD_DOLLAR" && bond.type !== "BOPREAL") continue;
    const qArs = quotes[bond.ticker];
    const pArs = refPrice(qArs);
    if (pArs === null) continue;
    const qD = bond.tickerMEP ? quotes[bond.tickerMEP] : undefined;
    const qC = bond.tickerCCL ? quotes[bond.tickerCCL] : undefined;
    const pD = qD && !qD.isDerived ? refPrice(qD) : null;
    const pC = qC && !qC.isDerived ? refPrice(qC) : null;
    const mep = pD !== null && pD > 0 ? pArs / pD : null;
    const ccl = pC !== null && pC > 0 ? pArs / pC : null;
    if (mep === null && ccl === null) continue;
    const volumeArs =
      qArs?.volume !== null && qArs?.volume !== undefined ? (qArs.volume * pArs) / 100 : null;
    const bookArs = hasTwoSidedBook(qArs) ? qArs! : null;
    const bookD = qD && !qD.isDerived && hasTwoSidedBook(qD) ? qD : null;
    rows.push({
      ticker: bond.ticker,
      mep,
      ccl,
      mepVsMedianPct: null,
      cclVsMedianPct: null,
      volumeArs,
      mepBuy: bookArs && bookD ? bookArs.ask! / bookD.bid! : null,
      mepSell: bookArs && bookD ? bookArs.bid! / bookD.ask! : null,
    });
  }

  // Descartar valores absurdos (feeds cruzados o desactualizados): ±15% de la mediana bruta.
  const rawMepMed = median(rows.map((r) => r.mep).filter((x): x is number => x !== null));
  const rawCclMed = median(rows.map((r) => r.ccl).filter((x): x is number => x !== null));
  for (const r of rows) {
    if (r.mep !== null && rawMepMed !== null && Math.abs(r.mep / rawMepMed - 1) > 0.15) r.mep = null;
    if (r.ccl !== null && rawCclMed !== null && Math.abs(r.ccl / rawCclMed - 1) > 0.15) r.ccl = null;
  }
  const clean = rows.filter((r) => r.mep !== null || r.ccl !== null);

  const medianMep = median(clean.map((r) => r.mep).filter((x): x is number => x !== null));
  const medianCcl = median(clean.map((r) => r.ccl).filter((x): x is number => x !== null));
  for (const r of clean) {
    r.mepVsMedianPct = r.mep !== null && medianMep ? (r.mep / medianMep - 1) * 100 : null;
    r.cclVsMedianPct = r.ccl !== null && medianCcl ? (r.ccl / medianCcl - 1) * 100 : null;
  }

  const pick = (key: "mep" | "ccl", dir: 1 | -1): string | null => {
    const withVal = clean.filter((r) => r[key] !== null);
    if (withVal.length < 2) return null;
    return withVal.reduce((best, r) => ((r[key]! - best[key]!) * dir < 0 ? r : best)).ticker;
  };

  const mepVals = clean.map((r) => r.mep).filter((x): x is number => x !== null);
  const mepRangePct =
    mepVals.length >= 2 ? (Math.max(...mepVals) / Math.min(...mepVals) - 1) * 100 : null;

  const buyable = clean.filter((r) => r.mep !== null && r.mepBuy !== null);
  const bestBuy = buyable.length > 0 ? buyable.reduce((b, r) => (r.mepBuy! < b.mepBuy! ? r : b)) : null;
  const sellable = clean.filter((r) => r.mep !== null && r.mepSell !== null);
  const bestSell = sellable.length > 0 ? sellable.reduce((b, r) => (r.mepSell! > b.mepSell! ? r : b)) : null;
  const al30Buy = buyable.find((r) => r.ticker === "AL30")?.mepBuy ?? null;

  return {
    bestBuyMep: bestBuy ? { ticker: bestBuy.ticker, mep: bestBuy.mepBuy! } : null,
    bestSellMep: bestSell ? { ticker: bestSell.ticker, mep: bestSell.mepSell! } : null,
    buySavingVsAl30Pct: bestBuy && al30Buy !== null ? (1 - bestBuy.mepBuy! / al30Buy) * 100 : null,
    roundTripPct: bestBuy && bestSell ? (bestSell.mepSell! / bestBuy.mepBuy! - 1) * 100 : null,
    rows: clean.sort((a, b) => (a.mep ?? Infinity) - (b.mep ?? Infinity)),
    medianMep,
    medianCcl,
    cheapestMep: pick("mep", 1),
    priciestMep: pick("mep", -1),
    cheapestCcl: pick("ccl", 1),
    priciestCcl: pick("ccl", -1),
    mepRangePct,
  };
}

// ---------------------------------------------------------------------------
// Compresión a TIR objetivo
// ---------------------------------------------------------------------------

export interface TargetYieldRow {
  ticker: string;
  quoteTicker: string;
  currentTeaPct: number;
  modifiedDuration: number | null;
  /** Retorno de precio (%) si la TIR TEA va a cada objetivo, en el orden de `targets`. */
  returnsPct: Array<number | null>;
}

/**
 * Retorno de precio (DCF exacto, incluye convexidad) si cada soberano pasa a cotizar a una TIR objetivo.
 * No suma cupones cobrados en el camino: es la ganancia de capital instantánea.
 */
export function computeTargetYieldCompression(
  valuations: BondValuation[],
  targetsTeaPct: number[]
): TargetYieldRow[] {
  return valuations
    .filter(
      (v) =>
        v.bond.type === "HARD_DOLLAR" &&
        !v.isAnomalousQuote &&
        v.impliedTEA !== null &&
        v.marketPrice !== null &&
        v.marketPrice > 0
    )
    .map((v) => ({
      ticker: v.bond.ticker,
      quoteTicker: v.quoteTicker,
      currentTeaPct: v.impliedTEA!,
      modifiedDuration: v.modifiedDuration,
      returnsPct: targetsTeaPct.map((t) =>
        priceChangeAtYield(v.projectedFlows, v.marketPrice!, t)
      ),
    }))
    .sort((a, b) => (a.modifiedDuration ?? 0) - (b.modifiedDuration ?? 0));
}

// ---------------------------------------------------------------------------
// Arbitraje de canje C ↔ D
// ---------------------------------------------------------------------------

export interface CanjeArbitrageRow {
  ticker: string;
  tickerC: string;
  tickerD: string;
  askC: number;
  bidC: number;
  askD: number;
  bidD: number;
  /** Canje implícito en la especie: precio D / precio C − 1 (mid), en %. */
  impliedCanjePct: number;
  /** Comprar C al ask y vender D al bid: dólares locales obtenidos por cada dólar cable (%), neto. */
  cToDNetPct: number;
  /** Comprar D al ask y vender C al bid: dólares cable obtenidos por cada dólar local (%), neto. */
  dToCNetPct: number;
  volumeC: number | null;
  volumeD: number | null;
}

export interface CanjeArbitrageResult {
  rows: CanjeArbitrageRow[];
  bestCToD: CanjeArbitrageRow | null;
  bestDToC: CanjeArbitrageRow | null;
}

/**
 * Arbitraje de canje entre especies C (Cable) y D (MEP) del mismo bono.
 * - C → D: con dólares en el exterior, comprar en C y vender en D. Conviene con canje alto.
 * - D → C: con dólares locales, comprar en D y vender en C. Es el costo de girar al exterior;
 *   conviene cuando el canje está cerca de cero.
 * Usa solo cotizaciones reales (ignora las derivadas) y descuenta costo por punta y de transferencia.
 */
export function computeCanjeArbitrage(params: {
  quotes: Record<string, MarketQuote>;
  catalog: BondCatalogItem[];
  costPerLegPct: number;
  transferCostPct?: number;
}): CanjeArbitrageResult {
  const { quotes, catalog, costPerLegPct, transferCostPct = 0 } = params;
  const c = Math.max(0, costPerLegPct) / 100;
  const t = Math.max(0, transferCostPct) / 100;
  const rows: CanjeArbitrageRow[] = [];

  for (const bond of catalog) {
    if (bond.type !== "HARD_DOLLAR" && bond.type !== "BOPREAL") continue;
    if (!bond.tickerCCL || !bond.tickerMEP) continue;
    const qc = quotes[bond.tickerCCL];
    const qd = quotes[bond.tickerMEP];
    if (!qc || !qd || qc.isDerived || qd.isDerived) continue;
    const askC = qc.ask ?? null;
    const bidC = qc.bid ?? null;
    const askD = qd.ask ?? null;
    const bidD = qd.bid ?? null;
    if (!(askC && bidC && askD && bidD) || askC <= 0 || bidC <= 0 || askD <= 0 || bidD <= 0) continue;
    if (bidC > askC * 1.2 || bidD > askD * 1.2) continue;
    const midC = (askC + bidC) / 2;
    const midD = (askD + bidD) / 2;
    const impliedCanjePct = (midD / midC - 1) * 100;
    if (Math.abs(impliedCanjePct) > 25) continue; // feed cruzado o desactualizado
    const cToDNetPct = ((bidD * (1 - c)) / (askC * (1 + c)) * (1 - t) - 1) * 100;
    const dToCNetPct = ((bidC * (1 - c)) / (askD * (1 + c)) * (1 - t) - 1) * 100;
    rows.push({
      ticker: bond.ticker,
      tickerC: bond.tickerCCL,
      tickerD: bond.tickerMEP,
      askC,
      bidC,
      askD,
      bidD,
      impliedCanjePct,
      cToDNetPct,
      dToCNetPct,
      volumeC: qc.volume ?? null,
      volumeD: qd.volume ?? null,
    });
  }

  rows.sort((a, b) => b.cToDNetPct - a.cToDNetPct);
  const bestCToD = rows.length > 0 ? rows[0] : null;
  const bestDToC = rows.length > 0 ? rows.reduce((b, r) => (r.dToCNetPct > b.dToCNetPct ? r : b)) : null;
  return { rows, bestCToD, bestDToC };
}
