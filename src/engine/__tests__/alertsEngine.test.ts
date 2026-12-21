import { describe, expect, it } from "vitest";
import {
  STALE_CACHE_PAUSE_REASON,
  WIDE_PAUSE_REASON,
  appendAlertHistory,
  evaluateAlerts,
  pairSpreadBps,
  type AlertEvaluationContext,
} from "@/engine/alertsEngine";
import { ALERT_LIMITS, sanitizeAlertHistory, sanitizeAlertRules } from "@/lib/scenarioLimits";
import type {
  AlertRule,
  BondValuation,
  PriceFeedMeta,
  QuoteQualityStatus,
} from "@/types/turbonos";

const NOW = Date.parse("2026-12-21T15:00:00Z");

function val(
  ticker: string,
  p: { tea?: number | null; tem?: number | null; parity?: number | null; price?: number | null; status?: QuoteQualityStatus; usd?: boolean; longEdge?: number; shortEdge?: number }
): BondValuation {
  const price = p.price === undefined ? 100 : p.price;
  const partial: Partial<BondValuation> = {
    bond: {
      ticker,
      name: ticker,
      type: p.usd ? "HARD_DOLLAR" : "FIXED",
      currency: p.usd ? "USD" : "ARS",
      maturityDate: "2030-07-09",
      priceUnit: 100,
      cashflows: [],
    },
    quoteTicker: ticker,
    displayCurrency: p.usd ? "USD" : "ARS",
    marketPrice: price,
    quote: price === null ? null : { ticker, bid: price - 0.1, ask: price + 0.1, last: price, mid: price },
    impliedTEA: p.tea === undefined ? 10 : p.tea,
    impliedTEM: p.tem === undefined ? 0.8 : p.tem,
    parityPct: p.parity === undefined ? 80 : p.parity,
    longEdgePct: p.longEdge ?? 1,
    shortEdgePct: p.shortEdge ?? -1,
    quoteQuality: {
      status: p.status ?? "FRESH",
      bidAskSpreadPct: 0.002,
      curveWeight: 1,
      excludedFromCurve: false,
    },
  };
  return partial as BondValuation;
}

function rule(p: Partial<AlertRule>): AlertRule {
  return {
    id: "r1",
    type: "BOND_METRIC",
    enabled: true,
    ticker: "AL30",
    bondMetric: "TIR",
    operator: "ABOVE",
    threshold: 12,
    cooldownMinutes: 30,
    onlyFreshQuotes: true,
    createdAt: "2026-12-20T10:00:00.000Z",
    ...p,
  };
}

function ctx(p: Partial<AlertEvaluationContext> = {}): AlertEvaluationContext {
  return {
    valuationsByTicker: {
      AL30: val("AL30", { tea: 13.1, usd: true, price: 52.3 }),
      GD30: val("GD30", { tea: 11.6, usd: true, price: 55.1 }),
    },
    marketMetrics: { MEP: 1480, CCL: 1530, CANJE_PCT: 3.4, BRECHA_PCT: 2.1, EMBI_BPS: 640 },
    feedMeta: null,
    nowMs: NOW,
    ...p,
  };
}

