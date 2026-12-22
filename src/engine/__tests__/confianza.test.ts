import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CouponCutBadge, CouponCutCard } from "@/components/CouponCut";
import { buildLinearAxis } from "@/lib/axisTicks";
import type {
  BondValuation,
  DailyMarketSnapshot,
  HistoricalPoint,
  MarketQuote,
  PortfolioLedgerHolding,
  StrategiesAnalytics,
} from "@/types/turbonos";
import { createGlobalFromRem, tamarTnaToTea } from "../dcfEngine";
import { computeStrategySignals } from "../decisionEngine";
import { buildHistoryPayload, sliceSeriesByRange, splitSeriesAtGaps } from "../historyEngine";
import { computePortfolioRiskAnalysis } from "../portfolioRiskEngine";
import { computeStrategiesAnalytics } from "../strategyEngine";
import { CATALOG, FAIR_DATE, FAIR_REM, buildFairMarket, runModel } from "./helpers/fairMarket";

const fair = buildFairMarket({ spreadBps: 200 });
const model = runModel(fair.mids);
const val = (t: string): BondValuation => model.byTicker[t];
const LIVE_FX = {
  mep: 1700,
  ccl: 1750,
  a3500: FAIR_REM.fxA3500Current,
  mepPremiumPct: 0,
  cclPremiumPct: 0,
} as unknown as Parameters<typeof computeStrategiesAnalytics>[0]["liveFx"];

// ---------------------------------------------------------------------------

describe("histórico: solo datos de mercado", () => {
  const snap = (date: string, yieldPct: number): DailyMarketSnapshot => ({
    date,
    capturedAt: `${date}T21:15:00.000Z`,
    mep: null,
    ccl: null,
    embiBps: null,
    caucion1dTna: null,
    ggalPctChange: null,
    familyVolumesArsM: {},
    bonds: { GD35: { price: 70, yieldPct, spreadVsCurveBps: 5, volumeArsM: 100 } },
  });
  const build = (snapshots: DailyMarketSnapshot[], valuation = val("GD35"), valuationDateISO = FAIR_DATE) =>
    buildHistoryPayload({ snapshots, backend: "kv_cron", valuations: [valuation], valuationDateISO });

  it("sin cierres guardados no dibuja una historia: solo el precio en vivo de hoy", () => {
    const res = build([]);
    expect(res.seriesByTicker.GD35).toHaveLength(1);
    expect(res.seriesByTicker.GD35[0]).toMatchObject({ date: FAIR_DATE, isReal: false, price: val("GD35").marketPrice });
    expect(res.statsByTicker.GD35).toMatchObject({ source: "none", realPoints: 0, percentile1Y: null });
    expect(res.backend).toBe("none");
  });

  it("los días sin cierre quedan como hueco y el punto de hoy no entra en las estadísticas", () => {
    const res = build([snap("2026-12-01", 11), snap("2026-12-14", 12), snap("2025-11-03", 30)]);
    expect(res.seriesByTicker.GD35.map((p) => p.date)).toEqual(["2026-12-01", "2026-12-14", FAIR_DATE]);
    expect(res.statsByTicker.GD35).toMatchObject({ realPoints: 2, minYield1Y: 11, maxYield1Y: 12, source: "kv_cron" });
  });

  it("el cierre guardado de hoy reemplaza al precio en vivo", () => {
    const res = build([snap(FAIR_DATE, 12.5)]);
    expect(res.seriesByTicker.GD35).toEqual([
      { date: FAIR_DATE, price: 70, yieldPct: 12.5, spreadVsCurveBps: 5, volumeArsM: 100, isReal: true },
    ]);
  });

  it("no agrega el punto de hoy en feriado, fin de semana ni con precio poco confiable", () => {
    expect(build([], val("GD35"), "2026-12-25").seriesByTicker.GD35).toEqual([]);
    expect(build([], val("GD35"), "2026-12-26").seriesByTicker.GD35).toEqual([]);
    for (const status of ["CLOSED_REF", "STALE", "MISSING"] as const) {
      const v = { ...val("GD35"), quoteQuality: { ...val("GD35").quoteQuality!, status } };
      expect(build([], v).seriesByTicker.GD35).toEqual([]);
    }
  });

  it("1M son 31 días corridos aunque falten ruedas", () => {
    const pt = (date: string): HistoricalPoint => ({
      date, price: 1, yieldPct: 1, spreadVsCurveBps: 0, volumeArsM: 0, isReal: true,
    });
    const series = ["2026-06-01", "2026-09-01", "2026-12-01", "2026-12-20"].map(pt);
    expect(sliceSeriesByRange(series, "1M").map((p) => p.date)).toEqual(["2026-12-01", "2026-12-20"]);
    expect(sliceSeriesByRange(series, "1M", "2027-01-10").map((p) => p.date)).toEqual(["2026-12-20"]);
    expect(sliceSeriesByRange([], "1A")).toEqual([]);
    // Un fin de semana largo no corta la línea; semanas sin cierres, sí.
    const gaps = ["2026-12-04", "2026-12-09", "2026-12-21"].map(pt);
    expect(splitSeriesAtGaps(gaps).map((g) => g.length)).toEqual([2, 1]);
  });
});

