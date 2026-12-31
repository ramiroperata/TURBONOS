import { describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/portfolio/corporate-radar/route";
import { loadPortfolioCorporateRadar } from "@/lib/portfolio/corporateRadarLoader";

describe("loadPortfolioCorporateRadar", () => {
  it("resuelve y deduplica emisores de acciones, ONs, CEDEARs y marca símbolos sin cobertura", async () => {
    const cnvCalls: Array<[string, string]> = [];
    const secCalls: Array<[number, string]> = [];

    const result = await loadPortfolioCorporateRadar(
      {
        stocks: ["GGAL", "YPFD"],
        cedears: ["AAPL", "VIST", "GLOB"],
        ons: ["YMCIO"],
      },
      {
        todayISO: "2026-12-30",
        loadCnv: async (cuit, key) => {
          cnvCalls.push([cuit, key]);
          return {
            symbol: key,
            sinceISO: "2025-12-01",
            readAt: "2026-12-30T15:00:00.000Z",
            isStored: false,
            url: `https://www.cnv.gov.ar/SitioWeb/Empresas/Empresa/${cuit}`,
            events: [
              {
                id: `evt-${cuit}`,
                kind: "fact",
                date: "2026-12-20",
                time: "15:00",
                title: `Novedad ${key}`,
                category: "Societaria",
                url: "https://aif2.cnv.gov.ar/presentations/publicview/99",
              },
            ],
          };
        },
        loadSec: async (cik, sinceISO) => {
          secCalls.push([cik, sinceISO]);
          return {
            filings: [
              {
                accession: `0001-${cik}`,
                form: "8-K",
                filedDate: "2026-12-18",
                reportDate: "2026-12-18",
                items: ["2.02"],
                summary: "Resultados y situación financiera",
                url: `https://www.sec.gov/edgar/browse/?CIK=${cik}`,
              },
            ],
            readAt: "2026-12-30T15:00:00.000Z",
            isStored: false,
            url: `https://www.sec.gov/edgar/browse/?CIK=${cik}`,
          };
        },
        loadInsiders: async () => ({
          source: "vivo",
          generatedAt: "2026-12-30T12:00:00Z",
          windowStart: "2026-06-01",
          windowEnd: "2026-12-30",
          issuers: [],
          discarded: 0,
          trades: [
            {
              id: "t-ypf",
              ticker: "YPF",
              company: "YPF S.A.",
              personId: "p1",
              person: "Ejecutivo YPF",
              roles: ["CFO"],
              side: "COMPRA",
              tradeDate: "2026-12-15",
              filingDate: "2026-12-16",
              securityKind: "ADR",
              securityTitle: "ADR",
              shares: 100,
              price: 30,
              priceCurrency: "USD",
              valueUsd: 3000,
              isSuspect: false,
              isAmended: false,
              isPlanned: false,
              secUrl: "https://www.sec.gov/Archives/edgar/data/1/f4.xml",
            },
            {
              id: "t-ajeno",
              ticker: "BMA",
              company: "Banco Macro",
              personId: "p2",
              person: "Otro",
              roles: ["Director"],
              side: "VENTA",
              tradeDate: "2026-12-15",
              filingDate: "2026-12-16",
              securityKind: "ADR",
              securityTitle: "ADR",
              shares: 50,
              price: 70,
              priceCurrency: "USD",
              valueUsd: 3500,
              isSuspect: false,
              isAmended: false,
              isPlanned: false,
              secUrl: "https://www.sec.gov/Archives/edgar/data/2/f4.xml",
            },
          ],
        }),
      }
    );

    // YPFD y YMCIO comparten CUIT: se consulta CNV una sola vez.
    expect(cnvCalls).toHaveLength(3); // GGAL, YPF (YPFD+YMCIO), Vista (VIST)
    const ypfFeed = result.cnv.find((c) => c.issuerName === "YPF");
    expect(ypfFeed?.symbols).toEqual(["YPFD", "YMCIO"]);

    // AAPL (US) y GLOB (foreign) tienen CIK en los catálogos; VIST solo CUIT y Form 4.
    expect(secCalls).toHaveLength(2);
    expect(result.sec.map((s) => s.underlying).sort()).toEqual(["AAPL", "GLOB"]);

    // Insiders filtrados solo a la cartera (excluye BMA).
    expect(result.insiders?.trades.map((t) => t.ticker)).toEqual(["YPF"]);
    expect(result.insiders?.symbolsByCode.YPF).toEqual(["YPFD", "YMCIO"]);

    // Próximos balances locales presentes para GGAL, YPF y AAPL.
    expect(result.upcoming.some((u) => u.kind === "balance" && u.issuerName === "YPF" && u.source === "CNV")).toBe(true);
    expect(result.upcoming.some((u) => u.kind === "balance" && u.issuerName === "Apple" && u.source === "SEC")).toBe(true);
    expect(result.sources).toEqual({
      cnv: { status: "ok", failed: [] },
      sec: { status: "ok", failed: [] },
      insiders: { status: "ok", failed: [] },
    });

    const missing = await loadPortfolioCorporateRadar(
      { stocks: ["NOEXISTE"], cedears: [], ons: [] },
      { todayISO: "2026-12-30", loadCnv: async () => null, loadSec: async () => null, loadInsiders: async () => null }
    );
    expect(missing.uncoveredSymbols).toEqual(["NOEXISTE"]);
    expect(missing.sources).toEqual({
      cnv: { status: "skipped", failed: [] },
      sec: { status: "skipped", failed: [] },
      insiders: { status: "skipped", failed: [] },
    });
  });

  it("degrada por fuente sin perder balances locales cuando SEC falla y CNV responde", async () => {
    const result = await loadPortfolioCorporateRadar(
      { stocks: ["GGAL"], cedears: ["AAPL"], ons: [] },
      {
        todayISO: "2026-12-30",
        loadCnv: async (cuit, key) => ({
          symbol: key,
          sinceISO: "2025-12-01",
          readAt: "2026-12-30T15:00:00.000Z",
          isStored: true,
          url: `https://www.cnv.gov.ar/${cuit}`,
          events: [],
        }),
        loadSec: async () => null,
        loadInsiders: async () => null,
      }
    );

    expect(result.sources.cnv.status).toBe("stored");
    expect(result.sources.sec.status).toBe("error");
    expect(result.sources.sec.failed).toEqual(["Apple"]);
    expect(result.sources.insiders.status).toBe("error");
    expect(result.upcoming.some((u) => u.source === "CNV")).toBe(true);
    expect(result.upcoming.some((u) => u.source === "SEC")).toBe(true);
  });
});

describe("GET /api/portfolio/corporate-radar", () => {
  it("rechaza con 400 cuando no hay símbolos válidos", async () => {
    const res = await GET(new Request("http://localhost/api/portfolio/corporate-radar"));
    expect(res.status).toBe(400);
    const bad = await GET(new Request("http://localhost/api/portfolio/corporate-radar?stocks=!!!"));
    expect(bad.status).toBe(400);
  });

  it("responde 200 con Cache-Control correcto usando fetch mockeado", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("down", { status: 503 }));
    try {
      const res = await GET(new Request("http://localhost/api/portfolio/corporate-radar?stocks=GGAL&cedears=AAPL"));
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toContain("s-maxage=300");
      const body = (await res.json()) as { sources: { cnv: { status: string }; sec: { status: string } }; upcoming: unknown[] };
      expect(body.sources.cnv.status).toBe("error");
      expect(body.sources.sec.status).toBe("error");
      expect(body.upcoming.length).toBeGreaterThan(0);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
