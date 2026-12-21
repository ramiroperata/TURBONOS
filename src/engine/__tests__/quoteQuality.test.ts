import { describe, expect, it } from "vitest";
import catalogData from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import { getMarketSessionAR } from "@/lib/calendarAR";
import {
  assessQuoteQuality,
  buildQuoteQualityMap,
  maxSpreadForFamily,
  quoteCurveWeight,
} from "@/lib/quoteMid";
import { buildDiscountTermStructure, selectCurveNodes } from "@/engine/curveEngine";
import { createGlobalFromRem, valuateBond } from "@/engine/dcfEngine";
import { fitNelsonSiegelZeroCurve, type ZeroCurveBond } from "@/engine/zeroCurve";
import { buildPreTradeChecklist, computeStrategySignals } from "@/engine/decisionEngine";
import type {
  BondCatalogItem,
  BondsCatalogFile,
  BondType,
  CarryTradeRow,
  MarketQuote,
  QuoteQuality,
  RemDefaults,
  StrategiesAnalytics,
  SwitchSimulationResult,
} from "@/types/turbonos";

const CATALOG = (catalogData as BondsCatalogFile).bonds;
const REM = remDefaultsData as RemDefaults;
const at = (isoUtc: string) => new Date(isoUtc);

const q = (over: Partial<MarketQuote>): MarketQuote => ({
  ticker: "X",
  bid: null,
  ask: null,
  last: null,
  mid: null,
  ...over,
});

describe("getMarketSessionAR", () => {
  it("día hábil 11:30 ART abierto; 18:00 ART cerrado", () => {
    expect(getMarketSessionAR(at("2027-01-07T14:30:00Z"))).toBe("OPEN");
    expect(getMarketSessionAR(at("2027-01-07T21:00:00Z"))).toBe("CLOSED");
  });
  it("bordes: 10:59 cerrado, 11:00 abierto, 17:00 cerrado", () => {
    expect(getMarketSessionAR(at("2027-01-07T13:59:00Z"))).toBe("CLOSED");
    expect(getMarketSessionAR(at("2027-01-07T14:00:00Z"))).toBe("OPEN");
    expect(getMarketSessionAR(at("2027-01-07T20:00:00Z"))).toBe("CLOSED");
  });
  it("sábado cerrado", () => {
    expect(getMarketSessionAR(at("2027-01-09T15:00:00Z"))).toBe("CLOSED");
  });
  it("feriado argentino (24/03/2027) a las 14:00 ART cerrado", () => {
    expect(getMarketSessionAR(at("2027-03-24T17:00:00Z"))).toBe("CLOSED");
  });
});

