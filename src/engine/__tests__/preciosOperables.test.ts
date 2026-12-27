import { describe, expect, it } from "vitest";
import outstanding from "@/data/outstanding_usd.json";
import { buildBarAxis } from "@/lib/axisTicks";
import { formatPct } from "@/lib/format";
import { placeAllLabels, placeLabels } from "@/lib/labelPlacement";
import { buildQuoteQualityMap, isUnreliableQuote } from "@/lib/quoteMid";
import type {
  BondType,
  CorporateBondItem,
  MarketQuote,
  PortfolioLedgerHolding,
  StrategiesAnalytics,
} from "@/types/turbonos";
import { computeRollDown, computeZSpreads, estimateCountryRisk, projectCountryRisk } from "../curveAnalyticsEngine";
import { createGlobalFromRem, diffDays30_360, teaToSemiannualYield, valuateCatalog } from "../dcfEngine";
import { computeStrategySignals } from "../decisionEngine";
import { computeCorporateBondsRows, weightedAverageLife } from "../ecosystemEngine";
import { computeImpliedFxDispersion, computeLegislationSpreads } from "../marketSignalsEngine";
import { computePortfolioRiskAnalysis } from "../portfolioRiskEngine";
import { CATALOG, FAIR_DATE, FAIR_REM, buildFairMarket, runModel } from "./helpers/fairMarket";
import { TREASURY_CSV } from "./fixtures/ustCurves";
import { parseTreasuryCurve } from "@/lib/ustCurve";

const UST = parseTreasuryCurve(TREASURY_CSV)!.points;

const quote = (ticker: string, bid: number, ask: number, last: number, volume = 1e6): MarketQuote => ({
  ticker,
  bid,
  ask,
  last,
  mid: (bid + ask) / 2,
  volume,
});

/** Puntas reales de BYMA del 21/12/2026 (Data912). */
const REAL: Record<string, MarketQuote> = Object.fromEntries(
  (
    [
      ["AL29", 88700, 88790, 88790, 1007934],
      ["AL29D", 53.39, 53.4, 53.47, 960344],
      ["AL29C", 50.4, 63.5, 50.4, 66513],
      ["GD29", 90300, 90500, 90690, 659256],
      ["GD29D", 53.9, 54.99, 53.9, 356972],
      ["GD29C", 51.13, 51.99, 51.4, 60535],
      ["AL30", 88420, 88460, 88460, 166573247],
      ["AL30D", 52.94, 52.96, 52.94, 115522496],
      ["AL30C", 50.15, 50.3, 50.15, 123734408],
      ["GD30C", 51.75, 52.25, 52.19, 442834],
      ["AO27C", 97.67, 98, 97.93, 1928350],
      ["AO28C", 80.72, 80.93, 80.93, 2199077],
      ["AO29C", 73.68, 74.29, 73.9, 464130],
      ["AN29C", 60, 73.75, 73.75, 28420],
      ["GD35C", 68.45, 70, 68.56, 3220258],
      ["AL35C", 65.29, 65.48, 65.39, 354010],
      ["GD38C", 73.39, 73.59, 73.48, 39052],
      ["GD41C", 64.43, 64.82, 64.82, 37663],
      ["GD46C", 59.96, 60.63, 60.33, 2346],
      ["BPOA8", 149090, 149500, 149500, 103394],
      ["BPA8D", 89.3, 91, 91, 87799],
    ] as Array<[string, number, number, number, number]>
  ).map(([t, b, a, l, v]) => [t, quote(t, b, a, l, v)])
);

function valuate(quotes: Record<string, MarketQuote>, date = "2026-12-21") {
  const familyByTicker: Record<string, BondType> = {};
  for (const b of CATALOG) for (const t of [b.ticker, b.tickerMEP, b.tickerCCL]) if (t) familyByTicker[t] = b.type;
  const quoteQualityByTicker = buildQuoteQualityMap({ quotes, familyByTicker, marketSession: "OPEN" });
  const valuations = valuateCatalog({
    catalog: CATALOG,
    rem: FAIR_REM,
    globalScenario: createGlobalFromRem(FAIR_REM),
    overridesByTicker: {},
    quotes,
    priceMode: "mid",
    valuationDateISO: date,
    usdPriceBasis: "ccl",
    quoteQualityByTicker,
    marketSession: "OPEN",
  });
  return { valuations, quoteQualityByTicker };
}

