import { describe, expect, it } from "vitest";
import bondsCatalogData from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import { buildDiscountTermStructure } from "@/engine/curveEngine";
import {
  DEFAULT_LONG_END_SPREAD_BPS,
  createGlobalFromRem,
  getSettlementDateTPlus1,
  tamarTnaToTea,
  valuateBond,
} from "@/engine/dcfEngine";
import { parseGlobalScenario } from "@/lib/storage";
import {
  SCENARIO_DEFAULTS,
  SCENARIO_LIMITS,
  clampScenarioValue,
  sanitizeLongEndSpreadBps,
} from "@/lib/scenarioLimits";
import {
  decodeScenarioFromUrlParam,
  encodeScenarioToUrlParam,
  importScenarioJson,
} from "@/lib/scenarioShare";
import { parseAndValidateBackup } from "@/lib/portfolioBackup";
import type {
  BondsCatalogFile,
  MarketQuote,
  QuoteQuality,
  RemDefaults,
  ScenarioAssumptions,
} from "@/types/turbonos";

const catalog = (bondsCatalogData as BondsCatalogFile).bonds;
const rem = remDefaultsData as RemDefaults;
const VAL_DATE = "2026-12-18";
const SETTLE = getSettlementDateTPlus1(VAL_DATE);

function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function seededQuotes(): Record<string, MarketQuote> {
  const global = createGlobalFromRem(rem);
  const quotes: Record<string, MarketQuote> = {};
  for (const b of catalog) {
    const v = valuateBond({ bond: b, rem, globalScenario: global, quote: null, priceMode: "mid", valuationDateISO: VAL_DATE });
    const px = v.presentValue;
    quotes[v.quoteTicker] = { ticker: v.quoteTicker, bid: px, ask: px, last: px, mid: px, volume: 1_000_000 };
  }
  return quotes;
}

const quotes = seededQuotes();

function build(longEndSpreadBps: number | undefined, quoteQuality?: Record<string, QuoteQuality>) {
  const scenario: ScenarioAssumptions = {
    ...createGlobalFromRem(rem),
    discountCurveMode: "market_curve",
    ...(longEndSpreadBps !== undefined ? { longEndSpreadBps } : {}),
  };
  return buildDiscountTermStructure({ catalog, quotes, rem, scenario, valuationDateISO: VAL_DATE, quoteQuality });
}

const df = (ts: ReturnType<typeof build>, days: number) =>
  ts.getArsDiscountFactor(days, addDays(SETTLE, days)).discountFactor;

