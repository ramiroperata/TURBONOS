import type {
  BondValuation,
  LiveFxSnapshot,
  PortfolioLedgerHolding,
  RemDefaults,
  RofexApiResponse,
  ScenarioAssumptions,
} from "@/types/turbonos";
import { atPutHorizon, putBondShockReturn } from "@/engine/putHorizon";
import { isUnreliableQuote } from "@/lib/quoteMid";
import { repriceBondAtNativeYield } from "./curveSimulator";
import { tamarTnaToTea, valuateBond } from "./dcfEngine";
import { dualTimeValuePV } from "./optionMath";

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
  /**
   * Qué mide el DV01: la tasa, o el margen sobre TAMAR. Un bono TAMAR casi no pierde si sube
   * la tasa, porque su pago sube con ella; pierde si el mercado le exige más margen.
   */
  dv01Measures: "rate" | "margin";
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
  /** Cobertura del DV01 nominal (tasa fija) con un bono de tasa fija líquido. */
  arsDv01RefTicker: string | null;
  arsDv01RefNominalVN: number | null;
  /** Cobertura del DV01 real (CER) con un CER líquido: son factores distintos. */
  cerDv01RefTicker: string | null;
  cerDv01RefNominalVN: number | null;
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
      dv01Measures: fKey === "TAMAR" ? ("margin" as const) : ("rate" as const),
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
  // Con PUT del tenedor el precio cae menos y sube más que el de un bono al mismo vencimiento.
  const withPut = v.bond.embeddedPut ? putBondShockReturn(v, deltaBps / 100) : null;
  if (withPut !== null) return Math.max(-0.9, withPut);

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

/** Lo necesario para volver a proyectar los flujos con otra TAMAR. */
interface MacroContext {
  rem?: RemDefaults;
  globalScenario?: ScenarioAssumptions;
  valuationDateISO?: string;
}

/** Días corridos entre la última TAMAR que entra en el promedio (10 ruedas antes) y el pago. */
const TAMAR_FIXING_LAG_DAYS = 14;

/** TNA de la TAMAR cuando su TEA pasa de `tea` a `shockTea(tea)`. */
function shockTamarTna(tnaPct: number, shockTea: (teaPct: number) => number): number {
  const k = 365 / 32;
  const tea = shockTea(tamarTnaToTea(tnaPct));
  return (Math.pow(1 + tea / 100, 1 / k) - 1) * k * 100;
}

function tamarLegPayoff(v: BondValuation): number | null {
  if (v.bond.type !== "TAMAR") return v.dualPayoff?.legB.nominalAmount ?? null;
  const total = v.projectedFlows.reduce((s, f) => s + f.nominalAmount, 0);
  return total > 0 ? total : null;
}

/**
 * Cambio de valor (cociente) de la pata TAMAR cuando se mueven juntas la TAMAR futura y la
 * tasa de descuento. Estos bonos capitalizan la TAMAR hasta el vencimiento: el pago final
 * sube con la tasa y compensa casi todo el descuento. Queda expuesto solo lo que ya no
 * recibe la tasa nueva: los días posteriores a la última TAMAR que entra en el promedio.
 */
function tamarLegRatio(
  v: BondValuation,
  shockTea: (teaPct: number) => number,
  ctx: MacroContext
): number {
  const last = v.projectedFlows[v.projectedFlows.length - 1];
  const days = last?.daysFromSettlement ?? v.daysToMaturity;
  const y = v.impliedTEA ?? v.effectiveDiscountRateTEA;
  const perYear = (1 + shockTea(y) / 100) / (1 + y / 100);
  const discountRatio = Math.pow(perYear, -days / 365);

  if (ctx.rem && ctx.globalScenario) {
    const project = (globalScenario: ScenarioAssumptions) =>
      tamarLegPayoff(
        valuateBond({
          bond: v.bond,
          rem: ctx.rem!,
          globalScenario,
          quote: null,
          priceMode: "mid",
          valuationDateISO: ctx.valuationDateISO,
        })
      );
    const base = project(ctx.globalScenario);
    const shocked = project({
      ...ctx.globalScenario,
      monthly: ctx.globalScenario.monthly.map((m) => ({ ...m, tamarTNA: shockTamarTna(m.tamarTNA, shockTea) })),
      longTerm: {
        ...ctx.globalScenario.longTerm,
        tamarTNA: shockTamarTna(ctx.globalScenario.longTerm.tamarTNA, shockTea),
      },
    });
    if (base !== null && shocked !== null && base > 0) return (shocked / base) * discountRatio;
  }
  // Sin escenario: capitaliza la tasa nueva hasta la última TAMAR observada.
  return Math.pow(perYear, Math.max(0, days - TAMAR_FIXING_LAG_DAYS) / 365) * discountRatio;
}

/** Salto cambiario con el que se mide cuánto cubre la pata dólar de un dual (igual al estrés). */
const FX_HEDGE_SHOCK = 0.3;