describe("assessQuoteQuality", () => {
  it("FRESH: dos puntas con spread dentro del umbral", () => {
    const r = assessQuoteQuality(q({ bid: 99.5, ask: 100.5, volume: 2_000_000 }), "HARD_DOLLAR", "OPEN");
    expect(r.status).toBe("FRESH");
    expect(r.bidAskSpreadPct).toBeCloseTo(0.01, 10);
    expect(r.curveWeight).toBeCloseTo(1 / (1 + 4), 10);
    expect(r.excludedFromCurve).toBe(false);
  });

  it("WIDE: spread mayor al umbral de la familia (1,5% en Globales, 2,5% en CER)", () => {
    const book = q({ bid: 98, ask: 100, volume: 2_000_000 }); // ≈ 2,02%
    expect(assessQuoteQuality(book, "HARD_DOLLAR", "OPEN").status).toBe("WIDE");
    expect(assessQuoteQuality(book, "CER", "OPEN").status).toBe("FRESH");
    expect(assessQuoteQuality(q({ bid: 96, ask: 100 }), "CORPORATE", "OPEN").status).toBe("WIDE");
    expect(maxSpreadForFamily("FIXED")).toBe(0.015);
    expect(maxSpreadForFamily("DOLLAR_LINKED")).toBe(0.025);
    expect(maxSpreadForFamily("PROVINCIAL")).toBe(0.035);
  });

  it("WIDE con spread > 8% queda fuera de la curva", () => {
    const r = assessQuoteQuality(q({ bid: 90, ask: 100, volume: 1_000_000 }), "FIXED", "OPEN");
    expect(r.status).toBe("WIDE");
    expect(r.curveWeight).toBe(0);
    expect(r.excludedFromCurve).toBe(true);
  });

  it("ONE_SIDED: una sola punta con rueda abierta", () => {
    expect(assessQuoteQuality(q({ bid: 99 }), "FIXED", "OPEN")).toMatchObject({ status: "ONE_SIDED", curveWeight: 0 });
    expect(assessQuoteQuality(q({ ask: 99, last: 98 }), "FIXED", "OPEN").status).toBe("ONE_SIDED");
  });

  it("CROSSED: bid >= ask, aun con rueda cerrada", () => {
    expect(assessQuoteQuality(q({ bid: 101, ask: 100, last: 100.5 }), "FIXED", "OPEN")).toMatchObject({
      status: "CROSSED",
      curveWeight: 0,
    });
    expect(assessQuoteQuality(q({ bid: 100, ask: 100 }), "FIXED", "CLOSED").status).toBe("CROSSED");
  });

  it("STALE: solo último operado, sin volumen, o timestamp vencido", () => {
    expect(assessQuoteQuality(q({ last: 99, volume: 0 }), "FIXED", "OPEN")).toMatchObject({ status: "STALE", curveWeight: 0 });
    expect(assessQuoteQuality(q({ last: 99, volume: 5_000 }), "FIXED", "OPEN").status).toBe("STALE");
    const nowMs = Date.parse("2027-01-07T15:00:00Z");
    const old = q({ bid: 99.9, ask: 100.1, quoteTimestamp: "2027-01-07T14:40:00Z" });
    expect(assessQuoteQuality(old, "FIXED", "OPEN", { nowMs }).status).toBe("STALE");
    const fresh = q({ bid: 99.9, ask: 100.1, quoteTimestamp: nowMs - 60_000 });
    expect(assessQuoteQuality(fresh, "FIXED", "OPEN", { nowMs }).status).toBe("FRESH");
  });

  it("CLOSED_REF: rueda cerrada no marca STALE; 0,5 con solo cierre, atenuado con puntas", () => {
    const onlyLast = assessQuoteQuality(q({ last: 99, volume: 0 }), "FIXED", "CLOSED");
    expect(onlyLast).toMatchObject({ status: "CLOSED_REF", curveWeight: 0.5, excludedFromCurve: false });
    const withBook = assessQuoteQuality(q({ bid: 99.9, ask: 100.1, volume: 5_000_000 }), "FIXED", "CLOSED");
    expect(withBook.status).toBe("CLOSED_REF");
    expect(withBook.curveWeight).toBeGreaterThan(0);
    expect(withBook.curveWeight).toBeLessThanOrEqual(1);
  });

  it("MISSING: sin cotización o sin ningún precio", () => {
    expect(assessQuoteQuality(null, "FIXED", "OPEN")).toMatchObject({ status: "MISSING", curveWeight: 0 });
    expect(assessQuoteQuality(q({ volume: 100 }), "FIXED", "CLOSED").status).toBe("MISSING");
  });

  it("curveWeight decrece estrictamente con el spread y crece con el volumen", () => {
    const spreads = [0.001, 0.003, 0.005, 0.01, 0.02, 0.05, 0.079];
    for (let i = 1; i < spreads.length; i++) {
      expect(quoteCurveWeight(spreads[i], 1_000_000)).toBeLessThan(quoteCurveWeight(spreads[i - 1], 1_000_000));
    }
    const vols = [1_000, 10_000, 100_000, 500_000];
    for (let i = 1; i < vols.length; i++) {
      expect(quoteCurveWeight(0.004, vols[i])).toBeGreaterThan(quoteCurveWeight(0.004, vols[i - 1]));
    }
    expect(quoteCurveWeight(0.004, null)).toBeCloseTo(0.5 / (1 + 0.64), 10);
    expect(quoteCurveWeight(0.081, 1_000_000)).toBe(0);
  });

  it("buildQuoteQualityMap diagnostica cada especie con su familia", () => {
    const map = buildQuoteQualityMap({
      quotes: { AL30D: q({ bid: 60, ask: 60.2, volume: 1_000_000 }) },
      familyByTicker: { AL30D: "HARD_DOLLAR", GD30D: "HARD_DOLLAR" },
      marketSession: "OPEN",
    });
    expect(map.AL30D.status).toBe("FRESH");
    expect(map.GD30D.status).toBe("MISSING");
  });
});

