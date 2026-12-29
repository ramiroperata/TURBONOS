import { describe, expect, it } from "vitest";
import {
  buildEquitySettlementDashboard,
  settlementCalendarWindow,
  type EquitySettlementPairInput,
} from "../equity/strategiesSettlement";

describe("settlementCalendarWindow", () => {
  it("computes 1 calendar day on regular Mon-Thu business days", () => {
    const w = settlementCalendarWindow("2026-12-29"); // martes -> miércoles 30/12
    expect(w.ciSettleISO).toBe("2026-12-29");
    expect(w.t24SettleISO).toBe("2026-12-30");
    expect(w.settlementDays).toBe(1);
    expect(w.isTradingOnly).toBe(false);
  });

  it("computes 3 calendar days across a regular weekend (Friday -> Monday)", () => {
    const w = settlementCalendarWindow("2026-12-18"); // viernes -> lunes 21/12
    expect(w.ciSettleISO).toBe("2026-12-18");
    expect(w.t24SettleISO).toBe("2026-12-21");
    expect(w.settlementDays).toBe(3);
    expect(w.isTradingOnly).toBe(false);
  });

  it("computes 5 calendar days across New Year holidays (2026-12-30 -> 2027-01-04)", () => {
    // 31/12 y 01/01 feriados BYMA + 02/01 sáb + 03/01 dom -> liquida lunes 04/01/2027
    const w = settlementCalendarWindow("2026-12-30");
    expect(w.ciSettleISO).toBe("2026-12-30");
    expect(w.t24SettleISO).toBe("2027-01-04");
    expect(w.settlementDays).toBe(5);
  });

  it("flags trading-only days (no CI settlement)", () => {
    const w = settlementCalendarWindow("2026-12-24");
    expect(w.isTradingOnly).toBe(true);
  });
});

