import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import remJson from "@/data/rem_defaults.json";
import { createPoller } from "@/lib/poller";
import { computeQuoteMid } from "@/lib/quoteMid";
import { parseGlobalScenario, parseOverridesByTicker } from "@/lib/storage";
import { decodeScenarioFromUrlParam } from "@/lib/scenarioShare";
import { buildData912FallbackBook, normalizeTickerParam } from "@/lib/primaryConnector";
import { __resetPrimaryTokenCache, fetchPrimaryMarketData } from "@/lib/primaryClient";
import { applyLiveMacroAnchor, assessRemStaleness } from "@/engine/dcfEngine";
import type { RemDefaults } from "@/types/turbonos";

const rem = remJson as RemDefaults;

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("poller ordenado", () => {
  it("una respuesta vieja que llega tarde no pisa la nueva", async () => {
    const pending: Array<ReturnType<typeof deferred<number>>> = [];
    const applied: number[] = [];
    const poller = createPoller<number>({
      fetcher: () => {
        const d = deferred<number>();
        pending.push(d);
        return d.promise;
      },
      onData: (v) => applied.push(v),
      intervalMs: null,
    });
    poller.start(); // pedido 1
    void poller.refresh(); // pedido 2 (aborta el 1)
    pending[1].resolve(2);
    await flush();
    pending[0].resolve(1); // llega tarde
    await flush();
    expect(applied).toEqual([2]);
    poller.stop();
  });

  it("el intervalo no superpone pedidos y no consulta con la pestaña oculta", async () => {
    let ticks: Array<() => void> = [];
    let visible = true;
    let calls = 0;
    const first = deferred<number>();
    const poller = createPoller<number>({
      fetcher: () => {
        calls++;
        return calls === 1 ? first.promise : Promise.resolve(calls);
      },
      onData: () => {},
      intervalMs: 1000,
      isVisible: () => visible,
      setIntervalFn: (fn) => {
        ticks.push(fn);
        return 1;
      },
      clearIntervalFn: () => {
        ticks = [];
      },
    });
    poller.start();
    ticks[0](); // el primero sigue en vuelo: se omite
    expect(calls).toBe(1);
    first.resolve(1);
    await flush();
    visible = false;
    ticks[0]();
    expect(calls).toBe(1);
    visible = true;
    ticks[0]();
    expect(calls).toBe(2);
    poller.stop();
    expect(ticks).toHaveLength(0);
  });

  it("un error de un pedido abortado no se reporta", async () => {
    const errors: unknown[] = [];
    const pending: Array<ReturnType<typeof deferred<number>>> = [];
    const poller = createPoller<number>({
      fetcher: () => {
        const d = deferred<number>();
        pending.push(d);
        return d.promise;
      },
      onData: () => {},
      onError: (e) => errors.push(e),
      intervalMs: null,
    });
    poller.start();
    void poller.refresh();
    pending[0].reject(new Error("abortado"));
    pending[1].resolve(1);
    await flush();
    expect(errors).toEqual([]);
    poller.stop();
  });
});

describe("mid unificado", () => {
  it("libro sano promedia; libro cruzado (aunque sea por poco) usa el último", () => {
    expect(computeQuoteMid(99, 101, 100.5)).toBe(100);
    expect(computeQuoteMid(101, 100, 100.4)).toBe(100.4);
    expect(computeQuoteMid(101, 100, null)).toBeNull();
    expect(computeQuoteMid(null, 101, 100.2)).toBe(100.2);
    expect(computeQuoteMid(null, 101, null)).toBe(101);
  });
});

describe("validación de escenarios compartidos", () => {
  const encode = (obj: unknown) =>
    Buffer.from(JSON.stringify(obj)).toString("base64url");

  it("descarta valores fuera de rango y conserva los válidos", () => {
    const sc = parseGlobalScenario(
      JSON.stringify({
        discountRateTNA: 1e9,
        discountRateUSD: 12,
        cerCurrent: -5,
        longTerm: { inflationMonthlyPct: 500, tamarTNA: 30 },
      }),
      rem
    );
    expect(sc.discountRateTNA).toBe(rem.defaultDiscountRateTNA);
    expect(sc.discountRateUSD).toBe(12);
    expect(sc.cerCurrent).toBe(rem.cerCurrent);
    expect(sc.longTerm.inflationMonthlyPct).toBe(rem.longTerm.inflationMonthlyPct);
    expect(sc.longTerm.tamarTNA).toBe(30);
  });

  it("ignora claves de ticker/mes inválidas (sin contaminar el prototipo)", () => {
    const raw =
      '{"__proto__":{"discountRateTNA":50},"constructor":{"spreadTNA":1},' +
      '"AL30":{"spreadTNA":5,"discountRateTNA":-3,' +
      '"monthlyOverrides":{"__proto__":{"tamarTNA":10},"2027-01":{"tamarTNA":30,"inflationMonthlyPct":900}}}}';
    const ov = parseOverridesByTicker(raw);
    expect(Object.keys(ov)).toEqual(["AL30"]);
    expect(Object.getPrototypeOf(ov)).toBe(Object.prototype);
    expect(ov.AL30).toEqual({
      spreadTNA: 5,
      monthlyOverrides: { "2027-01": { tamarTNA: 30 } },
    });
  });

  it("un link ?sc= con valores absurdos no llega al escenario", () => {
    const res = decodeScenarioFromUrlParam(
      encode({ v: 1, global: { discountRateTNA: 99999, fxA3500Current: 0 } }),
      rem
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.globalScenario.discountRateTNA).toBe(rem.defaultDiscountRateTNA);
    expect(res.globalScenario.fxA3500Current).toBe(rem.fxA3500Current);
  });
});

