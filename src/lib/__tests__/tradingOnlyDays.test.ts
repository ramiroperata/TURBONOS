import { describe, expect, it } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import { computeCouponCut } from "@/engine/couponCutEngine";
import { getSettlementDateTPlus1 } from "@/engine/dcfEngine";
import { changeOverSessions } from "@/engine/macro/points";
import {
  addArgBusinessDays,
  getLatestSessionISO,
  getMarketSessionAR,
  isArgBusinessDay,
  isArgTradingDay,
  marketCloseMinutesAR,
  subArgBusinessDays,
  subArgSessions,
  TRADING_ONLY_DAYS,
} from "@/lib/calendarAR";
import { buildCaucionRates } from "@/lib/caucionesData";
import { buildFxHistory, summarizeHistoryCoverage } from "@/lib/historyBackfill";
import type { BondCatalogItem, DailyMarketSnapshot } from "@/types/turbonos";

/** Hora de Buenos Aires. */
const ba = (dateTime: string) => new Date(`${dateTime}:00-03:00`);

describe("24/12: BYMA negocia hasta las 15 y no liquida", () => {
  it("la rueda abre a las 10:30 y cierra a las 15; el 31/12 no hay", () => {
    expect(getMarketSessionAR(ba("2026-12-24T10:29"))).toBe("CLOSED");
    expect(getMarketSessionAR(ba("2026-12-24T10:30"))).toBe("OPEN");
    expect(getMarketSessionAR(ba("2026-12-24T14:59"))).toBe("OPEN");
    expect(getMarketSessionAR(ba("2026-12-24T15:00"))).toBe("CLOSED");
    // Una rueda común sigue hasta las 17.
    expect(getMarketSessionAR(ba("2026-12-23T16:59"))).toBe("OPEN");
    expect(marketCloseMinutesAR("2026-12-23")).toBe(17 * 60);

    for (const day of ["2026-12-25", "2026-12-31", "2027-01-01"]) {
      expect(getMarketSessionAR(ba(`${day}T12:00`)), day).toBe("CLOSED");
      expect(marketCloseMinutesAR(day), day).toBeNull();
    }
  });

  it("los precios son del 24 desde que abre hasta la rueda del 28", () => {
    expect(getLatestSessionISO(ba("2026-12-24T10:29"))).toBe("2026-12-23");
    for (const now of ["2026-12-24T10:30", "2026-12-24T20:00", "2026-12-27T12:00", "2026-12-28T10:29"]) {
      expect(getLatestSessionISO(ba(now)), now).toBe("2026-12-24");
    }
    expect(getLatestSessionISO(ba("2026-12-28T10:30"))).toBe("2026-12-28");
    expect(getLatestSessionISO(ba("2027-01-03T12:00"))).toBe("2026-12-30");
  });

  it("no liquida: lo operado el 23 y el 24 liquida el 28, y los rezagos no lo cuentan", () => {
    expect(getSettlementDateTPlus1("2026-12-23")).toBe("2026-12-28");
    expect(getSettlementDateTPlus1("2026-12-24")).toBe("2026-12-28");
    expect(subArgBusinessDays("2026-12-28", 1)).toBe("2026-12-23");
    expect(addArgBusinessDays("2026-12-23", 2)).toBe("2026-12-29");
    for (const day of TRADING_ONLY_DAYS.keys()) {
      expect(isArgBusinessDay(day), day).toBe(false);
      expect(isArgTradingDay(day), day).toBe(true);
    }
  });

  it("cuenta como rueda para medir cambios", () => {
    expect(subArgSessions("2026-12-28", 1)).toBe("2026-12-24");
    expect(subArgSessions("2026-12-28", 2)).toBe("2026-12-23");
    expect(subArgSessions("2026-12-24", 1)).toBe("2026-12-23");
    expect(subArgSessions("2027-01-04", 2)).toBe("2026-12-29");
    const mep = [["2026-12-23", 1500], ["2026-12-24", 1510], ["2026-12-28", 1530]] as [string, number][];
    expect(changeOverSessions(mep, 1)!.change).toBe(20);
    expect(changeOverSessions(mep.slice(0, 2), 1)!.change).toBe(10);
  });

  it("la historia guarda ese cierre, y avisa si falta", () => {
    const closes = ["2025-12-23", "2025-12-24", "2025-12-25", "2025-12-31"].map((date) => ({ date, close: 100 }));
    expect(buildFxHistory({ ars: closes, mep: closes, cable: closes }, "2026-01-02").map((p) => p.date)).toEqual([
      "2025-12-23",
      "2025-12-24",
    ]);
    const saved = ["2026-12-23", "2026-12-28", "2026-12-29", "2026-12-30", "2027-01-04"].map(
      (date) => ({ date }) as DailyMarketSnapshot
    );
    expect(summarizeHistoryCoverage(saved).missingBusinessDays).toEqual(["2026-12-24"]);
  });

  it("no hay caución de ese día, aunque la fuente se haya actualizado", () => {
    const row = (fechaActualizacion: string) => ({
      plazo: 5,
      tasaActual: 22.5,
      montoContado: 1000,
      fechaOperacion: "2026-12-23",
      fechaVencimiento: "2026-12-28T00:00:00",
      fechaActualizacion,
    });
    const shortest = (updated: string) => buildCaucionRates([row(updated)], 25, "2026-12-24", null).shortest;
    expect(shortest("2026-12-23T19:00:00Z")).toEqual({ days: 1, tna: 22.5, date: "2026-12-23" });
    expect(shortest("2026-12-24T15:00:00Z")).toBeNull();
  });
});

describe("corte de cupón con una rueda sin liquidación", () => {
  const s29e7 = (catalogFile as unknown as { bonds: BondCatalogItem[] }).bonds.find((b) => b.ticker === "S29E7")!;
  /** Paga el 29/12: el registro es el hábil anterior, el 28. */
  const bond = {
    ...s29e7,
    maturityDate: "2026-12-29",
    cashflows: [{ ...s29e7.cashflows[0], date: "2026-12-29" }],
  } as BondCatalogItem;

  it("comprando el 24 a 24 hs todavía se cobra, porque liquida el día del registro", () => {
    const cut = computeCouponCut(bond, "2026-12-24")!;
    expect(cut).toMatchObject({ recordDate: "2026-12-28", tradeDate: "2026-12-24", phase: "soon" });
    expect(cut.h24).toEqual({ status: "cum", settlementDate: "2026-12-28", lastCumTradeDate: "2026-12-24" });
  });

  it("el 23 informa que la última rueda con cupón a 24 hs es la del 24", () => {
    expect(computeCouponCut(bond, "2026-12-23")!.h24.lastCumTradeDate).toBe("2026-12-24");
    expect(computeCouponCut(bond, "2026-12-28")!.phase).toBe("split");
  });
});