// ---------------------------------------------------------------------------

describe("contraste externo: rendimientos que publica BondTerminal", () => {
  // Precio limpio c/100 VN originales y rendimiento semestral de sus páginas de cada bono.
  it.each([
    ["GD30", "2026-09-28", 56.01, 8.34],
    ["GD30", "2026-11-20", 46.08, 21.51],
    ["GD35", "2026-11-20", 59.3, 15.14],
    ["AL30", "2026-10-30", 50.55, 14.81],
  ])("%s al %s: limpio %f rinde %f%% semestral", (ticker, date, clean, publishedSa) => {
    const bond = CATALOG.find((b) => b.ticker === ticker)!;
    const next = bond.cashflows!.find((c) => c.date > date)!;
    const prev = new Date(`${next.date}T00:00:00Z`);
    prev.setUTCMonth(prev.getUTCMonth() - 6);
    const accrued = ((next.interest ?? 0) * diffDays30_360(prev.toISOString().slice(0, 10), date)) / 180;
    const dirty = clean + accrued;
    const { valuations } = valuate({ [`${ticker}C`]: quote(`${ticker}C`, dirty, dirty * 1.000001, dirty) }, date);
    const v = valuations.find((x) => x.bond.ticker === ticker)!;
    // 10 pb: la fecha de liquidación de cada publicación no se conoce con exactitud.
    expect(Math.abs(teaToSemiannualYield(v.impliedTEA!) - publishedSa)).toBeLessThan(0.1);
  });
});

