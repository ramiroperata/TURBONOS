import { describe, expect, it } from "vitest";
import bondsCatalogData from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import { createGlobalFromRem, valuateBond } from "@/engine/dcfEngine";
import {
  PD_BAND_HIGH_RECOVERY_PCT,
  PD_BAND_LOW_RECOVERY_PCT,
  computeImpliedDefaultAnalysis,
} from "@/engine/defaultProbabilityEngine";
import {
  DEFAULT_RESTRUCTURING,
  computeDistressedTable,
  recoveryValue,
  resolveBaseExitYield,
} from "@/engine/distressedEngine";
import {
  computeEmbeddedPutAnalysis,
  margrabeTimeValue,
  priceDualOptionMargrabe,
} from "@/engine/optionsEngine";
import {
  NS_HIGH_RMSE_BPS,
  computeNelsonSiegelFitMetrics,
  fitNelsonSiegelZeroCurve,
  isWithinFitNoise,
  nelsonSiegelTransparency,
  type ZeroCurveBond,
} from "@/engine/zeroCurve";
import {
  DEFAULT_TAX_PROFILE,
  SIMPLIFIED_TAX_WARNING,
  computeNetYield,
  rankByNetYield,
  taxTransparency,
} from "@/engine/taxEngine";
import { DEFAULT_ARS_FIXED_RATE_VOL_PP } from "@/engine/optionMath";
import type { BondValuation, BondsCatalogFile, MarketQuote, RemDefaults, UstCurvePoint } from "@/types/turbonos";

const catalog = (bondsCatalogData as BondsCatalogFile).bonds;
const rem = remDefaultsData as RemDefaults;
const VAL_DATE = "2026-12-18";
const global = createGlobalFromRem(rem);

const UST: UstCurvePoint[] = [
  { years: 0.5, label: "6M", yieldPct: 4.5 },
  { years: 1, label: "1Y", yieldPct: 4.4 },
  { years: 2, label: "2Y", yieldPct: 4.2 },
  { years: 5, label: "5Y", yieldPct: 4.1 },
  { years: 10, label: "10Y", yieldPct: 4.3 },
  { years: 30, label: "30Y", yieldPct: 4.6 },
];

function valueWithPrice(ticker: string, priceFactor = 1): BondValuation {
  const bond = catalog.find((b) => b.ticker === ticker);
  if (!bond) throw new Error(ticker);
  const probe = valuateBond({ bond, rem, globalScenario: global, quote: null, priceMode: "mid", valuationDateISO: VAL_DATE });
  const px = probe.presentValue * priceFactor;
  const quote: MarketQuote = { ticker: probe.quoteTicker, bid: px, ask: px, last: px, mid: px, volume: 1e6 };
  return valuateBond({ bond, rem, globalScenario: global, quote, priceMode: "mid", valuationDateISO: VAL_DATE });
}

const globals = ["GD29", "GD30", "GD35", "GD38", "GD41", "GD46", "AL30", "AL35"].map((t) => valueWithPrice(t));

describe("PD implícita: banda por recupero RFV", () => {
  it("PD(RFV 25%) ≤ PD(base) ≤ PD(RFV 45%) y supuestos visibles", () => {
    const res = computeImpliedDefaultAnalysis({ valuations: globals, ustCurve: UST, recoveryPct: 35 });
    const band = res.transparency.bands?.[0];
    expect(band).toBeDefined();
    if (!band) return;
    expect(band.low).toBeLessThan(band.base);
    expect(band.base).toBeLessThan(band.high);
    expect(band.base).toBeCloseTo(res.summary.pd5yNyPct ?? -1, 1);
    expect(band.lowLabel).toBe(`RFV ${PD_BAND_LOW_RECOVERY_PCT}%`);
    expect(band.highLabel).toBe(`RFV ${PD_BAND_HIGH_RECOVERY_PCT}%`);
    expect(res.transparency.assumptions).toContain("Hazard rate constante en el tiempo");
    expect(res.transparency.assumptions).toContain("Recupero base RFV 35%");
    expect(res.transparency.assumptions).toContain("Curva libre de riesgo UST");
    expect(res.transparency.warnings.length).toBeGreaterThan(0);
  });

  it("precio ≤ recupero asumido: PD acotada a 100% y aviso, nunca NaN", () => {
    const distressed = ["GD35", "GD38", "GD41"].map((t) => valueWithPrice(t, 0.42));
    const res = computeImpliedDefaultAnalysis({ valuations: distressed, ustCurve: UST, recoveryPct: 20 });
    const band = res.transparency.bands?.[0];
    expect(band).toBeDefined();
    if (!band) return;
    expect(Number.isFinite(band.high)).toBe(true);
    expect(band.high).toBe(100);
    expect(res.transparency.warnings.some((w) => w.includes("Precio ≤ recupero"))).toBe(true);
  });
});

