/**
 * Spread de plazos CI (contado inmediato, T+0) vs 24 hs (T+1) en acciones argentinas y CEDEARs,
 * expresado como tasa implícita en pesos (TNA / TEA) comparable contra la caución bursátil.
 *
 * Convención de mesa BYMA:
 * - **Colocar pesos** (hacer tasa / carry sintético): comprar en CI al `ask_CI` hoy y vender
 *   simultáneamente en 24 hs al `bid_24h` (liquida en `settlementDays` días corridos).
 *   Tasa directa neta = `(bid_24h * (1 - f)) / (ask_CI * (1 + f)) - 1`.
 * - **Tomar pesos** (financiarse o rollear cartera): vender en CI al `bid_CI` hoy y recomprar
 *   en 24 hs al `ask_24h`.
 *   Costo directo neto = `(ask_24h * (1 + f)) / (bid_CI * (1 - f)) - 1`.
 * - **Plazo exacto en días corridos**: de `ciSettleISO` al siguiente día hábil argentino
 *   (`t24SettleISO = addArgBusinessDays(ciSettleISO, 1)`). Un viernes son 3 días corridos;
 *   antes de feriados largos pueden ser 4 o 5 días.
 * - **Detección de corte ex-dividendo**: si el `24 hs` cae junto con su `previousClosingPrice`
 *   respecto de CI (> 1,5%), el diferencial incluye el corte de dividendo o evento corporativo
 *   y NO representa una tasa de financiamiento pura.
 */
import { addArgBusinessDays, adjustFollowingBusinessDay, isTradingOnlyDay } from "@/lib/calendarAR";
import type { EquityList } from "@/types/equity";

export interface EquitySettlementLeg {
  bid: number | null;
  ask: number | null;
  bidSize: number | null;
  askSize: number | null;
  last: number | null;
  mid: number | null;
  prevClose: number | null;
  volumeArs: number | null;
  tradeHour?: string | null;
}

export interface EquitySettlementPairInput {
  list: EquityList;
  symbol: string;
  name?: string;
  isLeader?: boolean;
  ci: EquitySettlementLeg | null;
  t24: EquitySettlementLeg | null;
}

export interface EquitySettlementRow {
  list: EquityList;
  symbol: string;
  name: string;
  isLeader: boolean;
  ciBid: number | null;
  ciAsk: number | null;
  ciMid: number | null;
  ciSpreadPct: number | null;
  ciVolumeArs: number;
  t24Bid: number | null;
  t24Ask: number | null;
  t24Mid: number | null;
  t24SpreadPct: number | null;
  t24VolumeArs: number;
  /** Variación porcentual bruta `mid_24h / mid_CI - 1`. */
  midSpreadPct: number | null;
  /** TNA lineal implícita a precio medio (referencia sin puntas ni comisiones). */
  midTnaPct: number | null;
  /** Retorno directo neto colocando pesos (`ask_CI → bid_24h`). */
  colocarDirectPct: number | null;
  /** TNA neta colocando pesos (`ask_CI → bid_24h`). */
  colocarTnaPct: number | null;
  /** TEA neta colocando pesos (`(1 + direct)^(365/d) - 1`). */
  colocarTeaPct: number | null;
  /** Diferencia en puntos porcentuales de TNA vs caución (`> 0` paga más que caución). */
  colocarVsCaucionPp: number | null;
  /** Monto máximo ejecutable en la primera punta (ARS) para colocar. */
  colocarMaxArs: number | null;
  /** Costo directo neto tomando pesos (`bid_CI → ask_24h`). */
  tomarDirectPct: number | null;
  /** TNA neta de financiamiento tomando pesos (`bid_CI → ask_24h`). */
  tomarTnaPct: number | null;
  /** Ahorro en pp de TNA respecto de financiarse con caución (`caucion - tomarTna > 0`). */
  tomarSavingsVsCaucionPp: number | null;
  /** Monto máximo ejecutable en la primera punta (ARS) para tomar pesos. */
  tomarMaxArs: number | null;
  /** Corte ex-dividendo / evento corporativo entre CI (cum) y 24 hs (ex). */
  hasCorporateCut: boolean;
  /** Caída porcentual en el cierre anterior ajustado entre 24 hs y CI (ej. -10.57%). */
  corporateCutPct: number | null;
  /** true si el diferencial excede el rango plausible de tasa de caución (punta vieja o anomalía). */
  isOutlier: boolean;
  /** true si ambas ruedas tienen puntas válidas, spread razonable y volumen CI >= $1M ARS. */
  isLiquid: boolean;
}

