import { describe, expect, it } from "vitest";
import corporateData from "@/data/corporate_bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import { buildCalculatorContext, computeCalculatorSnapshot } from "@/engine/bondCalculator";
import { corporatePrice, pricedCorporateSpecies, withCorporatePrices } from "@/engine/corporatePrice";
import { createGlobalFromRem, valuateCatalog } from "@/engine/dcfEngine";
import { computeCorporateBondsRows } from "@/engine/ecosystemEngine";
import { computePortfolioLedgerAnalytics } from "@/engine/portfolioEngine";
import { corporateBondsWithSchedule } from "@/lib/corporateBonds";
import { computeQuoteMid } from "@/lib/quoteMid";
import type { CorporateBondItem, LiveFxSnapshot, MarketQuote, PortfolioPosition, RemDefaults, UsdPriceBasis } from "@/types/turbonos";

const TODAY = "2026-12-21";
const rem = remDefaultsData as RemDefaults;
const globalScenario = createGlobalFromRem(rem);
const liveFx = { mep: 1500, ccl: 1590 } as LiveFxSnapshot;
const catalog = (corporateData as { bonds: unknown[] }).bonds as CorporateBondItem[];

const quote = (ticker: string, bid: number | null, ask: number | null, last: number | null): MarketQuote => ({
  ticker, bid, ask, last, mid: computeQuoteMid(bid, ask, last, "OPEN"),
});
const byTicker = (...quotes: MarketQuote[]) => Object.fromEntries(quotes.map((q) => [q.ticker, q]));

/** Lo que arma la app con las cotizaciones del feed: filas, valuaciones y precios. */
function market(raw: Record<string, MarketQuote>, usdPriceBasis: UsdPriceBasis) {
  const quotes = withCorporatePrices(raw);
  const rows = computeCorporateBondsRows({
    catalog, corpQuotes: quotes, ustCurve: [{ years: 5, label: "5Y", yieldPct: 4 }],
    usdPriceBasis, usdYieldConvention: "tea", valuationDateISO: TODAY, fxMep: liveFx.mep,
  });
  const valuations = valuateCatalog({
    catalog: corporateBondsWithSchedule(catalog), rem, globalScenario, overridesByTicker: {},
    quotes, priceMode: "mid", valuationDateISO: TODAY, usdPriceBasis,
  });
  const find = (ticker: string) => ({
    row: rows.find((r) => r.item.ticker === ticker)!,
    valuation: valuations.find((v) => v.bond.ticker === ticker)!,
  });
  return { quotes, rows, valuations, find };
}

describe("precio de una ON", () => {
  it("punto medio con puntas razonables, último con puntas abiertas o cruzadas", () => {
    expect(corporatePrice(quote("X", 100, 101, 95))).toEqual({ price: 100.5, label: "Punto medio", warning: null });
    expect(corporatePrice(quote("X", 96, 106, 103.95))).toMatchObject({ price: 103.95, label: "Último" });
    expect(corporatePrice(quote("X", 101, 100, 99)).warning).toBe("Puntas cruzadas: precio del último operado");
  });

  it("sin operaciones dice qué precio usa, y sin nada no hay precio", () => {
    expect(corporatePrice(quote("X", null, 104, null))).toMatchObject({ price: 104, label: "Punta vendedora" });
    expect(corporatePrice(quote("X", 96, 106, null))).toMatchObject({ price: 101, label: "Punto medio" });
    expect(corporatePrice(quote("X", 96, 106, null)).warning).toContain("sin operaciones");
    expect(corporatePrice(quote("X", null, null, null)).price).toBeNull();
    expect(corporatePrice(undefined).price).toBeNull();
  });

  it("aplicarlo dos veces no lo cambia y saca las que no tienen precio", () => {
    const raw = byTicker(quote("A", 96, 106, 103.95), quote("B", 101, 100, null), quote("C", 100, 101, 95));
    const once = withCorporatePrices(raw);
    expect(Object.keys(once)).toEqual(["A", "C"]);
    expect(withCorporatePrices(once)).toEqual(once);
    expect(raw.A.mid).toBe(101);
  });
});

describe("un solo precio en toda la app", () => {
  it.each([
    ["puntas abiertas", quote("YMCXD", 96, 106, 103.95), 103.95],
    ["puntas razonables", quote("YMCXD", 103, 104, 99), 103.5],
    ["solo último", quote("YMCXD", null, null, 102), 102],
  ])("tabla, buscador, calculadora y cartera coinciden con %s", (_name, q, expected) => {
    const { quotes, valuations, find } = market(byTicker(q), "mep");
    const { row, valuation } = find("YMCXO");
    const context = buildCalculatorContext({ valuation, rem, globalScenario, species: "mep", quotes, liveFx });
    const snapshot = computeCalculatorSnapshot({
      context, input: { inputMode: "price", pricePer100: context.marketPriceForSpecies },
      nominalVN: 10_000, usdYieldConvention: "tea", arsYieldMetric: "tna",
    });
    const position: PortfolioPosition = { id: "1", ticker: "YMCXO", species: "mep", nominalVN: 1_000 };
    const [holding] = computePortfolioLedgerAnalytics({ trades: [], legacyPositions: [position], valuations, quotes, liveFx, valuationDateISO: TODAY }).holdings;

    expect(row.price).toBe(expected);
    expect(valuation.marketPrice).toBe(expected);
    expect(context.marketPriceForSpecies).toBe(expected);
    expect(holding.pricePer100).toBe(expected);
    expect(valuation.impliedTEA).toBeCloseTo(row.impliedTirTeaPct!, 6);
    expect(snapshot.yieldTeaPct).toBeCloseTo(row.impliedTirTeaPct!, 2);
  });
});