describe("evaluateAlerts: disparos", () => {
  it("BOND_METRIC ABOVE y BELOW", () => {
    const up = evaluateAlerts([rule({ threshold: 12 })], ctx());
    expect(up.evaluations[0].status).toBe("TRIGGERED");
    expect(up.newlyTriggered[0]).toMatchObject({ ruleId: "r1", observedValue: 13.1, threshold: 12, unit: "%", read: false });
    expect(up.newlyTriggered[0].ruleSummary).toBe("TIR AL30 por encima de 12,00%");
    expect(up.updatedRules[0].lastTriggeredAt).toBe(new Date(NOW).toISOString());

    const notYet = evaluateAlerts([rule({ threshold: 14 })], ctx());
    expect(notYet.evaluations[0].status).toBe("WATCHING");
    expect(notYet.evaluations[0].distanceToThreshold).toBeCloseTo(-0.9, 9);
    expect(notYet.newlyTriggered).toHaveLength(0);

    const below = evaluateAlerts([rule({ operator: "BELOW", bondMetric: "PRICE_MID", threshold: 53 })], ctx());
    expect(below.evaluations[0].status).toBe("TRIGGERED");
    expect(below.newlyTriggered[0].unit).toBe("US$");
    const belowNo = evaluateAlerts([rule({ operator: "BELOW", bondMetric: "PARITY", threshold: 70 })], ctx());
    expect(belowNo.evaluations[0].status).toBe("WATCHING");
  });

  it("PAIR_SPREAD_BPS en pb de TIR, ABOVE y BELOW", () => {
    const c = ctx();
    expect(pairSpreadBps(c.valuationsByTicker.AL30, c.valuationsByTicker.GD30)).toBeCloseTo(150, 9);
    const pair = { type: "PAIR_SPREAD_BPS" as const, ticker: undefined, bondMetric: undefined, tickerA: "AL30", tickerB: "GD30" };
    const above = evaluateAlerts([rule({ ...pair, threshold: 120 })], c);
    expect(above.evaluations[0].status).toBe("TRIGGERED");
    expect(above.newlyTriggered[0].observedValue).toBeCloseTo(150, 9);
    expect(above.newlyTriggered[0].unit).toBe("pb");
    const aboveNo = evaluateAlerts([rule({ ...pair, threshold: 200 })], c);
    expect(aboveNo.evaluations[0].status).toBe("WATCHING");
    const below = evaluateAlerts([rule({ ...pair, operator: "BELOW", threshold: 160 })], c);
    expect(below.evaluations[0].status).toBe("TRIGGERED");
    const belowNo = evaluateAlerts([rule({ ...pair, operator: "BELOW", threshold: 100 })], c);
    expect(belowNo.evaluations[0].status).toBe("WATCHING");
  });

  it("MARKET_METRIC ABOVE y BELOW", () => {
    const m = { type: "MARKET_METRIC" as const, ticker: undefined, bondMetric: undefined };
    expect(evaluateAlerts([rule({ ...m, marketMetric: "MEP", threshold: 1450 })], ctx()).evaluations[0].status).toBe("TRIGGERED");
    expect(evaluateAlerts([rule({ ...m, marketMetric: "MEP", threshold: 1500 })], ctx()).evaluations[0].status).toBe("WATCHING");
    const embi = evaluateAlerts([rule({ ...m, marketMetric: "EMBI_BPS", operator: "BELOW", threshold: 650 })], ctx());
    expect(embi.evaluations[0].status).toBe("TRIGGERED");
    expect(embi.newlyTriggered[0].unit).toBe("pb");
    expect(evaluateAlerts([rule({ ...m, marketMetric: "CANJE_PCT", operator: "BELOW", threshold: 3 })], ctx()).evaluations[0].status).toBe("WATCHING");
    const missing = evaluateAlerts([rule({ ...m, marketMetric: "CCL", threshold: 1 })], ctx({ marketMetrics: { CCL: null } }));
    expect(missing.evaluations[0].status).toBe("PAUSED_QUALITY");
  });

  it("una regla deshabilitada no dispara", () => {
    const res = evaluateAlerts([rule({ enabled: false, threshold: 1 })], ctx());
    expect(res.evaluations[0].status).toBe("DISABLED");
    expect(res.newlyTriggered).toHaveLength(0);
  });

  it("no muta los inputs", () => {
    const rules = [rule({ threshold: 1 })];
    const snapshot = JSON.stringify(rules);
    const res = evaluateAlerts(rules, ctx());
    expect(JSON.stringify(rules)).toBe(snapshot);
    expect(res.updatedRules[0]).not.toBe(rules[0]);
  });
});

