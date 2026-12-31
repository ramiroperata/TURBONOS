import { describe, expect, it } from "vitest";
import type { AllocationReference, TaggedHolding } from "@/engine/portfolio/allocation";
import { tagHoldings } from "@/engine/portfolio/allocation";
import { buildReturnPanel, type ReturnPanel } from "@/engine/portfolio/returnPanel";
import { buildPortfolioTreemap, layoutSquarified } from "@/engine/portfolio/treemap";
import type { BookHolding, PortfolioHistoryResponse } from "@/types/portfolio";

function holding(overrides: Partial<BookHolding> & Pick<BookHolding, "key" | "symbol" | "holdingClass" | "valueArs" | "weightPct">): BookHolding {
  return {
    name: overrides.symbol,
    familyLabel: overrides.holdingClass === "bond" ? "Soberanos" : overrides.holdingClass === "stock" ? "Acciones" : "Otros",
    species: overrides.holdingClass === "bond" ? "mep" : null,
    currency: "ARS",
    quantity: 100,
    priceUnit: 1,
    price: 100,
    priceSource: "live",
    priceDate: "2026-12-30",
    dayChangePct: null,
    dayPnlArs: null,
    dayPnlUsd: null,
    valueUsd: overrides.valueArs / 1200,
    avgCost: null,
    costArs: null,
    costUsd: null,
    pnlArs: null,
    pnlArsPct: null,
    pnlUsd: null,
    pnlUsdPct: null,
    firstBuyDate: null,
    modifiedDuration: null,
    dv01Usd: null,
    maturityDate: null,
    yieldPct: null,
    yieldLabel: null,
    tradedArs: null,
    feedKey: null,
    fromTrades: false,
    positionId: null,
    ...overrides,
  };
}

const REF: AllocationReference = {
  todayISO: "2026-12-30",
  bonds: new Map([["AL30", { type: "HARD_DOLLAR", law: "ARG" }]]),
  assets: (_cls, symbol) => ({ name: symbol, sector: symbol === "GGAL" ? "Bancos" : "Energía", country: "Argentina" }),
  corporates: () => null,
  provincials: () => null,
};

function makePanel(): ReturnPanel {
  // 30 ruedas de diciembre 2025 a febrero 2026 para probar m1 y ytd.
  const dates: string[] = [];
  for (let i = 0; i < 30; i++) {
    const base = new Date(Date.UTC(2025, 11, 20 + i));
    dates.push(base.toISOString().slice(0, 10));
  }
  const linear = (start: number, end: number) =>
    dates.map((_, i) => start + ((end - start) * i) / (dates.length - 1));
  const history: PortfolioHistoryResponse = {
    updatedAt: "2026-12-30",
    dates,
    prices: {
      "stocks:GGAL": linear(100, 120),
      "stocks:YPFD": dates.map((_, i) => (i < 20 ? null : 100 + (i - 20))),
    },
    currency: {
      "stocks:GGAL": "ARS",
      "stocks:YPFD": "ARS",
    },
    payments: {},
    adjustments: [],
    lastTrades: {},
    missing: [],
    fx: {
      mep: linear(1000, 1100),
      ccl: linear(1020, 1120),
      official: linear(950, 1000),
    },
    cer: dates.map(() => 100),
    rates: { plazoFijo: dates.map(() => 30), tamar: dates.map(() => 32) },
  };
  return buildReturnPanel(history);
}

describe("layoutSquarified", () => {
  it("conserva el área total, respeta [0, 100] y no superpone rectángulos", () => {
    const rects = layoutSquarified(
      [
        { id: "a", value: 95 },
        { id: "b", value: 3 },
        { id: "c", value: 2 },
      ],
      1.6
    );
    expect(rects).toHaveLength(3);
    const totalArea = rects.reduce((s, r) => s + r.w * r.h, 0);
    expect(totalArea).toBeCloseTo(10_000, 3);
    for (const r of rects) {
      expect(r.w).toBeGreaterThan(0);
      expect(r.h).toBeGreaterThan(0);
      expect(r.x).toBeGreaterThanOrEqual(-1e-6);
      expect(r.y).toBeGreaterThanOrEqual(-1e-6);
      expect(r.x + r.w).toBeLessThanOrEqual(100.0001);
      expect(r.y + r.h).toBeLessThanOrEqual(100.0001);
    }
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i];
        const b = rects[j];
        const overlapX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
        const overlapY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        expect(overlapX <= 1e-6 || overlapY <= 1e-6).toBe(true);
      }
    }
  });

  it("maneja un único elemento y descarta valores <= 0", () => {
    const rects = layoutSquarified([
      { id: "only", value: 50 },
      { id: "zero", value: 0 },
      { id: "neg", value: -10 },
    ]);
    expect(rects).toHaveLength(1);
    expect(rects[0].w).toBeCloseTo(100, 5);
    expect(rects[0].h).toBeCloseTo(100, 5);
  });
});

