import { afterEach, describe, expect, it, vi } from "vitest";
import bondsCatalogData from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import { buildDiscountTermStructure } from "@/engine/curveEngine";
import { createGlobalFromRem, valuateCatalog } from "@/engine/dcfEngine";
import {
  buildDailyCurveSnapshot,
  captureCurveSnapshot,
  isUsableCurveSnapshot,
  type DailyCurveSnapshot,
} from "@/lib/curveHistory";
import {
  KV_CURVES_HASH_KEY,
  MAX_CURVE_SNAPSHOTS,
  readCurveSnapshotDates,
  readCurveSnapshots,
  writeCurveSnapshot,
} from "@/lib/historyStore";
import type { BondsCatalogFile, LiveFxSnapshot, MarketQuote, RemDefaults } from "@/types/turbonos";

const DATE = "2026-12-18";
const CAPTURED_AT = "2026-12-18T21:15:00.000Z";
const catalog = (bondsCatalogData as BondsCatalogFile).bonds;
const rem = remDefaultsData as RemDefaults;
const globalScenario = createGlobalFromRem(rem);
const liveFx: LiveFxSnapshot = {
  mep: 1500,
  ccl: 1560,
  canjePct: 4,
  brechaMepPct: null,
  brechaCclPct: null,
  mepPctChange: null,
  cclPctChange: null,
  sourceTicker: "AL30",
};

function makeQuote(ticker: string, price: number): MarketQuote {
  return {
    ticker,
    bid: price,
    ask: price,
    last: price,
    mid: price,
    bidSize: 100,
    askSize: 100,
    volume: 1_000_000,
    pctChange: 0,
    operationsCount: 10,
  };
}

function sampleQuotes(): Record<string, MarketQuote> {
  const quotes: Record<string, MarketQuote> = {};
  for (const b of catalog) {
    if (b.type === "FIXED") quotes[b.ticker] = makeQuote(b.ticker, 105);
    if (b.type === "CER") quotes[b.ticker] = makeQuote(b.ticker, 1200);
    if (b.type === "HARD_DOLLAR" || b.type === "BOPREAL") {
      if (b.tickerMEP) quotes[b.tickerMEP] = makeQuote(b.tickerMEP, 68);
      quotes[b.ticker] = makeQuote(b.ticker, 68 * 1500);
    }
  }
  return quotes;
}

describe("buildDailyCurveSnapshot", () => {
  it("genera un snapshot compacto con ARS, CER, USD y anclas sin NaN/Infinity", () => {
    const quotes = sampleQuotes();
    const valuations = valuateCatalog({
      catalog,
      rem,
      globalScenario,
      overridesByTicker: {},
      quotes,
      priceMode: "mid",
      valuationDateISO: DATE,
      usdPriceBasis: "mep",
    });
    // Marcar un CER como STALE para confirmar que queda excluido del snapshot.
    const cerCandidate = valuations.find((v) => v.bond.type === "CER" && v.realTIR !== null && v.daysToMaturity > 0);
    expect(cerCandidate).toBeDefined();
    cerCandidate!.quoteQuality = {
      status: "STALE",
      bidAskSpreadPct: null,
      curveWeight: 0,
      excludedFromCurve: true,
      reason: "cotización vieja",
    };

    const marketCurve = buildDiscountTermStructure({
      catalog,
      quotes,
      rem,
      scenario: globalScenario,
      valuationDateISO: DATE,
      usdPriceBasis: "mep",
      overrideMode: "market_curve",
    });
    const snap = buildDailyCurveSnapshot({
      dateISO: DATE,
      capturedAt: CAPTURED_AT,
      summary: marketCurve.summary,
      valuations,
      rem,
      liveFx,
      macroSource: "bcra_live",
    });

    expect(snap.schemaVersion).toBe(1);
    expect(isUsableCurveSnapshot(snap)).toBe(true);
    expect(snap.anchors).toMatchObject({ mep: 1500, ccl: 1560 });
    expect(snap.ars.points.length).toBeGreaterThan(0);
    expect(snap.usd.nyPoints.length).toBeGreaterThan(0);
    expect(snap.usd.argPoints.length).toBeGreaterThan(0);
    expect(snap.cer.points.some((p) => p.ticker === cerCandidate!.bond.ticker)).toBe(false);
    // Ordenados por plazo ascendente.
    for (let i = 1; i < snap.cer.points.length; i++) {
      expect(snap.cer.points[i].days).toBeGreaterThanOrEqual(snap.cer.points[i - 1].days);
    }

    const json = JSON.stringify(snap);
    expect(json.length).toBeLessThan(8192);
    expect(json).not.toMatch(/NaN|Infinity/);
  });

  it("no escribe en KV si no hay nodos líquidos calibrados", async () => {
    vi.stubEnv("KV_REST_API_URL", "https://kv.example");
    vi.stubEnv("KV_REST_API_TOKEN", "t");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      const marketCurve = buildDiscountTermStructure({
        catalog,
        quotes: {},
        rem,
        scenario: globalScenario,
        valuationDateISO: DATE,
        usdPriceBasis: "mep",
        overrideMode: "market_curve",
      });
      const res = await captureCurveSnapshot({
        dateISO: DATE,
        capturedAt: CAPTURED_AT,
        summary: marketCurve.summary,
        valuations: [],
        rem,
        liveFx,
        macroSource: "fallback",
      });
      expect(res.ok).toBe(false);
      expect(res.arsNodes).toBe(0);
      expect(res.cerNodes).toBe(0);
      expect(res.usdNodes).toBe(0);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });
});