// ---------------------------------------------------------------------------
// Calibración robusta
// ---------------------------------------------------------------------------

const truth = { b0: 0.11, b1: -0.05, b2: 0.04, tau: 2 };
const spotCont = (t: number) => {
  const x = t / truth.tau;
  const l1 = (1 - Math.exp(-x)) / x;
  return truth.b0 + truth.b1 * l1 + truth.b2 * (l1 - Math.exp(-x));
};
function globalBond(ticker: string, mat: number, yieldShift = 0): ZeroCurveBond {
  const flows = Array.from({ length: mat * 2 }, (_, k) => ({ t: (k + 1) / 2, cf: (k + 1 === mat * 2 ? 100 : 0) + 3 }));
  const price = flows.reduce((a, f) => a + f.cf * Math.exp(-(spotCont(f.t) + yieldShift) * f.t), 0);
  return { ticker, price, flows, duration: mat * 0.6 };
}
const withQuality = (b: ZeroCurveBond, quality: QuoteQuality): ZeroCurveBond => ({
  ...b,
  curveWeight: quality.curveWeight,
  qualityStatus: quality.status,
  qualityReason: quality.reason,
});

describe("zeroCurve · Nelson-Siegel robusto", () => {
  const clean = [2, 4, 6, 9, 13, 20].map((m, i) => globalBond(`G${i}`, m));
  const cleanFit = fitNelsonSiegelZeroCurve(clean)!;
  const grid = [0.5, 1, 2, 3, 5, 7, 10, 15, 20];

  it("la curva limpia sigue calibrando OK", () => {
    expect(cleanFit.calibrationQuality).toBe("OK");
    expect(cleanFit.usedTickers).toHaveLength(6);
  });

  it.each([
    ["STALE", assessQuoteQuality(q({ last: 50, volume: 0 }), "HARD_DOLLAR", "OPEN")],
    ["spread 8,5%", assessQuoteQuality(q({ bid: 48, ask: 52.2, volume: 1_000_000 }), "HARD_DOLLAR", "OPEN")],
  ])("un Global con +500 pb y cotización %s mueve la curva menos de 2 pb", (_label, quality) => {
    const outlier = withQuality(globalBond("OUT", 8, 0.05), quality);
    const fit = fitNelsonSiegelZeroCurve([...clean, outlier])!;
    for (const t of grid) expect(Math.abs(fit.spotTeaPct(t) - cleanFit.spotTeaPct(t)) * 100).toBeLessThan(2);
    expect(fit.excludedTickers.map((x) => x.ticker)).toContain("OUT");
  });

  it("Huber limita un outlier de +500 pb con peso completo", () => {
    const fitRaw = fitNelsonSiegelZeroCurve([...clean, globalBond("OUT", 8, 0.05)])!;
    const maxDev = Math.max(...grid.map((t) => Math.abs(fitRaw.spotTeaPct(t) - cleanFit.spotTeaPct(t)) * 100));
    expect(Number.isFinite(maxDev)).toBe(true);
    expect(maxDev).toBeLessThan(150);
  });

  it("failsafe: con menos de 4 Globales frescos reingresan los ONE_SIDED con peso bajo y queda DEGRADED", () => {
    const oneSided = assessQuoteQuality(q({ bid: 70 }), "HARD_DOLLAR", "OPEN");
    const bonds = [
      ...clean.slice(0, 3),
      withQuality(clean[3], oneSided),
      withQuality(clean[4], oneSided),
    ];
    const fit = fitNelsonSiegelZeroCurve(bonds)!;
    expect(fit.calibrationQuality).toBe("DEGRADED");
    expect(fit.usedTickers).toHaveLength(5);
    for (const t of grid) expect(Number.isFinite(fit.spotTeaPct(t))).toBe(true);
    expect(Number.isFinite(fit.rmseBps)).toBe(true);
  });

  it("failsafe sin nodos suficientes: null, sin excepciones ni NaN", () => {
    const stale = assessQuoteQuality(q({ last: 50 }), "HARD_DOLLAR", "OPEN");
    expect(() => fitNelsonSiegelZeroCurve(clean.map((b) => withQuality(b, stale)))).not.toThrow();
    expect(fitNelsonSiegelZeroCurve(clean.map((b) => withQuality(b, stale)))).toBeNull();
  });
});

