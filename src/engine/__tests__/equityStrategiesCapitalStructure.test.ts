import { describe, expect, it } from "vitest";
import type { ScreenerRow } from "@/engine/equity/screener";
import { buildCapitalStructureDashboard } from "@/engine/equity/strategiesCapitalStructure";
import type { CorporateBondRow } from "@/types/turbonos";

function mockBond(issuer: string, ticker: string, ytmTea: number, volumeArsM: number | null): CorporateBondRow {
  return {
    item: {
      ticker,
      issuer,
      sector: "Energía",
      law: "NY",
      couponTnaPct: 8.5,
      maturityDate: "2031-09-11",
      paymentsPerYear: 2,
      residualPct: 100,
      cashflows: [],
    },
    displayTicker: `${ticker}D`,
    price: 100,
    priceLabel: "Punto medio",
    bid: 99.5,
    ask: 100.5,
    spreadPct: 1,
    pctChange: 0,
    volumeArsM,
    impliedTirTeaPct: ytmTea,
    impliedTirSaPct: ytmTea - 0.2,
    yieldToWorst: null,
    modifiedDuration: 4.5,
    spreadOverUstBps: 380,
    priceWarning: null,
    spreadVsSovereignNyBps: -200,
  };
}

function mockScreener(
  key: string,
  symbol: string,
  list: "stocks" | "cedears",
  base: "ARS" | "USD",
  metrics: { pe: number | null; fcfYield: number | null; div: number | null; ndEbitda: number | null }
): ScreenerRow {
  const mv = (value: number | null) => ({ value, why: null });
  return {
    key,
    base,
    structure: null,
    paper: {
      key: key as ScreenerRow["paper"]["key"],
      list,
      symbol,
      name: symbol,
      sector: "Energía",
      isLeader: true,
      isEtf: false,
      last: 100,
      priceDate: "2026-12-28",
      source: "data912",
      bid: 99,
      ask: 101,
      spreadPct: 2,
      returns: {} as ScreenerRow["paper"]["returns"],
      turnoverArs: 1_000_000,
      turnoverUsd: 1000,
      normalUsd: 1_000_000,
      volumeRatio: 1,
      operations: 100,
      isThin: false,
      implied: null,
    },
    metrics: {
      marketCap: mv(5000),
      normalUsd: mv(1_000_000),
      pe: mv(metrics.pe),
      evEbitda: mv(5.5),
      pb: mv(1.8),
      fcfYield: mv(metrics.fcfYield),
      dividendYield: mv(metrics.div),
      roe: mv(15),
      roic: mv(12),
      revenueGrowth: mv(10),
      netDebtToEbitda: mv(metrics.ndEbitda),
    },
  };
}

describe("buildCapitalStructureDashboard", () => {
  it("cruza acción vs ON más operada del mismo emisor, calcula ERP y etiqueta divergencias", () => {
    const bonds: CorporateBondRow[] = [
      mockBond("YPF", "YM34O", 8.2, 50),
      mockBond("YPF", "YMCXO", 8.8, 300), // más operada → referencia
      mockBond("Pampa Energía", "MGC1O", 7.5, 200),
    ];
    const screener: ScreenerRow[] = [
      mockScreener("stocks:YPFD", "YPFD", "stocks", "USD", { pe: 8, fcfYield: 12.5, div: 0, ndEbitda: 1.8 }),
      mockScreener("stocks:PAMP", "PAMP", "stocks", "USD", { pe: 14, fcfYield: 5.0, div: 0, ndEbitda: 3.4 }),
    ];

    const dash = buildCapitalStructureDashboard({
      bondRows: bonds,
      screenerRows: screener,
      convention: "tea",
      paperOfIssuer: (issuer) =>
        issuer === "YPF"
          ? { list: "stocks", symbol: "YPFD" }
          : issuer === "Pampa Energía"
            ? { list: "stocks", symbol: "PAMP" }
            : null,
    });

    expect(dash.rows).toHaveLength(2);
    // Ordenado por mayor ERP FCF: YPFD (+3.7 pp) antes que PAMP (-2.5 pp)
    expect(dash.rows[0].symbol).toBe("YPFD");
    expect(dash.rows[0].refBondTicker).toBe("YMCXOD");
    expect(dash.rows[0].bondCount).toBe(2);
    expect(dash.rows[0].onYtmLowPct).toBeCloseTo(8.2, 6);
    expect(dash.rows[0].onYtmHighPct).toBeCloseTo(8.8, 6);
    expect(dash.rows[0].earningsYieldPct).toBeCloseTo(12.5, 6);
    expect(dash.rows[0].erpEarningsPp).toBeCloseTo(12.5 - 8.8, 6);
    expect(dash.rows[0].erpFcfPp).toBeCloseTo(12.5 - 8.8, 6);
    expect(dash.rows[0].tags).toContain("ERP FCF ≥ +3 pp");

    expect(dash.rows[1].symbol).toBe("PAMP");
    expect(dash.rows[1].erpFcfPp).toBeCloseTo(5.0 - 7.5, 6);
    expect(dash.rows[1].tags).toContain("ON rinde más que FCF");
    expect(dash.rows[1].tags).toContain("Deuda/EBITDA ≥ 3x");
  });
});
