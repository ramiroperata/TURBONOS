/**
 * Régimen de Mercado (Amplitud / Breadth, Correlación Media, Dispersión), Estiramiento de Corto Plazo
 * y Radar Event-Driven (Clusters de Insiders SEC Form 4 y Dividendos locales).
 *
 * Módulo puro: sin React, Next, red ni variables de entorno.
 */
import { daysBetween } from "@/engine/calendar/dates";
import type { EquityList } from "@/types/equity";
import type { DividendNotice } from "@/types/equityData";
import type { InsiderTrade } from "@/types/insiders";
import { movingAverage } from "./chartSeries";
import type { LevelPoint } from "./riskProfile";
import type { ScreenerDividends } from "./screener";

export interface RegimeInputItem {
  key: string;
  list: EquityList;
  symbol: string;
  name: string;
  sector: string | null;
  isThin: boolean;
  normalUsd: number | null;
  seriesUsd: readonly LevelPoint[];
}

export interface StretchRow {
  key: string;
  list: EquityList;
  symbol: string;
  name: string;
  sector: string | null;
  lastUsd: number;
  /** Distancia % respecto a la SMA20 en USD CCL. */
  distSma20Pct: number | null;
  /** Distancia % respecto a la SMA50 en USD CCL. */
  distSma50Pct: number | null;
  /** Distancia % respecto a la SMA200 en USD CCL. */
  distSma200Pct: number | null;
  /** Estiramiento normalizado: distSma20Pct / vol20dPct (en desvíos de 20 ruedas). */
  stretchZ20: number | null;
  /** Retorno de las últimas 5 ruedas en USD CCL, en %. */
  ret5dPct: number | null;
  /** Retorno de las últimas 21 ruedas en USD CCL, en %. */
  ret21dPct: number | null;
  /** Distancia % desde el máximo de 52 semanas (efecto George & Hwang; 0% = en máximo). */
  from52wHighPct: number | null;
  aboveSma50: boolean | null;
  aboveSma200: boolean | null;
  normalUsd: number | null;
}

export interface MarketRegimeSummary {
  label: string;
  memberCount: number;
  measuredSma50: number;
  pctAboveSma50: number | null;
  measuredSma200: number;
  pctAboveSma200: number | null;
  near52wHighCount: number;
  near52wLowCount: number;
  /** Correlación media por pares de retornos diarios en las últimas 60 ruedas. */
  avgPairwiseCorr60: number | null;
  /** Correlación media por pares en toda la ventana común (~1 año). */
  avgPairwiseCorrFull: number | null;
  /** Dispersión cross-sectional (desvío estándar de retornos de 21 ruedas entre los miembros), en %. */
  dispersion21dPct: number | null;
  /** Etiqueta descriptiva del régimen de correlación/dispersión. */
  regimeLabel: string;
  rows: StretchRow[];
}

function pearson(xs: readonly number[], ys: readonly number[]): number | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 20) return null;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += xs[i];
    my += ys[i];
  }
  mx /= n;
  my /= n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  if (!(sxx > 0 && syy > 0)) return null;
  return sxy / Math.sqrt(sxx * syy);
}

function averagePairwiseCorrelation(
  seriesList: ReadonlyArray<Map<string, number>>,
  lastN: number | null
): number | null {
  if (seriesList.length < 3) return null;
  let sum = 0;
  let pairs = 0;
  for (let i = 0; i < seriesList.length; i++) {
    for (let j = i + 1; j < seriesList.length; j++) {
      const a = seriesList[i];
      const b = seriesList[j];
      const xs: number[] = [];
      const ys: number[] = [];
      for (const [d, va] of a.entries()) {
        const vb = b.get(d);
        if (vb !== undefined) {
          xs.push(va);
          ys.push(vb);
        }
      }
      const sliceX = lastN !== null && xs.length > lastN ? xs.slice(-lastN) : xs;
      const sliceY = lastN !== null && ys.length > lastN ? ys.slice(-lastN) : ys;
      const r = pearson(sliceX, sliceY);
      if (r !== null && Number.isFinite(r)) {
        sum += r;
        pairs++;
      }
    }
  }
  return pairs > 0 ? sum / pairs : null;
}

