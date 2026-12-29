/**
 * Matriz Cross-Sectional de Factores Cuantitativos (Value, Quality, Momentum 12-1, Low Risk y Expectativas Reverse DCF).
 *
 * - Respeta grupos homogéneos (`non_financial` vs `financial`): nunca mezcla bancos con empresas industriales.
 * - Muestra métricas crudas y percentiles transparentes (0–100) dentro del universo elegido, sin puntajes opacos.
 * - Momentum institucional 12-1 (saltando el último mes, Jegadeesh & Titman), escalado por volatilidad
 *   (Barroso & Santa-Clara) y suavidad Frog-in-the-Pan (Da, Gurun & Warachka).
 * - Brecha de expectativas vía `impliedGrowth` (`reverseDcf.ts`) contra crecimiento real de ventas.
 *
 * Módulo puro: sin React, Next, red ni variables de entorno.
 */
import type { EquityList } from "@/types/equity";
import type { EquityModel } from "@/types/equityData";
import type { LevelPoint } from "./riskProfile";
import { impliedGrowth, type DcfTerms } from "./reverseDcf";
import type { ScreenerRow } from "./screener";

export type FactorUniverse = "ar_non_fin" | "ar_banks" | "cedears_non_fin" | "cedears_banks";

export interface FactorMomentumStats {
  /** Retorno compuesto 12-1 en USD CCL (salta las últimas 21 ruedas), en %. */
  mom12_1Pct: number | null;
  /** Momentum 12-1 dividido por la volatilidad anualizada de la ventana (ratio tipo Sharpe). */
  momVolAdj: number | null;
  /** Frog-in-the-Pan: sign(mom12_1) * (% ruedas negativas - % ruedas positivas). Más negativo = tendencia más pareja. */
  fip: number | null;
  /** Volatilidad anualizada a la baja (downside semi-deviation), en %. */
  downsideVolPct: number | null;
  /** Peor caída pico-a-valle en los últimos 12 meses en USD CCL, en %. */
  maxDrawdown12mPct: number | null;
  sessions: number;
}

export interface FactorMatrixRow {
  key: string;
  list: EquityList;
  symbol: string;
  name: string;
  sector: string | null;
  model: EquityModel;
  isThin: boolean;
  normalUsd: number | null;
  marketCapUsdM: number | null;
  // Crudos Value
  earningsYieldPct: number | null;
  fcfYieldPct: number | null;
  evEbitda: number | null;
  pb: number | null;
  // Crudos Quality
  roicPct: number | null;
  roePct: number | null;
  netDebtToEbitda: number | null;
  revenueGrowthPct: number | null;
  // Crudos Momentum & Low Risk (en USD CCL)
  mom12_1Pct: number | null;
  momVolAdj: number | null;
  fip: number | null;
  downsideVolPct: number | null;
  maxDrawdown12mPct: number | null;
  // Expectativas Reverse DCF
  impliedFcfGrowthPct: number | null;
  /** Crecimiento implícito descontado por el precio menos crecimiento real de ventas (pp). Negativo = vara baja. */
  expectationsGapPp: number | null;
  // Percentiles transparentes intra-universo (0–100; 100 = más favorable en ese factor)
  valuePctile: number | null;
  qualityPctile: number | null;
  momentumPctile: number | null;
  lowRiskPctile: number | null;
}

const SKIP_SESSIONS = 21;
const MIN_MOM_SESSIONS = 120;
const FULL_MOM_SESSIONS = 252;