describe("buildEquitySettlementDashboard", () => {
  const cleanStock: EquitySettlementPairInput = {
    list: "stocks",
    symbol: "GGAL",
    name: "Grupo Financiero Galicia",
    isLeader: true,
    ci: {
      bid: 1000,
      ask: 1001,
      bidSize: 500,
      askSize: 400,
      last: 1000.5,
      mid: 1000.5,
      prevClose: 998,
      volumeArs: 200_000_000,
    },
    t24: {
      bid: 1003,
      ask: 1004,
      bidSize: 300,
      askSize: 600,
      last: 1003.5,
      mid: 1003.5,
      prevClose: 1000,
      volumeArs: 800_000_000,
    },
  };

  it("computes exact mid, colocar and tomar TNAs without fees over 1 day", () => {
    const dash = buildEquitySettlementDashboard({
      items: [cleanStock],
      todayISO: "2026-12-29",
      caucionTnaPct: 35,
      feeBps: 0,
    });

    expect(dash.settlementDays).toBe(1);
    expect(dash.rows).toHaveLength(1);
    const r = dash.rows[0];

    // Mid: (1003.5 / 1000.5 - 1) * 365 * 100
    expect(r.midTnaPct).toBeCloseTo((1003.5 / 1000.5 - 1) * 365 * 100, 6);

    // Colocar: buy CI @ 1001, sell 24h @ 1003
    const expectedColDirect = (1003 / 1001 - 1) * 100;
    const expectedColTna = (1003 / 1001 - 1) * 365 * 100;
    expect(r.colocarDirectPct).toBeCloseTo(expectedColDirect, 6);
    expect(r.colocarTnaPct).toBeCloseTo(expectedColTna, 6);
    expect(r.colocarVsCaucionPp).toBeCloseTo(expectedColTna - 35, 6);
    // Size = min(askSize CI = 400, bidSize 24h = 300) * 1001
    expect(r.colocarMaxArs).toBeCloseTo(300 * 1001, 6);

    // Tomar: sell CI @ 1000, buy 24h @ 1004
    const expectedTomTna = (1004 / 1000 - 1) * 365 * 100;
    expect(r.tomarTnaPct).toBeCloseTo(expectedTomTna, 6);
    expect(r.tomarSavingsVsCaucionPp).toBeCloseTo(35 - expectedTomTna, 6);
    // Size = min(bidSize CI = 500, askSize 24h = 600) * 1000
    expect(r.tomarMaxArs).toBeCloseTo(500 * 1000, 6);

    expect(r.isLiquid).toBe(true);
    expect(r.hasCorporateCut).toBe(false);
    expect(dash.bestColocar?.symbol).toBe("GGAL");
    expect(dash.bestTomar?.symbol).toBe("GGAL");
  });

  it("applies per-leg commission symmetrically and divides annualized rate across weekend carry", () => {
    const dash = buildEquitySettlementDashboard({
      items: [cleanStock],
      todayISO: "2026-12-18", // viernes -> 3 días corridos
      caucionTnaPct: 35,
      feeBps: 50, // 0.50% por pata
    });

    expect(dash.settlementDays).toBe(3);
    const r = dash.rows[0];
    const f = 0.005;
    const expectedColFactor = (1003 * (1 - f)) / (1001 * (1 + f));
    const expectedTomFactor = (1004 * (1 + f)) / (1000 * (1 - f));
    expect(r.colocarTnaPct).toBeCloseTo((expectedColFactor - 1) * (365 / 3) * 100, 6);
    expect(r.tomarTnaPct).toBeCloseTo((expectedTomFactor - 1) * (365 / 3) * 100, 6);
  });

  it("detects ex-dividend corporate cuts between CI and 24h and excludes them from best KPIs", () => {
    const cepuExDiv: EquitySettlementPairInput = {
      list: "stocks",
      symbol: "CEPU",
      name: "Central Puerto",
      isLeader: true,
      ci: {
        bid: 2134,
        ask: 2138,
        bidSize: 1999,
        askSize: 30,
        last: 2134,
        mid: 2136,
        prevClose: 2156,
        volumeArs: 83_500_000,
      },
      t24: {
        bid: 1924,
        ask: 1925,
        bidSize: 765,
        askSize: 1193,
        last: 1925,
        mid: 1924.5,
        prevClose: 1928.08,
        volumeArs: 859_800_000,
      },
    };

    const dash = buildEquitySettlementDashboard({
      items: [cleanStock, cepuExDiv],
      todayISO: "2026-12-29",
      caucionTnaPct: 35,
      feeBps: 0,
    });

    const cepu = dash.rows.find((r) => r.symbol === "CEPU")!;
    expect(cepu.hasCorporateCut).toBe(true);
    expect(cepu.corporateCutPct).toBeCloseTo((1928.08 / 2156 - 1) * 100, 4);
    expect(cepu.colocarTnaPct).toBeNull();
    expect(cepu.tomarTnaPct).toBeNull();
    expect(dash.corporateCutCount).toBe(1);
    // CEPU no debe contaminar el mejor tomador con -3575% TNA
    expect(dash.bestTomar?.symbol).toBe("GGAL");
    expect(dash.bestColocar?.symbol).toBe("GGAL");
  });

  it("does not false-positive corporate cut when prevClose differs slightly (17h vs 18h close) but live mids align", () => {
    const avgo: EquitySettlementPairInput = {
      list: "cedears",
      symbol: "AVGO",
      ci: {
        bid: 17860,
        ask: 17880,
        bidSize: 50,
        askSize: 50,
        last: 17870,
        mid: 17870,
        prevClose: 17510,
        volumeArs: 45_000_000,
      },
      t24: {
        bid: 17890,
        ask: 17910,
        bidSize: 100,
        askSize: 100,
        last: 17900,
        mid: 17900,
        prevClose: 18000,
        volumeArs: 210_000_000,
      },
    };
    const dash = buildEquitySettlementDashboard({
      items: [avgo],
      todayISO: "2026-12-29",
      caucionTnaPct: 35,
      feeBps: 0,
    });
    expect(dash.rows[0].hasCorporateCut).toBe(false);
    expect(dash.rows[0].isOutlier).toBe(false);
    expect(dash.rows[0].isLiquid).toBe(true);
  });

  it("keeps illiquid wide-spread papers out of best KPIs while still exposing them in rows", () => {
    const illiquid: EquitySettlementPairInput = {
      list: "cedears",
      symbol: "THIN",
      ci: {
        bid: 100,
        ask: 100,
        bidSize: 1,
        askSize: 1,
        last: 100,
        mid: 100,
        prevClose: 100,
        volumeArs: 50_000, // muy por debajo de $1M
      },
      t24: {
        bid: 102,
        ask: 103,
        bidSize: 1,
        askSize: 1,
        last: 102.5,
        mid: 102.5,
        prevClose: 100,
        volumeArs: 200_000,
      },
    };

    const dash = buildEquitySettlementDashboard({
      items: [illiquid, cleanStock],
      todayISO: "2026-12-29",
      caucionTnaPct: 35,
      feeBps: 0,
    });

    expect(dash.rows).toHaveLength(2);
    expect(dash.rows.find((r) => r.symbol === "THIN")?.isLiquid).toBe(false);
    expect(dash.bestColocar?.symbol).toBe("GGAL");
    expect(dash.bestTomar?.symbol).toBe("GGAL");
  });
});
