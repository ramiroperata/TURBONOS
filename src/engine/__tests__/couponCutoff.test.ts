import { describe, expect, it } from "vitest";
import catalogData from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import {
  computeFlowRecordDates,
  getCouponCutoffStatus,
  isFlowPayableForSettlement,
  resolveRecordDateLag,
} from "@/engine/couponCutEngine";
import { createGlobalFromRem, valuateBond } from "@/engine/dcfEngine";
import {
  buildPreTradeChecklist,
  calendarDaysToNextBusinessDay,
  computeCiVs24,
  computeCiVs24Breakevens,
  resolveCiVs24CutCashflow,
} from "@/engine/decisionEngine";
import { computePortfolioLedgerAnalytics } from "@/engine/portfolioEngine";
import { buildCalculatorContext } from "@/engine/bondCalculator";
import { addArgBusinessDays, isArgBusinessDay } from "@/lib/calendarAR";
import type {
  BondCatalogItem,
  BondsCatalogFile,
  BondValuation,
  LiveFxSnapshot,
  MarketQuote,
  PortfolioTrade,
  RemDefaults,
  SwitchSimulationResult,
} from "@/types/turbonos";

const bonds = (catalogData as BondsCatalogFile).bonds;
const rem = remDefaultsData as RemDefaults;
const globalScenario = createGlobalFromRem(rem);
const byTicker = (t: string): BondCatalogItem => {
  const b = bonds.find((x) => x.ticker === t);
  if (!b) throw new Error(`Falta ${t} en el catálogo`);
  return b;
};

const quote = (ticker: string, price: number): MarketQuote => ({
  ticker,
  bid: price,
  ask: price,
  last: price,
  mid: price,
});

function valuate(bond: BondCatalogItem, valuationDateISO: string, price = 70): BondValuation {
  return valuateBond({
    bond,
    rem,
    globalScenario,
    quote: quote(bond.ticker, price),
    priceMode: "mid",
    valuationDateISO,
  });
}

/** Rueda de CI, liquidación 24 hs y días corridos entre ambas. */
function legs(tradeDate: string) {
  const t1 = addArgBusinessDays(tradeDate, 1);
  return { ci: tradeDate, t1, days: calendarDaysToNextBusinessDay(tradeDate, isArgBusinessDay) };
}

describe("fecha de registro y elegibilidad de flujos", () => {
  it("default: 1 hábil antes del pago ajustado Following", () => {
    expect(resolveRecordDateLag({})).toEqual({ kind: "bdays", days: 1, isDefault: true });
    // GD30 paga el sábado 09/01/2027: se paga el lunes 11 y el registro es el viernes 8.
    expect(computeFlowRecordDates("2027-01-09")).toEqual({
      adjustedPaymentDate: "2027-01-11",
      recordDate: "2027-01-08",
    });
  });

  it("liquidación hasta el registro cobra; después no", () => {
    const flow = { date: "2027-01-09" };
    expect(isFlowPayableForSettlement(flow, "2027-01-08")).toBe(true);
    expect(isFlowPayableForSettlement(flow, "2027-01-11")).toBe(false);
  });

  it("lag custom de 3 hábiles", () => {
    const src = { recordDateLagBdays: 3 };
    expect(computeFlowRecordDates("2027-01-09", src).recordDate).toBe("2027-01-06");
    expect(isFlowPayableForSettlement({ date: "2027-01-09" }, "2027-01-06", src)).toBe(true);
    expect(isFlowPayableForSettlement({ date: "2027-01-09" }, "2027-01-07", src)).toBe(false);
  });

  it("lag de 15 días corridos prevalece sobre los hábiles y se cuenta desde la fecha contractual", () => {
    const src = { recordDateLagBdays: 3, recordDateLagCalendarDays: 15 };
    expect(resolveRecordDateLag(src)).toEqual({ kind: "calendar", days: 15, isDefault: false });
    expect(computeFlowRecordDates("2027-07-09", src).recordDate).toBe("2027-06-24");
    expect(isFlowPayableForSettlement({ date: "2027-07-09" }, "2027-06-24", src)).toBe(true);
    expect(isFlowPayableForSettlement({ date: "2027-07-09" }, "2027-06-25", src)).toBe(false);
  });

  it("valores inválidos vuelven al default explícito", () => {
    expect(resolveRecordDateLag({ recordDateLagBdays: 0 }).isDefault).toBe(true);
    expect(resolveRecordDateLag({ recordDateLagCalendarDays: 2.5 }).isDefault).toBe(true);
  });
});

