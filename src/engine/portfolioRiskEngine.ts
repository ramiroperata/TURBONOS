import type {
  BondValuation,
  LiveFxSnapshot,
  PortfolioLedgerHolding,
  RemDefaults,
  RofexApiResponse,
  ScenarioAssumptions,
} from "@/types/turbonos";
import { repriceBondAtNativeYield } from "./curveSimulator";
import { valuateBond } from "./dcfEngine";

/**
 * Motor de riesgo de cartera:
 * - DV01 por tramo de duración (0–2a, 2–5a, 5–10a, >10a) y por factor/familia.
 * - Estrés de 5 escenarios macro usando revaluación real flujo por flujo.
 * - Sugerencia realista de cobertura FX (DLR ROFEX) y rotación / referencia neutral DV01.
 */

export interface Dv01BucketRow {
  bucket: string;
  label: string;
  valueArs: number;
  sharePct: number;
  dv01Ars: number;
  dv01Usd: number;
}

export interface Dv01FactorRow {
  factor: string;
  color: string;
  valueArs: number;
  sharePct: number;
  dv01Ars: number;
  dv01Usd: number;
}

export interface PortfolioStressScenario {
  id: string;
  label: string;
  description: string;
  pnlArs: number;
  pnlUsd: number;
  pnlPct: number;
  worstTicker: string | null;
  worstPnlPct: number | null;
  bestTicker: string | null;
  bestPnlPct: number | null;
}

export interface PortfolioHedgeSuggestion {
  fxExposureUsd: number;
  arsExposureArs: number;
  arsExposureUsdEq: number;
  dlrSymbol: string | null;
  dlrPrice: number | null;
  /** Contratos DLR (USD 1.000 c/u) sugeridos para cubrir la pata en pesos contra devaluación */
  recommendedDlrContracts: number;
  usdDv01RefTicker: string | null;
  usdDv01RefNominalVN: number | null;
  arsDv01RefTicker: string | null;
  arsDv01RefNominalVN: number | null;
  rotationHint: string | null;
}

export interface PortfolioRiskAnalysis {
  dv01Buckets: Dv01BucketRow[];
  dv01Factors: Dv01FactorRow[];
  stressScenarios: PortfolioStressScenario[];
  hedges: PortfolioHedgeSuggestion;
}

const BUCKET_DEFS = [
  { bucket: "0-2", label: "0–2 años", min: -Infinity, max: 2 },
  { bucket: "2-5", label: "2–5 años", min: 2, max: 5 },
  { bucket: "5-10", label: "5–10 años", min: 5, max: 10 },
  { bucket: "10+", label: ">10 años", min: 10, max: Infinity },
];

const FACTOR_META: Record<string, { label: string; color: string }> = {
  HARD_DOLLAR: { label: "Hard Dollar", color: "#D5A13E" },
  BOPREAL: { label: "BOPREAL", color: "#94A3B8" },
  FIXED: { label: "Tasa Fija", color: "#38BDF8" },
  CER: { label: "CER (Inflación)", color: "#2DD4BF" },
  TAMAR: { label: "TAMAR / Dual", color: "#34D399" },
  DOLLAR_LINKED: { label: "Dólar Linked", color: "#A78BFA" },
};

function factorKeyOf(val: BondValuation): string {
  if (val.bond.type === "DUAL_CER_TAMAR" || val.bond.type === "DUAL_TAMAR_DL") {
    return "TAMAR";
  }
  return val.bond.type;
}

