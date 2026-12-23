import { describe, expect, it } from "vitest";
import bondsCatalogData from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import { buildDiscountTermStructure } from "@/engine/curveEngine";
import {
  createGlobalFromRem,
  diffCalendarDays,
  getSettlementDateTPlus1,
  resolveBondCer,
  valuateBond,
} from "@/engine/dcfEngine";
import {
  auctionPriceToRate,
  auctionRateToPrice,
  defaultAuctionSettlementDate,
  deliveredBondCutsBetween,
  evaluateCashAuctionItem,
  evaluateSwapAuctionItem,
  findCatalogBond,
  fixedPriceFromTem,
  fixedRatesFromPrice,
  parsePrimaryAuctionCall,
  resolveAuctionFunding,
  resolveAuctionInstrument,
  temToTea,
  type PrimaryAuctionContext,
} from "@/engine/primaryAuctionEngine";
import { subArgBusinessDays } from "@/lib/calendarAR";
import type {
  BondsCatalogFile,
  CashAuctionEvaluation,
  MarketQuote,
  PrimaryAuctionCall,
  PrimaryAuctionItem,
  PrimaryAuctionItemResult,
  QuoteQuality,
  RemDefaults,
  ScenarioAssumptions,
  SwapAuctionEvaluation,
} from "@/types/turbonos";

const catalog = (bondsCatalogData as BondsCatalogFile).bonds;
const rem = remDefaultsData as RemDefaults;
const VAL_DATE = "2026-12-18"; // viernes
const T1 = getSettlementDateTPlus1(VAL_DATE); // lunes 21/12
const global: ScenarioAssumptions = { ...createGlobalFromRem(rem), discountCurveMode: "market_curve" };

function seededQuotes(): Record<string, MarketQuote> {
  const quotes: Record<string, MarketQuote> = {};
  for (const b of catalog) {
    const v = valuateBond({ bond: b, rem, globalScenario: global, quote: null, priceMode: "mid", valuationDateISO: VAL_DATE });
    const px = v.presentValue;
    quotes[v.quoteTicker] = { ticker: v.quoteTicker, bid: px * 0.998, ask: px * 1.002, last: px, mid: px, volume: 1_000_000 };
  }
  return quotes;
}

const quotes = seededQuotes();
const FRESH: QuoteQuality = { status: "FRESH", bidAskSpreadPct: 0.4, curveWeight: 1, excludedFromCurve: false };
const quality: Record<string, QuoteQuality> = Object.fromEntries(Object.keys(quotes).map((t) => [t, FRESH]));
const discountCurve = buildDiscountTermStructure({
  catalog,
  quotes,
  rem,
  scenario: global,
  valuationDateISO: VAL_DATE,
  quoteQuality: quality,
});

function ctx(overrides: Partial<PrimaryAuctionContext> = {}): PrimaryAuctionContext {
  return {
    catalog,
    rem,
    globalScenario: global,
    quotes,
    quoteQualityByTicker: quality,
    discountCurve,
    valuationDateISO: VAL_DATE,
    executionCosts: { brokerFeeBps: 0, bymaFeeBps: 0, ivaOnBroker: false, shortBorrowTnaPct: 0, shortHorizonDays: 7 },
    caucion: { d1Tna: 30, d7Tna: 31, d30Tna: 32, source: "argentinadatos", shortest: { days: 1, tna: 30, date: "2026-12-21" } },
    ...overrides,
  };
}

function call(items: PrimaryAuctionItem[], extra: Partial<PrimaryAuctionCall> = {}): PrimaryAuctionCall {
  return {
    schemaVersion: 1,
    title: "Test",
    auctionDate: VAL_DATE,
    settlementDate: "2026-12-22",
    primaryCommissionPct: 0,
    items,
    ...extra,
  };
}

const lecap = catalog
  .filter((b) => b.type === "FIXED" && b.cashflows.length === 1 && diffCalendarDays(T1, b.maturityDate) > 120)
  .sort((a, b) => a.maturityDate.localeCompare(b.maturityDate))[0];
const longLecap = catalog
  .filter((b) => b.type === "FIXED" && b.cashflows.length === 1 && diffCalendarDays(T1, b.maturityDate) > 200)
  .sort((a, b) => a.maturityDate.localeCompare(b.maturityDate))[0];
