import { describe, expect, it } from "vitest";
import bondsCatalogData from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import { createGlobalFromRem, valuateBond } from "@/engine/dcfEngine";
import {
  computePortfolioCashflowCalendar,
  contractualPaymentCurrency,
  eligibleNominalsAtRecord,
  tradeSettlementDate,
} from "@/engine/portfolioCashflowEngine";
import { adjustFollowingBusinessDay, isArgHoliday } from "@/lib/calendarAR";
import type {
  BondCatalogItem,
  BondsCatalogFile,
  BondValuation,
  MarketQuote,
  PortfolioTrade,
  RemDefaults,
  ScenarioAssumptions,
} from "@/types/turbonos";

const catalog = (bondsCatalogData as BondsCatalogFile).bonds;
const rem = remDefaultsData as RemDefaults;
const TODAY = "2026-12-18";

function bond(ticker: string): BondCatalogItem {
  const b = catalog.find((x) => x.ticker === ticker);
  if (!b) throw new Error(`Falta ${ticker} en el catálogo`);
  return b;
}

function quote(ticker: string, px: number): MarketQuote {
  return { ticker, bid: px, ask: px, last: px, mid: px, volume: 1_000_000 };
}

function valuate(
  b: BondCatalogItem,
  px: number,
  opts: { today?: string; global?: ScenarioAssumptions } = {}
): BondValuation {
  return valuateBond({
    bond: b,
    rem,
    globalScenario: opts.global ?? createGlobalFromRem(rem),
    quote: quote(b.tickerMEP ?? b.ticker, px),
    priceMode: "mid",
    valuationDateISO: opts.today ?? TODAY,
  });
}

let seq = 0;
function trade(p: Partial<PortfolioTrade> & Pick<PortfolioTrade, "ticker" | "date">): PortfolioTrade {
  seq += 1;
  return {
    id: `t-${String(seq).padStart(3, "0")}`,
    side: "BUY",
    species: "ars",
    nominalVN: 10_000,
    pricePer100: 100,
    feePct: 0,
    fxMepAtTrade: 1500,
    ...p,
  };
}

const AL30 = bond("AL30");
const D30N7 = bond("D30N7");
const TX28 = bond("TX28");

describe("moneda contractual de pago", () => {
  it("AL30 comprado en pesos cobra en USD y D30N7 (dólar linked) cobra en ARS", () => {
    const cal = computePortfolioCashflowCalendar({
      trades: [
        trade({ ticker: "AL30", date: "2026-12-01", species: "ars", pricePer100: 90_000 }),
        trade({ ticker: "D30N7", date: "2026-12-01", species: "ars" }),
      ],
      valuations: [valuate(AL30, 52.3), valuate(D30N7, 140_000)],
      todayDate: TODAY,
    });
    const al30 = cal.events.filter((e) => e.ticker === "AL30");
    const dl = cal.events.filter((e) => e.ticker === "D30N7");
    expect(al30.length).toBeGreaterThan(3);
    expect(al30.every((e) => e.currency === "USD")).toBe(true);
    expect(dl.length).toBe(1);
    expect(dl[0].currency).toBe("ARS");

    // Totales crudos nunca mezclan monedas
    const usdSum = al30.reduce((s, e) => s + e.totalAmount, 0);
    const arsSum = dl.reduce((s, e) => s + e.totalAmount, 0);
    expect(cal.windows.allFuture.usdTotal).toBeCloseTo(usdSum, 6);
    expect(cal.windows.allFuture.arsTotal).toBeCloseTo(arsSum, 6);
    for (const b of cal.monthlyBuckets) {
      expect(b.arsTotal).toBeCloseTo(b.arsInterest + b.arsAmortization, 6);
      expect(b.usdTotal).toBeCloseTo(b.usdInterest + b.usdAmortization, 6);
      expect(b.totalUsdEquivalent).toBeUndefined();
    }
  });

  it("el equivalente en USD aparece solo con MEP > 0", () => {
    const params = {
      trades: [
        trade({ ticker: "AL30", date: "2026-12-01", species: "mep" as const }),
        trade({ ticker: "D30N7", date: "2026-12-01" }),
      ],
      valuations: [valuate(AL30, 52.3), valuate(D30N7, 140_000)],
      todayDate: TODAY,
    };
    const sinMep = computePortfolioCashflowCalendar({ ...params, mepRate: 0 });
    expect(sinMep.windows.allFuture.totalUsdEquivalent).toBeUndefined();
    const conMep = computePortfolioCashflowCalendar({ ...params, mepRate: 1500 });
    const all = conMep.windows.allFuture;
    expect(all.totalUsdEquivalent).toBeCloseTo(all.usdTotal + all.arsTotal / 1500, 6);
  });

  it("resuelve la moneda por contrato, no por especie", () => {
    expect(contractualPaymentCurrency({ type: "HARD_DOLLAR", currency: "USD" })).toBe("USD");
    expect(contractualPaymentCurrency({ type: "BOPREAL", currency: "USD" })).toBe("USD");
    expect(contractualPaymentCurrency({ type: "DOLLAR_LINKED", currency: "USD_LINKED_ARS" })).toBe("ARS");
    expect(contractualPaymentCurrency({ type: "DUAL_TAMAR_DL", currency: "ARS" })).toBe("ARS");
    expect(contractualPaymentCurrency({ type: "CER", currency: "ARS" })).toBe("ARS");
  });
});