describe("Distressed: banda por exit yield", () => {
  it("VP(exit 16%) ≤ VP(base) ≤ VP(exit 10%) con upside/downside vs mid", () => {
    const t = computeDistressedTable(globals, DEFAULT_RESTRUCTURING, [10, 12, 14, 16]);
    const band = t.transparency.bands?.[0];
    expect(band).toBeDefined();
    if (!band) return;
    expect(resolveBaseExitYield([10, 12, 14, 16])).toBe(12);
    expect(band.low).toBeCloseTo(recoveryValue(DEFAULT_RESTRUCTURING, 16), 10);
    expect(band.base).toBeCloseTo(recoveryValue(DEFAULT_RESTRUCTURING, 12), 10);
    expect(band.high).toBeCloseTo(recoveryValue(DEFAULT_RESTRUCTURING, 10), 10);
    expect(band.low).toBeLessThan(band.base);
    expect(band.base).toBeLessThan(band.high);
    const row = t.rows[0];
    expect(row.outcomeBandPct.low).toBeLessThan(row.outcomeBandPct.base);
    expect(row.outcomeBandPct.base).toBeLessThan(row.outcomeBandPct.high);
    expect(row.outcomeBandPct.high).toBeCloseTo(((band.high * row.claimPer100) / 100 / row.price - 1) * 100, 10);
    expect(t.transparency.assumptions.some((a) => a.startsWith("Quita"))).toBe(true);
  });

  it("la base de la banda es la misma exit yield que usa el KPI del panel", () => {
    const t = computeDistressedTable(globals, DEFAULT_RESTRUCTURING, [10, 12, 14, 16]);
    expect(t.baseExitYieldPct).toBe(12);
    expect(t.baseExitIndex).toBe(1);
    expect(t.transparency.bands?.[0].base).toBe(t.recoveryPer100Claim[1]);
    expect(t.transparency.bands?.[0].baseLabel).toBe("Exit 12%");
    // Si el usuario edita las exit yields y saca el 12%, KPI y banda caen juntos a la primera.
    const edited = computeDistressedTable(globals, DEFAULT_RESTRUCTURING, [11, 13, 15, 17]);
    expect(edited.baseExitIndex).toBe(0);
    expect(edited.transparency.bands?.[0].base).toBe(edited.recoveryPer100Claim[0]);
    // Base explícita fuera de la lista: se respeta y no hay índice.
    const explicit = computeDistressedTable(globals, DEFAULT_RESTRUCTURING, [10, 12, 14, 16], 13);
    expect(explicit.baseExitYieldPct).toBe(13);
    expect(explicit.baseExitIndex).toBeNull();
  });
});