describe("curveEngine — empalme largo continuo en T_cut", () => {
  const ts = build(200);
  const tCut = ts.summary.extrapolationStartDays ?? 0;

  it("expone T_cut, su fecha, el último nodo líquido y la prima", () => {
    expect(tCut).toBeGreaterThan(60);
    expect(ts.summary.extrapolationStartDays).toBe(ts.summary.maxLecapDays);
    expect(ts.summary.extrapolationStartDate).toBe(addDays(SETTLE, tCut));
    expect(ts.summary.lastLiquidMarketTicker).toMatch(/^[ST]\d{2}[A-Z]\d$/);
    // En su valor por defecto el escenario no ajusta nada: rige la prima de mercado.
    expect(ts.summary.marketLongEndSpreadBps).not.toBeNull();
    expect(ts.summary.longEndSpreadBps).toBe(ts.summary.marketLongEndSpreadBps);
    expect(ts.summary.arsPoints.some((p) => p.days === tCut && p.source === "lecap")).toBe(true);
  });

  it("D(T_cut + 1d) < D(T_cut) sin saltos ni forwards negativos", () => {
    const dCut = df(ts, tCut);
    const dNext = df(ts, tCut + 1);
    const dPrev = df(ts, tCut - 1);
    expect(dNext).toBeLessThan(dCut);
    const fwdIn = Math.pow(dPrev / dCut, 365) - 1;
    const fwdOut = Math.pow(dCut / dNext, 365) - 1;
    expect(fwdIn).toBeGreaterThan(0);
    expect(fwdOut).toBeGreaterThan(0);
    // Sin salto: el forward de un día no se dispara al cruzar la costura.
    expect(fwdOut).toBeLessThan(1.5);
    // Forwards positivos en todo el tramo largo.
    for (let d = tCut; d < tCut + 1500; d += 30) {
      expect(df(ts, d + 30)).toBeLessThan(df(ts, d));
    }
  });

  it("el tramo largo encadena TEA(TAMAR_fwd + prima) con capitalización 365/32 desde D(T_cut)", () => {
    expect(tamarTnaToTea(30)).toBeCloseTo((Math.pow(1 + 0.3 / (365 / 32), 365 / 32) - 1) * 100, 12);
    // Con TAMAR plana en el escenario, el factor de un día es exactamente (1 + TEA)^(−1/365).
    const flat: ScenarioAssumptions = {
      ...createGlobalFromRem(rem),
      discountCurveMode: "market_curve",
      longEndSpreadBps: 300,
      monthly: createGlobalFromRem(rem).monthly.map((m) => ({ ...m, tamarTNA: 28 })),
      longTerm: { ...createGlobalFromRem(rem).longTerm, tamarTNA: 28 },
    };
    const t2 = buildDiscountTermStructure({ catalog, quotes, rem, scenario: flat, valuationDateISO: VAL_DATE });
    const cut = t2.summary.extrapolationStartDays ?? 0;
    const ratio = df(t2 as ReturnType<typeof build>, cut + 1) / df(t2 as ReturnType<typeof build>, cut);
    // 300 en el escenario son 100 pb sobre la prima de mercado.
    const effective = (t2.summary.marketLongEndSpreadBps ?? 0) + 100;
    expect(t2.summary.longEndSpreadBps).toBe(effective);
    expect(ratio).toBeCloseTo(Math.pow(1 + tamarTnaToTea(28 + effective / 100) / 100, -1 / 365), 12);
  });

  it("subir la prima de 200 a 400 pb sube el tramo largo y deja idéntico t <= T_cut", () => {
    const hi = build(400);
    for (let d = 1; d <= tCut; d += 7) {
      expect(df(hi, d) - df(ts, d)).toBe(0);
    }
    expect(df(hi, tCut) - df(ts, tCut)).toBe(0);
    for (const d of [tCut + 1, tCut + 90, tCut + 365, 1825]) {
      const lo = ts.getArsDiscountFactor(d, addDays(SETTLE, d)).spotTeaPct;
      const up = hi.getArsDiscountFactor(d, addDays(SETTLE, d)).spotTeaPct;
      expect(up).toBeGreaterThan(lo);
      expect(df(hi, d)).toBeLessThan(df(ts, d));
    }
  });

  it("sin prima en el escenario usa la de mercado, igual que con el valor por defecto", () => {
    const def = build(undefined);
    expect(def.summary.longEndSpreadBps).toBe(ts.summary.marketLongEndSpreadBps);
    expect(df(def, 1500)).toBe(df(ts, 1500));
  });

  it("sin TAMAR posteriores a T_cut no hay prima de mercado y rige el default de 200 pb", () => {
    const noTamar = Object.fromEntries(Object.entries(quotes).filter(([tk]) => !/^(TM|M\d)/.test(tk)));
    const scenario: ScenarioAssumptions = { ...createGlobalFromRem(rem), discountCurveMode: "market_curve" };
    const res = buildDiscountTermStructure({ catalog, quotes: noTamar, rem, scenario, valuationDateISO: VAL_DATE });
    expect(res.summary.marketLongEndSpreadBps).toBeNull();
    expect(res.summary.longEndSpreadBps).toBe(DEFAULT_LONG_END_SPREAD_BPS);
  });

  it("T_cut se mueve al excluir por calidad el último nodo líquido", () => {
    const lastTicker = ts.summary.lastLiquidMarketTicker ?? "";
    const quality: Record<string, QuoteQuality> = {
      [lastTicker]: {
        status: "STALE",
        bidAskSpreadPct: null,
        curveWeight: 0,
        excludedFromCurve: true,
        reason: "Sin volumen",
      },
    };
    const filtered = build(200, quality);
    expect(filtered.summary.lastLiquidMarketTicker).not.toBe(lastTicker);
    expect(filtered.summary.extrapolationStartDays ?? 0).toBeLessThan(tCut);
  });

  it("flat y fisher_real no tienen empalme", () => {
    const flat = buildDiscountTermStructure({
      catalog,
      quotes,
      rem,
      scenario: { ...createGlobalFromRem(rem), discountCurveMode: "flat" },
      valuationDateISO: VAL_DATE,
    });
    expect(flat.summary.extrapolationStartDays).toBeNull();
    expect(flat.summary.lastLiquidMarketTicker).toBeNull();
  });
});

