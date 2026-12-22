import { subArgBusinessDays } from "@/lib/calendarAR";
import { describe, expect, it } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import remFile from "@/data/rem_defaults.json";
import close from "./fixtures/close_2026-12-18.json";
import { computeCrossCurveAnalytics } from "@/engine/analyticsEngine";
import { buildStructures, computeRollDown } from "@/engine/curveAnalyticsEngine";
import { buildDiscountTermStructure } from "@/engine/curveEngine";
import { createGlobalFromRem, valuateCatalog } from "@/engine/dcfEngine";
import { computeStrategiesAnalytics } from "@/engine/strategyEngine";
import { withAppValuationToday } from "@/engine/historyEngine";
import type { BondCatalogItem, HistoryApiResponse, MarketQuote, RemDefaults } from "@/types/turbonos";

/**
 * Contraste contra un tercero: con los mismos precios de cierre, las tasas tienen que dar lo
 * mismo que publica 1816 (vía Petrini Valores). Es el único test que detecta un error de
 * convención o de catálogo que el resto de la batería comparte.
 */
const catalog = (catalogFile as unknown as { bonds: BondCatalogItem[] }).bonds;
const rem = remFile as unknown as RemDefaults;
const DATE = close.date;
type Table = Record<string, [number, number]>;
const tables = close as unknown as Record<"fixed" | "cer" | "tamar" | "dl" | "usd", Table>;

const quotes: Record<string, MarketQuote> = {};
const add = (ticker: string, p: number) => {
  quotes[ticker] = { ticker, bid: p, ask: p, last: p, mid: p, volume: 1e8, pctChange: 0 } as MarketQuote;
};
for (const k of ["fixed", "cer", "tamar", "dl"] as const) for (const [tk, [p]] of Object.entries(tables[k])) add(tk, p);
for (const [tk, [p]] of Object.entries(tables.usd)) {
  const mep = catalog.find((b) => b.ticker === tk)?.tickerMEP;
  if (mep) add(mep, p);
}
const scenario = { ...createGlobalFromRem(rem), discountCurveMode: "market_curve" as const };
const curve = buildDiscountTermStructure({ catalog, quotes, rem, scenario, valuationDateISO: DATE, usdPriceBasis: "mep" });
const valuations = valuateCatalog({
  catalog, rem, globalScenario: scenario, overridesByTicker: {}, quotes, priceMode: "mid",
  valuationDateISO: DATE, usdPriceBasis: "mep", discountCurve: curve,
});
/** Los cierres publicados no traen puntas: para el roll-down y la cartera se dan por operables. */
const live = valuations.map((v) => ({
  ...v,
  quoteQuality: { status: "LIVE", excludedFromCurve: false },
})) as unknown as typeof valuations;
const byTicker = Object.fromEntries(valuations.map((v) => [v.bond.ticker, v]));
const cross = computeCrossCurveAnalytics(valuations, rem, scenario, DATE, quotes, {}, curve);

/** Diferencia en pb contra la tasa publicada, por ticker. */
const diffs = (table: Table, ours: (tk: string) => number | null | undefined) =>
  Object.fromEntries(
    Object.entries(table).flatMap(([tk, [, theirs]]) => {
      const y = byTicker[tk] ? ours(tk) : undefined;
      return y == null ? [] : [[tk, (y - theirs) * 100]];
    })
  );
const outside = (d: Record<string, number>, bps: number) =>
  Object.entries(d).filter(([, v]) => !(Math.abs(v) <= bps)).map(([tk, v]) => `${tk} ${v.toFixed(1)}`);