const shortLecap = catalog
  .filter((b) => b.type === "FIXED" && b.cashflows.length === 1 && b.maturityDate > "2027-01-05")
  .sort((a, b) => a.maturityDate.localeCompare(b.maturityDate))[0];
const boncer = catalog
  .filter((b) => b.type === "CER" && b.cashflows.length === 1 && diffCalendarDays(T1, b.maturityDate) > 90)
  .sort((a, b) => a.maturityDate.localeCompare(b.maturityDate))[0];

function reopening(ticker: string, bid: Partial<PrimaryAuctionItem> = {}): PrimaryAuctionItem {
  const bond = findCatalogBond(catalog, ticker);
  if (!bond) throw new Error(ticker);
  return {
    id: `r-${ticker}`,
    label: ticker,
    mode: "REOPENING",
    entryType: "CASH",
    family: bond.type as PrimaryAuctionItem["family"],
    reopeningTicker: ticker,
    bidInputMode: "PRICE_PER_100",
    bidValue: quotes[ticker].ask ?? 0,
    ...bid,
  };
}

function cash(r: PrimaryAuctionItemResult): CashAuctionEvaluation {
  if (!r.ok) throw new Error(r.error);
  if (r.evaluation.entryType !== "CASH") throw new Error("no es contado");
  return r.evaluation;
}

function swap(r: PrimaryAuctionItemResult): SwapAuctionEvaluation {
  if (!r.ok) throw new Error(r.error);
  if (r.evaluation.entryType !== "SWAP") throw new Error("no es canje");
  return r.evaluation;
}

describe("1. FIXED: precio c/100 ⇄ c/1.000 ⇄ TEM/TEA", () => {
  it("cierra el círculo con error < 1e-9", () => {
    const F = 124.49;
    const d = 253;
    for (const p of [80, 93.137, 99.99, 112.5]) {
      const { temPct, teaPct } = fixedRatesFromPrice(F, p, d);
      expect(Math.abs(fixedPriceFromTem(F, temPct, d) - p)).toBeLessThan(1e-9);
      expect(Math.abs(temToTea(temPct) - teaPct)).toBeLessThan(1e-9);
      const per1000 = p * 10;
      expect(Math.abs(fixedRatesFromPrice(F, per1000 / 10, d).temPct - temPct)).toBeLessThan(1e-9);
    }
  });

  it("la entrada por tasa, c/100 o c/1.000 da el mismo precio en el motor", () => {
    const c = ctx();
    const base = call([]);
    const res = resolveAuctionInstrument(reopening(lecap.ticker), base.settlementDate, c);
    if (!res.ok) throw new Error(res.error);
    const rate = auctionPriceToRate(res.instrument, "FIXED", 95.4321, base.settlementDate, c);
    expect(rate).not.toBeNull();
    const back = auctionRateToPrice(res.instrument, "FIXED", rate?.nativePct ?? 0, base.settlementDate, c);
    expect(Math.abs((back ?? 0) - 95.4321)).toBeLessThan(1e-9);

    const byRate = cash(evaluateCashAuctionItem(reopening(lecap.ticker, { bidInputMode: "RATE", bidValue: rate?.nativePct ?? 0 }), base, c));
    const by1000 = cash(evaluateCashAuctionItem(reopening(lecap.ticker, { bidInputMode: "PRICE_PER_1000", bidValue: 954.321 }), base, c));
    expect(Math.abs(byRate.bidPricePer100 - 95.4321)).toBeLessThan(1e-9);
    expect(Math.abs(by1000.bidPricePer100 - 95.4321)).toBeLessThan(1e-9);
    expect(Math.abs(by1000.bidPricePer1000 - 954.321)).toBeLessThan(1e-9);
  });
});