describe("evaluateAlerts: guardas de calidad", () => {
  it.each(["STALE", "CROSSED", "ONE_SIDED", "MISSING"] as const)("pausa con %s aunque onlyFreshQuotes sea false", (status) => {
    const c = ctx({ valuationsByTicker: { AL30: val("AL30", { tea: 20, status }), GD30: val("GD30", { tea: 1 }) } });
    for (const r of [
      rule({ threshold: 1, onlyFreshQuotes: false }),
      rule({ id: "p", type: "PAIR_SPREAD_BPS", tickerA: "GD30", tickerB: "AL30", operator: "BELOW", threshold: 0, onlyFreshQuotes: false }),
    ]) {
      const res = evaluateAlerts([r], c);
      expect(res.evaluations[0].status).toBe("PAUSED_QUALITY");
      expect(res.newlyTriggered).toHaveLength(0);
    }
  });

  it("pausa si el bono no tiene precio", () => {
    const c = ctx({ valuationsByTicker: { AL30: val("AL30", { price: null }) } });
    expect(evaluateAlerts([rule({ threshold: 1 })], c).evaluations[0]).toMatchObject({ status: "PAUSED_QUALITY", pauseReason: "Sin precio" });
  });

  it("feed en STALE_CACHE pausa todas las alertas, también las de mercado", () => {
    const meta: PriceFeedMeta = {
      primarySource: "STALE_CACHE",
      activeSources: ["STALE_CACHE"],
      degraded: true,
      fetchedAt: "2026-12-21T14:00:00Z",
      coveragePct: 90,
      providers: [],
    };
    const res = evaluateAlerts(
      [rule({ threshold: 1 }), rule({ id: "m", type: "MARKET_METRIC", marketMetric: "MEP", threshold: 1 })],
      ctx({ feedMeta: meta })
    );
    expect(res.evaluations.map((e) => e.status)).toEqual(["PAUSED_QUALITY", "PAUSED_QUALITY"]);
    expect(res.evaluations.every((e) => e.pauseReason === STALE_CACHE_PAUSE_REASON)).toBe(true);
    expect(res.newlyTriggered).toHaveLength(0);
  });

  it("WIDE pausa solo con onlyFreshQuotes = true", () => {
    const c = ctx({ valuationsByTicker: { AL30: val("AL30", { tea: 13, status: "WIDE" }) } });
    const strict = evaluateAlerts([rule({ threshold: 12, onlyFreshQuotes: true })], c);
    expect(strict.evaluations[0]).toMatchObject({ status: "PAUSED_QUALITY", pauseReason: WIDE_PAUSE_REASON });
    const lax = evaluateAlerts([rule({ threshold: 12, onlyFreshQuotes: false })], c);
    expect(lax.evaluations[0].status).toBe("TRIGGERED");
    expect(lax.newlyTriggered[0].qualityNote).toContain("puntas abiertas");
  });
});

describe("evaluateAlerts: cooldown", () => {
  const last = new Date(NOW - 30 * 60_000).toISOString();

  it("no re-dispara antes de vencer el cooldown", () => {
    const res = evaluateAlerts([rule({ threshold: 1, lastTriggeredAt: last })], ctx({ nowMs: NOW - 1 }));
    expect(res.evaluations[0].status).toBe("COOLDOWN");
    expect(res.newlyTriggered).toHaveLength(0);
    expect(res.updatedRules[0].lastTriggeredAt).toBe(last);
  });

  it("re-dispara exactamente al vencer", () => {
    const res = evaluateAlerts([rule({ threshold: 1, lastTriggeredAt: last })], ctx({ nowMs: NOW }));
    expect(res.evaluations[0].status).toBe("TRIGGERED");
    expect(res.newlyTriggered).toHaveLength(1);
    expect(res.updatedRules[0].lastTriggeredAt).toBe(new Date(NOW).toISOString());
  });

  it("dos evaluaciones seguidas emiten un solo evento", () => {
    const first = evaluateAlerts([rule({ threshold: 1 })], ctx());
    const second = evaluateAlerts(first.updatedRules, ctx({ nowMs: NOW + 60_000 }));
    expect(first.newlyTriggered).toHaveLength(1);
    expect(second.newlyTriggered).toHaveLength(0);
    expect(second.evaluations[0].status).toBe("COOLDOWN");
  });
});