describe("elegibilidad por fecha de registro", () => {
  // AL30: pago contractual 09/01/2027 (sábado) → pago 11/01/2027, registro 08/01/2027.
  const val = valuate(AL30, 52.3);
  const jan = val.projectedFlows[0];

  it("usa el pago ajustado y el registro que ya calculó dcfEngine", () => {
    expect(jan.paymentDate).toBe("2027-01-11");
    expect(jan.recordDate).toBe("2027-01-08");
  });

  it("un lote que liquida después del registro no cobra ese flujo pero sí los siguientes", () => {
    const cal = computePortfolioCashflowCalendar({
      trades: [
        // CI el día del registro: cobra
        trade({ ticker: "AL30", date: "2027-01-08", settlementTerm: "CI", nominalVN: 1_000 }),
        // 24 hs el día del registro: liquida el 11/01, ya es ex
        trade({ ticker: "AL30", date: "2027-01-08", species: "mep", settlementTerm: "24H", nominalVN: 2_000 }),
      ],
      valuations: [val],
      todayDate: TODAY,
    });
    const janEvt = cal.events.find((e) => e.paymentDate === "2027-01-11");
    const julEvt = cal.events.find((e) => e.paymentDate.startsWith("2027-07"));
    expect(janEvt?.eligibleNominals).toBe(1_000);
    expect(janEvt?.interestAmount).toBeCloseTo((jan.nominalCoupon * 1_000) / 100, 9);
    expect(julEvt?.eligibleNominals).toBe(3_000);
  });

  it("una venta parcial liquidada antes del registro reduce renta y amortización en proporción", () => {
    const cal = computePortfolioCashflowCalendar({
      trades: [
        trade({ ticker: "AL30", date: "2026-12-01", nominalVN: 10_000 }),
        trade({ ticker: "AL30", date: "2027-01-05", side: "SELL", nominalVN: 4_000 }),
      ],
      valuations: [val],
      todayDate: TODAY,
    });
    const e = cal.events.find((x) => x.paymentDate === "2027-01-11");
    expect(e?.eligibleNominals).toBe(6_000);
    expect(e?.interestAmount).toBeCloseTo(jan.nominalCoupon * 60, 9);
    expect(e?.amortizationAmount).toBeCloseTo(jan.nominalPrincipal * 60, 9);
    expect(e?.totalAmount).toBeCloseTo(jan.nominalAmount * 60, 9);
  });

  it("las ventas tienen piso 0 por lote y no restan de otra especie", () => {
    const moves = new Map([
      [
        "ars",
        [
          { settlementDate: "2026-12-01", order: 0, side: "BUY" as const, nominalVN: 1_000 },
          { settlementDate: "2026-12-02", order: 1, side: "SELL" as const, nominalVN: 5_000 },
        ],
      ],
      ["mep", [{ settlementDate: "2026-12-01", order: 2, side: "BUY" as const, nominalVN: 700 }]],
    ]);
    expect(eligibleNominalsAtRecord(moves, 0, "2027-01-08")).toBe(700);
    expect(eligibleNominalsAtRecord(moves, 300, "2026-12-01")).toBe(2_000);
  });

  it("liquidación: explícita, CI = día de la operación y 24 hs = T+1 hábil", () => {
    expect(tradeSettlementDate({ date: "2027-01-08", settlementTerm: "24H" })).toBe("2027-01-11");
    expect(tradeSettlementDate({ date: "2027-01-08", settlementTerm: "CI" })).toBe("2027-01-08");
    expect(tradeSettlementDate({ date: "2027-01-08" })).toBe("2027-01-08");
    expect(tradeSettlementDate({ date: "2027-01-08", settlementDate: "2027-01-12" })).toBe("2027-01-12");
  });

  it("en la ventana ex-cupón (registro < hoy < pago) el flujo queda CONFIRMED_EX_COUPON", () => {
    // Registro a 3 hábiles del pago: pago 11/01/2027, registro 06/01/2027, hoy 07/01/2027.
    const lagged: BondCatalogItem = { ...AL30, recordDateLagBdays: 3 };
    const v = valuate(lagged, 52.3, { today: "2027-01-07" });
    expect(v.exCouponFlows?.[0]?.recordDate).toBe("2027-01-06");
    const cal = computePortfolioCashflowCalendar({
      trades: [trade({ ticker: "AL30", date: "2026-12-01", nominalVN: 5_000 })],
      valuations: [v],
      todayDate: "2027-01-07",
    });
    const e = cal.events.find((x) => x.paymentDate === "2027-01-11");
    expect(e?.status).toBe("CONFIRMED_EX_COUPON");
    expect(e?.eligibleNominals).toBe(5_000);
    expect(cal.events.filter((x) => x.paymentDate > "2027-01-11").every((x) => x.status === "CONTRACTUAL")).toBe(true);

    // Comprado después del registro: no aparece el ex-cupón
    const late = computePortfolioCashflowCalendar({
      trades: [trade({ ticker: "AL30", date: "2027-01-07", nominalVN: 5_000 })],
      valuations: [v],
      todayDate: "2027-01-07",
    });
    expect(late.events.find((x) => x.paymentDate === "2027-01-11")).toBeUndefined();
  });

  it("las posiciones sin operaciones cobran completas", () => {
    const cal = computePortfolioCashflowCalendar({
      trades: [],
      legacyPositions: [{ id: "p1", ticker: "AL30", species: "mep", nominalVN: 2_500 }],
      valuations: [val],
      todayDate: TODAY,
    });
    expect(cal.events[0].eligibleNominals).toBe(2_500);
  });
});

