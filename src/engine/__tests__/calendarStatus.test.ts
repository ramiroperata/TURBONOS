import { describe, expect, it } from "vitest";
import marketDays from "@/data/calendar/market_days.json";
import { dayRange, isWeekend, toBuenosAires } from "@/engine/calendar/dates";
import { findNewHolidays, getDayStatus, listSpecialDays } from "@/engine/calendar/marketStatus";
import { addArgBusinessDays, isArgBusinessDay, isArgTradingDay } from "@/lib/calendarAR";


describe("Estado operativo de cada día", () => {
  it("24/12/2026: hay rueda hasta las 15, bancos y Caja trabajan, y BYMA no liquida", () => {
    const day = getDayStatus("2026-12-24");
    expect(day).toMatchObject({ kind: "RUEDA_SIN_LIQUIDACION", canTrade: true, canSettle: false, restrictedHours: "hasta las 15:00", settlement: { ci: null, h24: "2026-12-28" } });
    expect(day.venues.BANCOS.state).toBe("REDUCIDO");
    expect(day.venues.CAJA.state).toBe("REDUCIDO");
    expect(day.venues.A3.state).toBe("PENDIENTE");
    expect(day.delayed).toEqual([{ tradeDate: "2026-12-23", settles: "2026-12-28" }]);
  });

  it("31/12/2026: sin rueda ni Caja, con los bancos sin definir", () => {
    const day = getDayStatus("2026-12-31");
    expect(day).toMatchObject({ kind: "SIN_RUEDA", canTrade: false, settlement: null });
    expect(day.venues.CAJA.state).toBe("CERRADO");
    expect(day.venues.BANCOS.state).toBe("PENDIENTE");
  });

  it("puente turístico: se opera, no se liquida y los bancos cierran", () => {
    const day = getDayStatus("2026-07-10");
    expect(day.kind).toBe("RUEDA_SIN_LIQUIDACION");
    expect(day.venues.BANCOS.state).toBe("CERRADO");
    expect(day.settlement).toEqual({ ci: null, h24: "2026-07-13" });
    // Tampoco se liquida el 9/7: lo del 8/7 pasa al lunes.
    expect(day.delayed).toEqual([{ tradeDate: "2026-07-08", settles: "2026-07-13" }]);
  });

  it("feriado de EE.UU.: todo normal menos el cable", () => {
    const day = getDayStatus("2026-11-26");
    expect(day.kind).toBe("NORMAL");
    expect(day.venues.CABLE.state).toBe("CERRADO");
    expect(day.venues.BYMA_LIQUIDACION.state).toBe("ABIERTO");
  });

  it("sin calendario oficial, los feriados son estimados y el 24 y el 31/12 quedan pendientes", () => {
    expect(getDayStatus("2027-02-08")).toMatchObject({ kind: "SIN_RUEDA", confirmation: "ESTIMADO", reason: "Carnaval" });
    expect(getDayStatus("2027-02-08").venues.BANCOS.confirmation).toBe("CONFIRMADO");
    for (const iso of ["2027-12-24", "2027-12-31"]) expect(getDayStatus(iso)).toMatchObject({ kind: "PENDIENTE", canTrade: null, canSettle: null, settlement: null });
    // Con un día sin definir en el medio no se inventa la fecha de liquidación.
    expect(getDayStatus("2027-12-23").settlement).toEqual({ ci: "2027-12-23", h24: null });
  });

  it("un puente nuevo del Poder Ejecutivo queda pendiente hasta que BYMA diga cómo opera", () => {
    const added = findNewHolidays([
      { date: "2027-06-18", type: "turistico", name: "Puente turístico" },
      { date: "2027-11-12", type: "especial", name: "Feriado en la Provincia de Buenos Aires" },
      { date: "2027-10-11", type: "no_laborable", name: "Día del Perdón" },
      { date: "2027-06-19", type: "turistico", name: "Un sábado" },
      { date: "2027-07-09", type: "inamovible", name: "Ya está en la ley" },
    ]);
    expect([...added.keys()]).toEqual(["2027-06-18"]);
    expect(getDayStatus("2027-06-18").kind).toBe("NORMAL");
    expect(getDayStatus("2027-06-18", added)).toMatchObject({ kind: "PENDIENTE", reason: "Puente turístico" });
  });

  it("coincide con calendarAR, que es el que valúa, salvo en las excepciones conocidas", () => {
    const settles: string[] = [];
    const trades: string[] = [];
    for (const iso of dayRange("2026-01-01", "2027-12-31").filter((d) => !isWeekend(d))) {
      const day = getDayStatus(iso);
      if (day.canSettle !== null && day.canSettle !== isArgBusinessDay(iso)) settles.push(iso);
      if (day.canTrade !== null && day.canTrade !== isArgTradingDay(iso)) trades.push(iso);
    }
    // Puentes turísticos con rueda y Día del Bancario: están en el calendario de BYMA y no en calendarAR.
    expect(settles).toEqual(["2026-11-06"]);
    expect(trades).toEqual(["2026-03-23", "2026-07-10", "2026-12-07"]);
  });

  it("la liquidación a 24 hs es la misma que usa la valuación", () => {
    for (const iso of dayRange("2026-12-10", "2027-12-20")) {
      const { settlement } = getDayStatus(iso);
      if (settlement) expect(settlement.h24, iso).toBe(addArgBusinessDays(iso, 1));
    }
  });

  it("los datos oficiales no se pisan entre sí ni caen en fin de semana", () => {
    const { byma, bcra } = marketDays;
    const listed = [...byma.noTrading, ...byma.noSettlement].map(([d]) => d);
    expect(new Set(listed).size).toBe(listed.length);
    for (const d of [...listed, ...bcra.closed]) expect(isWeekend(d), d).toBe(false);
    expect(listSpecialDays("2026-01-01", "2026-12-31")).toHaveLength(listed.length);
  });
});

describe("Pasaje a hora de Buenos Aires", () => {
  it("sigue el horario de verano de EE.UU.", () => {
    expect(toBuenosAires("2027-01-13", "08:30", "America/New_York")).toEqual({ date: "2027-01-13", time: "10:30" });
    expect(toBuenosAires("2027-06-10", "08:30", "America/New_York")).toEqual({ date: "2027-06-10", time: "09:30" });
    // Cambios del 14/3 y del 7/11 de 2027.
    expect(toBuenosAires("2027-03-12", "14:00", "America/New_York").time).toBe("16:00");
    expect(toBuenosAires("2027-03-17", "14:00", "America/New_York").time).toBe("15:00");
    expect(toBuenosAires("2027-11-17", "14:00", "America/New_York").time).toBe("16:00");
    expect(toBuenosAires("2027-06-10", "23:30", "America/New_York")).toEqual({ date: "2027-06-11", time: "00:30" });
  });
});