describe("curveEngine · curva en pesos con calidad de cotizaciones", () => {
  const VAL_DATE = "2026-12-18";
  const lecaps = CATALOG.filter((b) => b.type === "FIXED" && b.cashflows.length === 1);
  const settle = "2026-12-21";
  const days = (iso: string) => Math.round((Date.parse(`${iso}T12:00:00Z`) - Date.parse(`${settle}T12:00:00Z`)) / 86_400_000);
  const priceAt = (b: BondCatalogItem, tea: number) => {
    const cf = b.cashflows[0];
    const amount = cf.amount ?? (cf.amortization ?? 0) + (cf.interest ?? 0);
    return amount / Math.pow(1 + tea / 100, days(b.maturityDate) / 365);
  };
  const book = (ticker: string, mid: number, halfSpread = 0.001): MarketQuote => ({
    ticker,
    bid: mid * (1 - halfSpread),
    ask: mid * (1 + halfSpread),
    last: mid,
    mid,
    volume: 50_000_000,
  });

  function build(quotes: Record<string, MarketQuote>) {
    const familyByTicker: Record<string, BondType> = {};
    for (const b of lecaps) familyByTicker[b.ticker] = b.type;
    const quoteQuality = buildQuoteQualityMap({ quotes, familyByTicker, marketSession: "OPEN" });
    return buildDiscountTermStructure({
      catalog: lecaps,
      quotes,
      rem: REM,
      scenario: createGlobalFromRem(REM),
      valuationDateISO: VAL_DATE,
      overrideMode: "market_curve",
      quoteQuality,
    });
  }
  const cleanQuotes: Record<string, MarketQuote> = {};
  for (const b of lecaps) cleanQuotes[b.ticker] = book(b.ticker, priceAt(b, 30));
  const clean = build(cleanQuotes);
  const probe = [30, 60, 120, 180, 240];
  const mid = lecaps[Math.floor(lecaps.length / 2)];

  it("la curva limpia calibra OK con todas las letras", () => {
    expect(clean.summary.arsCalibration?.calibrationQuality).toBe("OK");
    expect(clean.summary.arsCalibration?.usedTickers.length).toBe(lecaps.length);
  });

  it.each([
    ["STALE", (b: BondCatalogItem): MarketQuote => ({ ticker: b.ticker, bid: null, ask: null, last: priceAt(b, 35), mid: null, volume: 1_000 })],
    ["spread 8,5%", (b: BondCatalogItem): MarketQuote => book(b.ticker, priceAt(b, 35), 0.0425)],
  ])("una LECAP con +500 pb y cotización %s mueve la curva menos de 2 pb", (_label, make) => {
    const ts = build({ ...cleanQuotes, [mid.ticker]: make(mid) });
    for (const d of probe) {
      const a = ts.getArsDiscountFactor(d, "2027-06-20").spotTeaPct;
      const b = clean.getArsDiscountFactor(d, "2027-06-20").spotTeaPct;
      expect(Math.abs(a - b) * 100).toBeLessThan(2);
    }
    expect(ts.summary.arsCalibration?.excludedTickers.map((x) => x.ticker)).toContain(mid.ticker);
  });

  it("outlier no FRESH con peso positivo: lo saca el filtro de vecinos", () => {
    const res = selectCurveNodes(
      [
        { ticker: "A", x: 30, y: 30 },
        { ticker: "B", x: 60, y: 30.2 },
        {
          ticker: "C",
          x: 90,
          y: 36.5,
          quality: { status: "CLOSED_REF", curveWeight: 0.5, bidAskSpreadPct: null, excludedFromCurve: false },
        },
        { ticker: "D", x: 120, y: 30.6 },
        { ticker: "E", x: 150, y: 30.8 },
      ],
      3
    );
    expect(res.report.usedTickers).toEqual(["A", "B", "D", "E"]);
    expect(res.report.excludedTickers[0].ticker).toBe("C");
    expect(res.report.calibrationQuality).toBe("OK");
  });

  it("failsafe: con menos de 3 letras frescas la curva queda DEGRADED y sin NaN", () => {
    const quotes: Record<string, MarketQuote> = {};
    lecaps.forEach((b, i) => {
      quotes[b.ticker] =
        i < 2 ? cleanQuotes[b.ticker] : { ticker: b.ticker, bid: priceAt(b, 30), ask: null, last: null, mid: null, volume: 0 };
    });
    const ts = build(quotes);
    expect(ts.summary.arsCalibration?.calibrationQuality).toBe("DEGRADED");
    for (const d of [10, 60, 200, 700]) {
      const r = ts.getArsDiscountFactor(d, "2027-06-20");
      expect(Number.isFinite(r.discountFactor)).toBe(true);
      expect(Number.isFinite(r.spotTeaPct)).toBe(true);
    }
  });

  it("sin mapa de calidad la curva se arma igual que antes (todos pesan 1)", () => {
    const ts = buildDiscountTermStructure({
      catalog: lecaps,
      quotes: cleanQuotes,
      rem: REM,
      scenario: createGlobalFromRem(REM),
      valuationDateISO: VAL_DATE,
      overrideMode: "market_curve",
    });
    expect(ts.getArsDiscountFactor(180, "2027-06-20").spotTeaPct).toBeCloseTo(30, 1);
  });
});

