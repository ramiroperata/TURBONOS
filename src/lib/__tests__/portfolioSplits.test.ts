import { describe, expect, it } from "vitest";
import { mergeSplits, NO_SPLITS, parseSplits, withoutKnownSplits } from "@/lib/portfolio/splitsStorage";
import type { BookHolding, FeedKey } from "@/types/portfolio";

const ypf = { key: "stocks:YPFD" as FeedKey, date: "2026-08-03", factor: 0.1 };
const spy = { key: "cedears:SPY" as FeedKey, date: "2026-05-29", factor: 1 / 3 };
const holding = (symbol: string, feedKey: string, extra: Partial<BookHolding> = {}) =>
  ({ symbol, feedKey, holdingClass: feedKey.startsWith("stocks") ? "stock" : "cedear", fromTrades: true, ...extra }) as BookHolding;

describe("splits guardados", () => {
  it("el papel que no vino esta vez conserva lo guardado, y el que vino se actualiza", () => {
    const first = mergeSplits(NO_SPLITS, { prices: { "stocks:YPFD": [1], "cedears:SPY": [1], "bonds:AL30D": [1] }, adjustments: [ypf, spy] });
    expect(first).toEqual({ keys: ["cedears:SPY", "stocks:YPFD"], adjustments: [spy, ypf] });
    const second = mergeSplits(first, { prices: { "cedears:SPY": [1], "stocks:GGAL": [1] }, adjustments: [] });
    expect(second).toEqual({ keys: ["cedears:SPY", "stocks:GGAL", "stocks:YPFD"], adjustments: [ypf] });
    expect(parseSplits(JSON.stringify(first))).toEqual(first);
  });

  it("lo que no se puede leer no inventa un split", () => {
    expect(parseSplits("{")).toEqual(NO_SPLITS);
    expect(parseSplits("null")).toEqual(NO_SPLITS);
    expect(parseSplits(JSON.stringify({ keys: ["stocks:YPFD", 3], adjustments: [null, { ...ypf, factor: 0 }, { ...ypf, date: "ayer" }] }))).toEqual({
      keys: ["stocks:YPFD"],
      adjustments: [],
    });
  });

  it("avisa solo por acciones y CEDEARs con operaciones y sin historia", () => {
    const holdings = [
      holding("YPFD", "stocks:YPFD"),
      holding("PLTR", "cedears:PLTR"),
      holding("KO", "cedears:KO", { fromTrades: false }),
      holding("AL30", "bonds:AL30D", { holdingClass: "bond" }),
    ];
    expect(withoutKnownSplits(holdings, { keys: ["stocks:YPFD"], adjustments: [] }).map((h) => h.symbol)).toEqual(["PLTR"]);
  });
});
