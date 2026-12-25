import { describe, expect, it } from "vitest";
import { computeCorporatePurchase } from "@/engine/corporatePurchase";
import { computeCorporateBondsRows } from "@/engine/ecosystemEngine";
import { COST_PROFILES } from "@/engine/executionEngine";
import type { CorporateBondItem, CostProfileId, ExecutionCostConfig, MarketQuote } from "@/types/turbonos";

// Cotiza el 21/12/2026 y liquida el 22: la emisión empieza a devengar ese día.
const item: CorporateBondItem = {
  ticker: "TESTO", tickerMEP: "TESTD", tickerCCL: "TESTC", issuer: "Emisor", sector: "Energía", law: "NY",
  couponTnaPct: 8, maturityDate: "2028-12-22", paymentsPerYear: 2, dayCount: "30/360", residualPct: 100, issueDate: "2026-12-22",
  cashflows: ["2027-06-22", "2027-12-22", "2028-06-22", "2028-12-22"].map((date, i) => ({
    date, interest: 4, amortization: i === 3 ? 100 : 0, residualBefore: 100, amount: i === 3 ? 104 : 4,
  })) as CorporateBondItem["cashflows"],
  callTerms: { steps: [{ from: "2027-12-22", pricePct: 100 }], source: "test" },
};

const quote = (ticker: string, bid: number | null, ask: number | null, last: number | null = 100): MarketQuote => ({
  ticker, bid, ask, last, mid: bid !== null && ask !== null ? (bid + ask) / 2 : last,
});
const costs = (id: CostProfileId | "gratis"): ExecutionCostConfig => ({
  ...(id === "gratis" ? { brokerFeeBps: 0, bymaFeeBps: 0, ivaOnBroker: false } : COST_PROFILES[id]),
  shortBorrowTnaPct: 0, shortHorizonDays: 30,
});
const buy = (quotes: MarketQuote[], profile: CostProfileId | "gratis" = "gratis", bond = item) =>
  computeCorporatePurchase({
    item: bond,
    corpQuotes: Object.fromEntries(quotes.map((q) => [q.ticker, q])),
    costs: costs(profile),
    valuationDateISO: "2026-12-21",
  });

describe("rendimiento de compra de una ON", () => {
  it("a la par y sin comisión rinde el cupón", () => {
    expect(buy([quote("TESTD", 99, 100)]).mep.saPct).toBeCloseTo(8, 1);
  });

  it("paga la punta vendedora más comisión, IVA y derechos", () => {
    const { mep } = buy([quote("TESTD", 99, 100)], "minorista");
    // 30 pb + 21% de IVA + 1 pb de BYMA.
    expect(mep.paidPrice).toBeCloseTo(100.373, 6);
    // 0,373 puntos en una duration de 1,8 años: unos 20 pb menos por año.
    expect(mep.saPct!).toBeCloseTo(7.79, 1);
    expect(mep.saPct!).toBeLessThan(buy([quote("TESTD", 99, 100)]).mep.saPct! - 0.15);
  });

  it("sin comisión y con la venta igual al precio de la tabla, da la misma TIR que la tabla", () => {
    const row = computeCorporateBondsRows({
      catalog: [item], corpQuotes: { TESTD: quote("TESTD", null, null, 103) }, ustCurve: [{ years: 1, label: "1Y", yieldPct: 4 }],
      usdPriceBasis: "mep", usdYieldConvention: "sa", valuationDateISO: "2026-12-21",
    })[0];
    const { mep } = buy([quote("TESTD", 102, 103)]);
    expect(mep.teaPct).toBe(row.impliedTirTeaPct);
    expect(mep.yieldToWorst).toEqual(row.yieldToWorst);
  });

  it("MEP y cable van por separado: sin venta en una no toma la otra ni el último", () => {
    const { mep, cable } = buy([quote("TESTD", 104, 105), quote("TESTC", 97, null, 98)]);
    expect(mep).toMatchObject({ ticker: "TESTD", ask: 105, missing: null });
    expect(cable).toMatchObject({ ticker: "TESTC", ask: null, paidPrice: null, teaPct: null, yieldToWorst: null, missing: "NO_ASK" });
    expect(buy([]).mep.missing).toBe("NO_QUOTE");
    expect(buy([], "gratis", { ...item, tickerCCL: undefined }).cable.missing).toBe("NO_SPECIES");
  });

  it("la peor TIR se mide al precio pagado: la comisión puede dar vuelta el peor caso", () => {
    expect(buy([quote("TESTD", 99.5, 99.9)]).mep.yieldToWorst!.kind).toBe("MATURITY");
    expect(buy([quote("TESTD", 99.5, 99.9)], "minorista").mep.yieldToWorst!.kind).toBe("CALL");
  });

  it("sin la cláusula de rescate verificada, la peor TIR queda sin dato", () => {
    const { mep } = buy([quote("TESTD", 99, 100)], "gratis", { ...item, callTerms: undefined });
    expect(mep.teaPct).not.toBeNull();
    expect(mep.yieldToWorst).toBeNull();
  });

  it("avisa puntas abiertas, cruzadas o sin compradora, y no calcula con un precio en otra moneda", () => {
    expect(buy([quote("TESTD", 99, 100)]).mep.warning).toBeNull();
    expect(buy([quote("TESTD", 90, 101)]).mep.warning).toBe("Puntas abiertas (11,5%)");
    expect(buy([quote("TESTD", 101, 100)]).mep.warning).toContain("cruzadas");
    expect(buy([quote("TESTD", null, 100)]).mep.warning).toBe("Sin punta compradora");
    expect(buy([quote("TESTD", 149_000, 150_000)]).mep).toMatchObject({ teaPct: null, missing: "NOT_COMPUTABLE" });
  });
});