// ---------------------------------------------------------------------------

describe("eje X de las curvas", () => {
  it.each([
    ["soberanos", [0.8, 1.9, 5.4, 7.2], 0.3],
    ["una sola familia corta", [0.55, 0.9, 1.4], 0.3],
    ["un solo bono", [3.37], 0.3],
    ["plazos en días", [23, 37, 251, 1254], 98.5],
  ])("%s: la etiqueta de cada marca es su posición exacta", (_l, xs, pad) => {
    const { domain, ticks, decimals } = buildLinearAxis(xs, { pad, min: 0 });
    expect(ticks.length).toBeGreaterThanOrEqual(2);
    for (const t of ticks) {
      expect(Number(t.toFixed(decimals))).toBeCloseTo(t, 9);
      expect(t).toBeGreaterThanOrEqual(domain[0] - 1e-9);
      expect(t).toBeLessThanOrEqual(domain[1] + 1e-9);
    }
    const steps = ticks.slice(1).map((t, i) => t - ticks[i]);
    for (const s of steps) expect(s).toBeCloseTo(steps[0], 6);
    expect(domain[0]).toBeLessThanOrEqual(Math.min(...xs));
    expect(domain[1]).toBeGreaterThanOrEqual(Math.max(...xs));
    expect(domain[0]).toBeGreaterThanOrEqual(0);
  });
});

// ---------------------------------------------------------------------------

