import { describe, expect, it } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import remFile from "@/data/rem_defaults.json";
import close from "./fixtures/close_2026-12-18.json";
import { buildDiscountTermStructure } from "@/engine/curveEngine";
import { createGlobalFromRem } from "@/engine/dcfEngine";
import { computeGlobalForwards, forwardTeaPct } from "@/engine/globalForwards";
import { teaToUnit } from "@/engine/yieldDisplay";
import { fitNelsonSiegelZeroCurve, type ZeroCurveBond } from "@/engine/zeroCurve";
import type { BondCatalogItem, MarketQuote, RemDefaults } from "@/types/turbonos";

const catalog = (catalogFile as unknown as { bonds: BondCatalogItem[] }).bonds;
const rem = remFile as unknown as RemDefaults;

function curveWith(prices: Array<[string, number]>, mode: "market_curve" | "flat" = "market_curve") {
  const quotes: Record<string, MarketQuote> = {};
  for (const [ticker, p] of prices) {
    const tk = catalog.find((b) => b.ticker === ticker)!.tickerMEP!;
    quotes[tk] = { ticker: tk, bid: p, ask: p, last: p, mid: p, volume: 1e8, pctChange: 0 } as MarketQuote;
  }
  return buildDiscountTermStructure({
    catalog, quotes, rem, scenario: { ...createGlobalFromRem(rem), discountCurveMode: mode },
    valuationDateISO: close.date, usdPriceBasis: "mep",
  });
}
const globals = Object.entries(close.usd as unknown as Record<string, [number, number]>)
  .filter(([tk]) => tk.startsWith("GD"))
  .map(([tk, [p]]): [string, number] => [tk, p]);

describe("forwards de los Globales", () => {
  it("ejemplo de manual: ceros continuas 3,471% (1,5 a) y 3,521% (2 a) dan 3,67% continua y 3,71% semestral", () => {
    const tea = forwardTeaPct(Math.exp(-0.03471 * 1.5), Math.exp(-0.03521 * 2), 1.5, 2)!;
    expect(Math.log(1 + tea / 100) * 100).toBeCloseTo(3.671, 3);
    // Las dos ceros del ejemplo están redondeadas a tres decimales: da 3,705%.
    expect(Math.abs(teaToUnit(tea, "sa") - 3.71)).toBeLessThan(0.006);
  });

  it("sin plazo entre las dos fechas no hay forward", () => {
    expect(forwardTeaPct(0.9, 0.9, 2, 2)).toBeNull();
    expect(forwardTeaPct(0.9, 0.95, 2, 1)).toBeNull();
  });

  it("con una curva plana todas las forwards son la misma tasa y el rango no se abre", () => {
    const bonds: ZeroCurveBond[] = [2, 4, 7, 10, 15].map((n) => {
      const flows = Array.from({ length: n }, (_, i) => ({ t: i + 1, cf: i + 1 === n ? 105 : 5 }));
      return { ticker: `B${n}`, flows, price: flows.reduce((a, f) => a + f.cf / 1.1 ** f.t, 0), duration: n * 0.7 };
    });
    const out = computeGlobalForwards(
      bonds, fitNelsonSiegelZeroCurve(bonds)!, new Map(bonds.map((b) => [b.ticker, "2030-01-01"]))
    );
    const cells = out.cells.flat().filter((c) => c !== null);
    expect(cells).toHaveLength(15);
    for (const c of cells) {
      expect(c.forwardTeaPct).toBeCloseTo(10, 2);
      expect(c.range!.maxTeaPct - c.range!.minTeaPct).toBeLessThan(0.02);
    }
  });

  it("cierre del 18/12/2026: encadenar los tramos da la tasa cero con que se descuentan los bonos", () => {
    const curve = curveWith(globals);
    const { nodes, cells } = curve.getGlobalForwards!();
    expect(nodes.map((n) => n.maturityDate.slice(0, 4))).toEqual(["2029", "2030", "2035", "2038", "2041", "2046"]);
    let growth = 1;
    nodes.forEach((n, j) => {
      const from = j === 0 ? 0 : nodes[j - 1].years;
      growth *= (1 + cells[j][j]!.forwardTeaPct / 100) ** (n.years - from);
      expect(1 / growth).toBeCloseTo(curve.getUsdDiscountFactor(Math.round(n.years * 365), "NY").discountFactor, 8);
    });
    for (const c of cells.flat()) {
      if (!c) continue;
      expect(c.range!.minTeaPct).toBeLessThanOrEqual(c.forwardTeaPct);
      expect(c.range!.maxTeaPct).toBeGreaterThanOrEqual(c.forwardTeaPct);
    }
  });

  it("con tres Globales no hay rango, y con dos no hay forwards", () => {
    const three = curveWith(globals.filter(([tk]) => ["GD30", "GD38", "GD46"].includes(tk))).getGlobalForwards?.();
    expect(three?.degraded).toBe(true);
    expect(three?.cells[0][0]?.range).toBeNull();
    expect(curveWith(globals.slice(0, 2)).getGlobalForwards).toBeUndefined();
  });

  it("con tasa fija en el escenario no hay forwards de mercado", () => {
    expect(curveWith(globals, "flat").getGlobalForwards).toBeUndefined();
  });
});
