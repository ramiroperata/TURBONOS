import { describe, expect, it } from "vitest";
import corporateData from "@/data/corporate_bonds_catalog.json";
import historyAnchorsData from "@/data/history_anchors.json";
import remDefaultsData from "@/data/rem_defaults.json";
import { createGlobalFromRem, valuateBond } from "@/engine/dcfEngine";
import { computeCorporateBondsRows } from "@/engine/ecosystemEngine";
import { computePortfolioCashflowCalendar } from "@/engine/portfolioCashflowEngine";
import { buildCorporateBondItem, type CorporateBondSpec } from "@/lib/catalogBuilder";
import { validateCorporateEntry } from "@/lib/catalogValidation";
import { corporateBondsWithSchedule, corporateToBondCatalogItem } from "@/lib/corporateBonds";
import type { BondCatalogItem, CorporateBondItem, MarketQuote, PortfolioPosition, RemDefaults } from "@/types/turbonos";

const corporates = (corporateData as { bonds: unknown[] }).bonds as CorporateBondItem[];
const rem = remDefaultsData as RemDefaults;
const globalScenario = createGlobalFromRem(rem);
const TODAY = "2026-12-21";

/** Últimos de data912 /live/arg_corp del 21/12/2026 (especie D, USD c/100 VN). */
const SNAPSHOT: Record<string, number> = {
  VSCXD: 98.45, MGCRD: 97.43, YM34D: 107.55, TTCAD: 104.35, VSCVD: 105.25, IRCPD: 102.4,
  TLCPD: 104.5, TTCDD: 105.75, PLC4D: 106.25, TSC4D: 100, TSC3D: 109.65, BACGD: 107.95,
  YMCXD: 109.45, MGCMD: 107.6, TLCMD: 111.5, VSCRD: 106, IRCFD: 51.41, ARC1D: 106.1,
};

const quote = (ticker: string, last: number): MarketQuote => ({ ticker, bid: null, ask: null, last, mid: null });

const valuate = (bond: BondCatalogItem, price: number | null, valuationDateISO = TODAY) =>
  valuateBond({
    bond,
    rem,
    globalScenario,
    quote: price === null ? null : quote(bond.tickerMEP ?? bond.ticker, price),
    priceMode: "mid",
    valuationDateISO,
  });

const spec: CorporateBondSpec = {
  ticker: "TESTO",
  issuer: "Emisor",
  sector: "Energía",
  law: "NY",
  couponTnaPct: 8,
  maturityDate: "2030-03-31",
  paymentsPerYear: 2,
  residualPct: 100,
  issueDate: "2026-09-30",
  dayCount: "30/360",
  amortizationSchedule: [
    { date: "2029-03-31", amount: 40 },
    { date: "2030-03-31", amount: 60 },
  ],
  cashflowsAfter: "2026-06-30",
};

