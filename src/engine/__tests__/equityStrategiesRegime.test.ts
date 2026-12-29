import { describe, expect, it } from "vitest";
import {
  buildDividendEvents,
  buildInsiderClusters,
  computeMarketRegime,
  type RegimeInputItem,
} from "@/engine/equity/strategiesRegime";
import type { InsiderTrade } from "@/types/insiders";

function weekdayDates(startISO: string, count: number): string[] {
  const out: string[] = [];
  const d = new Date(`${startISO}T12:00:00Z`);
  while (out.length < count) {
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

describe("strategiesRegime & Event-Driven", () => {
  it("mide amplitud sobre SMA50/SMA200, alta correlación sistémica y estiramiento normalizado", () => {
    const dates = weekdayDates("2025-01-02", 220);
    // 4 acciones moviéndose casi idénticas al alza (alta correlación sistémica > 0.8)
    const base = dates.map((_, i) => 100 * 1.0015 ** i * (1 + 0.02 * Math.sin(i / 5)));
    const makeItem = (symbol: string, mult: number, lastJump = 1): RegimeInputItem => ({
      key: `stocks:${symbol}`,
      list: "stocks",
      symbol,
      name: symbol,
      sector: "Bancos",
      isThin: false,
      normalUsd: 1_000_000,
      seriesUsd: dates.map((date, i) => ({
        date,
        value: base[i] * mult * (i === dates.length - 1 ? lastJump : 1),
      })),
    });

    const regime = computeMarketRegime("MSCI Merval", [
      makeItem("GGAL", 1, 1.12), // salto fuerte final → Z positivo alto
      makeItem("BMA", 1.1, 1),
      makeItem("BBAR", 0.9, 1),
      makeItem("SUPV", 0.8, 1),
    ]);

    expect(regime.memberCount).toBe(4);
    expect(regime.pctAboveSma50).toBe(100);
    expect(regime.pctAboveSma200).toBe(100);
    expect(regime.avgPairwiseCorr60!).toBeGreaterThan(0.6);
    expect(regime.regimeLabel).toContain("alta correlación");
    // GGAL tiene el mayor estiramiento absoluto y queda primera
    expect(regime.rows[0].symbol).toBe("GGAL");
    expect(regime.rows[0].stretchZ20!).toBeGreaterThan(1.5);
  });

  it("detecta clusters de compras discrecionales de insiders excluyendo 10b5-1 y sospechosos", () => {
    const trade = (overrides: Partial<InsiderTrade>): InsiderTrade => ({
      id: "1",
      ticker: "GGAL",
      company: "Galicia",
      personId: "p1",
      person: "Director A",
      roles: ["Director"],
      side: "COMPRA",
      tradeDate: "2026-12-10",
      filingDate: "2026-12-11",
      securityKind: "ADR",
      securityTitle: "ADR",
      shares: 1000,
      price: 50,
      priceCurrency: "USD",
      valueUsd: 50_000,
      isSuspect: false,
      isAmended: false,
      isPlanned: false,
      secUrl: "https://www.sec.gov/x",
      ...overrides,
    });

    const clusters = buildInsiderClusters(
      [
        trade({ id: "1", ticker: "GGAL", personId: "p1", valueUsd: 50_000 }),
        trade({ id: "2", ticker: "GGAL", personId: "p2", valueUsd: 80_000 }),
        // Plan automático 10b5-1 en YPF: suma trades pero no cuenta como comprador discrecional para cluster
        trade({ id: "3", ticker: "YPF", personId: "p3", isPlanned: true, valueUsd: 40_000 }),
        trade({ id: "4", ticker: "YPF", personId: "p4", isPlanned: true, valueUsd: 40_000 }),
        // Sospechoso en LOMA: ignorado por completo
        trade({ id: "5", ticker: "LOMA", personId: "p5", isSuspect: true, valueUsd: 29_000_000 }),
      ],
      "2026-12-28",
      90
    );

    expect(clusters.map((c) => c.ticker)).toEqual(["GGAL", "YPF"]);
    expect(clusters[0].isClusterBuy).toBe(true);
    expect(clusters[0].distinctDiscretionaryBuyers).toBe(2);
    expect(clusters[0].netUsd).toBe(130_000);
    expect(clusters[1].isClusterBuy).toBe(false);
    expect(clusters[1].distinctDiscretionaryBuyers).toBe(0);
  });

  it("filtra y ordena dividendos locales próximos primero y recientes después", () => {
    const events = buildDividendEvents(
      {
        YPFD: {
          isKnown: true,
          gaps: [],
          notices: [
            {
              id: "1",
              filedDate: "2026-12-20",
              resolutionDate: null,
              recordDate: "2027-01-05",
              exDate: "2027-01-04",
              exDateVerified: true,
              exDateSource: "record",
              paymentDate: "2027-01-08",
              kind: "cash",
              currency: "USD",
              amountPerShare: 1.5,
              totalAmount: null,
              capitalPct: null,
              status: "verified",
              issue: null,
              url: "https://aif2.cnv.gov.ar/1",
            },
          ],
        },
        GGAL: {
          isKnown: true,
          gaps: [],
          notices: [
            {
              id: "2",
              filedDate: "2026-12-01",
              resolutionDate: null,
              recordDate: "2026-12-10",
              exDate: "2026-12-09",
              exDateVerified: true,
              exDateSource: "record",
              paymentDate: "2026-12-12",
              kind: "cash",
              currency: "ARS",
              amountPerShare: 45,
              totalAmount: null,
              capitalPct: null,
              status: "verified",
              issue: null,
              url: "https://aif2.cnv.gov.ar/2",
            },
          ],
        },
      },
      "2026-12-28",
      45
    );

    expect(events).toHaveLength(2);
    expect(events[0].symbol).toBe("YPFD");
    expect(events[0].isUpcoming).toBe(true);
    expect(events[1].symbol).toBe("GGAL");
    expect(events[1].isUpcoming).toBe(false);
  });
});