export interface EquitySettlementDashboard {
  ciSettleISO: string;
  t24SettleISO: string;
  settlementDays: number;
  isTradingOnly: boolean;
  caucionTnaPct: number | null;
  feeBps: number;
  rows: EquitySettlementRow[];
  liquidCount: number;
  corporateCutCount: number;
  /** Mejor oportunidad ejecutable y líquida para colocar pesos (`ask_CI → bid_24h`). */
  bestColocar: EquitySettlementRow | null;
  /** Mejor oportunidad ejecutable y líquida para tomar pesos más barato (`bid_CI → ask_24h`). */
  bestTomar: EquitySettlementRow | null;
  /** Mediana de TNA mid sobre papeles líquidos sin corte corporativo. */
  medianMidTnaPct: number | null;
}

const MS_PER_DAY = 86_400_000;
const MIN_LIQUID_CI_VOLUME_ARS = 1_000_000;
const MAX_LIQUID_LEG_SPREAD_PCT = 2.5;
/** Tope de tasa diaria razonable (> 2.5% diario ≈ > 912% TNA) para descartar puntas viejas en KPIs. */
const MAX_PLAUSIBLE_DAILY_PCT = 2.5;

function utcDayDiff(fromISO: string, toISO: string): number {
  const a = Date.parse(`${fromISO}T00:00:00Z`);
  const b = Date.parse(`${toISO}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 1;
  return Math.max(1, Math.round((b - a) / MS_PER_DAY));
}

/**
 * Calcula las fechas de liquidación de CI y 24 hs y los días corridos entre ambas
 * usando el calendario hábil argentino (`ARG_HOLIDAYS_SET`).
 */
export function settlementCalendarWindow(todayISO: string): {
  ciSettleISO: string;
  t24SettleISO: string;
  settlementDays: number;
  isTradingOnly: boolean;
} {
  const tradingOnly = isTradingOnlyDay(todayISO);
  const ciSettleISO = adjustFollowingBusinessDay(todayISO);
  const t24SettleISO = addArgBusinessDays(ciSettleISO, 1);
  return {
    ciSettleISO,
    t24SettleISO,
    settlementDays: utcDayDiff(ciSettleISO, t24SettleISO),
    isTradingOnly: tradingOnly,
  };
}

function pos(v: number | null | undefined): number | null {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
}

function legMid(leg: EquitySettlementLeg | null): number | null {
  if (!leg) return null;
  const bid = pos(leg.bid);
  const ask = pos(leg.ask);
  if (bid !== null && ask !== null && ask >= bid) {
    return (bid + ask) / 2;
  }
  return pos(leg.mid) ?? pos(leg.last);
}

function legSpreadPct(bid: number | null, ask: number | null): number | null {
  if (bid === null || ask === null || ask < bid) return null;
  const mid = (bid + ask) / 2;
  if (mid <= 0) return null;
  return ((ask - bid) / mid) * 100;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const m = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
}

export function buildEquitySettlementDashboard(params: {
  items: readonly EquitySettlementPairInput[];
  todayISO: string;
  caucionTnaPct: number | null;
  feeBps: number;
  isTradingOnlyOverride?: boolean;
}): EquitySettlementDashboard {
  const { items, todayISO, caucionTnaPct } = params;
  const feeBps = Number.isFinite(params.feeBps) && params.feeBps >= 0 ? params.feeBps : 0;
  const f = feeBps / 10_000;
  const window = settlementCalendarWindow(todayISO);
  const isTradingOnly = params.isTradingOnlyOverride ?? window.isTradingOnly;
  const d = window.settlementDays;
  const annFactor = 365 / d;
  const caucion = typeof caucionTnaPct === "number" && Number.isFinite(caucionTnaPct) ? caucionTnaPct : null;

  const rows: EquitySettlementRow[] = [];

  for (const item of items) {
    const ci = item.ci;
    const t24 = item.t24;
    if (!ci || !t24) continue;

    const ciBid = pos(ci.bid);
    const ciAsk = pos(ci.ask);
    const t24Bid = pos(t24.bid);
    const t24Ask = pos(t24.ask);
    const ciMid = legMid(ci);
    const t24Mid = legMid(t24);
    if (ciMid === null || t24Mid === null) continue;

    const ciBookValid = ciBid !== null && ciAsk !== null && ciAsk >= ciBid;
    const t24BookValid = t24Bid !== null && t24Ask !== null && t24Ask >= t24Bid;

    const ciSpreadPct = ciBookValid ? legSpreadPct(ciBid, ciAsk) : null;
    const t24SpreadPct = t24BookValid ? legSpreadPct(t24Bid, t24Ask) : null;
    const ciVolumeArs = typeof ci.volumeArs === "number" && Number.isFinite(ci.volumeArs) && ci.volumeArs > 0 ? ci.volumeArs : 0;
    const t24VolumeArs = typeof t24.volumeArs === "number" && Number.isFinite(t24.volumeArs) && t24.volumeArs > 0 ? t24.volumeArs : 0;

    const midFactor = t24Mid / ciMid;
    const midSpreadPct = (midFactor - 1) * 100;
    const midTnaPct = (midFactor - 1) * annFactor * 100;

    // Detección de corte ex-dividendo / evento corporativo entre CI (cum) y 24 hs (ex)
    const ciPrev = pos(ci.prevClose);
    const t24Prev = pos(t24.prevClose);
    const prevCloseDiffPct = ciPrev !== null && t24Prev !== null ? (t24Prev / ciPrev - 1) * 100 : null;
    const hasCorporateCut =
      prevCloseDiffPct !== null &&
      midSpreadPct < -2.5 &&
      prevCloseDiffPct < -2.5 &&
      Math.abs(midSpreadPct - prevCloseDiffPct) < Math.max(1.5, Math.abs(prevCloseDiffPct) * 0.25);
    const corporateCutPct = hasCorporateCut ? prevCloseDiffPct : null;

    const isOutlier = !hasCorporateCut && Math.abs(midSpreadPct) / d > MAX_PLAUSIBLE_DAILY_PCT;

    // Colocar pesos: comprar CI al ask_CI, vender 24h al bid_24h
    let colocarDirectPct: number | null = null;
    let colocarTnaPct: number | null = null;
    let colocarTeaPct: number | null = null;
    let colocarVsCaucionPp: number | null = null;
    let colocarMaxArs: number | null = null;
    if (!hasCorporateCut && ciAsk !== null && t24Bid !== null && (ciBid === null || ciAsk >= ciBid) && (t24Ask === null || t24Ask >= t24Bid)) {
      const factor = (t24Bid * (1 - f)) / (ciAsk * (1 + f));
      const directPct = (factor - 1) * 100;
      if (Math.abs(directPct) <= 25) {
        colocarDirectPct = directPct;
        colocarTnaPct = (factor - 1) * annFactor * 100;
        colocarTeaPct = factor > 0.2 ? (Math.pow(factor, annFactor) - 1) * 100 : null;
        colocarVsCaucionPp = caucion !== null ? colocarTnaPct - caucion : null;
      }
      const askQty = pos(ci.askSize);
      const bidQty = pos(t24.bidSize);
      if (askQty !== null && bidQty !== null) {
        colocarMaxArs = Math.min(askQty, bidQty) * ciAsk;
      }
    }

    // Tomar pesos: vender CI al bid_CI, recomprar 24h al ask_24h
    let tomarDirectPct: number | null = null;
    let tomarTnaPct: number | null = null;
    let tomarSavingsVsCaucionPp: number | null = null;
    let tomarMaxArs: number | null = null;
    if (!hasCorporateCut && ciBid !== null && t24Ask !== null && (ciAsk === null || ciAsk >= ciBid) && (t24Bid === null || t24Ask >= t24Bid)) {
      const factor = (t24Ask * (1 + f)) / (ciBid * (1 - f));
      const directPct = (factor - 1) * 100;
      if (Math.abs(directPct) <= 25) {
        tomarDirectPct = directPct;
        tomarTnaPct = (factor - 1) * annFactor * 100;
        tomarSavingsVsCaucionPp = caucion !== null ? caucion - tomarTnaPct : null;
      }
      const bidQty = pos(ci.bidSize);
      const askQty = pos(t24.askSize);
      if (bidQty !== null && askQty !== null) {
        tomarMaxArs = Math.min(bidQty, askQty) * ciBid;
      }
    }

    const isLiquid =
      ciBookValid &&
      t24BookValid &&
      ciSpreadPct !== null &&
      t24SpreadPct !== null &&
      ciSpreadPct <= MAX_LIQUID_LEG_SPREAD_PCT &&
      t24SpreadPct <= MAX_LIQUID_LEG_SPREAD_PCT &&
      ciVolumeArs >= MIN_LIQUID_CI_VOLUME_ARS;

    rows.push({
      list: item.list,
      symbol: item.symbol,
      name: item.name ?? item.symbol,
      isLeader: Boolean(item.isLeader),
      ciBid,
      ciAsk,
      ciMid,
      ciSpreadPct,
      ciVolumeArs,
      t24Bid,
      t24Ask,
      t24Mid,
      t24SpreadPct,
      t24VolumeArs,
      midSpreadPct,
      midTnaPct,
      colocarDirectPct,
      colocarTnaPct,
      colocarTeaPct,
      colocarVsCaucionPp,
      colocarMaxArs,
      tomarDirectPct,
      tomarTnaPct,
      tomarSavingsVsCaucionPp,
      tomarMaxArs,
      hasCorporateCut,
      corporateCutPct,
      isOutlier,
      isLiquid,
    });
  }

  // Orden por defecto: líquidos limpios primero, ordenados por mejor tasa colocadora y luego volumen CI
  rows.sort((a, b) => {
    const aClean = a.isLiquid && !a.hasCorporateCut && !a.isOutlier ? 1 : 0;
    const bClean = b.isLiquid && !b.hasCorporateCut && !b.isOutlier ? 1 : 0;
    if (bClean !== aClean) return bClean - aClean;
    const aCol = a.colocarTnaPct ?? -Infinity;
    const bCol = b.colocarTnaPct ?? -Infinity;
    if (bCol !== aCol) return bCol - aCol;
    return b.ciVolumeArs - a.ciVolumeArs;
  });

  const cleanLiquid = rows.filter((r) => r.isLiquid && !r.hasCorporateCut && !r.isOutlier);
  const bestColocar =
    cleanLiquid
      .filter((r) => r.colocarTnaPct !== null)
      .sort((a, b) => (b.colocarTnaPct ?? -Infinity) - (a.colocarTnaPct ?? -Infinity))[0] ?? null;
  const bestTomar =
    cleanLiquid
      .filter((r) => r.tomarTnaPct !== null)
      .sort((a, b) => (a.tomarTnaPct ?? Infinity) - (b.tomarTnaPct ?? Infinity))[0] ?? null;

  const medianMidTnaPct = median(
    cleanLiquid.map((r) => r.midTnaPct).filter((v): v is number => v !== null && Number.isFinite(v))
  );

  return {
    ciSettleISO: window.ciSettleISO,
    t24SettleISO: window.t24SettleISO,
    settlementDays: d,
    isTradingOnly,
    caucionTnaPct: caucion,
    feeBps,
    rows,
    liquidCount: rows.filter((r) => r.isLiquid).length,
    corporateCutCount: rows.filter((r) => r.hasCorporateCut).length,
    bestColocar,
    bestTomar,
    medianMidTnaPct,
  };
}
