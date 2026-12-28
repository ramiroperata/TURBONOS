import { describe, expect, it } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import remFile from "@/data/rem_defaults.json";
import close from "./fixtures/close_2026-12-18.json";
import { computeCrossCurveAnalytics } from "@/engine/analyticsEngine";
import { buildFamilyCurveRows, type FamilyCurveRow } from "@/engine/curveSimulator";
import { createGlobalFromRem, valuateCatalog } from "@/engine/dcfEngine";
import {
  buildCorporateHeatmapRows,
  buildYieldHeatmap,
  heatmapCenterPct,
  heatmapConfigFor,
  heatmapLevels,
} from "@/engine/yieldHeatmap";
import type { BondCatalogItem, CorporateBondRow, MarketQuote, RemDefaults } from "@/types/turbonos";

const allCatalog = (catalogFile as unknown as { bonds: BondCatalogItem[] }).bonds;
const catalog = allCatalog.filter((b) => b.type === "HARD_DOLLAR");
const rem = remFile as unknown as RemDefaults;
/** Precio MEP y TIR que publicó 1816 para el cierre del 18/12/2026. */
const published = close.usd as unknown as Record<string, [price: number, tirPct: number]>;

const quotes: Record<string, MarketQuote> = {};
for (const b of catalog) {
  const p = published[b.ticker]?.[0];
  if (p && b.tickerMEP) {
    quotes[b.tickerMEP] = { ticker: b.tickerMEP, bid: p, ask: p, last: p, mid: p, volume: 1e8, pctChange: 0 } as MarketQuote;
  }
}
const scenario = createGlobalFromRem(rem);
const valuations = valuateCatalog({
  catalog, rem, globalScenario: scenario, overridesByTicker: {}, quotes, priceMode: "mid",
  valuationDateISO: close.date, usdPriceBasis: "mep",
});
const rows = buildFamilyCurveRows(valuations, computeCrossCurveAnalytics(valuations, rem, scenario, close.date, quotes), "SOBERANOS");
const heatmapAt = (levels: number[]) => new Map(buildYieldHeatmap(rows, "SOBERANOS", levels).map((h) => [h.row.ticker, h]));

const withYields = (yields: number[]) => yields.map((yieldPct) => ({ yieldPct }) as FamilyCurveRow);

describe("mapa de calor por TIR objetivo", () => {
  it("a la TIR que publica 1816, el precio no cambia", () => {
    expect(rows.length).toBe(15);
    for (const row of rows) {
      const [price, tirPct] = published[row.ticker];
      const cell = heatmapAt([tirPct]).get(row.ticker)!.cells[0];
      expect(Math.abs(cell.price! / price - 1) * 100, row.ticker).toBeLessThan(0.15);
    }
  });

  it("el AL y el GD de iguales flujos valen lo mismo a la misma TIR", () => {
    const map = heatmapAt([8, 12, 16]);
    for (const [arg, ny] of [["AL30", "GD30"], ["AL35", "GD35"], ["AE38", "GD38"], ["AL41", "GD41"]]) {
      map.get(arg)!.cells.forEach((cell, i) => expect(cell.price!).toBeCloseTo(map.get(ny)!.cells[i].price!, 6));
    }
  });

  it("a más TIR, menos precio, y cambia de signo en la TIR de hoy", () => {
    const levels = heatmapLevels(heatmapCenterPct(rows)!, 1);
    for (const { row, cells } of heatmapAt(levels).values()) {
      cells.forEach((cell, i) => {
        if (i > 0) expect(cell.price!).toBeLessThan(cells[i - 1].price!);
        expect(Math.sign(cell.priceChangePct!), `${row.ticker} al ${cell.levelPct}%`).toBe(Math.sign(row.yieldPct - cell.levelPct));
      });
    }
  });

  it("marca la columna más cercana a la TIR de hoy y ninguna si queda fuera del rango", () => {
    const map = heatmapAt([10, 11, 12, 13, 14]);
    expect(map.get("AL29")!.currentIndex).toBe(1); // 11,05%
    expect(map.get("GD35")!.currentIndex).toBe(2); // 12,20%
    expect(map.get("AO27")!.currentIndex).toBeNull(); // 2,44%
    expect(map.get("AO29")!.currentIndex).toBeNull(); // 16,88%
  });

  it("ordena por vencimiento", () => {
    const days = buildYieldHeatmap(rows, "SOBERANOS", [10]).map((h) => h.row.daysToMaturity);
    expect(days).toEqual([...days].sort((a, b) => a - b));
  });
});