describe("2. Descalce T+1 vs T+2 y fondeo con caución", () => {
  it("P_be sube exactamente el factor de fondeo y el premio es positivo", () => {
    const c = ctx();
    const item = reopening(lecap.ticker);
    const sameDay = cash(evaluateCashAuctionItem(item, call([item], { settlementDate: T1 }), c));
    const plusOne = cash(evaluateCashAuctionItem(item, call([item], { settlementDate: "2026-12-22" }), c));
    expect(sameDay.funding.days).toBe(0);
    expect(sameDay.funding.factor).toBe(1);
    expect(plusOne.funding.days).toBe(1);
    expect(plusOne.funding.source).toBe("CAUCION_1D");
    const factor = 1 + 0.3 / 365;
    expect(Math.abs(plusOne.funding.factor - factor)).toBeLessThan(1e-15);
    expect(Math.abs(plusOne.breakevenPricePer100 / sameDay.breakevenPricePer100 - factor)).toBeLessThan(1e-12);
    // Ofertar al Ask liquidando un día después deja premio positivo.
    expect(plusOne.pickupPricePct).toBeGreaterThan(0);
    expect(plusOne.premiumTeaBps ?? 0).toBeGreaterThan(0);
    expect(plusOne.premiumTemBps ?? 0).toBeGreaterThan(0);
    expect(sameDay.warnings.some((w) => w.code === "NON_POSITIVE_FUNDING_DAYS")).toBe(true);
  });

  it("cruza un fin de semana: 4 días corridos de viernes a martes", () => {
    const f = resolveAuctionFunding({
      secondarySettlement: "2026-12-18",
      auctionSettlement: defaultAuctionSettlementDate("2026-12-18"),
      caucion: { d1Tna: 29, d7Tna: 33, d30Tna: null, source: "argentinadatos", shortest: { days: 1, tna: 29, date: "2026-12-21" } },
    });
    expect(defaultAuctionSettlementDate("2026-12-18")).toBe("2026-12-22");
    expect(f.days).toBe(4);
    expect(f.source).toBe("CAUCION_1D");
    expect(Math.abs(f.factor - (1 + 0.29 * 4 / 365))).toBeLessThan(1e-15);
  });

  it("feriado: T+2 desde el 23/12 salta Navidad y el fin de semana", () => {
    const settle = defaultAuctionSettlementDate("2026-12-23");
    expect(settle > "2026-12-25").toBe(true);
    const f = resolveAuctionFunding({ secondarySettlement: "2026-12-24", auctionSettlement: settle, manualTnaPct: 28 });
    expect(f.source).toBe("MANUAL");
    expect(Math.abs(f.factor - (1 + 0.28 * f.days / 365))).toBeLessThan(1e-15);
  });

  it("sin caución usa la tasa corta de la curva y avisa", () => {
    const item = reopening(lecap.ticker);
    const ev = cash(evaluateCashAuctionItem(item, call([item]), ctx({ caucion: null })));
    expect(ev.funding.source).toBe("CURVE_SHORT");
    expect(ev.funding.tnaPct).toBeGreaterThan(0);
    expect(ev.warnings.some((w) => w.code === "FUNDING_CURVE_FALLBACK")).toBe(true);
  });
});

describe("3. Comisiones", () => {
  it("c_sec = 0,6% y c_lic = 0 se absorben exacto en P_be", () => {
    const item = reopening(lecap.ticker);
    const k = call([item], { settlementDate: T1 });
    const noCost = cash(evaluateCashAuctionItem(item, k, ctx()));
    const withCost = cash(
      evaluateCashAuctionItem(
        item,
        k,
        ctx({ executionCosts: { brokerFeeBps: 60, bymaFeeBps: 0, ivaOnBroker: false, shortBorrowTnaPct: 0, shortHorizonDays: 7 } })
      )
    );
    expect(withCost.secondaryCostPct).toBeCloseTo(0.6, 12);
    expect(Math.abs(withCost.breakevenPricePer100 - noCost.breakevenPricePer100 * 1.006)).toBeLessThan(1e-10);
    expect(Math.abs(withCost.breakevenPricePer1000 - withCost.breakevenPricePer100 * 10)).toBeLessThan(1e-9);
  });

  it("la comisión primaria divide P_be por (1 + c_lic)", () => {
    const item = reopening(lecap.ticker);
    const a = cash(evaluateCashAuctionItem(item, call([item]), ctx()));
    const b = cash(evaluateCashAuctionItem(item, call([item], { primaryCommissionPct: 0.25 }), ctx()));
    expect(Math.abs(b.breakevenPricePer100 - a.breakevenPricePer100 / 1.0025)).toBeLessThan(1e-10);
  });
});