// ---------------------------------------------------------------------------
// Guardas de decisión
// ---------------------------------------------------------------------------

describe("decisionEngine · precios sucios no dan señal verde", () => {
  const stale = assessQuoteQuality(q({ last: 100, volume: 0 }), "FIXED", "OPEN");
  const crossed = assessQuoteQuality(q({ bid: 101, ask: 100 }), "FIXED", "OPEN");
  const fresh = assessQuoteQuality(q({ bid: 99.9, ask: 100.1, volume: 5_000_000 }), "FIXED", "OPEN");

  const carryRow = (quoteTicker: string, margin: number) =>
    ({ ticker: quoteTicker, quoteTicker, marginVsScenarioPct: margin, breakevenFx: 1600, cushionVsSpotPct: 8 }) as unknown as CarryTradeRow;
  const strategies = (rows: CarryTradeRow[]) =>
    ({ beiRows: [], devalRows: [], carryRows: rows }) as unknown as StrategiesAnalytics;

  it.each([
    ["STALE", stale],
    ["CROSSED", crossed],
  ])("carry con edge positivo pero cotización %s no queda en verde", (_l, quality) => {
    const sig = computeStrategySignals({
      valuations: [],
      quotes: {},
      strategies: strategies([carryRow("S31G7", 6)]),
      embiBps: null,
      canjePct: null,
      caucion7dTna: null,
      caucion30dTna: null,
      quoteQualityByTicker: { S31G7: quality },
    }).find((s) => s.id === "carry")!;
    expect(sig.status).not.toBe("go");
    expect(sig.qualityNote).toContain("S31G7");
  });

  it("con cotización fresca el mismo carry sí da verde", () => {
    const sig = computeStrategySignals({
      valuations: [],
      quotes: {},
      strategies: strategies([carryRow("S31G7", 6)]),
      embiBps: null,
      canjePct: null,
      caucion7dTna: null,
      caucion30dTna: null,
      quoteQualityByTicker: { S31G7: fresh },
    }).find((s) => s.id === "carry")!;
    expect(sig.status).toBe("go");
    expect(sig.qualityNote).toBeUndefined();
  });

  const global = createGlobalFromRem(REM);
  const val = (ticker: string, quality: QuoteQuality) => {
    const bond = CATALOG.find((b) => b.ticker === ticker)!;
    return {
      ...valuateBond({
        bond,
        rem: REM,
        globalScenario: global,
        quote: { ticker, bid: 100, ask: 100.2, last: 100, mid: 100.1 },
        priceMode: "mid",
        valuationDateISO: "2026-12-18",
        marketSession: "OPEN",
      }),
      quoteQuality: quality,
    };
  };
  const result = {
    sellQuoteTicker: "S31G7",
    buyQuoteTicker: "T30J7",
    sellCurrency: "ARS",
    buyCurrency: "ARS",
    netPvGainPct: 2,
    totalFrictionBps: 10,
    yieldPickupNetBps: 80,
  } as unknown as SwitchSimulationResult;

  it.each([
    ["STALE", stale],
    ["CROSSED", crossed],
  ])("checklist: pata con cotización %s falla con motivo", (_l, quality) => {
    const items = buildPreTradeChecklist({
      result,
      sellVal: val("S31G7", fresh),
      buyVal: val("T30J7", quality),
      canjePct: null,
      isHoliday: false,
      now: new Date("2026-12-18T15:00:00Z"),
    });
    const item = items.find((i) => i.id === "calidad_precio");
    expect(item?.status).toBe("fail");
    expect(item?.detail).toContain("T30J7");
  });

  it("checklist: spread amplio y curva degradada agregan advertencias", () => {
    const wide = assessQuoteQuality(q({ bid: 97, ask: 100, volume: 1_000_000 }), "FIXED", "OPEN");
    const items = buildPreTradeChecklist({
      result,
      sellVal: val("S31G7", fresh),
      buyVal: val("T30J7", wide),
      canjePct: null,
      isHoliday: false,
      now: new Date("2026-12-18T15:00:00Z"),
      curveCalibration: { ars: { calibrationQuality: "DEGRADED", usedTickers: ["S31G7"], excludedTickers: [] } },
    });
    const spread = items.find((i) => i.id.startsWith("spread_amplio_"));
    expect(spread?.status).toBe("warn");
    expect(spread?.detail).toMatch(/Spread bid-ask amplio \(3,0%\): revisar profundidad antes de cruzar puntas/);
    expect(items.find((i) => i.id === "curva_degradada")?.status).toBe("warn");
  });

  it("la valuación expone el diagnóstico de su cotización", () => {
    const bond = CATALOG.find((b) => b.ticker === "S31G7")!;
    const v = valuateBond({
      bond,
      rem: REM,
      globalScenario: global,
      quote: { ticker: "S31G7", bid: 101, ask: 100, last: 100, mid: 100 },
      priceMode: "mid",
      valuationDateISO: "2026-12-18",
      marketSession: "OPEN",
    });
    expect(v.quoteQuality?.status).toBe("CROSSED");
  });
});
