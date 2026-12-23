import { describe, expect, it } from "vitest";
import bondsCatalogData from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import {
  cerDailyFactor,
  cerOfficialPeriod,
  cerReferenceDate,
  cerSeriesLastPublishedDate,
  iterateCerPeriods,
  projectCerIndex,
  type CerSeriesInput,
} from "@/engine/cerProjection";
import {
  applyLiveMacroAnchor,
  computeCerRefAtSettlement,
  createGlobalFromRem,
  diffCalendarDays,
  resolveBondCer,
  valuateBond,
} from "@/engine/dcfEngine";
import { buildDiscountTermStructure } from "@/engine/curveEngine";
import { computeBreakevenInflationCurve } from "@/engine/strategyEngine";
import {
  adjustFollowingBusinessDay,
  countArgBusinessDays,
  isArgBusinessDay,
} from "@/lib/calendarAR";
import type {
  BondCatalogItem,
  BondsCatalogFile,
  MacroApiResponse,
  MarketQuote,
  RemDefaults,
  ScenarioAssumptions,
} from "@/types/turbonos";

const catalog = (bondsCatalogData as BondsCatalogFile).bonds;
const baseRem = remDefaultsData as RemDefaults;

function getBond(ticker: string): BondCatalogItem {
  const b = catalog.find((x) => x.ticker === ticker);
  if (!b) throw new Error(`Bond ${ticker} not found`);
  return b;
}

function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const macro: MacroApiResponse = {
  cer: { value: 891.1316, date: "2026-12-18" },
  tamarTNA: { value: 25.375, date: "2026-12-17" },
  fxA3500: { value: 1622.943, date: "2026-12-18" },
  cerByDate: {
    "2026-12-14": 889.3,
    "2026-12-15": 889.75,
    "2026-12-16": 890.2,
    "2026-12-17": 890.65,
    "2026-12-18": 891.1316,
    "2027-01-15": 903.1963,
  },
  cerLastPublishedDate: "2027-01-15",
  updatedAt: "2026-12-18T18:00:00Z",
  source: "bcra",
};

/** Inflación por mes de IPC: 2,0% en dic-26, 5,0% en ene-27, 3,0% el resto. */
const steppedInflation = (ipcMonth: string): number =>
  ipcMonth === "2026-12" ? 2 : ipcMonth === "2027-01" ? 5 : 3;

const series: CerSeriesInput = {
  cerByDate: { "2027-01-14": 900, "2027-01-15": 901 },
  cerLastPublishedDate: "2027-01-15",
};

describe("cerOfficialPeriod — tramo 16/m → 15/(m+1)", () => {
  it("el 15 pertenece al período del mes anterior y el 16 abre uno nuevo", () => {
    expect(cerOfficialPeriod("2027-02-15")).toEqual({
      periodMonth: "2027-01",
      ipcMonth: "2026-12",
      startDate: "2027-01-16",
      endDate: "2027-02-15",
      days: 31,
    });
    expect(cerOfficialPeriod("2027-02-16")).toMatchObject({
      periodMonth: "2027-02",
      ipcMonth: "2027-01",
      startDate: "2027-02-16",
      endDate: "2027-03-15",
      days: 28,
    });
  });

  it("N_m = 28 en febrero normal y 29 en febrero bisiesto (2028)", () => {
    expect(cerOfficialPeriod("2027-03-01").days).toBe(28);
    expect(cerOfficialPeriod("2028-03-01").days).toBe(29);
    expect(cerOfficialPeriod("2028-02-16")).toMatchObject({ startDate: "2028-02-16", endDate: "2028-03-15" });
  });
});