export function computeDv01BucketsAndFactors(params: {
  holdings: PortfolioLedgerHolding[];
  valuations: BondValuation[];
}): { dv01Buckets: Dv01BucketRow[]; dv01Factors: Dv01FactorRow[] } {
  const { holdings, valuations } = params;
  const valByTicker = new Map(valuations.map((v) => [v.bond.ticker, v]));
  const totalValue = holdings.reduce((s, h) => s + h.marketValueArs, 0);

  const buckets: Dv01BucketRow[] = BUCKET_DEFS.map((b) => ({
    bucket: b.bucket,
    label: b.label,
    valueArs: 0,
    sharePct: 0,
    dv01Ars: 0,
    dv01Usd: 0,
  }));

  const factorMap = new Map<string, Dv01FactorRow>();

  for (const h of holdings) {
    const md = h.modifiedDuration ?? 0;
    const bIdx = BUCKET_DEFS.findIndex((b) => md >= b.min && md < b.max);
    const bucket = buckets[bIdx >= 0 ? bIdx : 0];
    bucket.valueArs += h.marketValueArs;
    bucket.dv01Ars += h.dv01Ars;
    bucket.dv01Usd += h.dv01Usd;

    const val = valByTicker.get(h.position.ticker);
    const fKey = val ? factorKeyOf(val) : "FIXED";
    const meta = FACTOR_META[fKey] ?? { label: h.familyLabel, color: "#64748B" };
    const existing = factorMap.get(meta.label) ?? {
      factor: meta.label,
      color: meta.color,
      valueArs: 0,
      sharePct: 0,
      dv01Ars: 0,
      dv01Usd: 0,
    };
    existing.valueArs += h.marketValueArs;
    existing.dv01Ars += h.dv01Ars;
    existing.dv01Usd += h.dv01Usd;
    factorMap.set(meta.label, existing);
  }

  for (const b of buckets) {
    b.sharePct = totalValue > 0 ? (b.valueArs / totalValue) * 100 : 0;
  }

  const dv01Factors = Array.from(factorMap.values())
    .map((f) => ({
      ...f,
      sharePct: totalValue > 0 ? (f.valueArs / totalValue) * 100 : 0,
    }))
    .sort((a, b) => b.valueArs - a.valueArs);

  return { dv01Buckets: buckets, dv01Factors };
}

function buildStressScenario(params: {
  id: string;
  label: string;
  description: string;
  holdings: PortfolioLedgerHolding[];
  valByTicker: Map<string, BondValuation>;
  fxMep: number;
  postShockFxMep?: number;
  shockHoldingFn: (h: PortfolioLedgerHolding, v: BondValuation) => number;
}): PortfolioStressScenario {
  const {
    id,
    label,
    description,
    holdings,
    valByTicker,
    fxMep,
    postShockFxMep,
    shockHoldingFn,
  } = params;
  const totalValueArs = holdings.reduce((s, h) => s + h.marketValueArs, 0);

  let pnlArs = 0;
  let worstTicker: string | null = null;
  let worstPnlPct: number | null = null;
  let bestTicker: string | null = null;
  let bestPnlPct: number | null = null;

  for (const h of holdings) {
    const v = valByTicker.get(h.position.ticker);
    if (!v || h.marketValueArs <= 0) continue;
    const deltaArs = shockHoldingFn(h, v);
    pnlArs += deltaArs;
    const pct = (deltaArs / h.marketValueArs) * 100;
    if (worstPnlPct === null || pct < worstPnlPct) {
      worstPnlPct = pct;
      worstTicker = h.position.ticker;
    }
    if (bestPnlPct === null || pct > bestPnlPct) {
      bestPnlPct = pct;
      bestTicker = h.position.ticker;
    }
  }

  const effectivePostFx =
    postShockFxMep && postShockFxMep > 0 ? postShockFxMep : fxMep;
  const baseUsd = fxMep > 0 ? totalValueArs / fxMep : 0;
  const postUsd =
    effectivePostFx > 0 ? (totalValueArs + pnlArs) / effectivePostFx : 0;

  return {
    id,
    label,
    description,
    pnlArs,
    pnlUsd: postUsd - baseUsd,
    pnlPct: totalValueArs > 0 ? (pnlArs / totalValueArs) * 100 : 0,
    worstTicker,
    worstPnlPct,
    bestTicker,
    bestPnlPct,
  };
}

function repriceYieldDeltaPct(v: BondValuation, deltaBps: number): number {
  const type = v.bond.type;
  const basePrice = v.marketPrice ?? v.presentValue;
  if (!(basePrice > 0)) return 0;

  let family: "SOBERANOS" | "BOPREAL" | "FIXED" | "CER" | "TAMAR" | "DUAL" | "DL" = "FIXED";
  let baseYield: number | null = null;

  if (type === "HARD_DOLLAR") {
    family = "SOBERANOS";
    baseYield = v.impliedTEA;
  } else if (type === "BOPREAL") {
    family = "BOPREAL";
    baseYield = v.impliedTEA;
  } else if (type === "FIXED") {
    family = "FIXED";
    baseYield = v.impliedTEA;
  } else if (type === "CER") {
    family = "CER";
    baseYield = v.realTIR;
  } else if (type === "TAMAR") {
    family = "TAMAR";
    baseYield = v.impliedTEA;
  } else if (type === "DUAL_CER_TAMAR" || type === "DUAL_TAMAR_DL") {
    family = "DUAL";
    baseYield = v.impliedTEA;
  } else if (type === "DOLLAR_LINKED") {
    family = "DL";
    baseYield = v.usdOfficialTIR;
  }

  if (baseYield !== null) {
    const newPx = repriceBondAtNativeYield(v, family, baseYield + deltaBps / 100, "tea");
    if (newPx !== null && newPx > 0) {
      return (newPx / basePrice - 1);
    }
  }

  // Fallback lineal por duración
  const md = v.modifiedDuration ?? 0;
  return Math.max(-0.9, -md * (deltaBps / 10_000));
}

