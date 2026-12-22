import catalogFile from "@/data/bonds_catalog.json";
import remFile from "@/data/rem_defaults.json";
import { projectCerIndex } from "@/engine/cerProjection";
import { buildDiscountTermStructure, deriveMarketImpliedMacroCurves } from "@/engine/curveEngine";
import {
  applyLiveMacroAnchor,
  createGlobalFromRem,
  getMacroForMonth,
  getSettlementDateTPlus1,
  iterateMonthlySegments,
  tamarTnaToTea,
  valuateBond,
  valuateCatalog,
  type DiscountCurveResolver,
} from "@/engine/dcfEngine";
import { buildQuoteQualityMap } from "@/lib/quoteMid";
import type {
  BondCatalogItem,
  BondType,
  BondValuation,
  MarketQuote,
  MonthlyMacroPoint,
  RemDefaults,
  ScenarioAssumptions,
} from "@/types/turbonos";

/**
 * Mercado sintético perfectamente arbitrado: todos los bonos valen exactamente lo que dan
 * una inflación, una TAMAR, una devaluación y una prima verdaderas. Ninguno está barato ni
 * caro, así que cualquier upside que muestre el modelo es error propio.
 */
export const FAIR_DATE = "2026-12-22";
export const CATALOG = (catalogFile as unknown as { bonds: BondCatalogItem[] }).bonds;

/** REM con el CER publicado hasta el 15 del mes en curso o siguiente, como en producción. */
function buildRem(date: string): RemDefaults {
  const base = applyLiveMacroAnchor(remFile as unknown as RemDefaults, null, date);
  const scenario = createGlobalFromRem(base);
  const lastPublished = `${date.slice(0, 7)}-15` <= date
    ? new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 15)).toISOString().slice(0, 10)
    : `${date.slice(0, 7)}-15`;
  const cerByDate: Record<string, number> = {};
  for (let i = -60; i <= 60; i++) {
    const d = new Date(Date.parse(`${date}T12:00:00Z`) + i * 864e5).toISOString().slice(0, 10);
    if (d > lastPublished) break;
    cerByDate[d] = projectCerIndex(d, base, (m) => getMacroForMonth(m, scenario).inflationMonthlyPct, {
      fallbackAnchor: { date: base.asOfDate, value: base.cerCurrent },
    }).value;
  }
  return { ...base, cerByDate, cerLastPublishedDate: lastPublished, cerCurrent: cerByDate[date], asOfDate: date };
}
export const FAIR_REM = buildRem(FAIR_DATE);

export interface MarketTruth {
  /** Prima verdadera sobre TAMAR en todos los plazos (pb). */
  spreadBps: number;
  /** Prima verdadera después de una fecha, si el mercado cambia de escalón. */
  far?: { from: string; spreadBps: number };
  /** Diferencia de la verdad contra el REM, por mes (idx) y para el largo plazo ("LT"). */
  shift?: (idx: number | "LT") => Partial<Omit<MonthlyMacroPoint, "month">>;
}