describe("persistencia KV de curvas calibradas", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const makeSnap = (date: string): DailyCurveSnapshot => ({
    schemaVersion: 1,
    date,
    capturedAt: `${date}T21:15:00.000Z`,
    macroSource: "bcra_live",
    anchors: { cer: 800, a3500: 1450, tamarTna: 24, mep: 1500, ccl: 1560 },
    ars: {
      quality: "OK",
      usedTickers: ["S16A7"],
      maxLecapDays: 120,
      extrapolationStartDays: 120,
      extrapolationStartDate: "2027-04-16",
      lastLiquidMarketTicker: "S16A7",
      longEndSpreadBps: 0,
      marketLongEndSpreadBps: 0,
      longEndFarSpreadBps: null,
      longEndFarFrom: null,
      points: [{ days: 30, spotTeaPct: 30.123, source: "lecap" }],
    },
    cer: { points: [{ ticker: "TX28", days: 500, realTirPct: 8.5 }] },
    usd: {
      quality: "OK",
      method: "nelson_siegel",
      usedTickers: ["GD30", "GD35"],
      argLawSpreadBps: 180,
      argLawStep: null,
      boprealSpreadBps: null,
      nyPoints: [{ days: 365, spotTeaPct: 9.5, source: "usd_ny" }],
      argPoints: [{ days: 365, spotTeaPct: 11.3, source: "usd_arg" }],
    },
  });

  it("escribe en turbonos:curves:v1, recorta a 1.040 días y lee en lotes descartando corruptos", async () => {
    const existingDates = Array.from({ length: MAX_CURVE_SNAPSHOTS + 1 }, (_, i) =>
      new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10)
    );
    const commands: string[][] = [];
    vi.stubEnv("KV_REST_API_URL", "https://kv.example");
    vi.stubEnv("KV_REST_API_TOKEN", "t");
    vi.stubGlobal("fetch", async (_url: string, init?: { body?: string }) => {
      const cmd = JSON.parse(init!.body!) as string[];
      commands.push(cmd);
      if (cmd[0] === "HKEYS") return Response.json({ result: existingDates });
      if (cmd[0] === "HMGET") {
        const fields = cmd.slice(2);
        return Response.json({
          result: fields.map((d) => (d === "2026-12-17" ? "{corrupto" : JSON.stringify(makeSnap(d)))),
        });
      }
      return Response.json({ result: 1 });
    });

    const written = await writeCurveSnapshot(makeSnap(DATE));
    expect(written).toMatchObject({ backend: "kv_cron", persisted: true, totalDays: MAX_CURVE_SNAPSHOTS });
    expect(commands[0].slice(0, 3)).toEqual(["HSET", KV_CURVES_HASH_KEY, DATE]);
    expect(commands[2]).toEqual(["HDEL", KV_CURVES_HASH_KEY, "2024-01-01"]);

    const dates = await readCurveSnapshotDates();
    expect(dates).toHaveLength(MAX_CURVE_SNAPSHOTS + 1);

    const requested = Array.from({ length: 27 }, (_, i) => `2026-11-${String(i + 1).padStart(2, "0")}`);
    requested.push("2026-12-17");
    const snaps = await readCurveSnapshots(requested);
    expect(snaps).toHaveLength(27);
    expect(snaps.some((s) => s.date === "2026-12-17")).toBe(false);
    const hmgetCalls = commands.filter((c) => c[0] === "HMGET");
    expect(hmgetCalls).toHaveLength(2);
  });

  it("maneja error de red en KV sin lanzar excepción", async () => {
    vi.stubEnv("KV_REST_API_URL", "https://kv.example");
    vi.stubEnv("KV_REST_API_TOKEN", "t");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", async () => new Response("", { status: 503 }));

    const res = await writeCurveSnapshot(makeSnap(DATE));
    expect(res.persisted).toBe(false);
    expect(res.error).toBeDefined();
  });
});
