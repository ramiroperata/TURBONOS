import { afterEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { ViewErrorBoundary } from "@/components/ViewErrorBoundary";
import { applyProtectedCacheHeaders } from "@/lib/appAccess";
import { MemoryRateLimitStore, withRateLimit } from "@/lib/rateLimit";
import { proxy } from "@/proxy";

const ORIGINAL_APP_PASSWORD = process.env.APP_PASSWORD;

afterEach(() => {
  if (ORIGINAL_APP_PASSWORD === undefined) delete process.env.APP_PASSWORD;
  else process.env.APP_PASSWORD = ORIGINAL_APP_PASSWORD;
});

describe("hardening: caché protegida, proxy y error boundary", () => {
  it("applyProtectedCacheHeaders no altera headers sin APP_PASSWORD", () => {
    const headers = new Headers({ "Cache-Control": "public, s-maxage=60, stale-while-revalidate=120" });
    applyProtectedCacheHeaders(headers, undefined);
    applyProtectedCacheHeaders(headers, "");
    expect(headers.get("cache-control")).toBe("public, s-maxage=60, stale-while-revalidate=120");
    expect(headers.get("vary")).toBeNull();
  });

  it("applyProtectedCacheHeaders convierte caché pública a private, no-store y preserva Vary previo", () => {
    const headers = new Headers({
      "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=7200",
      Vary: "Accept-Encoding",
    });
    applyProtectedCacheHeaders(headers, "secreto");
    expect(headers.get("cache-control")).toBe("private, no-store");
    expect(headers.get("vary")).toBe("Accept-Encoding, Authorization");

    // Llamarla dos veces no duplica Authorization.
    applyProtectedCacheHeaders(headers, "secreto");
    expect(headers.get("vary")).toBe("Accept-Encoding, Authorization");
  });

  it("proxy exige auth, devuelve 401 no-store sin clave y agrega Vary: Authorization al autorizar", () => {
    delete process.env.APP_PASSWORD;
    const openRes = proxy(new NextRequest("http://localhost/"));
    expect(openRes.status).toBe(200);
    expect(openRes.headers.get("vary")).toBeNull();

    process.env.APP_PASSWORD = "mi-clave";
    const denied = proxy(new NextRequest("http://localhost/api/prices"));
    expect(denied.status).toBe(401);
    expect(denied.headers.get("cache-control")).toBe("no-store");

    const authHeader = `Basic ${btoa("mesa:mi-clave")}`;
    const allowed = proxy(
      new NextRequest("http://localhost/api/prices", {
        headers: { authorization: authHeader },
      })
    );
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("vary")).toBe("Authorization");
  });

  it("withRateLimit aplica protección de caché solo cuando APP_PASSWORD está definida", async () => {
    const store = new MemoryRateLimitStore();
    const handler = withRateLimit(
      { routeKey: "test-cache", limit: 10, windowSec: 60 },
      async () =>
        new Response("ok", {
          headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=120" },
        }),
      { store }
    );

    delete process.env.APP_PASSWORD;
    const publicRes = await handler(new Request("http://localhost/api/test"));
    expect(publicRes.headers.get("cache-control")).toBe("public, s-maxage=60, stale-while-revalidate=120");
    expect(publicRes.headers.get("vary")).toBeNull();

    process.env.APP_PASSWORD = "mi-clave";
    const privateRes = await handler(new Request("http://localhost/api/test"));
    expect(privateRes.headers.get("cache-control")).toBe("private, no-store");
    expect(privateRes.headers.get("vary")).toBe("Authorization");
  });

  it("ViewErrorBoundary captura errores en getDerivedStateFromError", () => {
    const state = ViewErrorBoundary.getDerivedStateFromError(new Error("boom"));
    expect(state.error).toBeInstanceOf(Error);
    expect(state.error?.message).toBe("boom");

    const nonError = ViewErrorBoundary.getDerivedStateFromError("falla");
    expect(nonError.error).toBeInstanceOf(Error);
    expect(nonError.error?.message).toBe("falla");
  });
});