/**
 * P&L relativo de un dual cuando cada pata cambia de valor: vuelve a valuar el máximo entre
 * las dos patas, con el valor temporal de la opción.
 */
function dualShockPct(v: BondValuation, ratioIndexed: number, ratioTamar: number): number {
  const type = v.bond.type;
  if (!v.dualPayoff || (type !== "DUAL_CER_TAMAR" && type !== "DUAL_TAMAR_DL")) return 0;
  const years = (v.projectedFlows[v.projectedFlows.length - 1]?.daysFromSettlement ?? v.daysToMaturity) / 365;
  const value = (a: number, b: number) => Math.max(a, b) + dualTimeValuePV(type, a, b, years);
  const a = v.dualPayoff.legA.presentValue;
  const b = v.dualPayoff.legB.presentValue;
  const base = value(a, b);
  return base > 0 ? value(a * ratioIndexed, b * ratioTamar) / base - 1 : 0;
}

/** Cociente de valor de la pata CER de un dual si la tasa real sube `bps`. */
function cerLegRatio(v: BondValuation, bps: number, rem?: RemDefaults): number {
  const years = Math.max(0, v.daysToMaturity) / 365;
  const pv = v.dualPayoff?.legA.presentValue ?? 0;
  const cerBase = v.bond.cerBase ?? 0;
  const parity = rem && cerBase > 0 && pv > 0 ? pv / ((100 * rem.cerCurrent) / cerBase) : null;
  // Tasa real implícita en el descuento de la pata; muy cerca del vencimiento no es informativa.
  const real = parity !== null && years > 0.1 ? Math.pow(parity, -1 / years) - 1 : 0;
  return Math.pow((1 + real) / (1 + real + bps / 10_000), years);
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
  const macro: MacroContext = { rem, globalScenario, valuationDateISO };
  const valByTicker = new Map(valuations.map((v) => [v.bond.ticker, v]));
  const fxMep = liveFx.mep ?? 1500;

  const { dv01Buckets, dv01Factors } = computeDv01BucketsAndFactors({
    holdings,
    valuations,
  });

  // Inflación +2 pp mensual con tasas reales constantes (Fisher): la tasa nominal
  // sube en la misma proporción que la inflación esperada. Se usa la inflación media
  // de los próximos 12 meses del escenario (o 2%/mes sin escenario).
  const baseMonthlyInfl = (() => {
    const m = globalScenario?.monthly.slice(0, 12).map((x) => x.inflationMonthlyPct) ?? [];
    if (m.length === 0) return 2;
    const g = m.reduce((acc, x) => acc * (1 + x / 100), 1);
    return (Math.pow(g, 1 / m.length) - 1) * 100;
  })();
  const fisherFactor =
    Math.pow(1 + (baseMonthlyInfl + 2) / 100, 12) / Math.pow(1 + baseMonthlyInfl / 100, 12);

  const stressScenarios: PortfolioStressScenario[] = [
    buildStressScenario({
      id: "embi_plus_300",
      label: "Riesgo país +300 pb",
      description: "Suba paralela de +300 pb en TIR de Hard Dollar (soberanos y ONs) y BOPREAL.",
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
      description: "Baja paralela de −200 pb en TIR de Hard Dollar (soberanos y ONs) y BOPREAL.",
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
        // La pata dólar sube 30%; el bono sube menos cuanto más valga hoy la pata TAMAR.
        if (v.bond.type === "DUAL_TAMAR_DL") {
          return h.marketValueArs * dualShockPct(v, 1.3, 1);
        }
        return 0;
      },
    }),
    buildStressScenario({
      id: "infl_plus_2pp",
      label: "Inflación +2 pp mensual",
      description:
        "Inflación esperada +2 pp por mes con tasas reales constantes: la tasa fija reprecia por Fisher; CER no cambia, y TAMAR y duales suben su pago final con la tasa y quedan casi neutros.",
      holdings,
      valByTicker,
      fxMep,
      shockHoldingFn: (h, v) => {
        // A tasa real constante el precio de un CER no cambia (el CER de liquidación ya
        // está publicado). La TAMAR sube con la tasa nominal, en el descuento y en el pago.
        if (v.bond.type === "TAMAR" || v.bond.type === "DUAL_CER_TAMAR" || v.bond.type === "DUAL_TAMAR_DL") {
          const tamar = tamarLegRatio(v, (t) => ((1 + t / 100) * fisherFactor - 1) * 100, macro);
          return h.marketValueArs * (v.bond.type === "TAMAR" ? tamar - 1 : dualShockPct(v, 1, tamar));
        }
        if (v.bond.type !== "FIXED") return 0;
        const tea = atPutHorizon(v).impliedTEA;
        if (tea === null) return h.marketValueArs * repriceYieldDeltaPct(v, 0);
        const newTea = ((1 + tea / 100) * fisherFactor - 1) * 100;
        return h.marketValueArs * repriceYieldDeltaPct(v, (newTea - tea) * 100);
      },
    }),
    buildStressScenario({
      id: "ars_rates_plus_500",
      label: "Tasa en pesos +500 pb",
      description:
        "+500 pb TEA en tasa fija, +250 pb reales en CER. En TAMAR sube también la TAMAR futura, que capitaliza hasta el vencimiento y compensa casi todo. En duales cada pata se mueve como su familia.",
      holdings,
      valByTicker,
      fxMep,
      shockHoldingFn: (h, v) => {
        if (v.bond.type === "FIXED") {
          return h.marketValueArs * repriceYieldDeltaPct(v, 500);
        }
        if (v.bond.type === "TAMAR" || v.bond.type === "DUAL_CER_TAMAR" || v.bond.type === "DUAL_TAMAR_DL") {
          const tamar = tamarLegRatio(v, (t) => t + 5, macro);
          if (v.bond.type === "TAMAR") return h.marketValueArs * (tamar - 1);
          const indexed = v.bond.type === "DUAL_CER_TAMAR" ? cerLegRatio(v, 250, rem) : 1;
          return h.marketValueArs * dualShockPct(v, indexed, tamar);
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
  let cerDv01 = 0;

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
      // Un dual con pata dólar se cubre solo en parte: cuenta lo que no acompaña al salto.
      const covered =
        v.bond.type === "DUAL_TAMAR_DL"
          ? Math.min(1, Math.max(0, dualShockPct(v, 1 + FX_HEDGE_SHOCK, 1) / FX_HEDGE_SHOCK))
          : 0;
      fxExposureArs += h.marketValueArs * covered;
      pureArsExposureArs += h.marketValueArs * (1 - covered);
    }

    // Cada factor con su propia cobertura: un DV01 nominal no se neutraliza con un
    // CER (tasa real) y TAMAR/duales/DL no tienen duración de tasa fija relevante.
    if (v.bond.type === "HARD_DOLLAR" || v.bond.type === "BOPREAL") {
      usdDv01 += h.dv01Usd;
    } else if (v.bond.type === "FIXED") {
      arsDv01 += h.dv01Ars;
    } else if (v.bond.type === "CER") {
      cerDv01 += h.dv01Ars;
    }
  }

  const arsExposureUsdEq = fxMep > 0 ? pureArsExposureArs / fxMep : 0;
  const nearFuture = rofexData?.futures?.[0] ?? null;
  const dlrPrice = nearFuture ? (nearFuture.ask ?? nearFuture.settlement ?? nearFuture.last) : fxMep;
  const recommendedDlrContracts =
    pureArsExposureArs > 0 && dlrPrice > 0
      ? Math.round(pureArsExposureArs / (dlrPrice * 1000))
      : 0;

  /**
   * Bono para neutralizar el DV01 de una familia: el de duration más parecida a la de la
   * tenencia entre la mitad más operada, para no cubrir un plazo con otro. Prefiere uno que
   * no esté en cartera.
   */
  const pickHedge = (types: Array<BondValuation["bond"]["type"]>): BondValuation | null => {
    const inFamily = (v: BondValuation | undefined): boolean => !!v && types.includes(v.bond.type);
    const liquidFirst = valuations
      .filter(
        (v) =>
          inFamily(v) &&
          !v.bond.embeddedPut &&
          v.dv01 !== null &&
          v.dv01 > 0 &&
          v.modifiedDuration !== null &&
          !v.isAnomalousQuote &&
          !isUnreliableQuote(v.quoteQuality)
      )
      .sort((a, b) => (b.tradedVolumeMoney ?? 0) - (a.tradedVolumeMoney ?? 0));
    const liquid = liquidFirst.slice(0, Math.max(3, Math.ceil(liquidFirst.length / 2)));
    const held = holdings.filter((h) => inFamily(valByTicker.get(h.position.ticker)) && h.dv01Ars > 0);
    const totalDv01 = held.reduce((s, h) => s + h.dv01Ars, 0);
    if (totalDv01 <= 0 || liquid.length === 0) return liquid[0] ?? null;
    const target = held.reduce((s, h) => s + (h.modifiedDuration ?? 0) * h.dv01Ars, 0) / totalDv01;
    const heldTickers = new Set(held.map((h) => h.position.ticker));
    const notHeld = liquid.filter((v) => !heldTickers.has(v.bond.ticker));
    return (notHeld.length > 0 ? notHeld : liquid).reduce((best, v) =>
      Math.abs(v.modifiedDuration! - target) < Math.abs(best.modifiedDuration! - target) ? v : best
    );
  };

  const usdRef = pickHedge(["HARD_DOLLAR", "BOPREAL"]);
  const arsRef = pickHedge(["FIXED"]);
  const cerRef = pickHedge(["CER"]);
  const cerDv01RefNominalVN =
    cerRef && cerRef.dv01 && cerDv01 > 0
      ? Math.round((cerDv01 / cerRef.dv01) * 100)
      : null;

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
      cerDv01RefTicker: cerRef?.bond.ticker ?? null,
      cerDv01RefNominalVN,
      rotationHint,
    },
  };
}