describe("las señales usan precios que alguien ofrece", () => {
  const { valuations, quoteQualityByTicker } = valuate(REAL);
  const strategies = { carryRows: [], beiRows: [], devalRows: [] } as unknown as StrategiesAnalytics;
  const signals = (embiBps: number | null, embiIsEstimate = false) =>
    Object.fromEntries(
      computeStrategySignals({
        valuations,
        quotes: REAL,
        strategies,
        embiBps,
        embiIsEstimate,
        canjePct: null,
        caucion7dTna: null,
        caucion30dTna: null,
      }).map((s) => [s.id, s])
    );

  it("un libro 50,40 / 63,50 no es operable; uno de 2% solo queda marcado", () => {
    expect(isUnreliableQuote(quoteQualityByTicker.AL29C)).toBe(true);
    expect(quoteQualityByTicker.GD35C.status).toBe("WIDE");
    expect(isUnreliableQuote(quoteQualityByTicker.GD35C)).toBe(false);
  });

  it("no recomienda AL29 → GD29: a puntas reales pierde nominales", () => {
    const row = computeLegislationSpreads({ valuations }).find((r) => r.arg === "AL29")!;
    expect(row.isUnreliable).toBe(true);
    expect(row.nominalGainPct!).toBeLessThan(-3);
    expect(signals(null).legislacion.action).not.toContain("AL29");
  });

  it("GD30 → AL30 vende al bid y compra al ask", () => {
    const row = computeLegislationSpreads({ valuations, costPerLegPct: 0 }).find((r) => r.arg === "AL30")!;
    expect(row.nominalGainPct!).toBeCloseTo((51.75 / 50.3 - 1) * 100, 6);
  });

  it("un par sin precio operable no frena la señal del que cotiza bien, y usa el costo elegido", () => {
    expect(signals(null).legislacion).toMatchObject({ status: "go" });
    expect(signals(null).legislacion.qualityNote).toBeUndefined();
    const withCost = computeStrategySignals({
      valuations, quotes: REAL, strategies, embiBps: null, canjePct: null, caucion7dTna: null, caucion30dTna: null,
      costPerLegPct: 0,
    }).find((s) => s.id === "legislacion")!;
    expect(withCost.action).toContain("(2,88% nominales netos)");
  });

  it("rotar a CER no se pone en verde solo por bonos a más de dos años", () => {
    const bei = (days: number[]) =>
      computeStrategySignals({
        valuations: [], quotes: {}, embiBps: null, canjePct: null, caucion7dTna: null, caucion30dTna: null,
        strategies: {
          carryRows: [],
          devalRows: [],
          beiRows: days.map((d) => ({
            ticker: `X${d}`, maturityDate: String(d), daysToMaturity: d, gapMonthlyPct: 0.3, signal: "CER",
          })),
        } as unknown as StrategiesAnalytics,
      }).find((s) => s.id === "cer_fija")!.status;
    expect(bei([1804, 2567])).toBe("watch");
    expect(bei([300, 2567])).toBe("watch");
    expect(bei([300, 600])).toBe("go");
  });

  it("el dólar más barato se mide a puntas: la dispersión de últimos no es un arbitraje", () => {
    const fx = computeImpliedFxDispersion(REAL, CATALOG);
    // Entre puntos medios parece haber más de 1%; a puntas queda menos que las cuatro comisiones.
    expect(fx.mepRangePct!).toBeGreaterThan(1);
    expect(fx.roundTripPct!).toBeCloseTo(((88420 / 52.96) / (88790 / 53.39) - 1) * 100, 6);
    expect(fx.roundTripPct!).toBeLessThan(0.5);
    const best = Math.min(...fx.rows.flatMap((r) => (r.mepBuy === null ? [] : [r.mepBuy])));
    expect(fx.bestBuyMep!.mep).toBe(best);
    expect(signals(null).mep_especies.status).not.toBe("go");
  });

  it("el roll-down no usa ni muestra bonos con puntas abiertas y avisa en el tramo empinado", () => {
    const roll = computeRollDown(valuations, 180);
    const tickers = roll.map((r) => r.ticker);
    expect(tickers).toContain("AL30");
    expect(tickers).not.toContain("AL29");
    expect(tickers).not.toContain("AN29");
    for (const r of roll) expect(r.isSteepSegment).toBe(Math.abs(r.horizonYieldPct - r.yieldPct) > 2.5);
  });

  it("el semáforo usa el riesgo país estimado cuando falta el publicado, y lo dice", () => {
    expect(signals(null).compresion.status).toBe("nodata");
    expect(signals(780, true).compresion).toMatchObject({ status: "go", metric: "EMBI 780 pb (estimado en vivo)" });
    expect(signals(780).compresion.metric).toBe("EMBI 780 pb");
  });

  it("la caución se compara con su costo total, no solo con la tasa", () => {
    const fixed = valuate({ S31G7: quote("S31G7", 102.4, 102.48, 102.44, 1e9) }).valuations;
    const status = (caucion30dTna: number) =>
      computeStrategySignals({
        valuations: fixed, quotes: {}, strategies, embiBps: null, canjePct: null, caucion7dTna: null, caucion30dTna,
        caucionTakerMarginPct: 1.5,
      }).find((s) => s.id === "caucion")!;
    expect(status(23.4).metric).toContain("costo total de caución");
    expect(status(23.4).status).toBe("off");
    expect(status(18).status).toBe("watch");
  });
});

