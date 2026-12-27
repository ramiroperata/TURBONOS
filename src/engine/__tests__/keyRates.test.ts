import { describe, expect, it } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import { createGlobalFromRem, valuateCatalog } from "@/engine/dcfEngine";
import { buildKeyRates, effectiveConvexity, KEY_RATE_YEARS, keyRateShares, keyRateWeights } from "@/engine/portfolio/keyRates";
import { computePortfolioLedgerAnalytics } from "@/engine/portfolioEngine";
import { atPutHorizon, putBondShockReturn } from "@/engine/putHorizon";
import close from "./fixtures/close_2026-12-18.json";
import type { BondCatalogItem, BondValuation, MarketQuote, PortfolioPosition, RemDefaults } from "@/types/turbonos";

const catalog = catalogFile.bonds as BondCatalogItem[];
const rem = remDefaultsData as RemDefaults;
const MEP = 1500;
const DATE = "2026-12-18";

const mids = new Map<string, number>();
const prices = close as unknown as Record<string, Record<string, number[]>>;
for (const family of ["fixed", "cer", "tamar", "dl"]) for (const [t, [p]] of Object.entries(prices[family])) mids.set(t, p);
for (const b of catalog) if (b.tickerMEP && prices.usd[b.ticker]) mids.set(b.tickerMEP, prices.usd[b.ticker][0]);
mids.set("TY30P", 118);
const quotes: Record<string, MarketQuote> = Object.fromEntries([...mids].map(([ticker, p]) => [ticker, { ticker, bid: p, ask: p, last: p, mid: p }]));
const valuations = valuateCatalog({ catalog, rem, globalScenario: createGlobalFromRem(rem), overridesByTicker: {}, quotes, priceMode: "mid", valuationDateISO: DATE, usdPriceBasis: "mep" });
const priced = valuations.filter((v) => v.marketPrice !== null && v.modifiedDuration !== null);
const of = (type: string, test: (v: BondValuation) => boolean = () => true) => priced.find((v) => v.bond.type === type && test(v))!;
const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

describe("duration por tramos", () => {
  it("reparte cada pago entre los dos plazos que lo rodean, y siempre suma 1", () => {
    expect(keyRateWeights(0.1)).toEqual([1, 0, 0, 0, 0, 0]);
    expect(keyRateWeights(2)).toEqual([0, 0, 1, 0, 0, 0]);
    expect(keyRateWeights(30)).toEqual([0, 0, 0, 0, 0, 1]);
    expect(keyRateWeights(3.5)).toEqual([0, 0, 0.5, 0.5, 0, 0]);
    for (let t = 0; t < 25; t += 0.13) expect(sum(keyRateWeights(t))).toBeCloseTo(1, 12);
  });

  it("todo bono con precio y duration se puede abrir por plazo", () => {
    expect(priced.length).toBeGreaterThan(30);
    for (const v of priced) {
      const shares = keyRateShares(v);
      expect(shares, v.bond.ticker).not.toBeNull();
      expect(sum(shares!)).toBeCloseTo(1, 10);
    }
  });

  it("coincide con mover un solo plazo y volver a valuar", () => {
    const v = of("HARD_DOLLAR", (x) => x.projectedFlows.length > 10);
    const y = v.impliedTEA! / 100;
    const value = (node: number, bump: number) =>
      sum(v.projectedFlows.map((f) => f.nominalAmount / Math.pow(1 + y + bump * keyRateWeights(f.daysFromSettlement / 365)[node], f.daysFromSettlement / 365)));
    const shares = keyRateShares(v)!;
    KEY_RATE_YEARS.forEach((_, i) => {
      const numeric = (value(i, -1e-4) - value(i, 1e-4)) / (2e-4 * value(i, 0));
      expect(shares[i] * v.modifiedDuration!).toBeCloseTo(numeric, 5);
    });
  });

  it("la convexity del bono con put sale de su valor con la opción", () => {
    const v = priced.find((x) => atPutHorizon(x).putHorizon)!;
    const convexity = effectiveConvexity(v)!;
    const md = atPutHorizon(v).modifiedDuration!;
    expect(-md + 0.5 * convexity * 0.01).toBeCloseTo(putBondShockReturn(v, 1)! * 100, 1);
    expect(effectiveConvexity(of("CER"))).toBe(of("CER").convexity);
  });
});

describe("cartera", () => {
  const picks = [of("HARD_DOLLAR"), of("FIXED"), of("CER"), of("CER", (v) => v !== of("CER")), of("TAMAR")];
  const positions = picks.map((v, i): PortfolioPosition => ({ id: String(i), ticker: v.bond.ticker, species: v.bond.type === "HARD_DOLLAR" ? "mep" : "ars", nominalVN: 100_000 * (i + 1) }));
  const { holdings } = computePortfolioLedgerAnalytics({
    trades: [],
    legacyPositions: positions,
    valuations,
    quotes,
    liveFx: { mep: MEP, ccl: MEP, canjePct: 0, brechaMepPct: 0, brechaCclPct: 0, mepPctChange: 0, cclPctChange: 0, sourceTicker: "AL30" },
    valuationDateISO: DATE,
  });
  const reading = buildKeyRates(holdings, valuations);

  it("cada familia va aparte y sus plazos suman el DV01 y la duration de siempre", () => {
    expect(reading.missing).toEqual([]);
    expect(reading.rows).toHaveLength(4);
    expect(sum(reading.rows.flatMap((r) => r.dv01Usd))).toBeCloseTo(sum(holdings.map((h) => h.dv01Usd)), 8);
    for (const r of reading.rows) expect(sum(r.durations)).toBeCloseTo(r.duration, 10);
    expect(reading.rows.filter((r) => r.isMargin)).toHaveLength(1);
    for (const r of reading.rows) expect(r.up100Pct + r.down100Pct).toBeGreaterThan(0);
  });

  it("un bono sin precio se avisa, no suma como cero", () => {
    const blind = valuations.map((v) => (v === picks[0] ? { ...v, impliedTEA: null, modifiedDuration: null, convexity: null } : v));
    expect(buildKeyRates(holdings, blind).missing).toEqual([picks[0].bond.ticker]);
  });
});