describe("getCouponCutoffStatus", () => {
  const gd30 = byTicker("GD30");

  it("pago lunes, registro viernes: CI cobra, 24 hs ex y Δt = 3 días corridos", () => {
    const { ci, t1, days } = legs("2027-01-08");
    expect(t1).toBe("2027-01-11");
    expect(days).toBe(3);
    const st = getCouponCutoffStatus(gd30, ci, ci, t1);
    expect(st.status).toBe("CUTS_TODAY_IN_CI");
    expect(st.cutFlows).toHaveLength(1);
    expect(st.cutFlows[0]).toMatchObject({
      contractualDate: "2027-01-09",
      adjustedPaymentDate: "2027-01-11",
      recordDate: "2027-01-08",
      interest: 0.24,
      amortization: 8,
      currency: "USD",
      isProjected: false,
    });
    expect(st.cutFlows[0].total).toBeCloseTo(8.24, 10);
  });

  it("el día anterior no hay corte y el día de pago ya no queda flujo pendiente", () => {
    const prev = legs("2027-01-07");
    expect(getCouponCutoffStatus(gd30, prev.ci, prev.ci, prev.t1).status).toBe("NONE");
    const pay = legs("2027-01-11");
    expect(getCouponCutoffStatus(gd30, pay.ci, pay.ci, pay.t1).status).toBe("NONE");
  });

  it("pago después de un feriado puente (07 y 08/12/2026): registro el viernes 4, Δt = 5", () => {
    const bond: BondCatalogItem = {
      ticker: "PUENTE",
      name: "Bono sintético con pago en feriado puente",
      type: "FIXED",
      currency: "ARS",
      maturityDate: "2027-12-07",
      priceUnit: 100,
      cashflows: [
        { date: "2026-12-07", interest: 5, amortization: 0, amount: 5 },
        { date: "2027-12-07", interest: 5, amortization: 100, amount: 105 },
      ],
    };
    const dates = computeFlowRecordDates("2026-12-07");
    expect(dates.adjustedPaymentDate).toBe("2026-12-09");
    expect(dates.recordDate).toBe("2026-12-04");
    const { ci, t1, days } = legs("2026-12-04");
    expect(t1).toBe("2026-12-09");
    expect(days).toBe(5);
    const st = getCouponCutoffStatus(bond, ci, ci, t1);
    expect(st.status).toBe("CUTS_TODAY_IN_CI");
    expect(st.cutFlows[0]).toMatchObject({ total: 5, currency: "ARS" });
  });

  it("lag de 3 hábiles deja ambos plazos ex antes del pago (EX_COUPON_BOTH)", () => {
    const bond = { ...gd30, recordDateLagBdays: 3 };
    const { ci, t1 } = legs("2027-01-07");
    const st = getCouponCutoffStatus(bond, ci, ci, t1);
    expect(st.status).toBe("EX_COUPON_BOTH");
    expect(st.cutFlows[0].recordDate).toBe("2027-01-06");
    const cut = legs("2027-01-06");
    expect(getCouponCutoffStatus(bond, cut.ci, cut.ci, cut.t1).status).toBe("CUTS_TODAY_IN_CI");
  });

  it("lag de 15 corridos: corta en CI el 24/06/2027", () => {
    const bond = { ...gd30, recordDateLagCalendarDays: 15 };
    const { ci, t1 } = legs("2027-06-24");
    const st = getCouponCutoffStatus(bond, ci, ci, t1);
    expect(st.status).toBe("CUTS_TODAY_IN_CI");
    expect(st.cutFlows[0].contractualDate).toBe("2027-07-09");
  });
});