describe("projectCerIndex — dato publicado primero", () => {
  it("devuelve exactamente el CER BCRA aunque el escenario tenga inflación extrema", () => {
    const extreme = () => 90;
    for (const [date, value] of Object.entries(macro.cerByDate ?? {})) {
      const res = projectCerIndex(date, macro, extreme);
      expect(res.value).toBe(value);
      expect(res.source).toBe("BCRA_PUBLISHED");
    }
    // Fecha cubierta por la serie pero sin dato exacto: último publicado anterior.
    const gap = projectCerIndex("2026-12-25", macro, extreme);
    expect(gap.value).toBe(891.1316);
    expect(gap.source).toBe("BCRA_PUBLISHED");
  });

  it("el DCF tampoco pisa fechas publicadas con el sendero del escenario", () => {
    const rem = applyLiveMacroAnchor(baseRem, macro, "2026-12-18");
    const extreme: ScenarioAssumptions = {
      ...createGlobalFromRem(rem),
      monthly: createGlobalFromRem(rem).monthly.map((m) => ({ ...m, inflationMonthlyPct: 60 })),
      longTerm: { ...createGlobalFromRem(rem).longTerm, inflationMonthlyPct: 60 },
    };
    const val = valuateBond({
      bond: getBond("X29E7"),
      rem,
      globalScenario: extreme,
      quote: null,
      priceMode: "mid",
      valuationDateISO: "2026-12-18",
    });
    const flow = val.projectedFlows[0];
    // La UI usa esta marca para mostrar el CER spot como solo lectura (anclado al BCRA).
    expect(val.cerAnchoredUntil).toBe("2027-01-15");
    expect(cerSeriesLastPublishedDate({})).toBeNull();
    // Un override de CER spot no mueve la valuación con serie publicada.
    const withSpot = valuateBond({
      bond: getBond("X29E7"),
      rem,
      globalScenario: { ...extreme, cerCurrent: extreme.cerCurrent * 1.2 },
      quote: null,
      priceMode: "mid",
      valuationDateISO: "2026-12-18",
    });
    expect(withSpot.presentValue).toBe(val.presentValue);
    expect(flow.cerSource).toBe("BCRA_PUBLISHED");
    expect(flow.cerValue).toBe(903.1963);
    expect(flow.nominalAmount).toBeCloseTo(100 * (903.1963 / 815.4345), 6);
  });
});

describe("projectCerIndex — escalón 16→15 para fechas futuras", () => {
  it("cambia la tasa diaria exactamente al cruzar del 15 al 16", () => {
    const cer = (d: string) => projectCerIndex(d, series, steppedInflation).value;
    const r15 = cer("2027-02-15") / cer("2027-02-14");
    const r16 = cer("2027-02-16") / cer("2027-02-15");
    expect(r15).toBeCloseTo(Math.pow(1.02, 1 / 31), 14);
    expect(r16).toBeCloseTo(Math.pow(1.05, 1 / 28), 14);
    expect(r16).toBeGreaterThan(r15);
    expect(projectCerIndex("2027-02-16", series, steppedInflation).source).toBe("PROJECTED_16_15");
  });

  it("el producto del tramo [16/feb, 15/mar] iguala 1 + π_ene (2027: 28 días; 2028: 29 días)", () => {
    for (const [year, n] of [
      [2027, 28],
      [2028, 29],
    ] as const) {
      const pi = (m: string) => (m === `${year}-01` ? 4.2 : 2.5);
      let product = 1;
      let days = 0;
      for (let d = `${year}-02-16`; d <= `${year}-03-15`; d = addDays(d, 1)) {
        product *= cerDailyFactor(d, pi);
        days += 1;
      }
      expect(days).toBe(n);
      expect(Math.abs(product - 1.042)).toBeLessThan(1e-10);

      const anchored: CerSeriesInput = { cerByDate: { [`${year}-02-15`]: 1000 } };
      const end = projectCerIndex(`${year}-03-15`, anchored, pi).value;
      expect(Math.abs(end / 1000 - 1.042)).toBeLessThan(1e-10);
    }
  });

  it("encadenar día por día coincide con la proyección por tramos", () => {
    let chained = 901;
    for (let d = "2027-01-16"; d <= "2027-06-10"; d = addDays(d, 1)) {
      chained *= cerDailyFactor(d, steppedInflation);
    }
    const res = projectCerIndex("2027-06-10", series, steppedInflation);
    expect(Math.abs(res.value / chained - 1)).toBeLessThan(1e-12);
    expect(res.ipcMonths).toEqual(["2026-12", "2027-01", "2027-02", "2027-03", "2027-04"]);
  });

  it("iterateCerPeriods sigue partiendo (inicio, fin] en tramos oficiales", () => {
    expect(iterateCerPeriods("2027-01-15", "2027-03-16")).toEqual([
      { ipcMonth: "2026-12", days: 31, periodDays: 31 },
      { ipcMonth: "2027-01", days: 28, periodDays: 28 },
      { ipcMonth: "2027-02", days: 1, periodDays: 31 },
    ]);
  });

  it("sin serie diaria proyecta desde el ancla del escenario", () => {
    const res = projectCerIndex("2027-02-15", {}, steppedInflation, {
      fallbackAnchor: { date: "2027-01-15", value: 500 },
    });
    expect(res.value).toBeCloseTo(500 * 1.02, 10);
    expect(projectCerIndex("2027-01-10", {}, steppedInflation, {
      fallbackAnchor: { date: "2027-01-15", value: 500 },
    }).source).toBe("BCRA_PUBLISHED");
  });
});