describe("spreads contra el Tesoro", () => {
  const { valuations, quoteQualityByTicker } = valuate(REAL);

  it("el riesgo país en vivo es el promedio por valor de mercado de los Globales en cable", () => {
    const est = estimateCountryRisk({
      valuations, quotes: REAL, ustCurve: UST, outstandingUsdM: outstanding.vnoUsdM, quoteQualityByTicker,
    })!;
    expect(est.members.map((m) => m.ticker).sort()).toEqual(["GD29", "GD30", "GD35", "GD38", "GD41", "GD46"]);
    expect(est.members.reduce((s, m) => s + m.weightPct, 0)).toBeCloseTo(100, 6);
    expect(est.bps).toBe(Math.round(est.members.reduce((s, m) => s + (m.zSpreadBps * m.weightPct) / 100, 0)));
    // BondTerminal publicó 788 pb el 18/12/2026.
    expect(est.bps).toBeGreaterThan(700);
    expect(est.bps).toBeLessThan(860);
  });

  it("no estima con menos de tres Globales con precio", () => {
    const two = { GD30C: REAL.GD30C, GD35C: REAL.GD35C };
    expect(
      estimateCountryRisk({ valuations, quotes: two, ustCurve: UST, outstandingUsdM: outstanding.vnoUsdM })
    ).toBeNull();
  });

  it("el Z-spread respeta la convención elegida: en semestral es menor que en TEA", () => {
    const tea = computeZSpreads(valuations, UST);
    const sa = computeZSpreads(valuations, UST, "sa");
    for (const t of ["GD30", "GD35", "GD41"]) {
      expect(sa[t]).toBeLessThan(tea[t]);
      expect(tea[t] - sa[t]).toBeLessThan(80);
    }
  });

  it("la vida promedio de un bullet es su plazo y la de un amortizable, el promedio de sus cuotas", () => {
    expect(weightedAverageLife([{ daysFromSettlement: 180, principal: 0 }, { daysFromSettlement: 730, principal: 100 }])).toBe(2);
    expect(weightedAverageLife([{ daysFromSettlement: 365, principal: 50 }, { daysFromSettlement: 1095, principal: 50 }])).toBe(2);
    expect(weightedAverageLife([{ daysFromSettlement: 365, principal: 0 }])).toBeNull();
  });
});

describe("riesgo país de la rueda en curso", () => {
  /** Cierre del 22/12/2026 en cable (Data912), con la variación contra el 21/12. */
  const CLOSE: Array<[ticker: string, bid: number, ask: number, last: number, pctChange: number]> = [
    ["GD29C", 49.7, 51.99, 51.9, 0.97],
    ["GD30C", 52.04, 52.2, 52.2, 0.02],
    ["GD35C", 68, 69, 68.28, -0.41],
    ["GD38C", 72.62, 74, 73.2, -0.38],
    ["GD41C", 64.58, 65.2, 64.58, -0.37],
    ["GD46C", 60.13, 60.53, 60.49, 0.27],
  ];
  const quotesOf = (rows: typeof CLOSE) =>
    Object.fromEntries(rows.map(([t, bid, ask, last, pctChange]) => [t, { ...quote(t, bid, ask, last), pctChange }])) as Record<string, MarketQuote>;
  const run = (quotes: Record<string, MarketQuote>, published: [string, number] | null, sessionISO = "2026-12-22") => {
    const { valuations } = valuate(quotes, sessionISO);
    const base = { valuations, quotes, ustCurve: UST, outstandingUsdM: outstanding.vnoUsdM };
    const estimate = estimateCountryRisk(base);
    return { estimate: estimate!, live: projectCountryRisk({ ...base, estimate, published, sessionISO }) };
  };

  it("parte del publicado y le suma el cambio del día: el 22/12 llega al EMBI que salió a la noche", () => {
    const { estimate, live } = run(quotesOf(CLOSE), ["2026-12-21", 785]);
    // El nivel de la estimación, solo, daba más de 20 puntos por encima.
    expect(estimate.bps - 793).toBeGreaterThan(20);
    expect(Math.abs(live!.bps - 793)).toBeLessThanOrEqual(3);
    expect(live!.bps).toBe(785 + live!.changeBps);
    expect(live!.from).toEqual({ date: "2026-12-21", bps: 785 });
  });

  it("si los bonos no se mueven, queda en el publicado", () => {
    const still = quotesOf(CLOSE.map(([t, , , last]) => [t, last, last, last, 0]));
    const { live } = run(still, ["2026-12-21", 785]);
    expect(Math.abs(live!.changeBps)).toBeLessThanOrEqual(2);
  });

  it("el cambio es el de hacer la misma estimación con los cierres de la rueda anterior", () => {
    const today = quotesOf(CLOSE.map(([t, , , last]) => [t, last * 0.99, last * 0.99, last * 0.99, -1]));
    const yesterday = quotesOf(CLOSE.map(([t, , , last]) => [t, last, last, last, 0]));
    const { estimate, live } = run(today, ["2026-12-21", 785]);
    const before = run(yesterday, null, "2026-12-21").estimate;
    expect(Math.abs(live!.changeBps - (estimate.bps - before.bps))).toBeLessThanOrEqual(1);
    expect(live!.changeBps).toBeGreaterThan(15);
  });

  it("el corte de un cupón baja el precio y no sube el riesgo", () => {
    // Los Globales pagan el 9/1/2027, sábado: cobra quien liquida antes del lunes 11.
    const coupon = (ticker: string) => CATALOG.find((b) => b.tickerCCL === ticker)!.cashflows.find((f) => f.date === "2027-01-09")!.amount!;
    const ex = quotesOf(CLOSE.map(([t, , , last]) => [t, last - coupon(t), last - coupon(t), last - coupon(t), (-coupon(t) / last) * 100]));
    const { live } = run(ex, ["2027-01-07", 785], "2027-01-08");
    expect(live!.members).toHaveLength(6);
    expect(Math.abs(live!.changeBps)).toBeLessThanOrEqual(5);
  });

  it("sin el publicado de la rueda anterior no hay estimación", () => {
    const quotes = quotesOf(CLOSE);
    expect(run(quotes, null).live).toBeNull();
    // Ya salió el de esta rueda, o el último es de dos ruedas antes.
    expect(run(quotes, ["2026-12-22", 793]).live).toBeNull();
    expect(run(quotes, ["2026-12-18", 805]).live).toBeNull();
  });

  it("el lunes 28/12 parte del publicado del 24, que tuvo rueda aunque no liquidara", () => {
    const quotes = quotesOf(CLOSE);
    expect(run(quotes, ["2026-12-24", 785], "2026-12-28").live!.from.date).toBe("2026-12-24");
    expect(run(quotes, ["2026-12-23", 785], "2026-12-28").live).toBeNull();
  });

  it("sin la variación de al menos tres Globales, tampoco", () => {
    const some = (count: number) =>
      Object.fromEntries(Object.entries(quotesOf(CLOSE)).map(([t, q], i) => [t, i < count ? q : { ...q, pctChange: null }]));
    expect(run(some(2), ["2026-12-21", 785]).live).toBeNull();
    expect(run(some(4), ["2026-12-21", 785]).live!.members).toHaveLength(4);
  });
});

