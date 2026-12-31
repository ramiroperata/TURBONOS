import { describe, expect, it } from "vitest";
import { buildResearchAssetOptions, filterResearchAssetOptions } from "@/lib/research/assetSearch";

const OPTIONS = buildResearchAssetOptions([
  { bond: { ticker: "AL30", tickerMEP: "AL30D", name: "Bono República Argentina 2030" } } as never,
]);

describe("assetSearch", () => {
  it("resolves local BYMA stocks without ADR to turbonos:stocks without bogus Yahoo fallback", () => {
    for (const ticker of ["TXAR", "BYMA"]) {
      const list = filterResearchAssetOptions(OPTIONS, ticker, new Set());
      expect(list.length).toBeGreaterThan(0);
      expect(list[0].id).toBe(`turbonos:stocks:${ticker}`);
      expect(list.some((o) => o.id === `yahoo:${ticker}`)).toBe(false);
    }
  });

  it("prioritizes ADR Total Return over local BYMA stock for YPFD", () => {
    const list = filterResearchAssetOptions(OPTIONS, "YPFD", new Set());
    expect(list[0].id).toBe("yahoo:YPF");
    expect(list[1].id).toBe("turbonos:stocks:YPFD");
    expect(list.some((o) => o.id === "yahoo:YPFD")).toBe(false);
  });

  it("prioritizes US underlying over local CEDEAR when tickers differ (DISN -> DIS)", () => {
    const list = filterResearchAssetOptions(OPTIONS, "DISN", new Set());
    expect(list[0].id).toBe("yahoo:DIS");
    expect(list[1].id).toBe("turbonos:cedears:DISN");
    expect(list.some((o) => o.id === "yahoo:DISN")).toBe(false);
  });

  it("offers Yahoo fallback for unknown US symbols", () => {
    const list = filterResearchAssetOptions(OPTIONS, "NVTS", new Set());
    expect(list.at(-1)).toMatchObject({ id: "yahoo:NVTS", group: "Yahoo Finance" });
  });

  it("respects taken set and supports accent-insensitive name search", () => {
    const withoutYpf = filterResearchAssetOptions(OPTIONS, "YPFD", new Set(["yahoo:YPF"]));
    expect(withoutYpf[0].id).toBe("turbonos:stocks:YPFD");

    expect(filterResearchAssetOptions(OPTIONS, "galicia", new Set()).some((o) => o.symbol === "GGAL")).toBe(true);
    expect(filterResearchAssetOptions(OPTIONS, "ternium", new Set()).some((o) => o.symbol === "TXAR")).toBe(true);
  });
});