describe("cierre del 18/12/2026 contra 1816", () => {
  it("LECAP y BONCAP: la TEM es (1 + TEA)^(1/12) − 1", () => {
    const d = diffs(tables.fixed, (tk) => byTicker[tk].impliedTEM);
    expect(Object.keys(d).length).toBeGreaterThanOrEqual(10);
    expect(outside(d, 0.6)).toEqual([]);
  });

  it("soberanos en dólares y BOPREAL", () => {
    const d = diffs(tables.usd, (tk) => byTicker[tk].impliedTEA);
    expect(Object.keys(d).length).toBeGreaterThanOrEqual(20);
    expect(outside(d, 3)).toEqual([]);
  });

  it("dólar linked", () => {
    const d = diffs(tables.dl, (tk) => byTicker[tk].usdOfficialTIR);
    expect(Object.keys(d).length).toBeGreaterThanOrEqual(8);
    expect(outside(d, 3)).toEqual([]);
  });

  it("CER: todos iguales, con la base oficial de cada emisión", () => {
    const d = diffs(tables.cer, (tk) => byTicker[tk].realTIR);
    delete d.X29E7; // último CER ya publicado: 1816 informa una tasa nominal
    expect(Object.keys(d).length).toBeGreaterThanOrEqual(16);
    expect(outside(d, 2)).toEqual([]);
  });

  it("CER base: el del BCRA 10 días hábiles antes de la emisión que fija la norma", () => {
    // Serie 30 del BCRA, consultada el 22/12/2026.
    const official: Record<string, [issue: string, baseDate: string, cer: number]> = {
      DICP: ["2003-12-31", "2003-12-16", 1.45506393984],
      TX31: ["2022-05-31", "2022-05-13", 46.9130015738], // Res. Conj. 40/2022, art. 7
      TZXS8: ["2026-03-31", "2026-03-13", 723.05998062192], // Res. Conj. 16/2026, art. 3
      TZXM8: ["2026-04-01", "2026-03-16", 725.20640921375], // ídem, art. 7
      TZXM9: ["2026-04-01", "2026-03-16", 725.20640921375], // ídem, art. 8
    };
    for (const [tk, [issue, baseDate, cer]] of Object.entries(official)) {
      // La tabla de feriados arranca en 2022.
      if (issue >= "2022") expect(subArgBusinessDays(issue, 10), tk).toBe(baseDate);
      const bond = catalog.find((b) => b.ticker === tk)!;
      expect(bond.cerBase! / cer, tk).toBeCloseTo(1, 6);
      expect(bond.cerLagBusinessDays, tk).toBe(10);
    }
    const canje = ["DICP", "DIP0", "PARP", "PAP0", "CUAP"].map((tk) => catalog.find((b) => b.ticker === tk)!.cerBase);
    expect(new Set(canje).size).toBe(1);
  });

  it("margen de mercado sobre TAMAR", () => {
    const d = diffs(tables.tamar, (tk) => cross.metricsByTicker[tk]?.marketMarginPct);
    expect(Object.keys(d).length).toBeGreaterThanOrEqual(12);
    expect(outside(d, 1.5).map((s) => s.split(" ")[0]).sort()).toEqual(["M30A7", "TMF28", "TMG27"]);
    expect(outside(d, 25)).toEqual([]);
  });
});

describe("curva Ley argentina con escalón en el cambio de gobierno", () => {
  it("AO27 rinde menos que la curva NY y lo que vence después, bastante más", () => {
    const step = curve.summary.argLawStep!;
    expect(step.date).toBe("2027-12-10");
    expect(step.beforeBps).toBeLessThan(0);
    expect(step.afterBps).toBeGreaterThan(1000);
  });

  it("ningún Bonar queda lejos de su curva (con spread único AL35 daba −7% y AO28 +4%)", () => {
    const off = valuations.filter((v) => v.bond.type === "HARD_DOLLAR" && v.bond.law === "ARG" && Math.abs(v.upsidePct ?? 99) > 3);
    expect(off.map((v) => `${v.bond.ticker} ${v.upsidePct?.toFixed(2)}`)).toEqual([]);
  });

  it("vs curva tiene el signo del upside: si rinde más que la curva, está barato", () => {
    for (const v of valuations.filter((x) => x.bond.type === "HARD_DOLLAR" && Math.abs(x.upsidePct ?? 0) > 0.05)) {
      expect(Math.sign(cross.metricsByTicker[v.bond.ticker].spreadVsCurveBps!)).toBe(Math.sign(v.upsidePct!));
    }
  });
});

describe("roll-down flujo por flujo", () => {
  it("a horizonte casi nulo no gana ni pierde, y carry + roll = total", () => {
    const usd = computeRollDown(live, 1, curve).filter((x) => byTicker[x.ticker].bond.type === "HARD_DOLLAR");
    expect(usd.length).toBeGreaterThanOrEqual(14);
    for (const r of usd) {
      expect(Math.abs(r.totalPct)).toBeLessThan(0.3);
    }
    for (const r of computeRollDown(live, 180, curve)) expect(r.carryPct + r.rollDownPct).toBeCloseTo(r.totalPct, 8);
  });

  it("el retorno al horizonte es el que da vender al precio de la curva y sumar lo cobrado", () => {
    const h = 365;
    const row = computeRollDown(live, h, curve).find((r) => r.ticker === "GD30")!;
    const v = byTicker.GD30;
    let price = 0;
    let cash = 0;
    for (const f of v.projectedFlows) {
      if (f.daysFromSettlement <= h) cash += f.nominalAmount;
      else price += f.nominalAmount / Math.pow(1 + row.horizonYieldPct / 100, (f.daysFromSettlement - h) / 365);
    }
    expect(((price + cash) / v.marketPrice! - 1) * 100).toBeCloseTo(row.totalPct, 4);
  });

  it("en tasa fija el resultado no depende de la curva en dólares", () => {
    const pick = (rows: ReturnType<typeof computeRollDown>) => rows.filter((r) => byTicker[r.ticker].bond.type === "FIXED");
    expect(pick(computeRollDown(live, 90, curve)).length).toBeGreaterThan(5);
    expect(pick(computeRollDown(live, 90, curve))).toEqual(pick(computeRollDown(live, 90)));
  });
});