describe("4. Referencia de secundario", () => {
  it("reapertura FRESH usa el Ask", () => {
    const item = reopening(lecap.ticker);
    const ev = cash(evaluateCashAuctionItem(item, call([item]), ctx()));
    expect(ev.benchmarkSource).toBe("SECONDARY_ASK");
    expect(ev.benchmarkPricePer100).toBe(quotes[lecap.ticker].ask);
  });

  it("reapertura STALE cae a la curva con aviso", () => {
    const item = reopening(lecap.ticker);
    const stale: Record<string, QuoteQuality> = {
      ...quality,
      [lecap.ticker]: { status: "STALE", bidAskSpreadPct: null, curveWeight: 0, excludedFromCurve: true },
    };
    const ev = cash(evaluateCashAuctionItem(item, call([item]), ctx({ quoteQualityByTicker: stale })));
    expect(ev.benchmarkSource).toBe("CURVE_FALLBACK");
    expect(ev.benchmarkPricePer100).not.toBe(quotes[lecap.ticker].ask);
    const pv = valuateBond({
      bond: lecap,
      rem,
      globalScenario: global,
      quote: null,
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
      discountCurve,
    }).presentValue;
    expect(Math.abs(ev.benchmarkPricePer100 - pv)).toBeLessThan(1e-9);
    expect(ev.warnings.some((w) => w.code === "QUOTE_FALLBACK")).toBe(true);
  });

  it("WIDE usa el Ask pero avisa", () => {
    const item = reopening(lecap.ticker);
    const wide = { ...quality, [lecap.ticker]: { ...FRESH, status: "WIDE" as const } };
    const ev = cash(evaluateCashAuctionItem(item, call([item]), ctx({ quoteQualityByTicker: wide })));
    expect(ev.benchmarkSource).toBe("SECONDARY_ASK");
    expect(ev.warnings.some((w) => w.code === "QUOTE_WIDE")).toBe(true);
  });
});

describe("5. Emisiones nuevas", () => {
  it("CER: cerBase automático = CER(liquidación − 10 hábiles) por la regla 16→15", () => {
    const k = call([]);
    const item: PrimaryAuctionItem = {
      id: "n-cer",
      label: "Nueva LECER",
      mode: "NEW_ISSUE",
      entryType: "CASH",
      family: "CER",
      maturityDate: "2027-12-30",
      bidInputMode: "RATE",
      bidValue: 7,
    };
    const res = resolveAuctionInstrument(item, k.settlementDate, ctx());
    if (!res.ok) throw new Error(res.error);
    const ref = resolveBondCer({ cerLagBusinessDays: 10 }, rem, global, k.settlementDate);
    expect(ref.cerRefDate).toBe(subArgBusinessDays(k.settlementDate, 10));
    expect(res.instrument.bond.cerBase).toBe(ref.cerValue);

    // Con CER base a la liquidación, la TIR real de un cupón cero es (100/P)^(365/d) − 1.
    const ev = cash(evaluateCashAuctionItem(item, k, ctx()));
    expect(ev.benchmarkSource).toBe("CURVE_INTERPOLATED");
    const d = ev.daysToMaturity;
    const closed = (Math.pow(100 / ev.bidPricePer100, 365 / d) - 1) * 100;
    expect(Math.abs(closed - 7)).toBeLessThan(1e-6);
  });

  it("FIXED más allá de T_cut avisa tramo extrapolado", () => {
    const tCut = discountCurve.summary.extrapolationStartDate;
    expect(tCut).toBeTruthy();
    const item: PrimaryAuctionItem = {
      id: "n-fija",
      label: "Nueva LECAP larga",
      mode: "NEW_ISSUE",
      entryType: "CASH",
      family: "FIXED",
      maturityDate: "2029-06-29",
      finalPaymentPer100VN: 160,
      bidInputMode: "RATE",
      bidValue: 2.3,
    };
    const ev = cash(evaluateCashAuctionItem(item, call([item]), ctx()));
    expect(ev.warnings.some((w) => w.code === "EXTRAPOLATED")).toBe(true);
    expect(Math.abs(fixedPriceFromTem(160, 2.3, ev.daysToMaturity) - ev.bidPricePer100)).toBeLessThan(1e-9);
  });

  it("TAMAR y DL: precio ⇄ tasa por búsqueda numérica sobre el motor DCF", () => {
    const k = call([]);
    for (const family of ["TAMAR", "DOLLAR_LINKED"] as const) {
      const item: PrimaryAuctionItem = {
        id: `n-${family}`,
        label: family,
        mode: "NEW_ISSUE",
        entryType: "CASH",
        family,
        maturityDate: "2027-09-30",
        tamarSpreadTNA: 4,
        bidInputMode: "RATE",
        bidValue: family === "TAMAR" ? 32 : 6,
      };
      const res = resolveAuctionInstrument(item, k.settlementDate, ctx());
      if (!res.ok) throw new Error(res.error);
      const price = auctionRateToPrice(res.instrument, family, item.bidValue, k.settlementDate, ctx());
      expect(price).not.toBeNull();
      const back = auctionPriceToRate(res.instrument, family, price ?? 0, k.settlementDate, ctx());
      expect(Math.abs((back?.nativePct ?? 0) - item.bidValue)).toBeLessThan(1e-6);
    }
  });
});

