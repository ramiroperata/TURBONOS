import { describe, expect, it } from "vitest";
import {
  equityCloseMinutesAR,
  getEquitySessionAR,
  getEquitySessionElapsedAR,
  getLatestSessionISO,
  getMarketSessionAR,
  getSessionElapsedAR,
} from "@/lib/calendarAR";

/** Hora de Buenos Aires. */
const ba = (dateTime: string) => new Date(`${dateTime}:00-03:00`);

describe("rueda de acciones y CEDEARs", () => {
  it("cierra a las 18, una hora después que la de renta fija", () => {
    expect(getEquitySessionAR(ba("2026-12-28T10:29"))).toBe("CLOSED");
    expect(getEquitySessionAR(ba("2026-12-28T10:30"))).toBe("OPEN");
    expect(getEquitySessionAR(ba("2026-12-28T17:30"))).toBe("OPEN");
    expect(getMarketSessionAR(ba("2026-12-28T17:30"))).toBe("CLOSED");
    expect(getEquitySessionAR(ba("2026-12-28T17:59"))).toBe("OPEN");
    expect(getEquitySessionAR(ba("2026-12-28T18:00"))).toBe("CLOSED");
  });

  it("el horario nuevo rige desde el 2/11/2026", () => {
    expect(equityCloseMinutesAR("2026-10-30")).toBe(17 * 60);
    expect(equityCloseMinutesAR("2026-11-02")).toBe(18 * 60);
  });

  it("un puente con rueda cierra a las 18, el 24/12 a las 15 y un feriado no abre", () => {
    expect(equityCloseMinutesAR("2026-12-07")).toBe(18 * 60);
    expect(equityCloseMinutesAR("2026-12-24")).toBe(15 * 60);
    expect(getEquitySessionAR(ba("2026-12-24T15:00"))).toBe("CLOSED");
    for (const day of ["2026-12-25", "2026-12-26", "2026-12-31", "2027-01-01"]) {
      expect(equityCloseMinutesAR(day), day).toBeNull();
      expect(getEquitySessionAR(ba(`${day}T12:00`)), day).toBe("CLOSED");
    }
  });

  it("la fracción transcurrida se mide sobre siete horas y media, y con el mercado cerrado es 1", () => {
    expect(getEquitySessionElapsedAR(ba("2026-12-28T10:30"))).toBe(0);
    expect(getEquitySessionElapsedAR(ba("2026-12-28T14:15"))).toBe(0.5);
    expect(getEquitySessionElapsedAR(ba("2026-12-28T17:15"))).toBe(0.9);
    expect(getSessionElapsedAR(ba("2026-12-28T17:15"))).toBe(1);
    expect(getEquitySessionElapsedAR(ba("2026-12-28T18:00"))).toBe(1);
    expect(getEquitySessionElapsedAR(ba("2026-12-26T12:00"))).toBe(1);
  });

  it("la última rueda es la misma que la de renta fija", () => {
    expect(getLatestSessionISO(ba("2026-12-28T17:30"))).toBe("2026-12-28");
    expect(getLatestSessionISO(ba("2026-12-28T10:29"))).toBe("2026-12-24");
  });
});
