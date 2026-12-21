import { describe, expect, it } from "vitest";
import {
  buildRelativeValueSeries,
  computeMeanReversionHalfLife,
  catalogFlowsValidFrom,
  computeRelativeValueUniverse,
  storedYieldsFromSnapshots,
} from "@/engine/relativeValueEngine";
import catalogFile from "@/data/bonds_catalog.json";
import { addArgBusinessDays } from "@/lib/calendarAR";
import type { BondCatalogItem, DailyMarketSnapshot } from "@/types/turbonos";

const catalogByTicker: Record<string, BondCatalogItem> = Object.fromEntries(
  (catalogFile as { bonds: BondCatalogItem[] }).bonds.map((b) => [b.ticker, b])
);

describe("relativeValueEngine", () => {
  it("computes causal rolling z-scores and flags rich/cheap signals without premature backtest", () => {
    const raw = [];
    for (let i = 0; i < 60; i++) {
      const date = `2026-${String(Math.floor(i / 28) + 1).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}`;
      // Oscillate tightly around 10, then jump to 18 on the final day
      const val = i === 59 ? 18 : 10 + Math.sin(i * 0.5) * 0.8;
      raw.push({ date, value: val });
    }

    const res = buildRelativeValueSeries({
      id: "test-spread",
      label: "GD30 vs AL30",
      category: "legislation",
      unit: "%",
      description: "Test",
      legs: ["GD30", "AL30"],
      rawPoints: raw,
      windowDays: 30,
    });

    expect(res.zScore).toBeGreaterThan(2);
    expect(res.signal).toBe("rich");
    expect(res.percentile).toBeGreaterThan(95);
    expect("backtest" in res).toBe(false);
  });

  it("estimates positive mean-reversion half-life for an oscillating OU series", () => {
    const series: number[] = [];
    let x = 0;
    for (let i = 0; i < 120; i++) {
      // Strong mean reversion with slight deterministic perturbation
      x = 0.7 * x + Math.sin(i * 0.9) * 0.5;
      series.push(x);
    }
    const hl = computeMeanReversionHalfLife(series);
    expect(hl).not.toBeNull();
    expect(hl!).toBeGreaterThan(0);
    expect(hl!).toBeLessThan(20);
  });

  it("builds full relative value universe from aligned ticker closes", () => {
    // Ruedas hábiles desde el último pago (9/7/2026): los flujos del catálogo valen.
    const dates: string[] = [];
    for (let d = new Date("2026-07-13T12:00:00Z"); dates.length < 40; d = new Date(d.getTime() + 86_400_000)) {
      const wd = d.getUTCDay();
      if (wd !== 0 && wd !== 6) dates.push(d.toISOString().slice(0, 10));
    }
    const mk = (base: number) =>
      dates.map((date, i) => ({ date, close: base + Math.sin(i * 0.4) * 0.5 }));

    const universe = computeRelativeValueUniverse({
      pricesByTicker: {
        GD30D: mk(55),
        AL30D: mk(52),
        AL30C: mk(50),
        GD35D: mk(70),
        GD41D: mk(62),
      },
      embiSeries: dates.map((date, i) => ({ date, value: 700 + i })),
      windowDays: 30,
      catalogByTicker,
    });

    const ids = universe.map((u) => u.id);
    expect(ids).toContain("leg-GD30-AL30");
    expect(ids).toContain("fx-canje-al30");
    expect(ids).toContain("fly-GD30-GD35-GD41");
    expect(ids).toContain("macro-embi");
    const leg = universe.find((u) => u.id === "leg-GD30-AL30")!;
    expect(leg.unit).toBe("pb");
    // AL30 más barato que GD30 con flujos parecidos: TIR ARG > TIR NY.
    expect(leg.currentValue!).toBeGreaterThan(0);
  });

  it("un corte de amortización no dispara z-scores falsos en el butterfly", () => {
    // Las TIR del cron no cambian con el pago; el precio de GD30 cae 8 puntos el 9/7.
    const dates: string[] = [];
    for (let d = new Date("2026-04-01T12:00:00Z"); dates.length < 120; d = new Date(d.getTime() + 86_400_000)) {
      const wd = d.getUTCDay();
      if (wd !== 0 && wd !== 6) dates.push(d.toISOString().slice(0, 10));
    }
    const flat = (y: number) => dates.map((date, i) => ({ date, value: y + Math.sin(i) * 0.05 }));
    const px = (base: number, drop: number) =>
      dates.map((date) => ({ date, close: date >= "2026-07-09" ? base - drop : base }));
    const universe = computeRelativeValueUniverse({
      pricesByTicker: { GD30D: px(63, 8), GD35D: px(70, 0), GD41D: px(62, 0) },
      embiSeries: [],
      windowDays: 60,
      catalogByTicker,
      storedYieldsByTicker: { GD30: flat(9), GD35: flat(10.5), GD41: flat(10.8) },
    });
    const fly = universe.find((u) => u.id === "fly-GD30-GD35-GD41")!;
    expect(fly.unit).toBe("pb");
    const maxAbsZ = Math.max(...fly.points.map((p) => Math.abs(p.zScore ?? 0)));
    expect(maxAbsZ).toBeLessThan(3);
  });

  it("tras el corte del 9/1/2027 conserva las TIR guardadas de jul–dic 2026 y suma las nuevas", () => {
    const today = "2027-01-12";
    const stored: DailyMarketSnapshot[] = Array.from({ length: 110 }, (_, i) => ({
      date: addArgBusinessDays("2026-07-13", i),
      capturedAt: "2026-12-21T20:00:00.000Z",
      mep: null,
      ccl: null,
      embiBps: null,
      caucion1dTna: null,
      ggalPctChange: null,
      familyVolumesArsM: {},
      bonds: {
        GD30: { price: 60, yieldPct: 9 + Math.sin(i) * 0.1, spreadVsCurveBps: null, volumeArsM: null },
        AL30: { price: 58, yieldPct: 10 + Math.cos(i * 1.7) * 0.2, spreadVsCurveBps: null, volumeArsM: null },
      },
    }));
    expect(stored[109].date < "2027-01-01").toBe(true);

    // Catálogo ya actualizado: el flujo del 9/1/2027 se cobró y no figura más.
    const afterCut: Record<string, BondCatalogItem> = {};
    for (const tk of ["GD30", "AL30"]) {
      const bond = catalogByTicker[tk];
      afterCut[tk] = { ...bond, cashflows: bond.cashflows.filter((f) => f.date > "2027-01-09") };
      expect(catalogFlowsValidFrom(afterCut[tk])).toBe("2027-01-11");
    }
    const prices = (close: number) => [
      ...stored.map((s) => ({ date: s.date, close: close + 8 })),
      { date: "2027-01-11", close },
      { date: today, close },
    ];
    const run = (snapshots: DailyMarketSnapshot[]) =>
      computeRelativeValueUniverse({
        pricesByTicker: { GD30D: prices(53), AL30D: prices(51.5) },
        embiSeries: [],
        windowDays: 120,
        catalogByTicker: afterCut,
        storedYieldsByTicker: storedYieldsFromSnapshots(snapshots),
      }).find((u) => u.id === "leg-GD30-AL30");

    const leg = run(stored)!;
    expect(leg.unit).toBe("pb");
    expect(leg.totalPoints).toBe(112);
    expect(leg.latestDate).toBe(today);
    expect(leg.points[0].date).toBe("2026-07-13");
    expect(leg.points[0].value).toBeCloseTo((stored[0].bonds.AL30.yieldPct! - stored[0].bonds.GD30.yieldPct!) * 100, 3);
    expect(leg.zScore).not.toBeNull();
    expect(leg.halfLifeDays).not.toBeNull();
    // Sin lo guardado no alcanza la historia: es lo que se perdería sin el backfill.
    expect(run([])).toBeUndefined();
  });
});
