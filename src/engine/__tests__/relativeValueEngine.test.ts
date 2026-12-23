import { describe, expect, it } from "vitest";
import {
  buildRelativeValueSeries,
  computeMeanReversionHalfLife,
  catalogFlowsValidFrom,
  cerRealYieldAtDate,
  computeRelativeValueUniverse,
  storedYieldsFromSnapshots,
} from "@/engine/relativeValueEngine";
import catalogFile from "@/data/bonds_catalog.json";
import remData from "@/data/rem_defaults.json";
import { createGlobalFromRem, getSettlementDateTPlus1, valuateBond } from "@/engine/dcfEngine";
import { cerReferenceDate } from "@/engine/cerProjection";
import { buildHistoricalSnapshotsFromFeeds } from "@/lib/historyBackfill";
import { addArgBusinessDays } from "@/lib/calendarAR";
import type { BondCatalogItem, DailyMarketSnapshot, RemDefaults } from "@/types/turbonos";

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
    // Sin nada guardado también hay historia: el contrato incluye los flujos ya cobrados.
    expect(run([])!.totalPoints).toBe(112);
  });
});

describe("par CER TX28 − DICP en TIR real", () => {
  const TX28 = catalogByTicker.TX28;
  const DICP = catalogByTicker.DICP;

  const daily = (from: string, to: string): string[] => {
    const out: string[] = [];
    for (let t = Date.parse(`${from}T12:00:00Z`); t <= Date.parse(`${to}T12:00:00Z`); t += 86_400_000) {
      out.push(new Date(t).toISOString().slice(0, 10));
    }
    return out;
  };
  const cerSeries = daily("2026-06-01", "2027-06-30").map((date, i) => ({
    date,
    value: Number((780 * Math.pow(1.0007, i)).toFixed(4)),
  }));
  const cerByDate = new Map(cerSeries.map((p) => [p.date, p.value]));
  const tradingDays = (from: string, n: number) => Array.from({ length: n }, (_, i) => addArgBusinessDays(from, i));
  const pair = (params: Partial<Parameters<typeof computeRelativeValueUniverse>[0]>) =>
    computeRelativeValueUniverse({
      pricesByTicker: {},
      embiSeries: [],
      windowDays: 60,
      catalogByTicker,
      ...params,
    }).find((u) => u.id === "cer-tx28-dicp")!;
  const snapshot = (date: string, tx28: number, dicp: number): DailyMarketSnapshot => ({
    date,
    capturedAt: `${date}T21:15:00.000Z`,
    mep: null,
    ccl: null,
    embiBps: null,
    caucion1dTna: null,
    ggalPctChange: null,
    familyVolumesArsM: {},
    bonds: {
      TX28: { price: 1430, yieldPct: tx28, spreadVsCurveBps: null, volumeArsM: null },
      DICP: { price: 49000, yieldPct: dicp, spreadVsCurveBps: null, volumeArsM: null },
    },
  });

  // Incluye ruedas pegadas al corte del 31/12 (DICP), donde el flujo ya es ex-cupón.
  it.each(["2026-11-11", "2026-12-09", "2026-12-21", "2026-12-28", "2026-12-29", "2026-12-30", "2027-01-05"])(
    "coincide con dcfEngine en vivo el %s",
    (date) => {
      const baseRem = remData as RemDefaults;
      const rem: RemDefaults = {
        ...baseRem,
        cerByDate: Object.fromEntries(cerByDate),
        cerLastPublishedDate: cerSeries[cerSeries.length - 1].date,
      };
      for (const [bond, price] of [
        [TX28, 1437],
        [DICP, 49775],
      ] as const) {
        const live = valuateBond({
          bond,
          rem,
          globalScenario: createGlobalFromRem(rem),
          quote: {
            ticker: bond.ticker,
            bid: price,
            ask: price,
            last: price,
            mid: price,
            bidSize: null,
            askSize: null,
            volume: null,
            pctChange: null,
            operationsCount: null,
          },
          priceMode: "mid",
          valuationDateISO: date,
        }).realTIR;
        const rebuilt = cerRealYieldAtDate(bond, date, price, cerByDate);
        expect(live).not.toBeNull();
        expect(rebuilt).not.toBeNull();
        expect(Math.abs(rebuilt! - live!)).toBeLessThan(0.01);
      }
    }
  );

  it("da la TIR real del cierre del 21/12/2026 con el CER del BCRA del 4/12", () => {
    // Referencia calculada aparte (TIR ACT/365 sobre los flujos reales × 882,7765 / CER base).
    const cer = new Map([["2026-12-04", 882.7765]]);
    expect(cerRealYieldAtDate(TX28, "2026-12-21", 1437, cer)).toBeCloseTo(10.815, 2);
    expect(cerRealYieldAtDate(DICP, "2026-12-21", 49775, cer)).toBeCloseTo(12.524, 2);
  });

  it("7,50% contra 6,80% son +70 pb", () => {
    const snaps = tradingDays("2026-11-11", 25).map((d) => snapshot(d, 7.5, 6.8));
    const res = pair({ storedYieldsByTicker: storedYieldsFromSnapshots(snaps) });
    expect(res.unit).toBe("pb");
    expect(res.currentValue).toBe(70);
    expect(res.points.every((p) => p.value === 70)).toBe(true);
  });

  it("un spread alto marca TX28 barato, no caro", () => {
    const snaps = tradingDays("2026-11-11", 30).map((d, i) =>
      snapshot(d, i === 29 ? 9.5 : 7.5 + Math.sin(i) * 0.05, 6.8)
    );
    const res = pair({ storedYieldsByTicker: storedYieldsFromSnapshots(snaps) });
    expect(res.zScore!).toBeGreaterThan(1.5);
    expect(res.signalLabel).toBe("TX28 barato contra DICP");
  });

  it("no recalcula precios de TX28 anteriores al último corte", () => {
    const from = catalogFlowsValidFrom(TX28)!;
    expect(from).toBe("2026-11-11"); // el 9 y el 10 fueron feriado
    // TX28 todavía cotizaba con la amortización del 9/11 (~1.820) hasta el 4/11.
    for (const [date, price] of [
      ["2026-11-04", 1823],
      ["2026-11-05", 1424],
      ["2026-11-06", 1428],
    ] as const) {
      expect(cerRealYieldAtDate(TX28, date, price, cerByDate)).toBeNull();
    }
    const dates = tradingDays("2026-10-01", 55);
    const res = pair({
      pricesByTicker: {
        TX28: dates.map((date) => ({ date, close: date < "2026-11-05" ? 1820 : 1430 })),
        DICP: dates.map((date) => ({ date, close: 49000 })),
      },
      cerSeries,
    });
    expect(res.points[0].date).toBe(dates.find((d) => d >= from));
    expect(res.totalPoints).toBe(dates.filter((d) => d >= from).length);
  });

  it("usa el CER de 10 hábiles antes de liquidar, salteando feriados, y no interpola", () => {
    // 9/12 liquida el 10/12; hacia atrás saltea el 8/12, el puente del 7/12 y dos fines de semana.
    const ref = "2026-11-24";
    expect(cerReferenceDate(getSettlementDateTPlus1("2026-12-09"))).toBe(ref);
    const only = new Map([[ref, 870]]);
    expect(cerRealYieldAtDate(TX28, "2026-12-09", 1427.5, only)).not.toBeNull();
    const without = new Map(cerByDate);
    without.delete(ref);
    expect(cerRealYieldAtDate(TX28, "2026-12-09", 1427.5, without)).toBeNull();
    expect(cerRealYieldAtDate(TX28, "2026-12-10", 1427.5, without)).not.toBeNull();
  });

  it("descarta precios inválidos y TIR absurdas", () => {
    expect(cerRealYieldAtDate(TX28, "2026-12-21", 0, cerByDate)).toBeNull();
    expect(cerRealYieldAtDate(TX28, "2026-12-21", 14.37, cerByDate)).toBeNull();
    expect(cerRealYieldAtDate(TX28, "2026-12-21", 143_700, cerByDate)).toBeNull();
  });

  it.each([
    ["DICP", "2026-12-31", "2027-01-12"],
    ["TX28", "2027-05-10", "2027-05-18"],
  ])("tras el corte de %s del %s conserva las TIR guardadas", (ticker, cut, today) => {
    const bond = catalogByTicker[ticker];
    const afterCut = {
      ...catalogByTicker,
      [ticker]: { ...bond, cashflows: bond.cashflows.filter((f) => f.date > cut) },
    };
    const validFrom = catalogFlowsValidFrom(afterCut[ticker])!;
    const before = tradingDays(addArgBusinessDays(cut, -31), 30);
    expect(before[29] < validFrom).toBe(true);
    const newDays = [addArgBusinessDays(today, -1), today];
    const prices = (close: number) => [...before, ...newDays].map((date) => ({ date, close }));
    const run = (snaps: DailyMarketSnapshot[]) =>
      pair({
        catalogByTicker: afterCut,
        pricesByTicker: { TX28: prices(1430), DICP: prices(49000) },
        cerSeries,
        storedYieldsByTicker: storedYieldsFromSnapshots(snaps),
      });

    const res = run(before.map((d) => snapshot(d, 7.5, 6.8)));
    expect(res.totalPoints).toBe(32);
    expect(res.insufficientReason).toBeUndefined();
    expect(res.points.slice(0, 30).every((p) => p.value === 70)).toBe(true);
    expect(res.latestDate).toBe(today);
    expect(res.zScore).not.toBeNull();
    // Sin lo guardado solo quedan las dos ruedas posteriores al corte.
    expect(run([]).totalPoints).toBe(2);
    expect(run([]).insufficientReason).toBeDefined();
  });

  it("el backfill del 28/12 conserva la historia de DICP al sacar el flujo del 31/12", () => {
    const today = "2027-01-12";
    const allDates = tradingDays("2026-11-11", 60).filter((d) => d <= today);
    const px = (close: number, amp: number) =>
      allDates.map((date, i) => ({ date, close: close * (1 + Math.sin(i) * amp) }));
    const prices = { TX28: px(1430, 0.002), DICP: px(49_000, 0.004) };
    const { snapshots } = buildHistoricalSnapshotsFromFeeds({
      bondSeriesByTicker: { ...prices, AL30D: px(60, 0.001) },
      embiSeries: [],
      cerSeries,
      catalog: Object.values(catalogByTicker),
      referenceDate: "2026-12-28",
    });
    const saved = snapshots.filter((s) => s.bonds.TX28 && s.bonds.DICP);
    expect(saved.length).toBeGreaterThanOrEqual(20);

    const afterCut = {
      ...catalogByTicker,
      DICP: { ...DICP, cashflows: DICP.cashflows.filter((f) => f.date > "2026-12-31") },
    };
    expect(afterCut.DICP.cashflows).toHaveLength(DICP.cashflows.length - 1);
    const run = (snaps: DailyMarketSnapshot[]) =>
      pair({
        catalogByTicker: afterCut,
        pricesByTicker: prices,
        cerSeries,
        storedYieldsByTicker: storedYieldsFromSnapshots(snaps),
      });

    const res = run(snapshots);
    const byDate = new Map(res.points.map((p) => [p.date, p.value]));
    for (const s of saved) {
      expect(byDate.get(s.date)).toBeCloseTo((s.bonds.TX28.yieldPct! - s.bonds.DICP.yieldPct!) * 100, 3);
    }
    expect(res.latestDate).toBe(today);
    expect(res.zScore).not.toBeNull();
    expect(res.insufficientReason).toBeUndefined();
    // Sin el backfill el par queda sin historia.
    expect(run([]).signal).toBe("nodata");
    expect(run([]).insufficientReason).toBeDefined();
  });

  it("sin CER y con menos de 20 TIR guardadas queda insuficiente, sin ratio de precios, y los USD siguen", () => {
    const dates = tradingDays("2026-11-11", 27);
    const px = (close: number) => dates.map((date, i) => ({ date, close: close + Math.sin(i) * 0.3 }));
    const universe = computeRelativeValueUniverse({
      pricesByTicker: { TX28: px(1430), DICP: px(49000), GD30D: px(55), AL30D: px(52), AL30C: px(50) },
      embiSeries: [],
      windowDays: 60,
      catalogByTicker,
      cerSeries: [],
      storedYieldsByTicker: storedYieldsFromSnapshots(dates.slice(-19).map((d) => snapshot(d, 7.5, 6.8))),
    });
    const cer = universe.find((u) => u.id === "cer-tx28-dicp")!;
    expect(cer.signal).toBe("nodata");
    expect(cer.unit).toBe("pb");
    expect(cer.totalPoints).toBe(19);
    expect(cer.points.every((p) => p.value === 70 && p.zScore === null)).toBe(true);
    expect(cer.insufficientReason).toContain("CER oficial del BCRA no está disponible");
    for (const id of ["leg-GD30-AL30", "fx-canje-al30"]) {
      const usd = universe.find((u) => u.id === id)!;
      expect(usd.zScore).not.toBeNull();
      expect(usd.totalPoints).toBe(27);
    }
    // Sin nada guardado tampoco aparece un valor.
    expect(pair({ pricesByTicker: { TX28: px(1430), DICP: px(49000) } }).currentValue).toBeNull();
  });
});