describe("dcfEngine y calculadora respetan la fecha de registro", () => {
  const al30 = byTicker("AL30");

  it("AL30 el día de corte: amortización + cupón quedan fuera del VP a T+1 y se exponen como ex-cupón", () => {
    const cum = valuate(al30, "2027-01-07");
    const ex = valuate(al30, "2027-01-08");
    expect(cum.projectedFlows[0].date).toBe("2027-01-09");
    expect(cum.couponCutoff?.status).toBe("NONE");

    expect(ex.settlementDate).toBe("2027-01-11");
    expect(ex.projectedFlows.some((f) => f.date === "2027-01-09")).toBe(false);
    expect(ex.exCouponFlows).toHaveLength(1);
    const exFlow = ex.exCouponFlows![0];
    expect(exFlow).toMatchObject({ date: "2027-01-09", exCoupon: true, presentValue: 0 });
    expect(exFlow.nominalPrincipal).toBe(8);
    expect(exFlow.nominalCoupon).toBeCloseTo(0.24, 10);
    expect(ex.couponCutoff?.status).toBe("CUTS_TODAY_IN_CI");
    expect(ex.couponCutoff?.cutFlows[0].total).toBeCloseTo(8.24, 10);

    const pvSum = ex.projectedFlows.reduce((a, f) => a + f.presentValue, 0);
    expect(ex.straightPresentValue).toBeCloseTo(pvSum, 10);
    // VR que ve el comprador a T+1: ya sin la amortización cortada (+ 2 días de corrido).
    expect(ex.technicalValue).toBeCloseTo(56, 2);
  });

  it("lag custom: un flujo con pago futuro pero registro vencido no se descuenta", () => {
    const bond = { ...al30, recordDateLagBdays: 3 };
    const v = valuate(bond, "2027-01-06"); // liquida el 07 > registro 06
    expect(v.projectedFlows.some((f) => f.date === "2027-01-09")).toBe(false);
    expect(v.exCouponFlows?.[0].date).toBe("2027-01-09");
    expect(v.couponCutoff?.status).toBe("CUTS_TODAY_IN_CI");
  });

  it("liquidación recibida (CI) todavía cobra el día de registro", () => {
    const ci = valuateBond({
      bond: al30,
      rem,
      globalScenario,
      quote: quote("AL30", 70),
      priceMode: "mid",
      valuationDateISO: "2027-01-08",
      settlementDateISO: "2027-01-08",
    });
    expect(ci.projectedFlows[0].date).toBe("2027-01-09");
    expect(ci.exCouponFlows).toHaveLength(0);
  });

  it("la calculadora de un CER usa la misma regla que el DCF", () => {
    const tx28 = { ...byTicker("TX28"), recordDateLagBdays: 3 };
    const valuation = valuate(tx28, "2027-05-05", 120); // liquida 06 > registro 05
    const liveFx: LiveFxSnapshot = {
      mep: 1200,
      ccl: 1250,
      canjePct: 4,
      brechaMepPct: null,
      brechaCclPct: null,
      mepPctChange: null,
      cclPctChange: null,
      sourceTicker: "AL30",
    };
    const ctx = buildCalculatorContext({
      valuation,
      rem,
      globalScenario,
      species: "ars",
      quotes: { TX28: quote("TX28", 120) },
      liveFx,
    });
    expect(ctx.pricingFlows.some((f) => f.date === "2027-05-10")).toBe(false);
    expect(valuation.projectedFlows.some((f) => f.date === "2027-05-10")).toBe(false);
  });
});