describe("Margrabe y PUT: bandas de valor tiempo", () => {
  it("TV(ρ + 0,25) ≤ TV(ρ) ≤ TV(ρ − 0,25) y TV(σ − 5) ≤ TV(σ) ≤ TV(σ + 5)", () => {
    const dual = catalog.find((b) => b.type === "DUAL_CER_TAMAR" || b.type === "DUAL_TAMAR_DL");
    if (!dual) throw new Error("sin duales en el catálogo");
    const pricing = priceDualOptionMargrabe(valueWithPrice(dual.ticker));
    expect(pricing?.transparency).toBeDefined();
    const [corr, vol] = pricing?.transparency?.bands ?? [];
    expect(corr.low).toBeLessThanOrEqual(corr.base);
    expect(corr.base).toBeLessThanOrEqual(corr.high);
    expect(corr.high).toBeGreaterThan(corr.low);
    expect(vol.low).toBeLessThanOrEqual(vol.base);
    expect(vol.base).toBeLessThanOrEqual(vol.high);
    expect(vol.high).toBeGreaterThan(vol.low);
    expect(corr.base).toBe(pricing?.timeValuePV);
  });

  it("margrabeTimeValue es monótono en ρ y σ (estricto con σ > 0)", () => {
    const tv = (va: number, vb: number, rho: number) => margrabeTimeValue(100, 100, 1, va, vb, rho);
    expect(tv(15, 10, 0.75)).toBeLessThan(tv(15, 10, 0.5));
    expect(tv(15, 10, 0.5)).toBeLessThan(tv(15, 10, 0.25));
    expect(tv(10, 5, 0.5)).toBeLessThan(tv(15, 10, 0.5));
    expect(tv(15, 10, 0.5)).toBeLessThan(tv(20, 15, 0.5));
  });

  it("PUT (TY30P): banda por volatilidad de tasa ± 5 pp", () => {
    const put = computeEmbeddedPutAnalysis(valueWithPrice("TY30P"));
    const band = put?.transparency?.bands?.[0];
    expect(band).toBeDefined();
    if (!band) return;
    expect(band.low).toBeLessThanOrEqual(band.base);
    expect(band.base).toBeLessThanOrEqual(band.high);
    expect(band.base).toBeCloseTo(put?.putFloorValuePV ?? -1, 10);
    // La base es la vol que usa la valuación (sin override disponible en pantalla).
    expect(band.baseLabel).toBe(`Vol ${DEFAULT_ARS_FIXED_RATE_VOL_PP} pp`);
  });
});

describe("Nelson-Siegel: métricas de ajuste", () => {
  it("RMSE y error máximo exactos", () => {
    const m = computeNelsonSiegelFitMetrics([10, -20, 30, -40], 2);
    expect(m.rmseBps).toBeCloseTo(Math.sqrt((100 + 400 + 900 + 1600) / 4), 12);
    expect(m.maxAbsErrorBps).toBe(40);
    expect(m.nodeCount).toBe(4);
    expect(m.lowNodeCountWarning).toBe(true);
    expect(m.highFitErrorWarning).toBe(m.rmseBps > NS_HIGH_RMSE_BPS);
    const six = computeNelsonSiegelFitMetrics([1, 2, 3, 4, 5, 6], 1);
    expect(six.lowNodeCountWarning).toBe(false);
    expect(six.highFitErrorWarning).toBe(false);
  });

  function nsBonds(n: number, noise = 0.002): ZeroCurveBond[] {
    const out: ZeroCurveBond[] = [];
    for (let i = 0; i < n; i++) {
      const years = 2 + i * 3;
      const flows = [];
      for (let k = 1; k <= years * 2; k++) flows.push({ t: k / 2, cf: k === years * 2 ? 103 : 3 });
      const y = 0.09 + 0.004 * i + (i % 2 === 0 ? noise : -noise);
      const price = flows.reduce((a, f) => a + f.cf * Math.exp(-y * f.t), 0);
      out.push({ ticker: `B${i}`, price, flows, duration: years * 0.8 });
    }
    return out;
  }

  it("4 vs 6 nodos: aviso de pocos nodos y residuos que reproducen el RMSE", () => {
    const fit4 = fitNelsonSiegelZeroCurve(nsBonds(4));
    const fit6 = fitNelsonSiegelZeroCurve(nsBonds(6));
    expect(fit4?.fitMetrics.nodeCount).toBe(4);
    expect(fit4?.fitMetrics.lowNodeCountWarning).toBe(true);
    expect(fit6?.fitMetrics.nodeCount).toBe(6);
    expect(fit6?.fitMetrics.lowNodeCountWarning).toBe(false);
    for (const fit of [fit4, fit6]) {
      if (!fit) throw new Error("sin ajuste");
      const res = Object.values(fit.residualBpsByTicker);
      const rmse = Math.sqrt(res.reduce((a, e) => a + e * e, 0) / res.length);
      expect(fit.fitMetrics.rmseBps).toBeCloseTo(rmse, 9);
      expect(fit.rmseBps).toBe(fit.fitMetrics.rmseBps);
      expect(fit.fitMetrics.maxAbsErrorBps).toBeCloseTo(Math.max(...res.map(Math.abs)), 9);
    }
  });

  it("Globales ruidosos: RMSE > 0 dispara highFitErrorWarning y withinFitNoise", () => {
    // Seis Globales sintéticos con ±60 pb de ruido alternado sobre una curva suave:
    // ningún Nelson-Siegel de 3 factores puede absorber ese zigzag.
    const noisy = nsBonds(6, 0.006);
    const fit = fitNelsonSiegelZeroCurve(noisy);
    if (!fit) throw new Error("sin ajuste");
    const m = fit.fitMetrics;
    expect(m.rmseBps).toBeGreaterThan(NS_HIGH_RMSE_BPS);
    expect(m.highFitErrorWarning).toBe(true);
    expect(m.lowNodeCountWarning).toBe(false);
    expect(m.maxAbsErrorBps).toBeGreaterThanOrEqual(m.rmseBps);
    const inside = Math.floor(m.rmseBps * 0.5);
    const outside = Math.ceil(m.rmseBps * 1.5);
    expect(isWithinFitNoise(inside, m.rmseBps)).toBe(true);
    expect(isWithinFitNoise(-inside, m.rmseBps)).toBe(true);
    expect(isWithinFitNoise(outside, m.rmseBps)).toBe(false);
    const t = nelsonSiegelTransparency(m, [
      { label: "Spread Ley ARG", bps: inside },
      { label: "Spread BOPREAL", bps: outside },
    ]);
    expect(t.warnings.some((w) => w.includes("Error de ajuste alto"))).toBe(true);
    const noiseWarnings = t.warnings.filter((w) => w.includes("ruido de ajuste"));
    expect(noiseWarnings.some((w) => w.includes("Spread Ley ARG"))).toBe(true);
    expect(noiseWarnings.some((w) => w.includes("Spread BOPREAL"))).toBe(false);
    // La versión con poco ruido no dispara el aviso.
    const clean = fitNelsonSiegelZeroCurve(nsBonds(6, 0.0005));
    expect(clean?.fitMetrics.rmseBps).toBeGreaterThan(0);
    expect(clean?.fitMetrics.highFitErrorWarning).toBe(false);
  });

  it("withinFitNoise cuando |spread| < RMSE", () => {
    expect(isWithinFitNoise(15, 38)).toBe(true);
    expect(isWithinFitNoise(-22, 38)).toBe(true);
    expect(isWithinFitNoise(45, 38)).toBe(false);
    expect(isWithinFitNoise(null, 38)).toBe(false);
    const t = nelsonSiegelTransparency(computeNelsonSiegelFitMetrics([30, -40, 45, -38, 41], 2), [
      { label: "Spread Ley ARG", bps: 22 },
    ]);
    expect(t.warnings.some((w) => w.includes("ruido de ajuste"))).toBe(true);
    expect(t.warnings.some((w) => w.includes("Ajuste acotado"))).toBe(true);
    expect(t.warnings.some((w) => w.includes("Error de ajuste alto"))).toBe(true);
  });
});