describe("6. Canje por precio de tabla", () => {
  const k = call([], { settlementDate: "2026-12-22" });
  const base: PrimaryAuctionItem = {
    ...reopening(longLecap.ticker),
    id: "canje",
    entryType: "SWAP",
    deliveredTicker: shortLecap.ticker,
    tablePricePer100VN: 101.25,
  };

  it("Ratio_VN y Pickup siguen las fórmulas", () => {
    const ev = swap(evaluateSwapAuctionItem(base, k, ctx()));
    const F = ev.funding.factor;
    const bidA = quotes[shortLecap.ticker].bid ?? 0;
    const refB = (quotes[longLecap.ticker].ask ?? 0) * F;
    const V = bidA * F;
    expect(ev.ratioVN).toBeCloseTo(101.25 / base.bidValue, 12);
    expect(ev.saleValuePer100).toBeCloseTo(V, 10);
    expect(ev.pickupPct / 100).toBeCloseTo((ev.ratioVN * refB - V) / V, 12);
  });

  it("ofertar exactamente P_B,max deja Pickup = 0", () => {
    const first = swap(evaluateSwapAuctionItem(base, k, ctx()));
    const atMax = swap(evaluateSwapAuctionItem({ ...base, bidValue: first.maxBidPricePer100 }, k, ctx()));
    expect(Math.abs(atMax.pickupPct / 100)).toBeLessThan(1e-9);
    expect(first.minBidRate).not.toBeNull();
    const rateAtMax = atMax.bidRate?.nativePct ?? 0;
    expect(Math.abs(rateAtMax - (first.minBidRate?.nativePct ?? 0))).toBeLessThan(1e-9);
  });

  it("detecta el corte de cupón del título entregado entre T+1 y la licitación", () => {
    const dicp = findCatalogBond(catalog, "DICP");
    if (!dicp || !boncer) throw new Error("catálogo");
    expect(deliveredBondCutsBetween(dicp, T1, "2027-01-04")).toBe(true);
    expect(deliveredBondCutsBetween(dicp, T1, "2026-12-28")).toBe(false);
    const ev = swap(
      evaluateSwapAuctionItem(
        { ...reopening(boncer.ticker), id: "canje-cer", entryType: "SWAP", deliveredTicker: "DICP", tablePricePer100VN: 50 },
        call([], { settlementDate: "2027-01-04" }),
        ctx()
      )
    );
    expect(ev.couponCutOnDelivered).toBe(true);
    expect(ev.warnings.some((w) => w.code === "COUPON_CUT")).toBe(true);
  });
});