describe("MEP y cable no se mezclan", () => {
  const raw = byTicker(quote("PLC2D", null, null, 104.95), quote("YMCXD", null, null, 109), quote("YMCXC", null, null, 103), quote("PLC2O", null, null, 157_000));

  it("en cable, una ON que solo cotiza en MEP queda sin precio, sin TIR y al final", () => {
    const { rows, find } = market(raw, "ccl");
    expect(find("PLC2O").row).toMatchObject({
      displayTicker: "PLC2C", price: null, impliedTirTeaPct: null, spreadOverUstBps: null, yieldToWorst: null, volumeArsM: null,
    });
    expect(find("PLC2O").valuation.marketPrice).toBeNull();
    expect(rows[0].displayTicker).toBe("YMCXC");
    expect(rows.every((r) => r.displayTicker === r.item.tickerCCL)).toBe(true);
    expect(market(raw, "mep").find("PLC2O").row).toMatchObject({ displayTicker: "PLC2D", price: 104.95 });
  });

  it("un precio en pesos nunca se muestra como dólares", () => {
    const only = byTicker(quote("PLC2O", null, null, 157_000));
    expect(market(only, "mep").find("PLC2O").row.price).toBeNull();
  });

  it("la calculadora solo ofrece las especies con precio", () => {
    const { quotes, find } = market(raw, "ccl");
    const species = (ticker: string) =>
      pricedCorporateSpecies({ bond: find(ticker).valuation.bond, quotes, residual: 100, fxMep: liveFx.mep });
    expect(species("PLC2O")).toEqual(["mep", "ars"]);
    expect(species("YMCXO")).toEqual(["mep", "ccl"]);
    expect(species("YM34O")).toEqual([]);
    // Un precio en pesos cargado en la especie D no sirve para calcular.
    expect(
      pricedCorporateSpecies({ bond: { ticker: "PLC2O", tickerMEP: "PLC2D" }, quotes: byTicker(quote("PLC2D", null, null, 157_000)), residual: 100, fxMep: 1500 })
    ).toEqual([]);
  });

  it("la cartera pasa el precio de la otra especie por el canje, no lo copia", () => {
    const value = (species: PortfolioPosition["species"], quotes: Record<string, MarketQuote>, basis: UsdPriceBasis) => {
      const { valuations } = market(quotes, basis);
      const position: PortfolioPosition = { id: "1", ticker: "PLC2O", species, nominalVN: 100 };
      return computePortfolioLedgerAnalytics({ trades: [], legacyPositions: [position], valuations, quotes, liveFx, valuationDateISO: TODAY }).holdings[0];
    };
    const onlyMep = byTicker(quote("PLC2D", null, null, 106));
    const onlyCable = byTicker(quote("PLC2C", null, null, 100));
    expect(value("ccl", onlyMep, "mep")).toMatchObject({ pricePer100: 100, marketValueArs: 159_000 });
    expect(value("mep", onlyCable, "ccl")).toMatchObject({ pricePer100: 106, marketValueArs: 159_000 });
    expect(value("ars", onlyCable, "ccl")).toMatchObject({ pricePer100: 159_000, currency: "ARS" });
  });
});

describe("current yield", () => {
  it("es el mismo en la tabla y en la calculadora, y un primer cupón largo cuenta por lo que dura", () => {
    const raw = byTicker(...catalog.map((c) => quote(c.tickerMEP!, 99.5, 100.5, 100)));
    const { quotes, valuations, find } = market(raw, "mep");
    let checked = 0;
    for (const valuation of valuations) {
      if (valuation.currentYieldPct === null) continue;
      const context = buildCalculatorContext({ valuation, species: "mep", quotes, liveFx, rem, globalScenario });
      expect((context.annualizedNextCoupon! / valuation.marketPrice!) * 100, valuation.bond.ticker).toBeCloseTo(valuation.currentYieldPct, 8);
      checked++;
    }
    expect(checked).toBeGreaterThan(50);
    // YM43O paga 5,5% anual; su primer cupón junta nueve meses.
    expect(find("YM43O").valuation.currentYieldPct).toBeCloseTo(5.5, 1);
  });
});