describe("ONs del catálogo en dcfEngine y cartera", () => {
  it.each(corporates.map((c) => [c.ticker, c] as const))("%s valúa sin NaN y amortiza su residual", (_t, item) => {
    const bond = corporateToBondCatalogItem(item, TODAY);
    const amort = bond.cashflows.reduce((a, cf) => a + (cf.amortization ?? 0), 0);
    expect(amort).toBeCloseTo(item.residualPct ?? 100, 6);

    const val = valuate(bond, null);
    expect(Number.isFinite(val.presentValue)).toBe(true);
    const position: PortfolioPosition = { id: "1", ticker: item.ticker, species: "mep", nominalVN: 1_000, avgCostPrice: 100 };
    const calendar = computePortfolioCashflowCalendar({ trades: [], legacyPositions: [position], valuations: [val], todayDate: TODAY });
    if (item.maturityDate <= TODAY) {
      expect(calendar.events).toEqual([]);
      return;
    }
    expect(val.presentValue).toBeGreaterThan(0);
    expect(calendar.events.length).toBeGreaterThan(0);
    expect(calendar.windows.allFuture.usdAmortization).toBeCloseTo((item.residualPct ?? 100) * 10, 4);
    expect(calendar.windows.allFuture.arsTotal).toBe(0);
    for (const e of calendar.events) {
      expect(e.family).toBe("ONs");
      expect(e.recordDate < e.paymentDate).toBe(true);
    }
  });

  it("con precios reales: TIR, paridad y tabla coherentes con dcfEngine", () => {
    const quotes = Object.fromEntries(Object.entries(SNAPSHOT).map(([tk, px]) => [tk, quote(tk, px)]));
    const rows = computeCorporateBondsRows({
      catalog: corporates,
      corpQuotes: quotes,
      ustCurve: historyAnchorsData.ustCurve,
      usdPriceBasis: "mep",
      usdYieldConvention: "tea",
      valuationDateISO: TODAY,
    });
    const scheduled = corporateBondsWithSchedule(corporates);
    expect(scheduled.map((b) => b.tickerMEP).sort()).toEqual(Object.keys(SNAPSHOT).sort());
    for (const bond of scheduled) {
      const val = valuate(bond, SNAPSHOT[bond.tickerMEP ?? ""]);
      const row = rows.find((r) => r.item.ticker === bond.ticker);
      expect(row?.impliedTirTeaPct, bond.ticker).toBeCloseTo(val.impliedTEA ?? Number.NaN, 6);
      expect(val.impliedTEA, bond.ticker).toBeGreaterThan(0);
      expect(val.impliedTEA, bond.ticker).toBeLessThan(12);
      const parity = (SNAPSHOT[bond.tickerMEP ?? ""] / (val.technicalValue ?? Number.NaN)) * 100;
      expect(parity, bond.ticker).toBeGreaterThan(90);
      expect(parity, bond.ticker).toBeLessThan(112);
    }
  });

  it("respeta recordDateLagCalendarDays: ex-cupón 15 días corridos antes del pago", () => {
    const item = corporates.find((c) => c.ticker === "TLCPO");
    if (!item) throw new Error("falta TLCPO");
    const firstFlow = (extra: Partial<CorporateBondItem>) =>
      valuate(corporateToBondCatalogItem({ ...item, ...extra }), 104, "2027-05-18").projectedFlows[0].date;
    expect(firstFlow({})).toBe("2027-05-28");
    expect(firstFlow({ recordDateLagCalendarDays: 15 })).toBe("2027-11-28");
  });
});

describe("alta de ONs con cronograma (catalog:add --target corporate)", () => {
  it("genera cupones sobre el residual, incluso a fin de mes", () => {
    const r = buildCorporateBondItem(spec);
    if (!r.ok) throw new Error(r.errors.join(" "));
    const flows = r.item.cashflows ?? [];
    expect(flows.map((f) => f.date)).toEqual([
      "2027-03-31", "2027-09-30", "2028-03-31", "2028-09-30", "2029-03-31", "2029-09-30", "2030-03-31",
    ]);
    expect(flows.map((f) => f.interest)).toEqual([4, 4, 4, 4, 4, 2.4, 2.4]);
    expect(flows.reduce((a, f) => a + (f.amortization ?? 0), 0)).toBe(100);
    expect(r.item).not.toHaveProperty("amortizationSchedule");
  });

  it("rechaza sumas, fechas y unidades incorrectas", () => {
    const errorsOf = (extra: Partial<CorporateBondSpec>) => {
      const r = buildCorporateBondItem({ ...spec, ...extra });
      return r.ok ? "" : r.errors.join(" ");
    };
    expect(errorsOf({ residualPct: 90 })).toMatch(/suman 100 y el residual es 90/);
    expect(errorsOf({ amortizationSchedule: [{ date: "2030-02-28", amount: 100 }] })).toMatch(/no cae en una fecha de cupón/);
    expect(errorsOf({ couponTnaPct: 0.08 })).toMatch(/va en %/);
  });

  it("el validador detecta renta que no corresponde al cupón", () => {
    const r = buildCorporateBondItem(spec);
    if (!r.ok) throw new Error(r.errors.join(" "));
    const flows = (r.item.cashflows ?? []).map((f, i) => (i === 6 ? { ...f, interest: 4 } : f));
    expect(validateCorporateEntry({ ...r.item, cashflows: flows }).join(" ")).toMatch(/la renta del 2030-03-31 es 4/);
  });
});