export function computePortfolioRiskAnalysis(params: {
  holdings: PortfolioLedgerHolding[];
  valuations: BondValuation[];
  liveFx: LiveFxSnapshot;
  rem?: RemDefaults;
  globalScenario?: ScenarioAssumptions;
  valuationDateISO?: string;
  rofexData?: RofexApiResponse | null;
}): PortfolioRiskAnalysis {
  const {
    holdings,
    valuations,
    liveFx,
    rem,
    globalScenario,
    valuationDateISO,
    rofexData,
  } = params;
  const valByTicker = new Map(valuations.map((v) => [v.bond.ticker, v]));
  const fxMep = liveFx.mep ?? 1500;

  const { dv01Buckets, dv01Factors } = computeDv01BucketsAndFactors({
    holdings,
    valuations,
  });

  // Escenario de inflación +2 pp mensual revaluando CER/Dual contra escenario base
  const inflScenario: ScenarioAssumptions | null = globalScenario
    ? {
        ...globalScenario,
        monthly: globalScenario.monthly.map((m) => ({
          ...m,
          inflationMonthlyPct: m.inflationMonthlyPct + 2,
        })),
        longTerm: {
          ...globalScenario.longTerm,
          inflationMonthlyPct: globalScenario.longTerm.inflationMonthlyPct + 2,
        },
      }
    : null;

  const stressScenarios: PortfolioStressScenario[] = [
    buildStressScenario({
      id: "embi_plus_300",
      label: "Riesgo país +300 pb",
      description: "Suba paralela de +300 pb en TIR de Soberanos Hard Dollar y BOPREAL.",
      holdings,
      valByTicker,
      fxMep,
      shockHoldingFn: (h, v) => {
        if (v.bond.type !== "HARD_DOLLAR" && v.bond.type !== "BOPREAL") return 0;
        return h.marketValueArs * repriceYieldDeltaPct(v, 300);
      },
    }),
    buildStressScenario({
      id: "embi_minus_200",
      label: "Compresión riesgo país −200 pb",
      description: "Baja paralela de −200 pb en TIR de Soberanos Hard Dollar y BOPREAL.",
      holdings,
      valByTicker,
      fxMep,
      shockHoldingFn: (h, v) => {
        if (v.bond.type !== "HARD_DOLLAR" && v.bond.type !== "BOPREAL") return 0;
        return h.marketValueArs * repriceYieldDeltaPct(v, -200);
      },
    }),
    buildStressScenario({
      id: "fx_jump_30",
      label: "Salto cambiario +30%",
      description: "Suba simultánea de +30% en A3500, MEP y CCL (P&L en ARS y en USD MEP post-salto).",
      holdings,
      valByTicker,
      fxMep,
      postShockFxMep: fxMep * 1.3,
      shockHoldingFn: (h, v) => {
        if (
          v.bond.type === "HARD_DOLLAR" ||
          v.bond.type === "BOPREAL" ||
          v.bond.type === "DOLLAR_LINKED"
        ) {
          return h.marketValueArs * 0.3;
        }
        if (v.bond.type === "DUAL_TAMAR_DL") {
          return h.marketValueArs * 0.2;
        }
        return 0;
      },
    }),
    buildStressScenario({
      id: "infl_plus_2pp",
      label: "Inflación +2 pp mensual",
      description: "Aceleración inflacionaria sobre CER y Duales (manteniendo tasas reales constantes).",
      holdings,
      valByTicker,
      fxMep,
      shockHoldingFn: (h, v) => {
        if (
          v.bond.type === "CER" ||
          v.bond.type === "DUAL_CER_TAMAR"
        ) {
          if (rem && inflScenario && valuationDateISO) {
            const stressed = valuateBond({
              bond: v.bond,
              rem,
              globalScenario: inflScenario,
              quote: v.quote,
              priceMode: "mid",
              valuationDateISO,
            });
            if (v.presentValue > 0) {
              return h.marketValueArs * Math.max(-0.5, Math.min(0.8, stressed.presentValue / v.presentValue - 1));
            }
          }
          return h.marketValueArs * 0.08;
        }
        if (v.bond.type === "FIXED") {
          // La tasa fija sufre por mayor expectativa nominal (~150 pb)
          return h.marketValueArs * repriceYieldDeltaPct(v, 150);
        }
        return 0;
      },
    }),
    buildStressScenario({
      id: "ars_rates_plus_500",
      label: "Tasa en pesos +500 pb",
      description: "Suba de +500 pb TEA en Tasa Fija / TAMAR / Dual y +250 pb reales en CER.",
      holdings,
      valByTicker,
      fxMep,
      shockHoldingFn: (h, v) => {
        if (v.bond.type === "FIXED" || v.bond.type === "TAMAR" || v.bond.type.startsWith("DUAL")) {
          return h.marketValueArs * repriceYieldDeltaPct(v, 500);
        }
        if (v.bond.type === "CER") {
          return h.marketValueArs * repriceYieldDeltaPct(v, 250);
        }
        return 0;
      },
    }),
  ];

  // Sugerencia de cobertura FX (ROFEX DLR) y rotación / neutralización DV01
  let fxExposureArs = 0;
  let pureArsExposureArs = 0;
  let usdDv01 = 0;
  let arsDv01 = 0;

  for (const h of holdings) {
    const v = valByTicker.get(h.position.ticker);
    if (!v) continue;
    if (
      v.bond.type === "HARD_DOLLAR" ||
      v.bond.type === "BOPREAL" ||
      v.bond.type === "DOLLAR_LINKED"
    ) {
      fxExposureArs += h.marketValueArs;
    } else {
      pureArsExposureArs += h.marketValueArs;
    }

    if (v.bond.type === "HARD_DOLLAR" || v.bond.type === "BOPREAL") {
      usdDv01 += h.dv01Usd;
    } else {
      arsDv01 += h.dv01Ars;
    }
  }

  const arsExposureUsdEq = fxMep > 0 ? pureArsExposureArs / fxMep : 0;
  const nearFuture = rofexData?.futures?.[0] ?? null;
  const dlrPrice = nearFuture ? (nearFuture.ask ?? nearFuture.settlement ?? nearFuture.last) : fxMep;
  const recommendedDlrContracts =
    pureArsExposureArs > 0 && dlrPrice > 0
      ? Math.round(pureArsExposureArs / (dlrPrice * 1000))
      : 0;

  const pickLiquid = (predicate: (v: BondValuation) => boolean, preferred: string[]) => {
    for (const tk of preferred) {
      const hit = valByTicker.get(tk);
      if (hit && hit.dv01 && hit.dv01 > 0 && predicate(hit)) return hit;
    }
    return valuations
      .filter((v) => predicate(v) && v.dv01 !== null && v.dv01 > 0 && !v.isAnomalousQuote)
      .sort((a, b) => (b.tradedVolumeMoney ?? 0) - (a.tradedVolumeMoney ?? 0))[0] ?? null;
  };

  const usdRef = pickLiquid(
    (v) => v.bond.type === "HARD_DOLLAR",
    ["GD30", "AL30", "GD35"]
  );
  const arsRef = pickLiquid(
    (v) => v.bond.type === "FIXED" || v.bond.type === "CER",
    ["TZX27", "TX28", "T31Y7"]
  );

  const usdDv01RefNominalVN =
    usdRef && usdRef.dv01 && usdDv01 > 0
      ? Math.round((usdDv01 / usdRef.dv01) * 100)
      : null;
  const arsDv01RefNominalVN =
    arsRef && arsRef.dv01 && arsDv01 > 0
      ? Math.round((arsDv01 / arsRef.dv01) * 100)
      : null;

  const longest = [...holdings]
    .filter((h) => (h.modifiedDuration ?? 0) >= 3)
    .sort((a, b) => (b.modifiedDuration ?? 0) - (a.modifiedDuration ?? 0))[0];
  const rotationHint = longest
    ? `Para bajar duration sin shortear en BYMA, considerá rotar parte de ${longest.position.ticker} (MD ${longest.modifiedDuration?.toFixed(1)}a) hacia un bono corto de la misma moneda.`
    : null;

  return {
    dv01Buckets,
    dv01Factors,
    stressScenarios,
    hedges: {
      fxExposureUsd: fxMep > 0 ? fxExposureArs / fxMep : 0,
      arsExposureArs: pureArsExposureArs,
      arsExposureUsdEq,
      dlrSymbol: nearFuture?.symbol ?? null,
      dlrPrice: dlrPrice > 0 ? dlrPrice : null,
      recommendedDlrContracts,
      usdDv01RefTicker: usdRef?.bond.ticker ?? null,
      usdDv01RefNominalVN,
      arsDv01RefTicker: arsRef?.bond.ticker ?? null,
      arsDv01RefNominalVN,
      rotationHint,
    },
  };
}
