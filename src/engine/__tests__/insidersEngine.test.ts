import { describe, expect, it } from "vitest";
import {
  filterInsiderTrades,
  isInsidersFeedStale,
  shiftDays,
  summarizeByCompany,
  totalBySide,
  type InsiderFilter,
} from "@/engine/insidersEngine";
import type { InsiderTrade } from "@/types/insiders";

const trade = (over: Partial<InsiderTrade>): InsiderTrade => ({
  id: "a#1", ticker: "PAM", company: "Pampa Energía", personId: "1", person: "Pérez Ana", roles: ["Director"],
  side: "COMPRA", tradeDate: "2026-12-10", filingDate: "2026-12-11", securityKind: "ADR", securityTitle: "ADS",
  shares: 10, price: 60, priceCurrency: "USD", valueUsd: 600, isSuspect: false, isAmended: false, isPlanned: false,
  secUrl: "https://www.sec.gov/x", ...over,
});
const ALL: InsiderFilter = { ticker: null, side: null, query: "", sinceISO: null };

const TRADES = [
  trade({ id: "1", tradeDate: "2026-11-01" }),
  trade({ id: "2", personId: "2", person: "Gómez Luis", valueUsd: 1_400 }),
  trade({ id: "3", side: "VENTA", valueUsd: 500 }),
  trade({ id: "4", ticker: "IRS", company: "IRSA", side: "VENTA", priceCurrency: "ARS", valueUsd: null, tradeDate: "2026-12-20" }),
];

describe("filterInsiderTrades", () => {
  const ids = (f: Partial<InsiderFilter>) => filterInsiderTrades(TRADES, { ...ALL, ...f }).map((t) => t.id);

  it("ordena de la más nueva a la más vieja sin tocar la lista original", () => {
    expect(ids({})).toEqual(["4", "2", "3", "1"]);
    expect(TRADES[0].id).toBe("1");
  });
  it("filtra por empresa, tipo y fecha, con el día límite incluido", () => {
    expect(ids({ ticker: "IRS" })).toEqual(["4"]);
    expect(ids({ side: "COMPRA" })).toEqual(["2", "1"]);
    expect(ids({ sinceISO: "2026-12-10" })).toEqual(["4", "2", "3"]);
  });
  it("busca por persona, empresa o ticker sin acentos y en cualquier orden", () => {
    expect(ids({ query: "luis gomez" })).toEqual(["2"]);
    expect(ids({ query: "irsa" })).toEqual(["4"]);
    expect(ids({ query: "energia perez" })).toEqual(["3", "1"]);
  });
});

describe("totalBySide", () => {
  it("suma en dólares y dice quién explica la mayor parte", () => {
    expect(totalBySide(TRADES, "COMPRA")).toEqual({ count: 2, usd: 2_000, withoutUsd: 0, top: { person: "Gómez Luis", sharePct: 70 } });
  });
  it("cuenta las que están en pesos sin sumarlas", () => {
    expect(totalBySide(TRADES, "VENTA")).toEqual({ count: 2, usd: 500, withoutUsd: 1, top: { person: "Pérez Ana", sharePct: 100 } });
    expect(totalBySide([TRADES[3]], "VENTA").top).toBeNull();
  });
});

describe("summarizeByCompany", () => {
  it("junta compras, ventas y personas distintas, de mayor a menor monto", () => {
    expect(summarizeByCompany(TRADES)).toEqual([
      { ticker: "PAM", company: "Pampa Energía", buys: 2, buysUsd: 2_000, sells: 1, sellsUsd: 500, people: 2 },
      { ticker: "IRS", company: "IRSA", buys: 0, buysUsd: 0, sells: 1, sellsUsd: 0, people: 1 },
    ]);
  });
});

describe("fechas", () => {
  it("corre días de calendario entre años", () => {
    expect(shiftDays("2027-01-02", -3)).toBe("2026-12-30");
  });
  it("avisa recién cuando la fuente pasó un fin de semana largo sin actualizarse", () => {
    expect(isInsidersFeedStale("2026-12-23T19:42:30+00:00", "2026-12-27")).toBe(false);
    expect(isInsidersFeedStale("2026-12-23T19:42:30+00:00", "2026-12-28")).toBe(true);
  });
});