/** Calcula Momentum 12-1, Momentum vol-adj, FIP, Downside Vol y Max Drawdown 12M en USD CCL. */
export function computeFactorMomentum(seriesUsd: readonly LevelPoint[]): FactorMomentumStats {
  const priced = seriesUsd.filter((p): p is { date: string; value: number } => p.value !== null && Number.isFinite(p.value) && p.value > 0);
  const n = priced.length;
  if (n < 30) {
    return { mom12_1Pct: null, momVolAdj: null, fip: null, downsideVolPct: null, maxDrawdown12mPct: null, sessions: n };
  }

  const window = priced.slice(-Math.min(n, FULL_MOM_SESSIONS));
  const m = window.length;

  // Retornos diarios simples en la ventana 12M
  const daily: number[] = [];
  let peak = window[0].value;
  let maxDd = 0;
  for (let i = 1; i < m; i++) {
    const r = window[i].value / window[i - 1].value - 1;
    daily.push(r);
    if (window[i].value > peak) peak = window[i].value;
    const dd = window[i].value / peak - 1;
    if (dd < maxDd) maxDd = dd;
  }

  // Downside semi-volatility anualizada
  const downSq = daily.reduce((s, r) => s + (r < 0 ? r * r : 0), 0) / daily.length;
  const downsideVolPct = Math.sqrt(downSq * 252) * 100;
  const maxDrawdown12mPct = maxDd * 100;

  // Volatilidad total anualizada
  const meanR = daily.reduce((s, r) => s + r, 0) / daily.length;
  const varR = daily.reduce((s, r) => s + (r - meanR) ** 2, 0) / Math.max(1, daily.length - 1);
  const annVol = Math.sqrt(varR * 252);

  // Momentum 12-1 (salta las últimas 21 ruedas) + FIP
  let mom12_1Pct: number | null = null;
  let momVolAdj: number | null = null;
  let fip: number | null = null;
  if (m >= MIN_MOM_SESSIONS) {
    const endIdx = m - 1 - SKIP_SESSIONS;
    if (endIdx > 20) {
      const ret12_1 = window[endIdx].value / window[0].value - 1;
      mom12_1Pct = ret12_1 * 100;
      momVolAdj = annVol > 1e-6 ? ret12_1 / annVol : null;

      let posDays = 0;
      let negDays = 0;
      for (let i = 1; i <= endIdx; i++) {
        const d = window[i].value - window[i - 1].value;
        if (d > 0) posDays++;
        else if (d < 0) negDays++;
      }
      const totalDays = endIdx;
      const sign = ret12_1 >= 0 ? 1 : -1;
      fip = sign * (negDays / totalDays - posDays / totalDays);
    }
  }

  return {
    mom12_1Pct,
    momVolAdj,
    fip,
    downsideVolPct,
    maxDrawdown12mPct,
    sessions: m,
  };
}

/** Percentil cross-sectional [0, 100]. `higherIsBetter = false` invierte el orden (ej. EV/EBITDA, volatilidad). */
export function percentileRanks(
  values: ReadonlyArray<number | null>,
  higherIsBetter: boolean
): Array<number | null> {
  const indexed = values.flatMap((v, idx) => (v !== null && Number.isFinite(v) ? [{ idx, v }] : []));
  const out: Array<number | null> = Array(values.length).fill(null);
  const count = indexed.length;
  if (count < 2) {
    if (count === 1) out[indexed[0].idx] = 50;
    return out;
  }

  indexed.sort((a, b) => (higherIsBetter ? a.v - b.v : b.v - a.v));
  // Empates reciben el rango promedio (midrank)
  let i = 0;
  while (i < count) {
    let j = i;
    while (j + 1 < count && indexed[j + 1].v === indexed[i].v) j++;
    const avgRank = (i + j) / 2;
    const pctile = (avgRank / (count - 1)) * 100;
    for (let k = i; k <= j; k++) out[indexed[k].idx] = pctile;
    i = j + 1;
  }
  return out;
}

function avgDefined(values: ReadonlyArray<number | null>): number | null {
  const valid = values.filter((v): v is number => v !== null && Number.isFinite(v));
  return valid.length === 0 ? null : valid.reduce((s, v) => s + v, 0) / valid.length;
}

const isFinancialModel = (model: EquityModel) =>
  model === "banco" || model === "aseguradora" || model === "mercado";