export function buildFairMarket({ spreadBps, far, shift }: MarketTruth) {
  const rem = FAIR_REM;
  const settle = getSettlementDateTPlus1(FAIR_DATE);
  const base = createGlobalFromRem(rem);
  const apply = <T extends Omit<MonthlyMacroPoint, "month">>(pt: T, idx: number | "LT"): T => {
    const d = shift?.(idx) ?? {};
    return {
      ...pt,
      inflationMonthlyPct: pt.inflationMonthlyPct + (d.inflationMonthlyPct ?? 0),
      tamarTNA: pt.tamarTNA + (d.tamarTNA ?? 0),
      devalMonthlyPct: pt.devalMonthlyPct + (d.devalMonthlyPct ?? 0),
    };
  };
  const truth: ScenarioAssumptions = {
    ...base,
    monthly: base.monthly.map((pt, i) => apply(pt, i)),
    longTerm: apply(base.longTerm, "LT"),
  };
  const curve: DiscountCurveResolver = {
    mode: "market_curve",
    getArsDiscountFactor: (days, payISO) => {
      let growth = 1;
      if (days > 0) {
        const accrue = (fromISO: string, toISO: string, bps: number) => {
          for (const s of iterateMonthlySegments(fromISO, toISO)) {
            const tna = getMacroForMonth(s.month, truth).tamarTNA + bps / 100;
            growth *= Math.pow(1 + tamarTnaToTea(tna) / 100, s.days / 365);
          }
        };
        const split = far && payISO > far.from ? far.from : payISO;
        accrue(settle, split, spreadBps);
        if (far && payISO > far.from) accrue(far.from, payISO, far.spreadBps);
      }
      return { discountFactor: 1 / growth, spotTeaPct: 0 };
    },
    getUsdDiscountFactor: (days, law, isBopreal) => {
      const t = days / 365;
      const y = 0.1 - 0.03 * Math.exp(-t / 3) + (isBopreal ? 0.005 : law === "ARG" ? 0.008 : 0);
      return { discountFactor: Math.pow(1 + y, -t), spotTeaPct: y * 100 };
    },
  };
  const mids: Record<string, number> = {};
  for (const bond of CATALOG) {
    const { presentValue } = valuateBond({
      bond, rem, globalScenario: truth, quote: null, priceMode: "mid",
      valuationDateISO: FAIR_DATE, discountCurve: curve, marketSession: "OPEN",
    });
    if (!(presentValue > 0)) continue;
    const isUsd = bond.type === "HARD_DOLLAR" || bond.type === "BOPREAL";
    for (const tk of isUsd ? [bond.tickerMEP, bond.tickerCCL] : [bond.ticker]) if (tk) mids[tk] = presentValue;
  }
  return { truth, mids };
}

const quoteAt = (ticker: string, p: number): MarketQuote => ({
  ticker, bid: p * 0.9995, ask: p * 1.0005, mid: p, last: p,
  bidSize: 1e6, askSize: 1e6, volume: 1e9, operationsCount: 500, pctChange: 0,
}) as MarketQuote;

/** Corre el mismo camino que la app (senderos implícitos → curva → valuación) sobre esos precios. */
export function runModel(
  mids: Record<string, number>,
  edit?: (implied: ScenarioAssumptions) => ScenarioAssumptions,
  /** Cambios a la cotización de un ticker (p. ej. sin volumen o con puntas abiertas). */
  quoteEdits: Record<string, Partial<MarketQuote>> = {}
) {
  const rem = FAIR_REM;
  const quotes: Record<string, MarketQuote> = {};
  for (const [tk, p] of Object.entries(mids)) quotes[tk] = { ...quoteAt(tk, p), ...quoteEdits[tk] };
  const familyByTicker: Record<string, BondType> = {};
  for (const b of CATALOG) for (const tk of [b.ticker, b.tickerMEP, b.tickerCCL]) if (tk) familyByTicker[tk] = b.type;
  const quoteQuality = buildQuoteQualityMap({ quotes, familyByTicker, marketSession: "OPEN" });
  const implied = deriveMarketImpliedMacroCurves({
    catalog: CATALOG, quotes, rem, valuationDateISO: FAIR_DATE, priceMode: "mid", devalSource: "dl", quoteQuality,
  });
  const base: ScenarioAssumptions = {
    ...createGlobalFromRem({ ...rem, monthly: implied.monthly, longTerm: implied.longTerm }),
    discountCurveMode: "market_curve",
  };
  const scenario = edit ? edit(base) : base;
  const curve = buildDiscountTermStructure({
    catalog: CATALOG, quotes, rem, scenario, valuationDateISO: FAIR_DATE, priceMode: "mid", quoteQuality,
  });
  const byTicker: Record<string, BondValuation> = {};
  for (const v of valuateCatalog({
    catalog: CATALOG, rem, globalScenario: scenario, overridesByTicker: {}, quotes, priceMode: "mid",
    valuationDateISO: FAIR_DATE, discountCurve: curve, quoteQualityByTicker: quoteQuality, marketSession: "OPEN",
  })) if (v.upsidePct !== null) byTicker[v.bond.ticker] = v;
  return { implied, curve, scenario, byTicker };
}