describe("columnas del mapa de calor", () => {
  it("se centran en la mediana: un bono desarbitrado no las corre", () => {
    expect(heatmapCenterPct(withYields([12, 13, 14, 14.4, 60]))).toBe(14);
    expect(heatmapCenterPct([])).toBeNull();
  });

  it("no saltan con cada precio: hace falta más de un punto para moverlas", () => {
    expect(heatmapCenterPct(withYields([14.6]), 14)).toBe(14);
    expect(heatmapCenterPct(withYields([15.2]), 14)).toBe(15);
    expect(heatmapCenterPct([], 14)).toBe(14);
  });

  it("son trece, parejas y positivas", () => {
    expect(heatmapLevels(14, 1)).toEqual([8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
    expect(heatmapLevels(14, 0.5)[0]).toBe(11);
    expect(heatmapLevels(12, 2)).toEqual([2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26]);
  });

  it("admite tasas negativas con piso minLevelPct en CER/DL y precisión fina en TEM", () => {
    expect(heatmapLevels(2, 1, -10)).toEqual([-4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(heatmapLevels(-8, 1, -10)[0]).toBe(-10);
    expect(heatmapCenterPct(withYields([2.3, 2.4, 2.6]), null, 0.25)).toBe(2.5);
    expect(heatmapConfigFor("FIXED", "tem").steps).toEqual([0.1, 0.25, 0.5]);
    expect(heatmapConfigFor("FIXED", "tea").steps).toEqual([1, 2, 5]);
    expect(heatmapConfigFor("CER").minLevelPct).toBe(-10);
    expect(heatmapConfigFor("DL").minLevelPct).toBe(-10);
    expect(heatmapConfigFor("CORPORATES").caveat).toBeTruthy();
  });
});

describe("mapa de calor en otras familias y ONs", () => {
  const synthQuotes: Record<string, MarketQuote> = {};
  const baseVals = valuateCatalog({
    catalog: allCatalog,
    rem,
    globalScenario: scenario,
    overridesByTicker: {},
    quotes: synthQuotes,
    priceMode: "mid",
    valuationDateISO: close.date,
    usdPriceBasis: "mep",
  });
  for (const v of baseVals) {
    if (v.presentValue > 0) {
      const tk = v.bond.type === "HARD_DOLLAR" || v.bond.type === "BOPREAL" ? (v.bond.tickerMEP ?? v.bond.ticker) : v.bond.ticker;
      synthQuotes[tk] = { ticker: tk, bid: v.presentValue, ask: v.presentValue, last: v.presentValue, mid: v.presentValue, volume: 1e8, pctChange: 0 } as MarketQuote;
    }
  }
  const allVals = valuateCatalog({
    catalog: allCatalog,
    rem,
    globalScenario: scenario,
    overridesByTicker: {},
    quotes: synthQuotes,
    priceMode: "mid",
    valuationDateISO: close.date,
    usdPriceBasis: "mep",
  });
  const allAnalytics = computeCrossCurveAnalytics(allVals, rem, scenario, close.date, synthQuotes);

  it.each([
    ["BOPREAL", undefined],
    ["CER", undefined],
    ["DL", undefined],
    ["FIXED", "tem"],
    ["FIXED", "tea"],
    ["TAMAR", "tea"],
    ["DUAL", "tea"],
  ] as const)("%s (%s): monótono y ~0% en su tasa actual", (family, metric) => {
    const familyRows = buildFamilyCurveRows(allVals, allAnalytics, family, metric);
    expect(familyRows.length).toBeGreaterThan(0);
    const sample = familyRows[0];
    const atOwn = buildYieldHeatmap([sample], family, [sample.yieldPct], metric)[0].cells[0];
    expect(atOwn.priceChangePct).not.toBeNull();
    expect(Math.abs(atOwn.priceChangePct!)).toBeLessThan(0.2);

    const cfg = heatmapConfigFor(family, metric);
    const levels = heatmapLevels(heatmapCenterPct([sample], null, cfg.centerPrecision)!, cfg.defaultStep, cfg.minLevelPct);
    const cells = buildYieldHeatmap([sample], family, levels, metric)[0].cells;
    expect(cells.length).toBe(13);
    for (let i = 1; i < cells.length; i++) {
      if (cells[i].price !== null && cells[i - 1].price !== null) {
        expect(cells[i].price!).toBeLessThanOrEqual(cells[i - 1].price! + 1e-6);
      }
    }
  });

  it("buildCorporateHeatmapRows y CORPORATES usan precio/TIR visible y respetan monotonía", () => {
    const sampleVal = valuations.find((v) => v.bond.ticker === "AL30")!;
    const corpRow = {
      item: { ticker: sampleVal.bond.ticker, issuer: "Test SA", maturityDate: sampleVal.bond.maturityDate },
      displayTicker: "AL30D",
      price: sampleVal.marketPrice,
      impliedTirTeaPct: sampleVal.impliedTEA,
      modifiedDuration: sampleVal.modifiedDuration,
    } as unknown as CorporateBondRow;
    const adapted = buildCorporateHeatmapRows([corpRow], { [sampleVal.bond.ticker]: sampleVal });
    expect(adapted).toHaveLength(1);
    const result = buildYieldHeatmap(adapted, "CORPORATES", [8, 12, 16])[0].cells;
    expect(result[0].price!).toBeGreaterThan(result[1].price!);
    expect(result[1].price!).toBeGreaterThan(result[2].price!);
  });
});