describe("Primary", () => {
  beforeEach(() => {
    __resetPrimaryTokenCache();
    vi.stubEnv("PRIMARY_API_URL", "https://primary.example/");
    vi.stubEnv("PRIMARY_USERNAME", "u");
    vi.stubEnv("PRIMARY_PASSWORD", "p");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const book = { status: "OK", marketData: { BI: [{ price: 100, size: 10 }], OF: [], LA: null } };

  it("reutiliza el token entre pedidos (un solo login)", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(url);
        if (url.endsWith("/auth/getToken")) {
          return new Response(null, { status: 200, headers: { "X-Auth-Token": "tok" } });
        }
        return new Response(JSON.stringify(book), { status: 200 });
      })
    );
    await Promise.all([
      fetchPrimaryMarketData("MERV - XMEV - AL30 - 24hs", 5),
      fetchPrimaryMarketData("MERV - XMEV - AL30 - CI", 5),
    ]);
    await fetchPrimaryMarketData("MERV - XMEV - GD30 - 24hs", 5);
    expect(urls.filter((u) => u.endsWith("/auth/getToken"))).toHaveLength(1);
    expect(urls.filter((u) => u.includes("/rest/marketdata/get"))).toHaveLength(3);
  });

  it("si el token fue revocado (401) renueva una vez y reintenta", async () => {
    let logins = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith("/auth/getToken")) {
          logins++;
          return new Response(null, { status: 200, headers: { "X-Auth-Token": `tok${logins}` } });
        }
        const tok = (init?.headers as Record<string, string>)["X-Auth-Token"];
        return tok === "tok1"
          ? new Response("", { status: 401 })
          : new Response(JSON.stringify(book), { status: 200 });
      })
    );
    const res = await fetchPrimaryMarketData("MERV - XMEV - AL30 - 24hs", 5);
    expect(res?.marketData?.BI?.[0]?.price).toBe(100);
    expect(logins).toBe(2);
  });

  it("tras un login fallido no reintenta enseguida", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await fetchPrimaryMarketData("X", 1)).toBeNull();
    expect(await fetchPrimaryMarketData("X", 1)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("el fallback de Data912 no rotula como CI puntas de 24 hs", () => {
    const quote = {
      ticker: "AL30",
      bid: 100,
      ask: 101,
      last: 100.5,
      mid: 100.5,
      bidSize: 1,
      askSize: 1,
      volume: null,
    };
    const ci = buildData912FallbackBook("AL30", "CI", quote);
    expect(ci.settlement).toBe("24hs");
    expect(ci.requestedSettlement).toBe("CI");
    const t24 = buildData912FallbackBook("AL30", "24hs", quote);
    expect(t24.settlement).toBe(t24.requestedSettlement);
  });

  it("valida el ticker de las rutas públicas", () => {
    expect(normalizeTickerParam(" al30d ")).toBe("AL30D");
    expect(normalizeTickerParam("AL30 - CI")).toBeNull();
    expect(normalizeTickerParam("../x")).toBeNull();
    expect(normalizeTickerParam("")).toBeNull();
  });
});

describe("antigüedad del REM", () => {
  it("se mide con la fecha del relevamiento aunque el ancla macro pise asOfDate", () => {
    const anchored = applyLiveMacroAnchor(
      rem,
      {
        cer: { value: 999, date: "2027-03-01" },
        tamarTNA: { value: 24, date: "2027-03-01" },
      } as Parameters<typeof applyLiveMacroAnchor>[1],
      "2027-03-01"
    );
    expect(anchored.asOfDate).toBe("2027-03-01");
    expect(anchored.remSurveyDate).toBe(rem.asOfDate);

    const st = assessRemStaleness(rem, "2027-03-01");
    expect(st.surveyDate).toBe(rem.asOfDate);
    expect(st.isStale).toBe(true);
    // El REM de dic-2026 cubre hasta nov-2027: mar-2027..feb-2028 deja 3 meses sin cubrir.
    expect(st.monthsFilledWithLongTerm).toBe(3);

    const fresh = assessRemStaleness(rem, rem.asOfDate);
    expect(fresh.isStale).toBe(false);
    expect(fresh.ageDays).toBe(0);
  });
});