describe("escenario y estados", () => {
  it("subir la inflación cambia los cobros CER y deja idénticos los hard dollar", () => {
    const base = createGlobalFromRem(rem);
    const hot: ScenarioAssumptions = {
      ...base,
      monthly: base.monthly.map((m) => ({ ...m, inflationMonthlyPct: m.inflationMonthlyPct + 1.5 })),
      longTerm: { ...base.longTerm, inflationMonthlyPct: base.longTerm.inflationMonthlyPct + 1.5 },
    };
    const trades = [
      trade({ ticker: "AL30", date: "2026-12-01" }),
      trade({ ticker: "TX28", date: "2026-12-01" }),
    ];
    const run = (g: ScenarioAssumptions) =>
      computePortfolioCashflowCalendar({
        trades,
        valuations: [valuate(AL30, 52.3, { global: g }), valuate(TX28, 1_400, { global: g })],
        todayDate: TODAY,
      });
    const a = run(base);
    const b = run(hot);
    const pick = (c: typeof a, tk: string) => c.events.filter((e) => e.ticker === tk).map((e) => e.totalAmount);
    expect(pick(b, "AL30")).toEqual(pick(a, "AL30"));
    const cerA = pick(a, "TX28");
    const cerB = pick(b, "TX28");
    expect(cerA.length).toBe(cerB.length);
    expect(cerB[cerB.length - 1]).toBeGreaterThan(cerA[cerA.length - 1]);
    expect(a.events.filter((e) => e.ticker === "TX28").every((e) => e.status === "PROJECTED")).toBe(true);
    expect(a.events.filter((e) => e.ticker === "AL30").every((e) => e.status === "CONTRACTUAL")).toBe(true);
  });

  it("ventanas 30 d / 90 d / 12 meses acumulan en forma anidada", () => {
    const cal = computePortfolioCashflowCalendar({
      trades: [trade({ ticker: "AL30", date: "2026-12-01" })],
      valuations: [valuate(AL30, 52.3)],
      todayDate: TODAY,
    });
    const { next30Days, next90Days, next12Months, allFuture } = cal.windows;
    // Enero entra en 30 días; julio no entra en 90 pero sí en 12 meses.
    expect(next30Days.usdTotal).toBeGreaterThan(0);
    expect(next90Days.usdTotal).toBeCloseTo(next30Days.usdTotal, 9);
    expect(next12Months.usdTotal).toBeGreaterThan(next90Days.usdTotal);
    expect(allFuture.usdTotal).toBeGreaterThan(next12Months.usdTotal);
    expect(allFuture.arsTotal).toBe(0);
  });

  it("pagos posteriores a 2030 respetan Following con los asuetos del 24/12 y 31/12", () => {
    const synthetic: BondCatalogItem = {
      ticker: "ZZ33",
      name: "Bono sintético USD 2033",
      type: "HARD_DOLLAR",
      currency: "USD",
      maturityDate: "2032-12-31",
      priceUnit: 100,
      cashflows: [
        { date: "2032-12-24", interest: 2, amortization: 0, amount: 2 },
        { date: "2032-12-31", interest: 2, amortization: 100, amount: 102 },
      ],
    };
    expect(isArgHoliday("2032-12-24")).toBe(true);
    expect(isArgHoliday("2032-12-31")).toBe(true);
    const cal = computePortfolioCashflowCalendar({
      trades: [trade({ ticker: "ZZ33", date: "2026-12-01", nominalVN: 1_000 })],
      valuations: [valuate(synthetic, 95)],
      todayDate: TODAY,
    });
    expect(cal.events.map((e) => e.paymentDate)).toEqual([
      adjustFollowingBusinessDay("2032-12-24"),
      adjustFollowingBusinessDay("2032-12-31"),
    ]);
    expect(cal.events.map((e) => e.paymentDate)).toEqual(["2032-12-27", "2033-01-03"]);
    expect(cal.events.map((e) => e.contractualDate)).toEqual(["2032-12-24", "2032-12-31"]);
    expect(cal.events[1].totalAmount).toBeCloseTo(1_020, 9);
  });
});