export function buildFactorMatrix(input: {
  screenerRows: readonly ScreenerRow[];
  modelByKey: ReadonlyMap<string, EquityModel>;
  seriesByKey: ReadonlyMap<string, readonly LevelPoint[]>;
  universe: FactorUniverse;
  dcfTerms: DcfTerms;
}): FactorMatrixRow[] {
  const { screenerRows, modelByKey, seriesByKey, universe, dcfTerms } = input;
  const targetList: EquityList = universe.startsWith("ar_") ? "stocks" : "cedears";
  const wantFinancial = universe.endsWith("_banks");

  const filtered = screenerRows.filter((r) => {
    if (r.paper.list !== targetList) return false;
    const model: EquityModel = modelByKey.get(r.key) ?? "no_financiera";
    return wantFinancial ? isFinancialModel(model) : !isFinancialModel(model);
  });

  const prelim = filtered.map((r) => {
    const model: EquityModel = modelByKey.get(r.key) ?? "no_financiera";
    const series = seriesByKey.get(r.key) ?? [];
    const mom = computeFactorMomentum(series);

    const pe = r.metrics.pe.value;
    const earningsYieldPct = pe !== null && pe > 0 ? 100 / pe : null;
    const fcfYieldPct = r.metrics.fcfYield.value;
    const evEbitda = r.metrics.evEbitda.value;
    const pb = r.metrics.pb.value;
    const roicPct = r.metrics.roic.value;
    const roePct = r.metrics.roe.value;
    const netDebtToEbitda = r.metrics.netDebtToEbitda.value;
    const revenueGrowthPct = r.metrics.revenueGrowth.value;

    // Reverse DCF sobre FCF Yield (invariante a escala: marketValue = 100, flow = fcfYieldPct)
    let impliedFcfGrowthPct: number | null = null;
    if (!wantFinancial && fcfYieldPct !== null && fcfYieldPct > 0) {
      const solved = impliedGrowth(100, fcfYieldPct, dcfTerms);
      if (solved?.kind === "valor") impliedFcfGrowthPct = solved.growthPct;
    }
    const expectationsGapPp =
      impliedFcfGrowthPct !== null && revenueGrowthPct !== null ? impliedFcfGrowthPct - revenueGrowthPct : null;

    return {
      key: r.key,
      list: r.paper.list,
      symbol: r.paper.symbol,
      name: r.paper.name,
      sector: r.paper.sector,
      model,
      isThin: r.paper.isThin,
      normalUsd: r.paper.normalUsd,
      marketCapUsdM: r.metrics.marketCap.value,
      earningsYieldPct,
      fcfYieldPct,
      evEbitda,
      pb,
      roicPct,
      roePct,
      netDebtToEbitda,
      revenueGrowthPct,
      mom12_1Pct: mom.mom12_1Pct,
      momVolAdj: mom.momVolAdj,
      fip: mom.fip,
      downsideVolPct: mom.downsideVolPct,
      maxDrawdown12mPct: mom.maxDrawdown12mPct,
      impliedFcfGrowthPct,
      expectationsGapPp,
    };
  });

  // Percentiles cross-sectional por sub-métrica dentro del grupo homogéneo
  const pEy = percentileRanks(prelim.map((r) => r.earningsYieldPct), true);
  const pFcf = percentileRanks(prelim.map((r) => r.fcfYieldPct), true);
  const pEv = percentileRanks(prelim.map((r) => (r.evEbitda !== null && r.evEbitda > 0 ? r.evEbitda : null)), false);
  const pPb = percentileRanks(prelim.map((r) => (r.pb !== null && r.pb > 0 ? r.pb : null)), false);
  const pRoic = percentileRanks(prelim.map((r) => r.roicPct), true);
  const pRoe = percentileRanks(prelim.map((r) => r.roePct), true);
  const pDebt = percentileRanks(prelim.map((r) => r.netDebtToEbitda), false);
  const pMom = percentileRanks(
    prelim.map((r) => r.momVolAdj ?? (r.mom12_1Pct !== null ? r.mom12_1Pct / 100 : null)),
    true
  );
  // Suavidad direccional: en tendencias positivas -fip = (%pos - %neg) > 0; en negativas, +fip = (%pos - %neg) < 0.
  const pSmooth = percentileRanks(
    prelim.map((r) => (r.fip === null || r.mom12_1Pct === null ? null : r.mom12_1Pct >= 0 ? -r.fip : r.fip)),
    true
  );
  const pDVol = percentileRanks(prelim.map((r) => r.downsideVolPct), false);
  const pDd = percentileRanks(prelim.map((r) => r.maxDrawdown12mPct), true);

  return prelim.map((row, i): FactorMatrixRow => ({
    ...row,
    valuePctile: wantFinancial ? avgDefined([pEy[i], pPb[i]]) : avgDefined([pEy[i], pFcf[i], pEv[i]]),
    qualityPctile: wantFinancial ? pRoe[i] : avgDefined([pRoic[i], pRoe[i], pDebt[i]]),
    momentumPctile: avgDefined([pMom[i], pSmooth[i]]),
    lowRiskPctile: avgDefined([pDVol[i], pDd[i]]),
  }));
}