describe("CI vs 24 hs en día de corte", () => {
  const al30 = byTicker("AL30");
  const { ci, t1, days } = legs("2027-01-08");
  const cutoff = getCouponCutoffStatus(al30, ci, ci, t1);
  const fx = 1200; // ARS por USD implícito del par AL30 / AL30D
  const caucion = 30;

  it("C_cut incluye renta + amortización convertidas a pesos", () => {
    const cut = resolveCiVs24CutCashflow({ cutoff, priceCurrency: "ARS", fxArsPerUsd: fx });
    expect(cut.hasCouponCutoff).toBe(true);
    expect(cut.cutCashflow).toBeCloseTo(8.24 * fx, 8);
    expect(cut.interest).toBeCloseTo(0.24 * fx, 8);
    expect(cut.amortization).toBeCloseTo(8 * fx, 8);
    expect(cut.fxApplied).toBe(fx);
  });

  it("la tasa ajustada es coherente con la caución y la ingenua es absurda", () => {
    const cut = resolveCiVs24CutCashflow({ cutoff, priceCurrency: "ARS", fxArsPerUsd: fx });
    const p24 = 70_000; // 24 hs ya ex
    const be = computeCiVs24Breakevens({
      price24: p24,
      days,
      costPerLegPct: 0,
      caucionTnaPct: caucion,
      cutCashflow: cut.cutCashflow ?? undefined,
    })!;
    const pCI = be.parityPriceCI; // CI con cupón, en equilibrio con la caución
    expect(pCI).toBeCloseTo((p24 + 8.24 * fx) / (1 + 0.3 * (3 / 365)), 6);

    const adjusted = computeCiVs24({
      priceCI: pCI,
      price24: p24,
      days,
      costPerLegPct: 0,
      caucionTnaPct: caucion,
      hasCouponCutoff: true,
      cutCashflow: cut.cutCashflow,
    })!;
    expect(adjusted.grossTnaPct).toBeCloseTo(caucion, 6);
    expect(adjusted.hasCouponCutoff).toBe(true);
    expect(adjusted.cutoffCashflow).toBeCloseTo(8.24 * fx, 8);
    // En equilibrio exacto no queda ventaja contra la caución (ni positiva ni negativa).
    expect(Math.abs(adjusted.spreadVsCaucionBps ?? 1)).toBeLessThan(1e-6);
    expect(adjusted.warnings[0]).toContain("Corte de cupón entre CI y 24 hs");

    const naive = computeCiVs24({ priceCI: pCI, price24: p24, days, costPerLegPct: 0, caucionTnaPct: caucion })!;
    expect(naive.grossTnaPct).toBeLessThan(-1000);
  });

  it("sin C_cut resuelto nunca da señal de arbitraje", () => {
    const unresolved = resolveCiVs24CutCashflow({ cutoff, priceCurrency: "ARS", fxArsPerUsd: null });
    expect(unresolved.cutCashflow).toBeNull();
    const r = computeCiVs24({
      priceCI: 70_000,
      price24: 70_000,
      days,
      costPerLegPct: 0,
      caucionTnaPct: 0,
      hasCouponCutoff: true,
      cutCashflow: unresolved.cutCashflow,
    })!;
    expect(r.cutoffUnresolved).toBe(true);
    expect(r.direction).toBe("none");
    expect(r.spreadVsCaucionBps).toBeNull();
  });

  it("sin corte el flujo cortado es 0 y la fórmula no cambia", () => {
    const prev = legs("2027-01-07");
    const none = resolveCiVs24CutCashflow({
      cutoff: getCouponCutoffStatus(al30, prev.ci, prev.ci, prev.t1),
      priceCurrency: "ARS",
      fxArsPerUsd: fx,
    });
    expect(none).toMatchObject({ hasCouponCutoff: false, cutCashflow: 0 });
  });

  it("el checklist pre-operación advierte el corte", () => {
    const sellVal = valuate(al30, "2027-01-08");
    const buyVal = valuate(byTicker("GD35"), "2027-01-08");
    const result = {
      sellQuoteTicker: "AL30",
      buyQuoteTicker: "GD35",
      sellCurrency: "ARS",
      buyCurrency: "ARS",
      netPvGainPct: 1,
      totalFrictionBps: 20,
      yieldPickupNetBps: 50,
    } as unknown as SwitchSimulationResult;
    const items = buildPreTradeChecklist({
      result,
      sellVal,
      buyVal,
      canjePct: null,
      now: new Date("2027-01-08T15:00:00Z"),
    });
    const item = items.find((i) => i.id === "corte_ci_24");
    expect(item?.status).toBe("warn");
    expect(item?.detail).toContain("riesgo de acreditación/tipo de cambio");
  });
});