describe("Impuestos: arrastre y alcance", () => {
  it("taxDragBps exacto y aviso de régimen simplificado 2026", () => {
    const pj = computeNetYield(12, "titulo_publico", { ...DEFAULT_TAX_PROFILE, kind: "PJ", gananciasPct: 35 });
    expect(pj.netYieldPct).toBeCloseTo(7.8, 12);
    expect(pj.taxDragBps).toBeCloseTo((0.12 - 0.078) * 10_000, 9);
    const on = computeNetYield(8, "on_usd", DEFAULT_TAX_PROFILE);
    expect(on.taxDragBps).toBeCloseTo(75, 9);
    expect(computeNetYield(10, "titulo_publico", DEFAULT_TAX_PROFILE).taxDragBps).toBe(0);
    const rows = rankByNetYield(
      [{ ticker: "AL30", label: "AL30", currency: "USD", category: "titulo_publico", grossYieldPct: 10 }],
      DEFAULT_TAX_PROFILE
    );
    const t = taxTransparency(DEFAULT_TAX_PROFILE, rows);
    expect(t.warnings).toContain(SIMPLIFIED_TAX_WARNING);
    expect(t.assumptions[0]).toBe("Persona Humana");
    expect(t.assumptions.some((a) => a.startsWith("Título público"))).toBe(true);
    expect(taxTransparency({ ...DEFAULT_TAX_PROFILE, kind: "PJ" }).assumptions[0]).toBe("Persona Jurídica");
  });
});