describe("lag de 10 hábiles con feriados que cruza el día 16", () => {
  // Pago 31/03/2027: con feriados (24/3, Jueves Santo 25/3 y Viernes Santo 26/3) la referencia cae el 12/03
  // (período de febrero, IPC de enero); contando solo fines de semana caería el 17/03.
  const bond: BondCatalogItem = {
    ...getBond("X29E7"),
    ticker: "XTEST",
    maturityDate: "2027-03-31",
    cerBase: 800,
    cerLagBusinessDays: 10,
    cashflows: [{ date: "2027-03-31", realAmortization: 100, realAmount: 100 }],
  };

  it("la fecha de referencia es pago − 10 hábiles argentinos", () => {
    const ref = cerReferenceDate("2027-03-31");
    expect(ref).toBe("2027-03-12");
    expect(isArgBusinessDay(ref)).toBe(true);
    expect(countArgBusinessDays(ref, "2027-03-31")).toBe(10);
  });

  /**
   * Reaperturas que liquidaron después de Semana Santa: con el precio y la tasa que publicó la
   * Secretaría de Finanzas se despeja el CER que usó. CER: BCRA, serie 30.
   * 24/04/2025: argentina.gob.ar/noticias/resultado-de-la-licitacion-de-lecap-boncap-boncer-y-lelink-0
   * 11/04/2024: argentina.gob.ar/noticias/resultado-de-la-licitacion-de-lecap-bono-dolar-linked-y-boncer
   */
  it.each([
    { tk: "TZXM7", settle: "2025-04-28", maturity: "2027-03-31", price: 128.66, base: 361.3176, ref: "2025-04-10", cer: 558.3238, cerIfBusiness: 558.7511, rate: 9.98, compound: true },
    { tk: "TZXD5", settle: "2024-04-15", maturity: "2025-12-15", price: 147, base: 271.0476, ref: "2024-03-26", cer: 310.0441, cerIfBusiness: 311.2866, rate: -13.31, compound: false },
  ])("el Tesoro no contó el Jueves Santo en el CER de $tk que liquidó el $settle", ({ settle, maturity, price, base, ref, cer, cerIfBusiness, rate, compound }) => {
    expect(cerReferenceDate(settle)).toBe(ref);
    const years = diffCalendarDays(settle, maturity) / 365;
    // En 2024 publicaba la TNA simple; en 2025, la TIREA.
    const rateWith = (index: number) => {
      const growth = (100 * index) / base / price;
      return 100 * (compound ? Math.pow(growth, 1 / years) - 1 : (growth - 1) / years);
    };
    expect(Math.abs(rateWith(cer) - rate)).toBeLessThan(0.02);
    expect(Math.abs(rateWith(cerIfBusiness) - rate)).toBeGreaterThan(0.05);
  });

  it("el flujo proyecta con el período de febrero (IPC enero) y expone la auditoría", () => {
    const rem: RemDefaults = { ...baseRem, cerByDate: { "2027-01-15": 900 }, cerLastPublishedDate: "2027-01-15" };
    const scenario: ScenarioAssumptions = {
      ...createGlobalFromRem(baseRem),
      monthly: createGlobalFromRem(baseRem).monthly.map((m) => ({
        ...m,
        inflationMonthlyPct: m.month === "2026-12" ? 2 : m.month === "2027-01" ? 5 : 3,
      })),
    };
    const val = valuateBond({
      bond,
      rem,
      globalScenario: scenario,
      quote: null,
      priceMode: "mid",
      valuationDateISO: "2026-12-18",
    });
    const flow = val.projectedFlows[0];
    expect(flow.cerRefDate).toBe("2027-03-12");
    expect(flow.cerSource).toBe("PROJECTED_16_15");
    // (15/01, 15/02] capitaliza dic (2%) completo y (15/02, 12/03], 25 de los 28 días de ene (5%).
    const cer = 900 * 1.02 * Math.pow(1.05, 25 / 28);
    expect(flow.cerValue).toBeCloseTo(cer, 8);
    expect(flow.nominalAmount).toBeCloseTo((100 * cer) / 800, 8);
    expect(flow.projectionDetail).toContain("proy. 16→15");
  });

  it("liquidación, calculadora y BEI usan la misma función (sin lógica duplicada)", () => {
    const rem = applyLiveMacroAnchor(baseRem, macro, "2026-12-18");
    const scenario = createGlobalFromRem(rem);
    const tzx = getBond("TZXM7");
    const settle = "2026-12-21";
    expect(computeCerRefAtSettlement(tzx, rem, scenario, settle)).toBe(
      resolveBondCer(tzx, rem, scenario, settle).cerValue
    );
    const val = valuateBond({
      bond: tzx,
      rem,
      globalScenario: scenario,
      quote: null,
      priceMode: "mid",
      valuationDateISO: "2026-12-18",
    });
    const last = val.projectedFlows[val.projectedFlows.length - 1];
    expect(last.cerValue).toBe(resolveBondCer(tzx, rem, scenario, last.paymentDate ?? last.date).cerValue);
  });
});

