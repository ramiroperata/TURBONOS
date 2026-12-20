import { describe, expect, it } from "vitest";
import { detectUncatalogedActiveTickers } from "@/engine/catalogAuditEngine";
import type { BondCatalogItem, MarketQuote } from "@/types/turbonos";

const q = (
  ticker: string,
  overrides: Partial<MarketQuote> = {}
): MarketQuote => ({
  ticker,
  bid: 100,
  ask: 101,
  last: 100.5,
  mid: 100.5,
  volume: 100_000,
  operationsCount: 25,
  ...overrides,
});

describe("catalogAuditEngine", () => {
  it("detects active uncataloged tickers while ignoring cataloged species and zero-volume rows", () => {
    const catalog = [
      {
        ticker: "AL30",
        tickerMEP: "AL30D",
        tickerCCL: "AL30C",
        name: "Bonar 2030",
        type: "HARD_DOLLAR",
        currency: "USD",
        maturityDate: "2030-07-09",
        priceUnit: 100,
        cashflows: [],
      },
    ] as BondCatalogItem[];

    const quotes: Record<string, MarketQuote> = {
      AL30: q("AL30", { volume: 999_999 }),
      AL30D: q("AL30D", { volume: 888_888 }),
      AL30Z: q("AL30Z", { volume: 500 }),
      S30N7: q("S30N7", { volume: 250_000, operationsCount: 40 }),
      T15D7: q("T15D7", { volume: 120_000, operationsCount: 15 }),
      DEAD1: q("DEAD1", { volume: 0, operationsCount: 0 }),
    };

    const result = detectUncatalogedActiveTickers({
      quotes,
      feedByTicker: { S30N7: "arg_notes", T15D7: "arg_notes" },
      catalog,
    });

    expect(result.map((r) => r.ticker)).toEqual(["S30N7", "T15D7"]);
    expect(result[0].feed).toBe("arg_notes");
  });
});