describe("ONs: precio con puntas", () => {
  const item = {
    ticker: "TESTO", tickerMEP: "TESTD", tickerCCL: "TESTC", issuer: "Test", sector: "Energía", law: "NY",
    couponTnaPct: 8, maturityDate: "2030-06-30", paymentsPerYear: 2, residualPct: 100, dayCount: "30/360",
    cashflows: [{ date: "2030-06-30", interest: 8, amortization: 100, amount: 108, residualBefore: 100 }],
  } as unknown as CorporateBondItem;
  const row = (q: MarketQuote) =>
    computeCorporateBondsRows({
      catalog: [item], corpQuotes: { TESTD: q }, ustCurve: UST, usdPriceBasis: "mep", usdYieldConvention: "tea",
      valuationDateISO: "2026-12-21",
    })[0];

  it("con puntas razonables usa el punto medio y no un último viejo", () => {
    expect(row(quote("TESTD", 100, 101, 95))).toMatchObject({ price: 100.5, priceWarning: null });
  });

  it("con puntas abiertas o una sola punta usa el último y avisa", () => {
    expect(row(quote("TESTD", 90, 101, 99))).toMatchObject({ price: 99 });
    expect(row(quote("TESTD", 90, 101, 99)).priceWarning).toContain("Puntas abiertas (11,5%)");
    expect(row({ ...quote("TESTD", 90, 101, 99), ask: null, mid: 99 }).priceWarning).toContain("último operado");
  });
});

