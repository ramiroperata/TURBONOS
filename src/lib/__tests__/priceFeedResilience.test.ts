import { describe, expect, it } from "vitest";
import {
  CIRCUIT_COOLDOWN_MS,
  CircuitBreaker,
  STALE_CACHE_REASON,
  computeCoveragePct,
  legacySourceLabel,
  mergeProviderQuotes,
  resolvePriceFeed,
  type LiveSourceId,
  type PriceProvider,
  type PriceSnapshot,
} from "@/lib/priceFeedResilience";
import { normalizePrimaryQuote } from "@/lib/priceProviders";
import type { MarketQuote } from "@/types/turbonos";

function q(ticker: string, px: number | null, extra: Partial<MarketQuote> = {}): MarketQuote {
  return {
    ticker,
    bid: px !== null ? px - 0.1 : null,
    ask: px !== null ? px + 0.1 : null,
    last: px,
    mid: px,
    volume: 1000,
    operationsCount: 5,
    ...extra,
  };
}

function book(entries: Array<[string, number | null]>): Record<string, MarketQuote> {
  return Object.fromEntries(entries.map(([tk, px]) => [tk, q(tk, px)]));
}

function makeClock(start = 1_000_000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

function okProvider(
  source: LiveSourceId,
  quotes: Record<string, MarketQuote>,
  extra: Partial<PriceProvider> = {}
): PriceProvider & { calls: number } {
  const p = {
    source,
    enabled: true,
    calls: 0,
    fetchQuotes: async () => {
      p.calls += 1;
      return { quotes };
    },
    ...extra,
  };
  return p;
}

function failingProvider(
  source: LiveSourceId,
  extra: Partial<PriceProvider> = {}
): PriceProvider & { calls: number } {
  const p = {
    source,
    enabled: true,
    calls: 0,
    fetchQuotes: async () => {
      p.calls += 1;
      throw new Error("HTTP 503");
    },
    ...extra,
  };
  return p;
}

describe("CircuitBreaker", () => {
  it("CLOSED → OPEN tras 3 fallos, saltea en cooldown, HALF_OPEN a los 60 s y vuelve a CLOSED con éxito", () => {
    const clock = makeClock();
    const cb = new CircuitBreaker({ nowMs: clock.now });
    expect(cb.getState()).toBe("CLOSED");
    cb.recordFailure();
    cb.recordFailure();
    expect(cb.getState()).toBe("CLOSED");
    expect(cb.canRequest()).toBe(true);
    cb.recordFailure();
    expect(cb.getState()).toBe("OPEN");
    expect(cb.canRequest()).toBe(false);

    clock.advance(CIRCUIT_COOLDOWN_MS - 1);
    expect(cb.canRequest()).toBe(false);
    clock.advance(1);
    expect(cb.getState()).toBe("HALF_OPEN");
    expect(cb.canRequest()).toBe(true);
    // Un único intento de prueba en HALF_OPEN
    expect(cb.canRequest()).toBe(false);
    cb.recordSuccess();
    expect(cb.getState()).toBe("CLOSED");
    expect(cb.getConsecutiveFailures()).toBe(0);
  });

  it("HALF_OPEN que falla vuelve a OPEN con un cooldown nuevo", () => {
    const clock = makeClock();
    const cb = new CircuitBreaker({ nowMs: clock.now });
    for (let i = 0; i < 3; i++) cb.recordFailure();
    clock.advance(CIRCUIT_COOLDOWN_MS);
    expect(cb.canRequest()).toBe(true);
    cb.recordFailure();
    expect(cb.getState()).toBe("OPEN");
    clock.advance(CIRCUIT_COOLDOWN_MS - 1);
    expect(cb.getState()).toBe("OPEN");
    clock.advance(1);
    expect(cb.getState()).toBe("HALF_OPEN");
  });

  it("un éxito intermedio reinicia el conteo de fallos consecutivos", () => {
    const cb = new CircuitBreaker({ nowMs: () => 0 });
    cb.recordFailure();
    cb.recordFailure();
    cb.recordSuccess();
    cb.recordFailure();
    cb.recordFailure();
    expect(cb.getState()).toBe("CLOSED");
  });
});

describe("mergeProviderQuotes", () => {
  it("respeta PRIMARY > DATA912 > BYMA sin importar el orden de llegada", () => {
    const merged = mergeProviderQuotes([
      { source: "BYMA", quotes: book([["AL30", 70], ["GD30", 72], ["S16A7", 99]]) },
      { source: "DATA912", quotes: book([["AL30", 71], ["GD30", 73]]) },
      { source: "PRIMARY", quotes: book([["AL30", 72]]) },
    ]);
    expect(merged.quotes.AL30.mid).toBe(72);
    expect(merged.sourceByTicker.AL30).toBe("PRIMARY");
    expect(merged.quotes.GD30.mid).toBe(73);
    expect(merged.sourceByTicker.GD30).toBe("DATA912");
    expect(merged.quotes.S16A7.mid).toBe(99);
    expect(merged.sourceByTicker.S16A7).toBe("BYMA");
    expect(merged.contribution).toEqual({ PRIMARY: 1, IOL: 0, DATA912: 1, BYMA: 1 });
  });

  it("rellena un ticker sin precio utilizable pero nunca pisa uno válido", () => {
    const merged = mergeProviderQuotes([
      {
        source: "DATA912",
        quotes: { AL30: q("AL30", 71), TX26: q("TX26", null, { bid: null, ask: null }) },
      },
      { source: "BYMA", quotes: book([["AL30", 60], ["TX26", 1100]]) },
    ]);
    expect(merged.quotes.AL30.mid).toBe(71);
    expect(merged.quotes.TX26.mid).toBe(1100);
    expect(merged.sourceByTicker.TX26).toBe("BYMA");
    expect(merged.feedByTicker.TX26).toBe("bymadata");
  });

  it("completa volumen de la fuente inferior cuando la superior no lo informa (Primary)", () => {
    const primary = normalizePrimaryQuote("AL30", {
      marketData: { BI: [{ price: 71.9, size: 100 }], OF: [{ price: 72.1, size: 50 }], LA: { price: 72 } },
    }, "OPEN");
    expect(primary?.isStaleOrIlliquid).toBe(true);
    const merged = mergeProviderQuotes([
      { source: "PRIMARY", quotes: primary ? { AL30: primary } : {} },
      { source: "DATA912", quotes: { AL30: q("AL30", 65, { volume: 5_000_000, operationsCount: 300 }) } },
    ]);
    expect(merged.quotes.AL30.mid).toBeCloseTo(72, 9);
    expect(merged.quotes.AL30.volume).toBe(5_000_000);
    expect(merged.quotes.AL30.isStaleOrIlliquid).toBe(false);
    expect(merged.quotes.AL30.quoteSource).toBe("primary");
  });
});

describe("mergeProviderQuotes: libro incompleto de la fuente superior", () => {
  const full = q("TX28", 100.1, { bid: 100, ask: 100.2, volume: 7_000 });
  const mergeWith = (over: Partial<MarketQuote>, lower: MarketQuote = full) =>
    mergeProviderQuotes([
      { source: "IOL", quotes: { TX28: q("TX28", 100, { volume: null, ...over }) } },
      { source: "DATA912", quotes: { TX28: lower } },
    ]);

  it.each([
    ["solo punta compradora", { bid: 100, ask: null }],
    ["solo punta vendedora", { bid: null, ask: 100.3 }],
    ["solo último", { bid: null, ask: null, last: 97 }],
    ["cruzado", { bid: 101, ask: 100 }],
    ["bid igual al ask", { bid: 100, ask: 100 }],
  ])("%s: usa el libro completo de Data912", (_name, over) => {
    const merged = mergeWith(over);
    expect(merged.quotes.TX28).toEqual(full);
    expect(merged.sourceByTicker.TX28).toBe("DATA912");
    expect(merged.contribution).toEqual({ PRIMARY: 0, IOL: 0, DATA912: 1, BYMA: 0 });
  });

  it("con el libro sano de IOL no cambia nada, aunque Data912 difiera", () => {
    const merged = mergeWith({ bid: 101, ask: 101.4 });
    expect(merged.quotes.TX28).toMatchObject({ bid: 101, ask: 101.4, volume: 7_000 });
    expect(merged.sourceByTicker.TX28).toBe("IOL");
  });

  it.each([
    ["bid de IOL por encima del ask ajeno", { bid: 100.5, ask: null }],
    ["ask de IOL por debajo del bid ajeno", { bid: null, ask: 99.5 }],
  ])("si la punta de IOL contradice a Data912 (%s) se queda con IOL", (_name, over) => {
    const merged = mergeWith(over);
    expect(merged.quotes.TX28).toMatchObject(over);
    expect(merged.sourceByTicker.TX28).toBe("IOL");
  });

  it("si Data912 tampoco tiene las dos puntas, se queda con IOL", () => {
    const merged = mergeWith({ bid: 100, ask: null }, q("TX28", 100, { ask: null }));
    expect(merged.sourceByTicker.TX28).toBe("IOL");
  });

  it("un reemplazo se puede completar: BYMA mejora a Data912 si los dos anteriores fallan", () => {
    const merged = mergeProviderQuotes([
      { source: "IOL", quotes: { TX28: q("TX28", 100, { ask: null }) } },
      { source: "DATA912", quotes: { TX28: q("TX28", 100, { bid: null }) } },
      { source: "BYMA", quotes: { TX28: full } },
    ]);
    expect(merged.sourceByTicker.TX28).toBe("BYMA");
  });
});

describe("resolvePriceFeed: contingencias", () => {
  const catalog = ["AL30", "GD30", "S16A7", "TX26"];

  it("feed sano con Data912: sin BYMA, sin degradación", async () => {
    const data912 = okProvider("DATA912", book([["AL30", 71], ["GD30", 72], ["S16A7", 99], ["TX26", 1100]]));
    const byma = okProvider("BYMA", book([["AL30", 60]]), { fallbackOnly: true });
    const res = await resolvePriceFeed({
      providers: [data912, byma],
      breakers: {},
      catalogTickers: catalog,
      lastKnownGood: null,
    });
    expect(byma.calls).toBe(0);
    expect(res.meta.degraded).toBe(false);
    expect(res.meta.primarySource).toBe("DATA912");
    expect(res.meta.coveragePct).toBe(100);
    expect(legacySourceLabel(res.meta.activeSources)).toBe("data912");
  });

  it("IOL va antes que Data912, que completa el volumen que IOL no informa", async () => {
    const res = await resolvePriceFeed({
      providers: [
        okProvider("DATA912", { AL30: q("AL30", 71, { volume: 5_000_000 }), GD30: q("GD30", 73) }),
        okProvider("IOL", { AL30: q("AL30", 72, { volume: null }) }),
      ],
      breakers: {},
      catalogTickers: catalog,
      lastKnownGood: null,
    });
    expect(res.quotes.AL30.mid).toBe(72);
    expect(res.quotes.AL30.volume).toBe(5_000_000);
    expect(res.quotes.GD30.mid).toBe(73);
    expect(legacySourceLabel(res.meta.activeSources)).toBe("iol+data912");
  });

  it("caída de Data912 atendida por BYMA con degraded: true y motivo claro", async () => {
    const res = await resolvePriceFeed({
      providers: [
        failingProvider("DATA912"),
        okProvider("BYMA", book([["AL30", 70], ["GD30", 72]]), { fallbackOnly: true }),
      ],
      breakers: {},
      catalogTickers: catalog,
      lastKnownGood: null,
    });
    expect(res.ok).toBe(true);
    expect(res.meta.degraded).toBe(true);
    expect(res.meta.primarySource).toBe("BYMA");
    expect(res.meta.activeSources).toEqual(["BYMA"]);
    expect(res.meta.degradedReason).toContain("Data912 no respondió");
    expect(res.meta.coveragePct).toBe(50);
    expect(res.quotes.AL30.mid).toBe(70);
    expect(legacySourceLabel(res.meta.activeSources)).toBe("bymadata");
    const d912 = res.meta.providers.find((p) => p.source === "DATA912");
    expect(d912?.ok).toBe(false);
  });

  it("respuesta parcial de Data912 dispara BYMA solo para completar", async () => {
    const res = await resolvePriceFeed({
      providers: [
        {
          source: "DATA912",
          enabled: true,
          fetchQuotes: async () => ({ quotes: book([["AL30", 71]]), partialErrors: ["arg_notes: HTTP 500"] }),
        },
        okProvider("BYMA", book([["AL30", 60], ["S16A7", 99]]), { fallbackOnly: true }),
      ],
      breakers: {},
      catalogTickers: catalog,
      lastKnownGood: null,
    });
    expect(res.quotes.AL30.mid).toBe(71);
    expect(res.quotes.S16A7.mid).toBe(99);
    expect(res.meta.degraded).toBe(true);
    expect(res.meta.activeSources).toEqual(["DATA912", "BYMA"]);
    expect(res.meta.degradedReason).toContain("completadas con Data912 y BYMA");
  });

  it("PRIMARY tiene prioridad y Data912 completa lo que falta", async () => {
    const res = await resolvePriceFeed({
      providers: [
        okProvider("DATA912", book([["AL30", 71], ["GD30", 73]])),
        okProvider("PRIMARY", book([["AL30", 72]])),
      ],
      breakers: {},
      catalogTickers: catalog,
      lastKnownGood: null,
    });
    expect(res.meta.primarySource).toBe("PRIMARY");
    expect(res.quotes.AL30.mid).toBe(72);
    expect(res.quotes.GD30.mid).toBe(73);
    expect(res.meta.degraded).toBe(false);
  });

  it("PRIMARY sin configurar no se consulta ni se lista", async () => {
    const primary = okProvider("PRIMARY", book([["AL30", 72]]), { enabled: false });
    const res = await resolvePriceFeed({
      providers: [primary, okProvider("DATA912", book([["AL30", 71]]))],
      breakers: {},
      catalogTickers: catalog,
      lastKnownGood: null,
    });
    expect(primary.calls).toBe(0);
    expect(res.meta.providers.map((p) => p.source)).toEqual(["DATA912"]);
  });

  it("caída total con lastKnownGood: STALE_CACHE con aviso y sin lanzar", async () => {
    const snapshot: PriceSnapshot = {
      quotes: book([["AL30", 70], ["GD30", 72]]),
      feedByTicker: { AL30: "arg_bonds", GD30: "arg_bonds" },
      sourceByTicker: { AL30: "DATA912", GD30: "DATA912" },
      fetchedAtMs: Date.parse("2026-12-18T20:00:00Z"),
    };
    const res = await resolvePriceFeed({
      providers: [failingProvider("DATA912"), failingProvider("BYMA", { fallbackOnly: true })],
      breakers: {},
      catalogTickers: catalog,
      lastKnownGood: snapshot,
    });
    expect(res.ok).toBe(true);
    expect(res.servedFromCache).toBe(true);
    expect(res.snapshot).toBeNull();
    expect(res.meta.primarySource).toBe("STALE_CACHE");
    expect(res.meta.degraded).toBe(true);
    expect(res.meta.degradedReason).toBe(STALE_CACHE_REASON);
    expect(res.meta.fetchedAt).toBe("2026-12-18T20:00:00.000Z");
    expect(res.quotes.AL30.mid).toBe(70);
    expect(res.quotes.AL30.quoteTimestamp).toBe(snapshot.fetchedAtMs);
    expect(res.meta.providers.every((p) => !p.ok)).toBe(true);
  });

  it("caída total sin caché: ok false, sin lanzar", async () => {
    const res = await resolvePriceFeed({
      providers: [failingProvider("DATA912"), failingProvider("BYMA", { fallbackOnly: true })],
      breakers: {},
      catalogTickers: catalog,
      lastKnownGood: null,
    });
    expect(res.ok).toBe(false);
    expect(res.meta.degraded).toBe(true);
    expect(res.errors.length).toBe(2);
  });

  it("proveedor colgado se corta por timeout y cae al siguiente", async () => {
    const hung: PriceProvider = {
      source: "DATA912",
      enabled: true,
      fetchQuotes: () => new Promise(() => {}),
    };
    const res = await resolvePriceFeed({
      providers: [hung, okProvider("BYMA", book([["AL30", 70]]), { fallbackOnly: true })],
      breakers: {},
      catalogTickers: catalog,
      lastKnownGood: null,
      timeoutMs: 20,
    });
    expect(res.meta.primarySource).toBe("BYMA");
    expect(res.meta.degradedReason).toContain("Data912 no respondió a tiempo");
  });

  it("con el circuito de Data912 abierto no se lo llama y BYMA atiende", async () => {
    const clock = makeClock();
    const breaker = new CircuitBreaker({ nowMs: clock.now });
    const data912 = failingProvider("DATA912");
    const byma = okProvider("BYMA", book([["AL30", 70]]), { fallbackOnly: true });
    const run = () =>
      resolvePriceFeed({
        providers: [data912, byma],
        breakers: { DATA912: breaker },
        catalogTickers: catalog,
        lastKnownGood: null,
        nowMs: clock.now,
      });
    await run();
    await run();
    await run();
    expect(breaker.getState()).toBe("OPEN");
    const res = await run();
    expect(data912.calls).toBe(3);
    expect(res.meta.degradedReason).toContain("Data912 en pausa");
    expect(res.meta.providers.find((p) => p.source === "DATA912")?.state).toBe("OPEN");
    clock.advance(CIRCUIT_COOLDOWN_MS);
    await run();
    expect(data912.calls).toBe(4);
  });
});

describe("computeCoveragePct", () => {
  it("cuenta solo tickers del catálogo con precio utilizable", () => {
    const quotes = { AL30: q("AL30", 70), GD30: q("GD30", null, { bid: null, ask: null }), XYZ: q("XYZ", 1) };
    expect(computeCoveragePct(quotes, ["AL30", "GD30", "S16A7"])).toBe(33.3);
    expect(computeCoveragePct(quotes, [])).toBe(0);
  });
});