describe("bonos indexados en día de corte", () => {
  it("CER: C_cut usa el flujo proyectado con CER rezagado, no el cupón real base", () => {
    const tx28 = byTicker("TX28"); // paga lunes 10/05/2027 → registro viernes 07
    const v = valuate(tx28, "2027-05-07", 120);
    expect(v.couponCutoff?.status).toBe("CUTS_TODAY_IN_CI");
    const cutFlow = v.couponCutoff!.cutFlows[0];
    const exFlow = v.exCouponFlows![0];
    expect(cutFlow.isProjected).toBe(true);
    expect(cutFlow.currency).toBe("ARS");
    expect(cutFlow.total).toBeCloseTo(exFlow.nominalAmount, 8);
    expect(exFlow.projectionDetail).toMatch(/lag/);
    // 10,45 reales por 100 VN ajustados por CER/cerBase (≫ 10,45).
    expect(cutFlow.total!).toBeGreaterThan(10.45 * 10);

    const cut = resolveCiVs24CutCashflow({ cutoff: v.couponCutoff, priceCurrency: "ARS" });
    expect(cut.cutCashflow).toBeCloseTo(exFlow.nominalAmount, 8);
  });

  it("Dólar linked: C_cut en pesos al A3500 proyectado con lag; sin proyección queda sin resolver", () => {
    const d15 = byTicker("D15E7"); // paga viernes 15/01/2027 → registro jueves 14
    const v = valuate(d15, "2027-01-14", 120_000);
    expect(v.couponCutoff?.status).toBe("CUTS_TODAY_IN_CI");
    const cutFlow = v.couponCutoff!.cutFlows[0];
    expect(cutFlow.currency).toBe("ARS");
    expect(cutFlow.total).toBeCloseTo(v.exCouponFlows![0].nominalAmount, 8);
    expect(cutFlow.total!).toBeGreaterThan(100 * 100);

    const { ci, t1 } = legs("2027-01-14");
    const raw = getCouponCutoffStatus(d15, ci, ci, t1);
    expect(raw.cutFlows[0].total).toBeNull();
    expect(resolveCiVs24CutCashflow({ cutoff: raw, priceCurrency: "ARS" }).cutCashflow).toBeNull();
  });
});