describe("buildPortfolioTreemap", () => {
  it("calcula day, unrealized ARS/MEP sin inventar ceros para faltantes y pondera grupos", () => {
    const holdings: BookHolding[] = [
      holding({
        key: "stock:GGAL",
        symbol: "GGAL",
        holdingClass: "stock",
        valueArs: 600,
        weightPct: 60,
        dayChangePct: 4,
        pnlArsPct: 20,
        pnlUsdPct: 10,
        feedKey: "stocks:GGAL",
      }),
      holding({
        key: "stock:YPFD",
        symbol: "YPFD",
        holdingClass: "stock",
        valueArs: 200,
        weightPct: 20,
        dayChangePct: -2,
        pnlArsPct: null,
        pnlUsdPct: null,
        feedKey: "stocks:YPFD",
      }),
      holding({
        key: "bond:AL30",
        symbol: "AL30",
        holdingClass: "bond",
        valueArs: 200,
        weightPct: 20,
        dayChangePct: 1,
        pnlArsPct: 5,
        pnlUsdPct: 3,
      }),
    ];
    const rows: TaggedHolding[] = tagHoldings(holdings, REF);

    const day = buildPortfolioTreemap({ rows, cut: "clase", metric: "day", currency: "ARS", panel: null });
    const acciones = day.groups.find((g) => g.label === "Acciones")!;
    // Promedio ponderado: (600*4 + 200*(-2)) / 800 = 2.5
    expect(acciones.metricPct).toBeCloseTo(2.5, 6);
    expect(day.metricCoveragePct).toBeCloseTo(100, 6);

    const unrealMep = buildPortfolioTreemap({ rows, cut: "clase", metric: "unrealized", currency: "MEP", panel: null });
    const accUnreal = unrealMep.groups.find((g) => g.label === "Acciones")!;
    const ypfd = accUnreal.leaves.find((l) => l.symbol === "YPFD")!;
    expect(ypfd.metricPct).toBeNull();
    expect(ypfd.metricMissingReason).toBe("sin costo cargado");
    // Solo pondera GGAL (10%) porque YPFD es null
    expect(accUnreal.metricPct).toBeCloseTo(10, 6);
    expect(unrealMep.missingCount).toBe(1);
    expect(unrealMep.metricCoveragePct).toBeCloseTo(80, 6);
  });

  it("calcula m1 e ytd desde ReturnPanel y marca sin historia suficiente si no cotizaba al inicio", () => {
    const panel = makePanel();
    const rows: TaggedHolding[] = tagHoldings(
      [
        holding({ key: "stock:GGAL", symbol: "GGAL", holdingClass: "stock", valueArs: 700, weightPct: 70, feedKey: "stocks:GGAL" }),
        holding({ key: "stock:YPFD", symbol: "YPFD", holdingClass: "stock", valueArs: 300, weightPct: 30, feedKey: "stocks:YPFD" }),
      ],
      REF
    );

    const m1 = buildPortfolioTreemap({ rows, cut: "clase", metric: "m1", currency: "ARS", panel });
    const ggal = m1.groups[0].leaves.find((l) => l.symbol === "GGAL")!;
    const ypfd = m1.groups[0].leaves.find((l) => l.symbol === "YPFD")!;
    expect(ggal.metricPct).not.toBeNull();
    expect(ggal.metricPct!).toBeGreaterThan(0);
    expect(ypfd.metricPct).toBeNull();
    expect(ypfd.metricMissingReason).toBe("sin historia suficiente");

    const ytd = buildPortfolioTreemap({ rows, cut: "clase", metric: "ytd", currency: "ARS", panel });
    expect(ytd.historyRange?.from).toBe("2025-12-31");
    expect(ytd.groups[0].leaves.find((l) => l.symbol === "GGAL")!.metricPct!).toBeGreaterThan(0);
  });
});