/** Calcula amplitud, correlación sistémica, dispersión y tabla de estiramiento de corto plazo en USD CCL. */
export function computeMarketRegime(label: string, items: readonly RegimeInputItem[]): MarketRegimeSummary {
  const rows: StretchRow[] = [];
  const logRetMaps: Array<{ normalUsd: number; map: Map<string, number> }> = [];
  const ret21List: number[] = [];

  let measuredSma50 = 0;
  let above50 = 0;
  let measuredSma200 = 0;
  let above200 = 0;
  let near52wHighCount = 0;
  let near52wLowCount = 0;

  for (const item of items) {
    const priced = item.seriesUsd.filter(
      (p): p is { date: string; value: number } => p.value !== null && Number.isFinite(p.value) && p.value > 0
    );
    const n = priced.length;
    if (n < 25) continue;

    const vals = priced.map((p) => p.value);
    const lastUsd = vals[n - 1];
    const sma20 = movingAverage(vals, 20).at(-1) ?? null;
    const sma50 = n >= 50 ? (movingAverage(vals, 50).at(-1) ?? null) : null;
    const sma200 = n >= 200 ? (movingAverage(vals, 200).at(-1) ?? null) : null;

    const distSma20Pct = sma20 ? (lastUsd / sma20 - 1) * 100 : null;
    const distSma50Pct = sma50 ? (lastUsd / sma50 - 1) * 100 : null;
    const distSma200Pct = sma200 ? (lastUsd / sma200 - 1) * 100 : null;

    const aboveSma50 = sma50 === null ? null : lastUsd > sma50;
    const aboveSma200 = sma200 === null ? null : lastUsd > sma200;
    if (aboveSma50 !== null) {
      measuredSma50++;
      if (aboveSma50) above50++;
    }
    if (aboveSma200 !== null) {
      measuredSma200++;
      if (aboveSma200) above200++;
    }

    // Volatilidad realizada ex-ante de las 20 ruedas previas (no incluye el salto de hoy para no auto-amortiguar el Z)
    let stretchZ20: number | null = null;
    if (distSma20Pct !== null && n >= 23) {
      const rets: number[] = [];
      for (let i = n - 21; i < n - 1; i++) rets.push(Math.log(vals[i] / vals[i - 1]));
      const m = rets.reduce((s, v) => s + v, 0) / rets.length;
      const v = rets.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, rets.length - 1);
      const sd20Pct = Math.sqrt(v * 20) * 100;
      if (sd20Pct > 1e-4) stretchZ20 = distSma20Pct / sd20Pct;
    }

    const ret5dPct = n > 5 ? (lastUsd / vals[n - 6] - 1) * 100 : null;
    const ret21dPct = n > 21 ? (lastUsd / vals[n - 22] - 1) * 100 : null;
    if (ret21dPct !== null && Number.isFinite(ret21dPct)) ret21List.push(ret21dPct);

    const w252 = vals.slice(-Math.min(n, 252));
    const high52 = Math.max(...w252);
    const low52 = Math.min(...w252);
    const from52wHighPct = high52 > 0 ? (lastUsd / high52 - 1) * 100 : null;
    if (from52wHighPct !== null && from52wHighPct >= -5) near52wHighCount++;
    if (low52 > 0 && (lastUsd / low52 - 1) * 100 <= 10) near52wLowCount++;

    rows.push({
      key: item.key,
      list: item.list,
      symbol: item.symbol,
      name: item.name,
      sector: item.sector,
      lastUsd,
      distSma20Pct,
      distSma50Pct,
      distSma200Pct,
      stretchZ20,
      ret5dPct,
      ret21dPct,
      from52wHighPct,
      aboveSma50,
      aboveSma200,
      normalUsd: item.normalUsd,
    });

    // Log-retornos diarios para correlación media por pares
    const map = new Map<string, number>();
    for (let i = 1; i < n; i++) {
      map.set(priced[i].date, Math.log(priced[i].value / priced[i - 1].value));
    }
    logRetMaps.push({ normalUsd: item.normalUsd ?? 0, map });
  }

  // Tomar hasta los 25 más líquidos para correlación por pares (rápido y representativo)
  const topMaps = [...logRetMaps]
    .sort((a, b) => b.normalUsd - a.normalUsd)
    .slice(0, 25)
    .map((x) => x.map);

  const avgPairwiseCorr60 = averagePairwiseCorrelation(topMaps, 60);
  const avgPairwiseCorrFull = averagePairwiseCorrelation(topMaps, null);

  let dispersion21dPct: number | null = null;
  if (ret21List.length >= 3) {
    const mean = ret21List.reduce((s, v) => s + v, 0) / ret21List.length;
    const variance = ret21List.reduce((s, v) => s + (v - mean) ** 2, 0) / (ret21List.length - 1);
    dispersion21dPct = Math.sqrt(variance);
  }

  let regimeLabel = "Sin muestra suficiente";
  if (avgPairwiseCorr60 !== null) {
    if (avgPairwiseCorr60 >= 0.6) regimeLabel = "Macro / sistémico (alta correlación)";
    else if (avgPairwiseCorr60 <= 0.35) regimeLabel = "Selectivo (baja correlación)";
    else regimeLabel = "Mixto (correlación intermedia)";
  }

  rows.sort((a, b) => Math.abs(b.stretchZ20 ?? 0) - Math.abs(a.stretchZ20 ?? 0));

  return {
    label,
    memberCount: rows.length,
    measuredSma50,
    pctAboveSma50: measuredSma50 > 0 ? (above50 / measuredSma50) * 100 : null,
    measuredSma200,
    pctAboveSma200: measuredSma200 > 0 ? (above200 / measuredSma200) * 100 : null,
    near52wHighCount,
    near52wLowCount,
    avgPairwiseCorr60,
    avgPairwiseCorrFull,
    dispersion21dPct,
    regimeLabel,
    rows,
  };
}

