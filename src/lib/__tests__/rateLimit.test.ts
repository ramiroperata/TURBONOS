import { describe, expect, it, vi } from "vitest";
import {
  FailOpenRateLimitStore,
  MemoryRateLimitStore,
  RATE_LIMIT_MESSAGE,
  UpstashRateLimitStore,
  applyRateLimit,
  buildRateLimitKey,
  createRateLimitStore,
  getClientIp,
  hashIp,
  withRateLimit,
  type RateLimitStore,
} from "@/lib/rateLimit";

function req(ip?: string, header: "x-forwarded-for" | "x-real-ip" = "x-forwarded-for"): Request {
  const headers = new Headers();
  if (ip) headers.set(header, ip);
  return new Request("https://turbonos.test/api/prices", { headers });
}

const opts = { routeKey: "prices", limit: 3, windowSec: 60 };

describe("getClientIp y hash", () => {
  it("lee x-forwarded-for (primer valor), después x-real-ip y si no 'unknown'", () => {
    expect(getClientIp(new Headers({ "x-forwarded-for": " 200.1.1.1 , 10.0.0.1" }))).toBe("200.1.1.1");
    expect(getClientIp(new Headers({ "x-real-ip": " 181.2.2.2 " }))).toBe("181.2.2.2");
    expect(getClientIp(new Headers({ "x-forwarded-for": " , ", "x-real-ip": "181.2.2.2" }))).toBe("181.2.2.2");
    expect(getClientIp(new Headers())).toBe("unknown");
  });

  it("el hash es estable, no contiene la IP y cambia con la sal", () => {
    const h = hashIp("200.1.1.1");
    expect(h).toBe(hashIp("200.1.1.1"));
    expect(h).toMatch(/^[0-9a-f]{14}$/);
    expect(h).not.toContain("200");
    expect(hashIp("200.1.1.2")).not.toBe(h);
    expect(hashIp("200.1.1.1", "sal")).not.toBe(h);
    expect(buildRateLimitKey("prices", h)).toBe(`rl:prices:${h}`);
  });
});

describe("applyRateLimit con store en memoria", () => {
  it("permite hasta el límite y rechaza el siguiente con 429, Retry-After y X-RateLimit-*", async () => {
    const store = new MemoryRateLimitStore();
    let now = 1_000_000;
    const deps = { store, nowMs: () => now };

    for (let i = 1; i <= 3; i++) {
      const r = await applyRateLimit(req("200.1.1.1"), opts, deps);
      expect(r.allowed).toBe(true);
      if (r.allowed) {
        expect(r.headers["X-RateLimit-Limit"]).toBe("3");
        expect(r.headers["X-RateLimit-Remaining"]).toBe(String(3 - i));
        expect(r.headers["X-RateLimit-Reset"]).toBe(String(Math.ceil((1_000_000 + 60_000) / 1000)));
      }
      now += 1_000;
    }

    const blocked = await applyRateLimit(req("200.1.1.1"), opts, deps);
    expect(blocked.allowed).toBe(false);
    if (blocked.allowed) return;
    expect(blocked.response.status).toBe(429);
    expect(blocked.response.headers.get("Retry-After")).toBe("57");
    expect(blocked.response.headers.get("X-RateLimit-Limit")).toBe("3");
    expect(blocked.response.headers.get("X-RateLimit-Remaining")).toBe("0");
    expect(blocked.response.headers.get("X-RateLimit-Reset")).toBe("1060");
    expect(blocked.response.headers.get("Cache-Control")).toBe("no-store");
    expect(await blocked.response.json()).toEqual({ error: RATE_LIMIT_MESSAGE, retryAfterSec: 57 });
  });

  it("vuelve a permitir al vencer la ventana", async () => {
    const store = new MemoryRateLimitStore();
    let now = 0;
    const deps = { store, nowMs: () => now };
    for (let i = 0; i < 4; i++) await applyRateLimit(req("200.1.1.1"), opts, deps);
    expect((await applyRateLimit(req("200.1.1.1"), opts, deps)).allowed).toBe(false);
    now = 59_999;
    expect((await applyRateLimit(req("200.1.1.1"), opts, deps)).allowed).toBe(false);
    now = 60_000;
    const r = await applyRateLimit(req("200.1.1.1"), opts, deps);
    expect(r.allowed).toBe(true);
    if (r.allowed) expect(r.headers["X-RateLimit-Remaining"]).toBe("2");
  });

  it("separa contadores por routeKey y por IP", async () => {
    const store = new MemoryRateLimitStore();
    const deps = { store, nowMs: () => 0 };
    for (let i = 0; i < 3; i++) await applyRateLimit(req("200.1.1.1"), opts, deps);
    expect((await applyRateLimit(req("200.1.1.1"), opts, deps)).allowed).toBe(false);
    expect((await applyRateLimit(req("200.1.1.1"), { ...opts, routeKey: "macro" }, deps)).allowed).toBe(true);
    expect((await applyRateLimit(req("200.1.1.2"), opts, deps)).allowed).toBe(true);
    expect((await applyRateLimit(req("181.2.2.2", "x-real-ip"), opts, deps)).allowed).toBe(true);
  });

  it("barre las ventanas vencidas", () => {
    const store = new MemoryRateLimitStore();
    for (let i = 0; i < 100; i++) store.hitSync(`k${i}`, 1, 0);
    expect(store.size).toBe(100);
    store.sweep(1_000);
    expect(store.size).toBe(0);
    for (let i = 0; i < 300; i++) store.hitSync(`k${i}`, 1, i < 255 ? 0 : 5_000);
    expect(store.size).toBeLessThan(300);
  });

  it("si el store falla del todo deja pasar sin headers (fail-open)", async () => {
    const broken: RateLimitStore = { hit: () => Promise.reject(new Error("caído")) };
    const r = await applyRateLimit(req("200.1.1.1"), opts, { store: broken, nowMs: () => 0 });
    expect(r).toEqual({ allowed: true, headers: {} });
  });
});