describe("semáforo: rotaciones en pesos", () => {
  const quote = (ticker: string, p: number) =>
    ({ ticker, bid: p * 0.9995, ask: p * 1.0005, mid: p, last: p, volume: 1e9 }) as MarketQuote;
  const signals = (
    m: ReturnType<typeof runModel>,
    mids: Record<string, number>,
    patch: (v: BondValuation) => BondValuation = (v) => v
  ) => {
    const valuations = Object.values(m.byTicker).map(patch);
    const quotes = Object.fromEntries(Object.entries(mids).map(([t, p]) => [t, quote(t, p)]));
    const strategies = computeStrategiesAnalytics({
      valuations,
      catalog: CATALOG,
      quotes,
      rem: FAIR_REM,
      globalScenario: m.scenario,
      valuationDateISO: FAIR_DATE,
      usdPriceBasis: "mep",
      liveFx: LIVE_FX,
    } as unknown as Parameters<typeof computeStrategiesAnalytics>[0]);
    return Object.fromEntries(
      computeStrategySignals({
        valuations, quotes, strategies, embiBps: null, canjePct: null, caucion7dTna: null, caucion30dTna: null,
      }).map((s) => [s.id, s])
    );
  };

  it("sin oportunidades y con ±0,4% de ruido de precios no se pone en verde", () => {
    let seed = 7;
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let k = 0; k < 12; k++) {
      const noisy = Object.fromEntries(
        Object.entries(fair.mids).map(([t, p]) => [t, p * (1 + (rand() - 0.5) * 2 * 0.004)])
      );
      const s = signals(runModel(noisy), noisy);
      expect([s.cer_fija.status, s.dl.status]).not.toContain("go");
    }
  }, 30_000);

  const shifted = (inflation: number, deval: number) =>
    runModel(fair.mids, (s) => ({
      ...s,
      monthly: s.monthly.map((m) => ({
        ...m,
        inflationMonthlyPct: m.inflationMonthlyPct + inflation,
        devalMonthlyPct: m.devalMonthlyPct + deval,
      })),
    }));

  it("con más inflación y devaluación en el escenario se pone en verde y nombra los bonos", () => {
    const s = signals(shifted(0.6, 0.6), fair.mids);
    expect(s.cer_fija.status).toBe("go");
    expect(s.cer_fija.action).toMatch(/CER en T/);
    expect(s.dl.status).toBe("go");
  });

  it("con menos inflación favorece Fija, y con menos devaluación no recomienda cubrirse", () => {
    const s = signals(shifted(-0.6, -0.6), fair.mids);
    expect(s.cer_fija.status).toBe("go");
    expect(s.cer_fija.action).toMatch(/Tasa Fija/);
    expect(s.dl.status).toBe("off");
  });

  it("la misma ventaja sobre precios sin volumen ni puntas queda en Vigilar, con el motivo", () => {
    const s = signals(shifted(0.6, 0.6), fair.mids, (v) =>
      v.bond.type === "CER" ? { ...v, quoteQuality: { ...v.quoteQuality!, status: "STALE" } } : v
    );
    expect(s.cer_fija.status).toBe("watch");
    expect(s.cer_fija.qualityNote).toMatch(/Plazos descartados/);
  });

  const rows = (list: Array<[ticker: string, maturityDate: string, days: number, gap: number]>) =>
    ({
      devalRows: [],
      carryRows: [],
      beiRows: list.map(([ticker, maturityDate, daysToMaturity, gapMonthlyPct]) => ({
        ticker, maturityDate, daysToMaturity, gapMonthlyPct, signal: gapMonthlyPct > 0 ? "CER" : "FIXED",
      })),
    }) as unknown as StrategiesAnalytics;
  const cerStatus = (strategies: StrategiesAnalytics) =>
    computeStrategySignals({
      valuations: [], quotes: {}, strategies, embiBps: null, canjePct: null, caucion7dTna: null, caucion30dTna: null,
    }).find((s) => s.id === "cer_fija")!.status;

  it("exige ventaja al vencimiento, dos vencimientos distintos y un lado claro", () => {
    expect(cerStatus(rows([["A", "2027-01-29", 37, 0.5], ["B", "2027-02-26", 60, 0.4]]))).toBe("off");
    expect(cerStatus(rows([["A", "2027-12-15", 357, 0.3]]))).toBe("watch");
    expect(cerStatus(rows([["DICP", "2033-12-31", 2567, 0.2], ["DIP0", "2033-12-31", 2567, 0.2]]))).toBe("watch");
    expect(cerStatus(rows([["A", "2027-06-30", 189, 0.4], ["B", "2027-12-15", 357, -0.4]]))).toBe("watch");
    expect(cerStatus(rows([["A", "2027-06-30", 189, 0.4], ["B", "2027-12-15", 357, 0.4]]))).toBe("go");
    expect(cerStatus(rows([]))).toBe("nodata");
  });

  it("el carry no elige bonos a varios años", () => {
    const s = signals(model, fair.mids);
    expect(s.carry.metric).not.toContain("TY30P");
  });
});

// ---------------------------------------------------------------------------

