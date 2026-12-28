import { describe, expect, it } from "vitest";
import { GET as getCompany } from "@/app/api/equity/company/[ticker]/route";
import { GET as getStatements } from "@/app/api/equity/statements/[ticker]/route";
import { GET as getValuation } from "@/app/api/equity/valuation/[ticker]/route";
import { readEquityJson } from "@/lib/equity/readEquityJson";

const ctx = (ticker: string) => ({ params: Promise.resolve({ ticker }) });

describe("desacople de JSON pesados de balances", () => {
  it("readEquityJson cachea en memoria por proceso y devuelve la misma referencia", () => {
    for (const file of ["us_financials.json", "foreign_financials.json", "us_history.json"] as const) {
      const first = readEquityJson<Record<string, unknown>>(file);
      const second = readEquityJson<Record<string, unknown>>(file);
      expect(first).toBeTruthy();
      expect(second).toBe(first);
    }
  });

  it("company/[ticker] responde 200 con Cache-Control CDN y 404 cacheable", async () => {
    for (const ticker of ["GGAL", "AAPL", "TSM"]) {
      const res = await getCompany(new Request(`http://localhost/api/equity/company/${ticker}`), ctx(ticker));
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toContain("s-maxage=86400");
      const body = (await res.json()) as { symbol: string };
      expect(body.symbol).toBe(ticker);
    }
    const missing = await getCompany(new Request("http://localhost/api/equity/company/NOEXISTE"), ctx("NOEXISTE"));
    expect(missing.status).toBe(404);
    expect(missing.headers.get("cache-control")).toContain("s-maxage=3600");
  });

  it("statements/[ticker] responde 200 con Cache-Control CDN y 404 cacheable", async () => {
    for (const ticker of ["GGAL", "AAPL", "TSM"]) {
      const res = await getStatements(new Request(`http://localhost/api/equity/statements/${ticker}`), ctx(ticker));
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toContain("s-maxage=86400");
      const body = (await res.json()) as { symbol: string; statements: unknown };
      expect(body.symbol).toBe(ticker);
      expect(body.statements).toBeTruthy();
    }
    const missing = await getStatements(new Request("http://localhost/api/equity/statements/NOEXISTE"), ctx("NOEXISTE"));
    expect(missing.status).toBe(404);
    expect(missing.headers.get("cache-control")).toContain("s-maxage=3600");
  });

  it("valuation/[ticker] responde 200 con Cache-Control CDN y 404 para papeles sin historia", async () => {
    for (const ticker of ["GGAL", "AAPL"]) {
      const res = await getValuation(new Request(`http://localhost/api/equity/valuation/${ticker}`), ctx(ticker));
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toContain("s-maxage=86400");
      const body = (await res.json()) as { symbol: string; reports: unknown[] };
      expect(body.symbol).toBe(ticker);
      expect(body.reports.length).toBeGreaterThan(0);
    }
    const noHist = await getValuation(new Request("http://localhost/api/equity/valuation/TSM"), ctx("TSM"));
    expect(noHist.status).toBe(404);
    expect(noHist.headers.get("cache-control")).toContain("s-maxage=3600");
    const missing = await getValuation(new Request("http://localhost/api/equity/valuation/NOEXISTE"), ctx("NOEXISTE"));
    expect(missing.status).toBe(404);
    expect(missing.headers.get("cache-control")).toContain("s-maxage=3600");
  });
});