// ---------------------------------------------------------------------------
// Radar Event-Driven: Insiders Cluster & Dividendos locales
// ---------------------------------------------------------------------------

export interface InsiderClusterRow {
  ticker: string;
  company: string;
  buyTrades: number;
  sellTrades: number;
  /** Compradores distintos en operaciones discrecionales (excluye planes automáticos 10b5-1 y sospechosos). */
  distinctDiscretionaryBuyers: number;
  distinctSellers: number;
  buyUsd: number;
  sellUsd: number;
  netUsd: number;
  lastTradeDate: string;
  isClusterBuy: boolean;
}

/** Agrupa operaciones SEC Form 4 de los últimos `windowDays` días, excluyendo registros sospechosos. */
export function buildInsiderClusters(
  trades: readonly InsiderTrade[],
  todayISO: string,
  windowDays = 90
): InsiderClusterRow[] {
  const byTicker = new Map<
    string,
    {
      company: string;
      buyTrades: number;
      sellTrades: number;
      discBuyers: Set<string>;
      sellers: Set<string>;
      buyUsd: number;
      sellUsd: number;
      lastTradeDate: string;
    }
  >();

  for (const t of trades) {
    if (t.isSuspect) continue;
    const age = daysBetween(t.tradeDate, todayISO);
    if (age < -3 || age > windowDays) continue;

    const rec = byTicker.get(t.ticker) ?? {
      company: t.company,
      buyTrades: 0,
      sellTrades: 0,
      discBuyers: new Set<string>(),
      sellers: new Set<string>(),
      buyUsd: 0,
      sellUsd: 0,
      lastTradeDate: t.tradeDate,
    };
    if (t.tradeDate > rec.lastTradeDate) rec.lastTradeDate = t.tradeDate;
    if (t.side === "COMPRA") {
      rec.buyTrades++;
      if (!t.isPlanned) rec.discBuyers.add(t.personId);
      if (t.valueUsd !== null) rec.buyUsd += t.valueUsd;
    } else {
      rec.sellTrades++;
      rec.sellers.add(t.personId);
      if (t.valueUsd !== null) rec.sellUsd += t.valueUsd;
    }
    byTicker.set(t.ticker, rec);
  }

  return [...byTicker.entries()]
    .map(([ticker, r]): InsiderClusterRow => ({
      ticker,
      company: r.company,
      buyTrades: r.buyTrades,
      sellTrades: r.sellTrades,
      distinctDiscretionaryBuyers: r.discBuyers.size,
      distinctSellers: r.sellers.size,
      buyUsd: r.buyUsd,
      sellUsd: r.sellUsd,
      netUsd: r.buyUsd - r.sellUsd,
      lastTradeDate: r.lastTradeDate,
      isClusterBuy: r.discBuyers.size >= 2,
    }))
    .sort((a, b) => {
      if (a.isClusterBuy !== b.isClusterBuy) return a.isClusterBuy ? -1 : 1;
      return b.netUsd - a.netUsd || b.lastTradeDate.localeCompare(a.lastTradeDate);
    });
}

export interface LocalDividendEvent {
  symbol: string;
  exDate: string;
  exDateVerified: boolean;
  paymentDate: string | null;
  currency: DividendNotice["currency"];
  amountPerShare: number | null;
  kind: DividendNotice["kind"];
  status: DividendNotice["status"];
  isUpcoming: boolean;
  daysFromToday: number;
}

/** Extrae avisos de dividendos locales con fecha ex dentro de `±windowDays` de `todayISO`. */
export function buildDividendEvents(
  dividendsBySymbol: Readonly<Record<string, ScreenerDividends>>,
  todayISO: string,
  windowDays = 45
): LocalDividendEvent[] {
  const out: LocalDividendEvent[] = [];
  for (const [symbol, info] of Object.entries(dividendsBySymbol)) {
    for (const n of info.notices) {
      if (!n.exDate) continue;
      const diff = daysBetween(todayISO, n.exDate); // positivo = futuro, negativo = pasado
      if (Math.abs(diff) > windowDays) continue;
      out.push({
        symbol,
        exDate: n.exDate,
        exDateVerified: n.exDateVerified,
        paymentDate: n.paymentDate,
        currency: n.currency,
        amountPerShare: n.amountPerShare,
        kind: n.kind,
        status: n.status,
        isUpcoming: diff > 0,
        daysFromToday: diff,
      });
    }
  }
  return out.sort((a, b) => {
    if (a.isUpcoming !== b.isUpcoming) return a.isUpcoming ? -1 : 1;
    return a.isUpcoming ? a.exDate.localeCompare(b.exDate) : b.exDate.localeCompare(a.exDate);
  });
}