describe("estrés de TAMAR y duales contra una revaluación completa", () => {
  const pnlPct = (ticker: string, id: string, withMacro = true) =>
    computePortfolioRiskAnalysis({
      holdings: [
        { position: { ticker }, marketValueArs: 1e6, dv01Ars: 1, dv01Usd: 0, modifiedDuration: 1 } as unknown as PortfolioLedgerHolding,
      ],
      valuations: Object.values(model.byTicker),
      liveFx: LIVE_FX,
      ...(withMacro ? { rem: FAIR_REM, globalScenario: model.scenario, valuationDateISO: FAIR_DATE } : {}),
    }).stressScenarios.find((s) => s.id === id)!.pnlPct;

  // Verdad: el mercado sintético con la TAMAR y el descuento 500 pb (TEA) más arriba.
  const g = createGlobalFromRem(FAIR_REM);
  const up = (tna: number) => {
    const k = 365 / 32;
    return (Math.pow(1 + (tamarTnaToTea(tna) + 5) / 100, 1 / k) - 1) * k * 100;
  };
  const truth = buildFairMarket({
    spreadBps: 200,
    shift: (i) => {
      const tna = i === "LT" ? g.longTerm.tamarTNA : g.monthly[i].tamarTNA;
      return { tamarTNA: up(tna) - tna };
    },
  }).mids;

  const tamars = Object.values(model.byTicker).filter((v) => v.bond.type === "TAMAR").map((v) => v.bond.ticker);

  it.each(tamars)("%s con tasa +500 pb: a menos de 0,2 pp de la revaluación completa", (t) => {
    const full = (truth[t] / fair.mids[t] - 1) * 100;
    expect(Math.abs(pnlPct(t, "ars_rates_plus_500") - full)).toBeLessThan(0.2);
    expect(Math.abs(pnlPct(t, "ars_rates_plus_500", false) - full)).toBeLessThan(0.2);
    expect(Math.abs(pnlPct(t, "infl_plus_2pp"))).toBeLessThan(1);
  });

  it("un dual CER/TAMAR pierde más que un TAMAR y menos que un CER del mismo plazo", () => {
    const dual = pnlPct("TXMD8", "ars_rates_plus_500");
    expect(dual).toBeLessThan(pnlPct("TMG28", "ars_rates_plus_500"));
    expect(dual).toBeGreaterThan(pnlPct("TZXD8", "ars_rates_plus_500"));
  });

  it("salto cambiario: el dual con dólar sube menos que un dólar linked, según cuánto valga su pata TAMAR", () => {
    const now = pnlPct("TMVE8", "fx_jump_30");
    expect(now).toBeGreaterThan(5);
    expect(now).toBeLessThan(30);
    expect(pnlPct("TMG28", "fx_jump_30")).toBe(0);
  });

  it("el DV01 de TAMAR se informa como margen, no como tasa", () => {
    const { dv01Factors } = computePortfolioRiskAnalysis({
      holdings: ["TMG28", "S29E7"].map(
        (ticker) =>
          ({ position: { ticker }, marketValueArs: 1e6, dv01Ars: 1, dv01Usd: 0, modifiedDuration: 1 }) as unknown as PortfolioLedgerHolding
      ),
      valuations: Object.values(model.byTicker),
      liveFx: LIVE_FX,
    });
    expect(Object.fromEntries(dv01Factors.map((f) => [f.factor, f.dv01Measures]))).toEqual({
      "TAMAR / Dual": "margin",
      "Tasa Fija": "rate",
    });
  });
});

// ---------------------------------------------------------------------------

describe("hidratación: el HTML no depende del día en que se generó", () => {
  afterEach(() => vi.useRealTimers());

  it("el corte de cupón se calcula recién en el navegador", () => {
    vi.useFakeTimers();
    const html = (now: string) => {
      vi.setSystemTime(new Date(now));
      return ["AO27", "GD35"].map((t) =>
        [CouponCutBadge, CouponCutCard].map((C) => renderToString(createElement(C, { valuation: val(t) }))).join("")
      );
    };
    const build = html("2026-12-22T15:00:00Z");
    expect(html("2026-12-23T15:00:00Z")).toEqual(build);
    expect(html("2026-12-28T15:00:00Z")).toEqual(build);
  });
});
