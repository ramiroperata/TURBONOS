import { describe, expect, it } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import type { BondCatalogItem, MarketQuote, RemDefaults } from "@/types/turbonos";
import { createGlobalFromRem, valuateCatalog } from "../dcfEngine";
import {
  DEFAULT_RESTRUCTURING,
  computeDistressedTable,
  recoveryValue,
  restructuredFlows,
} from "../distressedEngine";
import { computeCaucionCft, computeLeverage, leverageGrid, takerCaucionTna } from "../leverageEngine";

const catalog = catalogFile.bonds as BondCatalogItem[];
const rem = remDefaultsData as RemDefaults;

describe("distressedEngine", () => {
  it("reproduce la matriz de recupero del manual (quita 20%, cupón 4%, 5+5 años)", () => {
    expect(recoveryValue(DEFAULT_RESTRUCTURING, 10)).toBeCloseTo(54.75, 2);
    expect(recoveryValue(DEFAULT_RESTRUCTURING, 12)).toBeCloseTo(48.59, 2);
    expect(recoveryValue(DEFAULT_RESTRUCTURING, 14)).toBeCloseTo(43.26, 2);
    expect(recoveryValue(DEFAULT_RESTRUCTURING, 16)).toBeCloseTo(38.65, 2);
    const flows = restructuredFlows(DEFAULT_RESTRUCTURING);
    const principal = flows.reduce((s, f) => s + f.amount, 0) - 0; // incluye cupones
    expect(flows).toHaveLength(20);
    expect(principal).toBeGreaterThan(80);
  });

  it("ordena por precio por cada 100 de reclamo y escala por residual", () => {
    const q = (t: string, px: number): MarketQuote => ({ ticker: t, bid: px, ask: px, last: px, mid: px });
    const vals = valuateCatalog({
      catalog,
      rem,
      globalScenario: createGlobalFromRem(rem),
      overridesByTicker: {},
      quotes: { AL30C: q("AL30C", 50), AL35C: q("AL35C", 62.7) },
      priceMode: "mid",
      valuationDateISO: "2026-12-18",
      usdPriceBasis: "ccl",
    });
    const t = computeDistressedTable(vals, DEFAULT_RESTRUCTURING, [10, 16]);
    const al30 = t.rows.find((r) => r.ticker === "AL30")!;
    const al35 = t.rows.find((r) => r.ticker === "AL35")!;
    expect(al35.pricePerClaim).toBeLessThan(al30.pricePerClaim);
    expect(t.rows[0].ticker).toBe("AL35");
    expect(al30.recoveryPer100[0]).toBeCloseTo((54.75 * al30.claimPer100) / 100, 1);
  });
});

describe("leverageEngine", () => {
  const base = {
    equity: 1_000_000,
    leverage: 2,
    assetTeaPct: 30,
    caucionTnaPct: 22,
    brokerTnaPct: 2,
    guaranteeFeePct30d: 0.045,
    days: 30,
    haircutFactor: 0.9,
  };
  it("CFT suma comisión y gastos de garantía con IVA", () => {
    expect(computeCaucionCft(base)).toBeCloseTo(22 + (2 + 0.045 * (365 / 30)) * 1.21, 6);
  });
  it("el margen tomador se suma como tasa, sin IVA", () => {
    expect(computeCaucionCft({ ...base, takerMarginPct: 1.5 }) - computeCaucionCft(base)).toBeCloseTo(1.5, 9);
    expect(takerCaucionTna(22, 1.5)).toBeCloseTo(23.5, 9);
    expect(computeLeverage({ ...base, takerMarginPct: 1.5 }).roeTeaPct).toBeLessThan(computeLeverage(base).roeTeaPct);
  });
  it("distancia a margin call según la fórmula d* = 1 − L/(A·a)", () => {
    const r = computeLeverage(base);
    const L = 1_000_000 * (1 + (r.cftTnaPct / 100) * (30 / 365));
    expect(r.marginCallDropPct!).toBeCloseTo((1 - L / (2_000_000 * 0.9)) * 100, 6);
    expect(r.marginCallDropStressPct!).toBeLessThan(r.marginCallDropPct!);
    expect(r.roeTeaPct).toBeGreaterThan(r.unleveredTeaPct);
  });
  it("detecta margin call inmediato con aforo bajo y mucho apalancamiento", () => {
    const r = computeLeverage({ ...base, leverage: 3, haircutFactor: 0.6 });
    expect(r.immediateCall).toBe(true);
    const grid = leverageGrid(base);
    expect(grid[0].marginCallDropPct!).toBeGreaterThan(grid[grid.length - 1].marginCallDropPct!);
    expect(computeLeverage({ ...base, leverage: 1 }).marginCallDropPct).toBeNull();
  });
});