describe("7. parsePrimaryAuctionCall", () => {
  const valid = {
    schemaVersion: 1,
    title: "Llamado",
    auctionDate: "2026-12-22",
    items: [
      { id: "a", label: "A", mode: "REOPENING", entryType: "CASH", family: "FIXED", reopeningTicker: lecap.ticker, bidInputMode: "RATE", bidValue: 2.1 },
      { id: "b", label: "B", mode: "NEW_ISSUE", entryType: "CASH", family: "CER", maturityDate: "2027-12-30", bidInputMode: "RATE", bidValue: 6.5 },
    ],
  };

  it("acepta un llamado válido y completa la liquidación T+2", () => {
    const r = parsePrimaryAuctionCall(JSON.stringify(valid), { catalog });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.call.settlementDate).toBe(defaultAuctionSettlementDate("2026-12-22"));
      expect(r.call.primaryCommissionPct).toBe(0);
      expect(r.call.items).toHaveLength(2);
    }
  });

  it("acepta margen TAMAR 0 y TIR −3,5% en CER y DL, y las valúa", () => {
    const k = {
      schemaVersion: 1,
      auctionDate: "2026-12-18",
      settlementDate: "2026-12-22",
      items: [
        { id: "t0", label: "TAMAR+0", mode: "NEW_ISSUE", entryType: "CASH", family: "TAMAR", maturityDate: "2027-09-30", tamarSpreadTNA: 0, bidInputMode: "RATE", bidValue: 30 },
        { id: "cneg", label: "CER −3,5", mode: "NEW_ISSUE", entryType: "CASH", family: "CER", maturityDate: "2027-09-30", bidInputMode: "RATE", bidValue: -3.5 },
        { id: "dneg", label: "DL −3,5", mode: "NEW_ISSUE", entryType: "CASH", family: "DOLLAR_LINKED", maturityDate: "2027-09-30", bidInputMode: "RATE", bidValue: -3.5 },
      ],
    };
    const r = parsePrimaryAuctionCall(JSON.stringify(k), { catalog });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.call.items[0].tamarSpreadTNA).toBe(0);
    for (const item of r.call.items) {
      const ev = cash(evaluateCashAuctionItem(item, r.call, ctx()));
      expect(Math.abs((ev.bidRate?.nativePct ?? 0) - item.bidValue)).toBeLessThan(1e-9);
      expect(ev.warnings.some((w) => w.code === "TAMAR_SPREAD_DEFAULT")).toBe(false);
    }
    const cerEv = cash(evaluateCashAuctionItem(r.call.items[1], r.call, ctx()));
    expect(cerEv.bidPricePer100).toBeGreaterThan(100);
    const bad = { ...k, items: [{ ...k.items[0], family: "FIXED", bidValue: -1 }] };
    expect(parsePrimaryAuctionCall(bad).ok).toBe(false);
  });

  it("unidades: comisión y margen TAMAR en %, el motor los pasa a fracción una sola vez", () => {
    const item: PrimaryAuctionItem = {
      id: "u", label: "u", mode: "NEW_ISSUE", entryType: "CASH", family: "TAMAR",
      maturityDate: "2027-09-30", tamarSpreadTNA: 4, bidInputMode: "PRICE_PER_100", bidValue: 100,
    };
    const res = resolveAuctionInstrument(item, "2026-12-22", ctx());
    if (!res.ok) throw new Error(res.error);
    expect(res.instrument.bond.spreadTNA).toBe(0.04);
    const lecapItem = reopening(lecap.ticker);
    const ev = cash(evaluateCashAuctionItem(lecapItem, call([lecapItem], { primaryCommissionPct: 0.25 }), ctx()));
    expect(ev.primaryCostPct).toBeCloseTo(0.25, 12);
  });

  it("rechaza JSON mal formado", () => {
    expect(parsePrimaryAuctionCall("{ no es json").ok).toBe(false);
    expect(parsePrimaryAuctionCall("[]").ok).toBe(false);
    expect(parsePrimaryAuctionCall(JSON.stringify({ ...valid, schemaVersion: 2 })).ok).toBe(false);
  });

  it("rechaza vencimiento ≤ liquidación", () => {
    const bad = { ...valid, settlementDate: "2026-12-28", items: [{ ...valid.items[1], maturityDate: "2026-12-28" }] };
    const r = parsePrimaryAuctionCall(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(" ")).toMatch(/posterior a la liquidación/);
  });

  it("rechaza precios negativos y campos corruptos", () => {
    const negative = { ...valid, items: [{ ...valid.items[0], bidInputMode: "PRICE_PER_100", bidValue: -5 }] };
    expect(parsePrimaryAuctionCall(negative).ok).toBe(false);
    const corrupt = [
      { ...valid, auctionDate: "2026-13-40" },
      { ...valid, primaryCommissionPct: 7 },
      { ...valid, primaryCommissionPct: "1" },
      { ...valid, items: [{ ...valid.items[0], family: "BOPREAL" }] },
      { ...valid, items: [{ ...valid.items[0], bidValue: Number.NaN }] },
      { ...valid, items: [{ ...valid.items[0], mode: "OTRO" }] },
      { ...valid, items: [{ ...valid.items[0], entryType: "SWAP" }] },
      { ...valid, items: [{ ...valid.items[0], reopeningTicker: "NOEXISTE" }] },
      { ...valid, items: "nada" },
      { ...valid, items: [valid.items[0], valid.items[0]] },
    ];
    for (const c of corrupt) expect(parsePrimaryAuctionCall(c, { catalog }).ok).toBe(false);
  });
});