describe("coberturas de la cartera", () => {
  const model = runModel(buildFairMarket({ spreadBps: 200 }).mids);
  const valuations = Object.values(model.byTicker);
  const hold = (ticker: string, marketValueArs = 1e8) =>
    ({
      position: { ticker },
      marketValueArs,
      dv01Ars: 100,
      dv01Usd: 0.1,
      modifiedDuration: model.byTicker[ticker].modifiedDuration,
    }) as unknown as PortfolioLedgerHolding;
  const analyze = (holdings: PortfolioLedgerHolding[]) =>
    computePortfolioRiskAnalysis({
      holdings,
      valuations,
      liveFx: { mep: 1700, ccl: 1750 } as unknown as Parameters<typeof computePortfolioRiskAnalysis>[0]["liveFx"],
      rem: FAIR_REM,
      globalScenario: model.scenario,
      valuationDateISO: FAIR_DATE,
    });
  const dual = valuations.find((v) => v.bond.type === "DUAL_TAMAR_DL")!.bond.ticker;

  it("un dual con pata dólar solo pide cobertura por lo que pierde en el salto", () => {
    const { hedges, stressScenarios } = analyze([hold(dual)]);
    const jump = stressScenarios.find((s) => s.id === "fx_jump_30")!.pnlPct;
    expect(hedges.arsExposureArs).toBeCloseTo(1e8 * (1 - jump / 30), -1);
    expect(hedges.arsExposureArs).toBeLessThan(1e8);
    expect(analyze([hold("T30J7")]).hedges.arsExposureArs).toBe(1e8);
  });

  it("la referencia de DV01 tiene la duration de la tenencia, no la del bono que vence primero", () => {
    const { hedges } = analyze([hold("T30J7")]);
    const ref = model.byTicker[hedges.arsDv01RefTicker!];
    expect(ref.bond.ticker).not.toBe("T30J7");
    expect(Math.abs(ref.modifiedDuration! - model.byTicker.T30J7.modifiedDuration!)).toBeLessThan(0.25);
  });
});

it("el eje de barras parte de cero y escribe cada marca exacta", () => {
  const axis = buildBarAxis([1.06, 2.2, null]);
  expect(axis.domain[0]).toBe(0);
  expect(axis.domain[1]).toBeGreaterThanOrEqual(2.2);
  for (const t of axis.ticks) expect(Number(t.toFixed(axis.decimals))).toBeCloseTo(t, 9);
  expect(buildBarAxis([-1, 2]).domain[0]).toBeLessThanOrEqual(-1);
});

it("las etiquetas no se pisan: cambian de lado o se omiten", () => {
  const size = { width: 300, height: 200 };
  const at = (key: string, x: number, y: number) => ({ key, label: "GD35", x, y });
  expect(placeLabels([at("a", 100, 100), at("b", 200, 100)], size)).toEqual(new Map([["a", "top"], ["b", "top"]]));
  const near = placeLabels([at("a", 100, 100), at("b", 116, 100)], size);
  expect(near.get("a")).toBe("top");
  expect(near.get("b")).not.toBe("top");
  const pile = placeLabels(Array.from({ length: 12 }, (_, i) => at(`p${i}`, 100 + i, 100)), size);
  expect(pile.size).toBeLessThan(12);
});

it("si hace falta que estén todas, la que no entra se corre y no pisa a nadie", () => {
  const size = { width: 300, height: 200 };
  const style = { charPx: 6, heightPx: 11, clearPx: 4, sides: ["top", "right", "left", "bottom"] as const };
  const points = Array.from({ length: 9 }, (_, i) => ({ key: `p${i}`, label: "TGNO4", x: 130 + (i % 3) * 12, y: 90 + Math.floor(i / 3) * 12 }));
  const spots = placeAllLabels(points, size, style);
  expect(spots.size).toBe(9);
  const list = [...spots.values()];
  expect(list.some((s) => s.leader !== null)).toBe(true);
  list.forEach((a, i) => {
    for (const b of list.slice(i + 1)) expect(Math.abs(a.x - b.x) >= 30 || Math.abs(a.y - b.y) >= 11).toBe(true);
    expect(a.x > 0 && a.x < size.width && a.y > -11 && a.y < size.height).toBe(true);
  });
});

it("un porcentaje que redondea a cero va sin signo", () => {
  expect(formatPct(-0.001, 2, true)).toBe("0,00%");
  expect(formatPct(-0.01, 2, true)).toBe("-0,01%");
  expect(formatPct(0.01, 2, true)).toBe("+0,01%");
});