describe("cartera: sin doble conteo ni agujeros entre ex-cupón y cobrado", () => {
  const al30 = byTicker("AL30");
  const liveFx: LiveFxSnapshot = {
    mep: 1200,
    ccl: 1250,
    canjePct: 4,
    brechaMepPct: null,
    brechaCclPct: null,
    mepPctChange: null,
    cclPctChange: null,
    sourceTicker: "AL30",
  };

  function ledger(tradeDate: string, valuationDateISO: string) {
    const v = valuate(al30, valuationDateISO);
    return {
      v,
      l: computePortfolioLedgerAnalytics({
        trades: [
          {
            id: "t1",
            date: tradeDate,
            side: "BUY",
            ticker: "AL30",
            species: "mep",
            nominalVN: 1000,
            pricePer100: 60,
            feePct: 0,
            fxMepAtTrade: 1200,
          },
        ],
        legacyPositions: [],
        valuations: [v],
        quotes: { AL30D: quote("AL30D", 60) },
        liveFx,
        valuationDateISO,
      }),
    };
  }

  it("día de registro: el flujo cortado queda como cobro a recibir y fuera del VP", () => {
    const { v, l } = ledger("2027-01-05", "2027-01-08");
    expect(v.projectedFlows.some((f) => f.date === "2027-01-09")).toBe(false);
    const rec = l.collectedCashflows.find((c) => c.date === "2027-01-09");
    expect(rec?.pendingPayment).toBe(true);
    expect(rec?.totalAmount).toBeCloseTo(82.4, 6);
    // También es el próximo cobro, una sola vez: Resumen y Radar lo muestran hasta que se paga.
    const next = l.upcomingCashflows.filter((c) => c.date === "2027-01-11");
    expect(next).toHaveLength(1);
    expect(next[0].totalAmount).toBeCloseTo(82.4, 6);
  });

  it("comprar liquidando después del registro no cobra el flujo", () => {
    const { l } = ledger("2027-01-11", "2027-01-11");
    expect(l.collectedCashflows.some((c) => c.date === "2027-01-09")).toBe(false);
  });

  it("comprar liquidando el día de registro sí cobra", () => {
    const { l } = ledger("2027-01-08", "2027-01-12");
    const got = l.collectedCashflows.find((c) => c.date === "2027-01-09");
    expect(got?.pendingPayment).toBe(false);
    expect(got?.totalAmount).toBeCloseTo(82.4, 6);
  });

  // AL30 paga el sábado 09/01/2027 (lunes 11): registro el viernes 8, 82,4 cada 1.000 VN.
  type TradePatch = Partial<PortfolioTrade> & Pick<PortfolioTrade, "id" | "date" | "side">;
  function book(patches: TradePatch[], valuationDateISO = "2027-01-12") {
    const v = valuate(al30, valuationDateISO);
    const trades: PortfolioTrade[] = patches.map((p) => ({
      ticker: "AL30",
      species: "mep",
      nominalVN: 1000,
      pricePer100: 60,
      feePct: 0,
      fxMepAtTrade: 1200,
      ...p,
    }));
    return computePortfolioLedgerAnalytics({
      trades,
      legacyPositions: [],
      valuations: [v],
      quotes: { AL30D: quote("AL30D", 60) },
      liveFx,
      valuationDateISO,
    });
  }
  const collected = (l: ReturnType<typeof book>) =>
    l.collectedCashflows.filter((c) => c.date === "2027-01-09").reduce((a, c) => a + c.totalAmount, 0);

  it("compra el día de registro: a 24 hs no cobra; en CI o sin plazo sí", () => {
    const buy: TradePatch = { id: "b", date: "2027-01-08", side: "BUY" };
    expect(collected(book([{ ...buy, settlementTerm: "24H" }]))).toBe(0);
    expect(collected(book([{ ...buy, settlementTerm: "CI" }]))).toBeCloseTo(82.4, 6);
    expect(collected(book([buy]))).toBeCloseTo(82.4, 6);
    // La rueda anterior a 24 hs liquida justo en el registro.
    expect(collected(book([{ ...buy, date: "2027-01-07", settlementTerm: "24H" }]))).toBeCloseTo(82.4, 6);
  });

  it("venta el día de registro: a 24 hs todavía cobra; en CI no", () => {
    const buy: TradePatch = { id: "a", date: "2026-12-01", side: "BUY" };
    const sell: TradePatch = { id: "s", date: "2027-01-08", side: "SELL" };
    expect(collected(book([buy, { ...sell, settlementTerm: "24H" }]))).toBeCloseTo(82.4, 6);
    expect(collected(book([buy, { ...sell, settlementTerm: "CI" }]))).toBe(0);
  });

  it("el plazo no cambia el costo de la compra ni el P&L de la venta", () => {
    const ex = book([{ id: "b", date: "2027-01-08", side: "BUY", settlementTerm: "24H" }]);
    expect(ex.openCostUsd).toBeCloseTo(600, 6);
    expect(ex.realizedPnlUsd).toBeCloseTo(0, 6);

    const buy: TradePatch = { id: "a", date: "2026-12-01", side: "BUY" };
    const sell: TradePatch = { id: "s", date: "2027-01-08", side: "SELL", pricePer100: 65 };
    const ci = book([buy, { ...sell, settlementTerm: "CI" }]);
    const t1 = book([buy, { ...sell, settlementTerm: "24H" }]);
    expect(ci.realizedPnlUsd).toBeCloseTo(50, 6);
    // A 24 hs se suma solo la amortización cobrada: el costo ya salió con la venta.
    expect(t1.realizedPnlUsd - t1.collectedAmortUsd).toBeCloseTo(50, 6);
  });

  it("lote mixto: la parte comprada ex no cobra ni baja su costo", () => {
    const held = book([{ id: "a", date: "2026-12-01", side: "BUY" }]);
    const mixed = book([
      { id: "a", date: "2026-12-01", side: "BUY" },
      { id: "b", date: "2027-01-08", side: "BUY", settlementTerm: "24H" },
    ]);
    expect(collected(mixed)).toBeCloseTo(82.4, 6);
    expect(mixed.openCostUsd).toBeCloseTo(held.openCostUsd + 600, 6);
    expect(mixed.realizedPnlUsd).toBeCloseTo(held.realizedPnlUsd, 6);
  });
});