describe("BEI con la proyección CER oficial", () => {
  it("la inflación del escenario sale de CER(vto − lag) / CER(liq − lag)", () => {
    const rem = applyLiveMacroAnchor(baseRem, macro, "2026-12-18");
    const scenario: ScenarioAssumptions = { ...createGlobalFromRem(rem), discountCurveMode: "market_curve" };
    const quotes: Record<string, MarketQuote> = {};
    const valuations = catalog
      .filter((b) => b.type === "CER" || b.type === "FIXED")
      .map((b) => {
        const v = valuateBond({ bond: b, rem, globalScenario: scenario, quote: null, priceMode: "mid", valuationDateISO: "2026-12-18" });
        const px = v.presentValue;
        quotes[v.quoteTicker] = { ticker: v.quoteTicker, bid: px, ask: px, last: px, mid: px, volume: 1_000_000 };
        return valuateBond({ bond: b, rem, globalScenario: scenario, quote: quotes[v.quoteTicker], priceMode: "mid", valuationDateISO: "2026-12-18" });
      });
    const rows = computeBreakevenInflationCurve({
      valuations,
      catalog,
      quotes,
      rem,
      globalScenario: scenario,
      valuationDateISO: "2026-12-18",
    });
    expect(rows.length).toBeGreaterThan(0);
    const marketTs = buildDiscountTermStructure({
      catalog,
      quotes,
      rem,
      scenario,
      valuationDateISO: "2026-12-18",
      overrideMode: "market_curve",
    });
    for (const row of rows.slice(0, 3)) {
      const bond = getBond(row.ticker);
      const settle = "2026-12-21";
      const start = resolveBondCer(bond, rem, scenario, settle).cerValue;
      const endDate = valuations.find((v) => v.bond.ticker === row.ticker)?.projectedFlows.at(-1)?.paymentDate;
      expect(endDate).toBeDefined();
      const end = resolveBondCer(bond, rem, scenario, endDate as string, settle).cerValue;
      // Mismo horizonte T (liquidación → pago ajustado) en ambos lados.
      const v = valuations.find((x) => x.bond.ticker === row.ticker);
      expect(endDate).toBe(adjustFollowingBusinessDay(bond.maturityDate));
      expect(row.daysToMaturity).toBe(v?.daysToMaturity);
      expect(row.daysToMaturity).toBe(diffCalendarDays(settle, endDate as string));
      const expected = (Math.pow(end / start, 365 / 12 / row.daysToMaturity) - 1) * 100;
      expect(row.scenarioAvgIpcMonthlyPct).toBeCloseTo(expected, 8);
      const fixed = marketTs.getArsDiscountFactor(row.daysToMaturity, endDate as string).spotTeaPct;
      expect(row.fixedRefTeaPct).toBeCloseTo(fixed, 10);
      // BEI y escenario se expresan en TEM con la misma regla: (1 + TEA)^(1/12) − 1.
      const scenarioTea = (Math.pow(end / start, 365 / row.daysToMaturity) - 1) * 100;
      expect(row.scenarioAvgIpcMonthlyPct).toBeCloseTo((Math.pow(1 + scenarioTea / 100, 1 / 12) - 1) * 100, 8);
      expect(row.beiMonthlyPct).toBeCloseTo((Math.pow(1 + row.beiTeaPct / 100, 1 / 12) - 1) * 100, 10);
    }
  });
});