describe("withRateLimit", () => {
  it("agrega X-RateLimit-* a la respuesta del handler y corta con 429", async () => {
    const store = new MemoryRateLimitStore();
    const handler = vi.fn(async () => Response.json({ ok: true }));
    const GET = withRateLimit({ routeKey: "macro", limit: 1, windowSec: 60 }, handler, {
      store,
      nowMs: () => 0,
    });
    const ok = await GET(req("200.1.1.1"));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("X-RateLimit-Remaining")).toBe("0");
    const blocked = await GET(req("200.1.1.1"));
    expect(blocked.status).toBe(429);
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe("Upstash y respaldo", () => {
  function upstashFetch(results: unknown, status = 200) {
    return vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
      async () => new Response(JSON.stringify(results), { status })
    );
  }

  it("usa MULTI/EXEC con SET NX + INCR + PTTL y calcula el reset con el TTL", async () => {
    const fetchFn = upstashFetch([{ result: null }, { result: 4 }, { result: 42_000 }]);
    const store = new UpstashRateLimitStore({ url: "https://redis.test/", token: "tok", fetchFn });
    const hit = await store.hit("rl:prices:abc", 60, 1_000);
    expect(hit).toEqual({ count: 4, resetAtMs: 43_000 });
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe("https://redis.test/multi-exec");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer tok");
    expect(JSON.parse(String(init.body))).toEqual([
      ["SET", "rl:prices:abc", "0", "EX", "60", "NX"],
      ["INCR", "rl:prices:abc"],
      ["PTTL", "rl:prices:abc"],
    ]);
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("rechaza respuestas HTTP con error o comandos fallidos", async () => {
    const http = new UpstashRateLimitStore({ url: "https://r", token: "t", fetchFn: upstashFetch({}, 500) });
    await expect(http.hit("k", 60, 0)).rejects.toThrow("HTTP 500");
    const cmd = new UpstashRateLimitStore({
      url: "https://r",
      token: "t",
      fetchFn: upstashFetch([{ result: "OK" }, { error: "WRONGTYPE" }, { result: 1 }]),
    });
    await expect(cmd.hit("k", 60, 0)).rejects.toThrow("WRONGTYPE");
  });

  it("si Redis falla o da timeout cae limpio al store en memoria", async () => {
    const memory = new MemoryRateLimitStore();
    const failures: unknown[] = [];
    const timeout: RateLimitStore = {
      hit: () => Promise.reject(new DOMException("timeout", "TimeoutError")),
    };
    const store = new FailOpenRateLimitStore(timeout, memory, (e) => failures.push(e));
    const deps = { store, nowMs: () => 0 };
    for (let i = 0; i < 3; i++) expect((await applyRateLimit(req("200.1.1.1"), opts, deps)).allowed).toBe(true);
    expect((await applyRateLimit(req("200.1.1.1"), opts, deps)).allowed).toBe(false);
    expect(failures).toHaveLength(4);
    expect(memory.size).toBe(1);
  });

  it("sin variables de Upstash usa memoria; con variables, Upstash con respaldo", async () => {
    const memory = new MemoryRateLimitStore();
    expect(createRateLimitStore({}, memory)).toBe(memory);
    expect(createRateLimitStore({ UPSTASH_REDIS_REST_URL: "https://r", UPSTASH_REDIS_REST_TOKEN: " " }, memory)).toBe(memory);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failing = vi.fn(async () => new Response("caído", { status: 503 }));
    const store = createRateLimitStore(
      { UPSTASH_REDIS_REST_URL: "https://r", UPSTASH_REDIS_REST_TOKEN: "t" },
      memory,
      failing
    );
    expect(store).toBeInstanceOf(FailOpenRateLimitStore);
    expect(await store.hit("k", 60, 0)).toEqual({ count: 1, resetAtMs: 60_000 });
    expect(failing).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