describe("sanitizeAlertRules", () => {
  const ok = rule({});

  it("acepta reglas válidas y completa defaults", () => {
    const { rules, warnings } = sanitizeAlertRules([
      { ...ok, cooldownMinutes: undefined, onlyFreshQuotes: undefined, ticker: " al30 " },
    ]);
    expect(warnings).toEqual([]);
    expect(rules[0]).toMatchObject({ ticker: "AL30", cooldownMinutes: 30, onlyFreshQuotes: true });
  });

  it("corta en 50 reglas", () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ ...ok, id: `r${i}` }));
    const { rules, warnings } = sanitizeAlertRules(many);
    expect(rules).toHaveLength(ALERT_LIMITS.maxRules);
    expect(warnings.some((w) => w.includes("Máximo 50"))).toBe(true);
  });

  it("rechaza NaN, operadores inválidos y campos faltantes según el tipo", () => {
    const { rules, warnings } = sanitizeAlertRules([
      { ...ok, id: "nan", threshold: Number.NaN },
      { ...ok, id: "inf", threshold: Number.POSITIVE_INFINITY },
      { ...ok, id: "op", operator: "EQUAL" },
      { ...ok, id: "tipo", type: "OTRA" },
      { ...ok, id: "sin-ticker", ticker: undefined },
      { ...ok, id: "metrica", bondMetric: "VOLUMEN" },
      { ...ok, id: "par", type: "PAIR_SPREAD_BPS", tickerA: "AL30", tickerB: "AL30" },
      { ...ok, id: "mkt", type: "MARKET_METRIC", marketMetric: "BTC" },
      { ...ok, id: "fecha", createdAt: "ayer" },
      "basura",
      { ...ok, id: "bueno" },
      { ...ok, id: "bueno" },
    ]);
    expect(rules.map((r) => r.id)).toEqual(["bueno"]);
    expect(warnings.length).toBe(11);
  });

  it("acota el cooldown a [1, 1440] minutos", () => {
    const { rules } = sanitizeAlertRules([
      { ...ok, id: "a", cooldownMinutes: 0 },
      { ...ok, id: "b", cooldownMinutes: 99_999 },
      { ...ok, id: "c", cooldownMinutes: 12.4 },
    ]);
    expect(rules.map((r) => r.cooldownMinutes)).toEqual([1, 1440, 12]);
  });

  it("devuelve vacío ante un formato que no es lista", () => {
    expect(sanitizeAlertRules({ a: 1 }).rules).toEqual([]);
    expect(sanitizeAlertRules(undefined)).toEqual({ rules: [], warnings: [] });
  });
});

describe("historial", () => {
  it("se acota a los últimos 50 eventos, más recientes primero", () => {
    const events = Array.from({ length: 70 }, (_, i) => ({
      id: `e${i}`,
      ruleId: "r1",
      ruleSummary: "x",
      triggeredAt: new Date(NOW + i * 1000).toISOString(),
      observedValue: i,
      threshold: 0,
      unit: "%",
      read: false,
    }));
    const clean = sanitizeAlertHistory(events);
    expect(clean).toHaveLength(50);
    expect(clean[0].id).toBe("e69");
    const appended = appendAlertHistory(clean.slice(0, 49), [{ ...events[0], id: "nuevo" }]);
    expect(appended[0].id).toBe("nuevo");
    expect(appended).toHaveLength(50);
    expect(sanitizeAlertHistory([{ id: "x" }, null, { ...events[0], observedValue: Number.NaN }])).toEqual([]);
  });
});
