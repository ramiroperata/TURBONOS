import { describe, expect, it } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import remJson from "@/data/rem_defaults.json";
import { buildDiscountTermStructure, isZeroCouponFixed } from "@/engine/curveEngine";
import {
  createGlobalFromRem,
  diffCalendarDays,
  getSettlementDateTPlus1,
  valuateBond,
} from "@/engine/dcfEngine";
import { inferLastPaymentDate } from "@/engine/historyEngine";
import { ARG_HOLIDAYS_SET, adjustFollowingBusinessDay } from "@/lib/calendarAR";
import type { BondCatalogItem, MarketQuote, RemDefaults } from "@/types/turbonos";

const CATALOG = (catalogFile as { bonds: BondCatalogItem[] }).bonds;
const REM = remJson as RemDefaults;
const VAL_DATE = "2026-12-21";

/** Cotiza cada LECAP/BONCAP a una TEA plana y TY30P cerca de la par. */
function quotesAtFlatTea(teaPct: number): Record<string, MarketQuote> {
  const settle = getSettlementDateTPlus1(VAL_DATE);
  const out: Record<string, MarketQuote> = {};
  for (const b of CATALOG.filter((x) => x.type === "FIXED")) {
    let px: number;
    if (isZeroCouponFixed(b)) {
      const cf = b.cashflows[0];
      const days = diffCalendarDays(settle, adjustFollowingBusinessDay(cf.date));
      px = (cf.amount ?? cf.amortization ?? 100) / Math.pow(1 + teaPct / 100, days / 365);
    } else {
      px = 102;
    }
    out[b.ticker] = { ticker: b.ticker, bid: px, ask: px, last: px, mid: px, volume: 1_000_000 };
  }
  return out;
}

describe("Ola 2 · curva de mercado solo con cero cupón", () => {
  it("TY30P (BONTE con cupones) no es un punto de la curva LECAP", () => {
    const ty30p = CATALOG.find((b) => b.ticker === "TY30P")!;
    expect(isZeroCouponFixed(ty30p)).toBe(false);
    expect(CATALOG.filter((b) => b.type === "FIXED" && b.ticker !== "TY30P").every(isZeroCouponFixed)).toBe(true);

    const ts = buildDiscountTermStructure({
      catalog: CATALOG,
      quotes: quotesAtFlatTea(30),
      rem: REM,
      scenario: createGlobalFromRem(REM),
      valuationDateISO: VAL_DATE,
      overrideMode: "market_curve",
    });
    const lastZero = Math.max(
      ...CATALOG.filter(isZeroCouponFixed).map((b) =>
        diffCalendarDays(getSettlementDateTPlus1(VAL_DATE), adjustFollowingBusinessDay(b.maturityDate))
      )
    );
    // El tramo LECAP termina en la última LECAP/BONCAP, no en el vencimiento de TY30P (2030)
    expect(ts.summary.maxLecapDays).toBe(lastZero);
    expect(ts.summary.maxLecapDays).toBeLessThan(400);
    // Dentro del tramo LECAP la curva reproduce la TEA plana de sus puntos
    expect(ts.getArsDiscountFactor(180, "2027-06-20").spotTeaPct).toBeCloseTo(30, 0);
  });
});

describe("Ola 2 · calendario: feriados trasladables (Ley 27.399)", () => {
  const W = (iso: string) => new Date(`${iso}T12:00:00Z`).getUTCDay();
  const shift = (iso: string, days: number) => {
    const d = new Date(`${iso}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  };
  // mar/mié -> lunes anterior; jue/vie -> lunes siguiente; sáb/dom no se trasladan
  const legalDate = (iso: string) => {
    const offsets: Record<number, number> = { 2: -1, 3: -2, 4: 4, 5: 3 };
    return offsets[W(iso)] !== undefined ? shift(iso, offsets[W(iso)]) : iso;
  };

  for (const year of [2026, 2027, 2028, 2029, 2030]) {
    for (const md of ["06-17", "08-17", "10-12", "11-20"]) {
      const original = `${year}-${md}`;
      it(`${original} se observa en ${legalDate(original)}`, () => {
        const legal = legalDate(original);
        const isWeekend = W(legal) === 0 || W(legal) === 6;
        if (!isWeekend) expect(ARG_HOLIDAYS_SET.has(legal)).toBe(true);
        if (legal !== original) expect(ARG_HOLIDAYS_SET.has(original)).toBe(false);
        // No debe haber un lunes "trasladado" inventado cuando el feriado cae en fin de semana
        if (W(original) === 6) expect(ARG_HOLIDAYS_SET.has(shift(original, 2))).toBe(false);
        if (W(original) === 0) expect(ARG_HOLIDAYS_SET.has(shift(original, 1))).toBe(false);
      });
    }
  }
});

describe("Ola 2 · backfill histórico: último pago inferido", () => {
  const val = (ticker: string) =>
    valuateBond({
      bond: CATALOG.find((b) => b.ticker === ticker)!,
      rem: REM,
      globalScenario: createGlobalFromRem(REM),
      quote: null,
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
    });

  it("AL30 (semestral, próximo pago 9/1/2027) -> último pago 9/7/2026", () => {
    expect(inferLastPaymentDate(val("AL30"))).toBe("2026-07-09");
  });
  it("AO27 (mensual, próximo pago 30/12/2026) -> último pago 30/11/2026", () => {
    expect(inferLastPaymentDate(val("AO27"))).toBe("2026-11-30");
  });
  it("cero cupón (LECAP) -> sin pagos intermedios", () => {
    expect(inferLastPaymentDate(val("S31G7"))).toBeNull();
  });
});