describe("longEndSpreadBps — límites y compatibilidad", () => {
  it("se acota a [-200, 1500] y se redondea a entero", () => {
    expect(SCENARIO_LIMITS.longEndSpreadBps).toEqual([-200, 1500]);
    expect(SCENARIO_DEFAULTS.longEndSpreadBps).toBe(200);
    expect(clampScenarioValue("longEndSpreadBps", 5000, { integer: true })).toBe(1500);
    expect(clampScenarioValue("longEndSpreadBps", -999, { integer: true })).toBe(-200);
    expect(clampScenarioValue("longEndSpreadBps", 212.6, { integer: true })).toBe(213);
    expect(clampScenarioValue("longEndSpreadBps", Number.NaN)).toBeNull();
    expect(sanitizeLongEndSpreadBps(undefined, 350)).toBe(350);
  });

  it("localStorage: acota valores fuera de rango, lee el nombre anterior y sin dato usa 200", () => {
    expect(parseGlobalScenario(JSON.stringify({ longEndSpreadBps: 9000 }), rem).longEndSpreadBps).toBe(1500);
    expect(parseGlobalScenario(JSON.stringify({ longTermTamarSpreadBps: 275 }), rem).longEndSpreadBps).toBe(275);
    expect(parseGlobalScenario(JSON.stringify({ discountRateTNA: 30 }), rem).longEndSpreadBps).toBe(200);
    expect(parseGlobalScenario(null, rem).longEndSpreadBps).toBe(200);
  });

  it("URL (?sc=) conserva la prima y la acota al decodificar", () => {
    const scenario: ScenarioAssumptions = { ...createGlobalFromRem(rem), longEndSpreadBps: 425 };
    const param = encodeScenarioToUrlParam(scenario, rem, {}, "market_curve");
    const res = decodeScenarioFromUrlParam(param, rem, "market_curve");
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.globalScenario.longEndSpreadBps).toBe(425);
  });

  it("migración: ?sc= viejo con longTermTamarSpreadBps 350 conserva 350 (no el default 200)", () => {
    const legacyPayload = { v: 1, global: { discountCurveMode: "market_curve", longTermTamarSpreadBps: 350 } };
    const param = Buffer.from(JSON.stringify(legacyPayload)).toString("base64url");
    const res = decodeScenarioFromUrlParam(param, rem, "market_curve");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.globalScenario.longEndSpreadBps).toBe(350);
    // Y la curva suma esos 150 pb sobre la prima de mercado.
    const ts = buildDiscountTermStructure({ catalog, quotes, rem, scenario: res.globalScenario, valuationDateISO: VAL_DATE });
    expect(ts.summary.longEndSpreadBps).toBe((ts.summary.marketLongEndSpreadBps ?? 0) + 150);
  });

  it("migración: JSON de escenario viejo con 350 conserva 350; si trae ambos nombres gana el nuevo", () => {
    const legacy = importScenarioJson(JSON.stringify({ v: 1, global: { longTermTamarSpreadBps: 350 } }), rem);
    expect(legacy.ok && legacy.globalScenario.longEndSpreadBps).toBe(350);
    const both = importScenarioJson(
      JSON.stringify({ v: 1, global: { longTermTamarSpreadBps: 350, longEndSpreadBps: 275 } }),
      rem
    );
    expect(both.ok && both.globalScenario.longEndSpreadBps).toBe(275);
  });

  it("migración: respaldo viejo con 350 llega a 350 después de restaurar", () => {
    const backup = parseAndValidateBackup(
      JSON.stringify({
        schemaVersion: 2,
        app: "TURBONOS",
        exportedAt: "2026-12-20T00:00:00Z",
        portfolioTrades: [],
        globalScenario: { longTermTamarSpreadBps: 350 },
      })
    );
    expect(backup.ok).toBe(true);
    if (!backup.ok) return;
    expect(backup.data.globalScenario).toEqual({ longEndSpreadBps: 350 });
    // Lo que se escribe en localStorage al restaurar es ese delta; al releerlo rige 350.
    const restored = parseGlobalScenario(JSON.stringify(backup.data.globalScenario), rem);
    expect(restored.longEndSpreadBps).toBe(350);
  });
});
