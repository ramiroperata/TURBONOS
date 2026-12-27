import { describe, expect, it } from "vitest";
import provincialesData from "@/data/provinciales_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import { createGlobalFromRem, valuateCatalog } from "@/engine/dcfEngine";
import { holdingTags } from "@/engine/portfolio/allocation";
import { familyInfo } from "@/engine/portfolioEngine";
import { validateProvincialEntry } from "@/lib/catalogValidation";
import { bondFlowsSince } from "@/lib/pastBondFlows";
import { provincialInfo } from "@/lib/portfolio/assetInfo";
import { holdingKeyOf, makeBondInstrument } from "@/lib/portfolio/eventAdapters";
import { bondOfSpecies } from "@/lib/portfolio/priceHistory";
import { PROVINCIAL_SUBTYPE, provincialBondsWithSchedule } from "@/lib/provincialBonds";
import type { BookHolding } from "@/types/portfolio";
import type { MarketQuote, ProvincialBondItem, RemDefaults } from "@/types/turbonos";

const catalog = provincialesData as ProvincialBondItem[];
const bonds = provincialBondsWithSchedule(catalog);
const ba37 = bonds.find((b) => b.ticker === "BA37D")!;
const flowOn = (ticker: string, date: string) => bonds.find((b) => b.ticker === ticker)!.cashflows.find((f) => f.date === date)!;

describe("provinciales con flujos cargados", () => {
  it("son los que tienen el documento de emisión leído", () => {
    expect(bonds.map((b) => b.ticker)).toEqual(["BA37D", "BB37D"]);
    for (const p of catalog.filter((b) => b.cashflows)) expect(p.termsSource?.url).toMatch(/^https:/);
  });

  it("pagan lo que dice la Resolución 387/2021", () => {
    // 86,04 de residual al 6,625% y una cuota de 3,28.
    expect(flowOn("BA37D", "2027-03-01")).toMatchObject({ residualBefore: 86.04, amortization: 3.28 });
    expect(flowOn("BA37D", "2027-03-01").interest).toBeCloseTo((86.04 * 6.625) / 200, 6);
    expect(flowOn("BA37D", "2024-09-01").interest).toBeCloseTo((98.17 * 6.375) / 200, 6);
    // La clase B no amortiza hasta septiembre de 2028.
    expect(flowOn("BB37D", "2028-03-01")).toMatchObject({ residualBefore: 100, amortization: 0 });
    expect(flowOn("BB37D", "2028-09-01").amortization).toBe(0.75);
    expect(flowOn("BB37D", "2037-09-01")).toMatchObject({ residualBefore: 5.97, amortization: 5.97 });
    for (const b of bonds) expect(b.cashflows.reduce((s, f) => s + (f.amortization ?? 0), 0)).toBeCloseTo(100, 6);
  });

  it("la TIR descuenta los flujos al precio en dólares", () => {
    const rem = remDefaultsData as RemDefaults;
    const quote = { ticker: "BA7DD", bid: 77.9, ask: 78.1, last: 78, mid: 78 } as MarketQuote;
    const [v] = valuateCatalog({
      catalog: [ba37], rem, globalScenario: createGlobalFromRem(rem), overridesByTicker: {},
      quotes: { BA7DD: quote }, priceMode: "mid", valuationDateISO: "2026-12-23", usdPriceBasis: "mep",
    });
    // Descuento propio, con las fechas de pago que usa la app: tiene que volver al precio.
    const settlement = Date.parse(v.settlementDate);
    const pv = v.projectedFlows.reduce(
      (s, f) => s + ((f.nominalCoupon + f.nominalPrincipal) / (1 + v.impliedTEA! / 100) ** ((Date.parse(f.paymentDate ?? f.date) - settlement) / 31_536_000_000)),
      0
    );
    expect(pv).toBeCloseTo(78, 1);
    expect(v.projectedFlows).toHaveLength(22);
  });

  it("el primer pago, del que no se cargó el monto, queda sin dato y no en cero", () => {
    const before = bondFlowsSince(ba37, "2022-01-01").filter((f) => f.date < "2022-09-01");
    expect(before.length).toBeGreaterThan(0);
    expect(before.every((f) => f.isUnknown)).toBe(true);
  });

  it("en Cartera son de la provincia, no del Tesoro", () => {
    expect(familyInfo("HARD_DOLLAR", PROVINCIAL_SUBTYPE).label).toBe("Provinciales");
    const holding = { holdingClass: "bond", symbol: "BA37D", name: ba37.name, familyLabel: "Provinciales", maturityDate: ba37.maturityDate } as BookHolding;
    const ref = { todayISO: "2026-12-23", bonds: new Map([[ba37.ticker, ba37]]), assets: () => null, corporates: () => null, provincials: provincialInfo };
    expect(holdingTags(holding, ref)).toMatchObject({ clase: "Provinciales", sector: "Provincias", credito: "Provincias", moneda: "Dólares", emisor: "Provincia de Buenos Aires" });
    const instrument = makeBondInstrument("BA37D", "mep", new Map([[ba37.ticker, ba37]]));
    expect(instrument).toMatchObject({ assetKind: "provincial", symbol: "BA7DD", paymentCurrency: "USD_MEP" });
    expect(holdingKeyOf(instrument)).toBe("bond:BA37D:mep");
    expect(bondOfSpecies("BA7DD")).toMatchObject({ species: "mep", currency: "USD" });
  });

  it("el validador rechaza un interés que no sale de la tasa y unas cuotas que no cierran", () => {
    const good = catalog.find((b) => b.ticker === "BA37D")!;
    const broken = (i: number, change: object) => ({ ...good, cashflows: good.cashflows!.map((f, n) => (n === i ? { ...f, ...change } : f)) });
    expect(validateProvincialEntry(good)).toEqual([]);
    expect(validateProvincialEntry(broken(9, { interest: 1 })).join()).toMatch(/no sale de la tasa/);
    expect(validateProvincialEntry(broken(30, { amortization: 1 })).join()).toMatch(/capital sin pagar/);
    expect(validateProvincialEntry({ ...good, termsSource: undefined }).join()).toMatch(/faltan la fuente/);
  });
});