describe("cartera bullet", () => {
  it("combina los dos bonos vecinos y da justo la duration pedida", () => {
    const sov = live.filter((v) => v.bond.type === "HARD_DOLLAR");
    const bullet = buildStructures(sov, 3).find((s) => s.kind === "bullet")!;
    expect(bullet.legs).toHaveLength(2);
    expect(bullet.durationYears).toBeCloseTo(3, 6);
    const [a, b] = bullet.legs.map((l) => l.modifiedDuration);
    expect(a).toBeLessThan(3);
    expect(b).toBeGreaterThanOrEqual(3);
    expect(buildStructures(sov, 50).find((s) => s.kind === "bullet")!.legs).toHaveLength(1);
  });
});

describe("mercado contra REM en estrategias", () => {
  const base = {
    valuations, catalog, quotes, rem, valuationDateISO: DATE, fxBasis: "a3500" as const, includeAllArs: false,
    liveFx: { a3500: rem.fxA3500Current, mep: 1600, ccl: 1650, canjePct: 3 },
  } as unknown as Parameters<typeof computeStrategiesAnalytics>[0];
  const marketScenario = {
    ...scenario,
    monthly: rem.monthly.map((m) => ({ ...m, inflationMonthlyPct: 3, devalMonthlyPct: 3 })),
  };

  it("con compareWithRem la referencia es el REM aunque el escenario sea otro", () => {
    const vsRem = computeStrategiesAnalytics({ ...base, globalScenario: marketScenario, compareWithRem: true });
    const direct = computeStrategiesAnalytics({ ...base, globalScenario: scenario });
    expect(vsRem.benchmark).toBe("rem");
    expect(direct.benchmark).toBe("scenario");
    const ipc = (s: typeof vsRem) => s.beiRows.map((r) => r.scenarioAvgIpcMonthlyPct);
    expect(ipc(vsRem)).toEqual(ipc(direct));
    expect(vsRem.headlineBei).toContain("REM");
  });

  it("X29E7 paga un CER ya publicado: no da señal ni entra en el conteo", () => {
    const s = computeStrategiesAnalytics({ ...base, globalScenario: scenario });
    const x = s.beiRows.find((r) => r.ticker === "X29E7")!;
    expect(x).toMatchObject({ cerFixed: true, signal: "NEUTRAL" });
    expect(s.beiRows.filter((r) => r.cerFixed)).toHaveLength(1);
    expect(s.headlineBei).toContain(`de ${s.beiRows.length - 1} CER`);
  });

  it("TX28 y DICP se comparan a su duration; los cero cupón, a su vencimiento", () => {
    const s = computeStrategiesAnalytics({ ...base, globalScenario: scenario });
    const row = (tk: string) => s.beiRows.find((r) => r.ticker === tk)!;
    for (const tk of ["TX28", "DICP"]) {
      const v = valuations.find((x) => x.bond.ticker === tk)!;
      expect(row(tk).horizonDays).toBe(Math.round(v.macaulayDuration! * 365));
      expect(row(tk).horizonDays).toBeLessThan(row(tk).daysToMaturity * 0.7);
    }
    expect(row("TZXD8").horizonDays).toBe(row("TZXD8").daysToMaturity);
    // Con el mismo plazo económico, su implícita queda junto a la de los ceros vecinos.
    const near = s.beiRows.filter((r) => r.ticker !== "TX28" && Math.abs(r.horizonDays - row("TX28").horizonDays) <= 100);
    expect(near.length).toBeGreaterThan(0);
    for (const r of near) expect(Math.abs(r.beiMonthlyPct - row("TX28").beiMonthlyPct)).toBeLessThan(0.15);
  });
});

describe("punto de hoy del histórico", () => {
  const history = (isReal: boolean): HistoryApiResponse =>
    ({
      seriesByTicker: Object.fromEntries(
        ["GD30", "TMG28"].map((tk) => [tk, [{ date: DATE, price: 1, yieldPct: 1, spreadVsCurveBps: 1, volumeArsM: null, isReal }]])
      ),
    }) as unknown as HistoryApiResponse;

  it("muestra la valuación de la app, sin tocar cierres guardados ni TAMAR", () => {
    const out = withAppValuationToday(history(false), live, { GD30: 7 }, DATE, "mep").seriesByTicker;
    expect(out.GD30.at(-1)).toMatchObject({ yieldPct: byTicker.GD30.impliedTEA, spreadVsCurveBps: 7 });
    expect(out.TMG28.at(-1)!.yieldPct).toBe(1);
    expect(withAppValuationToday(history(true), live, {}, DATE, "mep").seriesByTicker.GD30.at(-1)!.yieldPct).toBe(1);
    expect(withAppValuationToday(history(false), live, {}, DATE, "ccl").seriesByTicker.GD30.at(-1)!.yieldPct).toBe(1);
  });
});
