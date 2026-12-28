import { describe, expect, it } from "vitest";
import bondsCatalogData from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import { createGlobalFromRem, valuateCatalog } from "@/engine/dcfEngine";
import { computePortfolioLedgerAnalytics } from "@/engine/portfolioEngine";
import type { BondCatalogItem, CalculatorSpecies, LiveFxSnapshot, MarketQuote, RemDefaults, UsdPriceBasis } from "@/types/turbonos";

const REM = remDefaultsData as unknown as RemDefaults;
const AL30 = (bondsCatalogData.bonds as unknown as BondCatalogItem[]).find((b) => b.ticker === "AL30")!;
const [MEP, CCL] = [1_500, 1_560];
const TODAY = "2026-12-28";
const SPECIES = ["ars", "mep", "ccl"] as const;

const q = (ticker: string, price: number): MarketQuote => ({ ticker, bid: price, ask: price, last: price, mid: price, volume: 1_000_000 });
/** El cable cotiza más barato en dólares: el canje. */
const QUOTES: Record<string, MarketQuote> = { AL30: q("AL30", 90_300), AL30D: q("AL30D", 60), AL30C: q("AL30C", 58) };
const without = (...tickers: string[]) => Object.fromEntries(Object.entries(QUOTES).filter(([t]) => !tickers.includes(t)));

function read(quotes: Record<string, MarketQuote>, basis: UsdPriceBasis = "ccl", fx: Partial<LiveFxSnapshot> = {}) {
  const valuations = valuateCatalog({
    catalog: [AL30],
    rem: REM,
    globalScenario: createGlobalFromRem(REM),
    overridesByTicker: {},
    quotes,
    priceMode: "mid",
    valuationDateISO: TODAY,
    usdPriceBasis: basis,
  });
  const { holdings } = computePortfolioLedgerAnalytics({
    trades: SPECIES.map((species, i) => ({
      id: `t${i}`,
      date: "2026-12-01",
      side: "BUY" as const,
      ticker: "AL30",
      species,
      nominalVN: 1_000,
      pricePer100: species === "ars" ? 90_000 : 60,
      feePct: 0,
      fxMepAtTrade: MEP,
      fxCclAtTrade: CCL,
    })),
    legacyPositions: [],
    valuations,
    quotes,
    liveFx: { mep: MEP, ccl: CCL, ...fx } as LiveFxSnapshot,
    valuationDateISO: TODAY,
  });
  return Object.fromEntries(holdings.map((h) => [h.position.species, h])) as Record<CalculatorSpecies, (typeof holdings)[number]>;
}

describe("un bono en dólares, por especie", () => {
  it("rinde según el precio de la especie que se tiene", () => {
    const h = read(QUOTES);
    // Más barato, más tasa. En pesos vale 90.300 / 1.500 = 60,2 dólares.
    expect(h.ccl.nativeYieldPct!).toBeGreaterThan(h.mep.nativeYieldPct! + 1);
    expect(h.mep.nativeYieldPct!).toBeGreaterThan(h.ars.nativeYieldPct!);
    expect(h.ccl.modifiedDuration).not.toBeCloseTo(h.mep.modifiedDuration!, 3);
    for (const s of SPECIES) expect(h[s].estimatedFrom).toBeUndefined();
  });

  it("no cambia con el dólar elegido en Renta fija", () => {
    const [mep, ccl] = [read(QUOTES, "mep"), read(QUOTES, "ccl")];
    for (const s of SPECIES) {
      expect(mep[s].nativeYieldPct).toBeCloseTo(ccl[s].nativeYieldPct!, 6);
      expect(mep[s].modifiedDuration).toBeCloseTo(ccl[s].modifiedDuration!, 6);
      expect(mep[s].dv01Usd).toBeCloseTo(ccl[s].dv01Usd, 8);
      expect(mep[s].marketValueArs).toBe(ccl[s].marketValueArs);
    }
  });

  it("sin cotización propia estima con otra especie y lo dice", () => {
    const noMep = read(without("AL30D"));
    expect(noMep.mep.pricePer100).toBeCloseTo((58 * CCL) / MEP, 9);
    expect(noMep.mep.estimatedFrom).toBe("ccl");
    expect(noMep.ccl.estimatedFrom).toBeUndefined();

    const noPesos = read(without("AL30"));
    expect(noPesos.ars.pricePer100).toBeCloseTo(60 * MEP, 6);
    expect(noPesos.ars.estimatedFrom).toBe("mep");

    const noCable = read(without("AL30C"));
    expect(noCable.ccl.pricePer100).toBeCloseTo((60 * MEP) / CCL, 9);
    expect(noCable.ccl.estimatedFrom).toBe("mep");

    // El cable que la app completa sola desde el MEP tampoco es una cotización.
    const derived = read({ ...without("AL30C"), AL30C: { ...q("AL30C", 57.7), isDerived: true } });
    expect(derived.ccl.estimatedFrom).toBe("mep");
  });

  it("sin el dólar para convertir, o sin ninguna especie, no hay precio ni tasa", () => {
    const noFx = read(without("AL30D", "AL30"), "ccl", { mep: null });
    expect(noFx.mep).toMatchObject({ pricePer100: null, nativeYieldPct: null, modifiedDuration: null });
    const none = read({});
    for (const s of SPECIES) expect(none[s]).toMatchObject({ pricePer100: null, nativeYieldPct: null });
  });
});
