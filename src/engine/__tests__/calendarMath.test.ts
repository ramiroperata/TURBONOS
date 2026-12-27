import { addDays, differenceInCalendarDays, format, getDaysInMonth, parseISO } from "date-fns";
import { describe, expect, it } from "vitest";
import { cerOfficialPeriod, iterateCerPeriods } from "@/engine/cerProjection";
import { diffCalendarDays, iterateMonthlySegments } from "@/engine/dcfEngine";
import { countArgBusinessDays } from "@/lib/calendarAR";

/** Las cuentas de días van con enteros: acá se contrastan, día por día, con date-fns. */
const noon = (iso: string) => parseISO(`${iso}T12:00:00`);
const iso = (d: Date) => format(d, "yyyy-MM-dd");
const START = "2026-12-18";
/** Fines de mes, bisiestos, el corte del 15 y del 16, y plazos largos. */
const OFFSETS = [...Array(430).keys(), 800, 1165, 1170, 3650, 7141, 12_000];

describe("cuentas de días", () => {
  it("diffCalendarDays coincide con date-fns en los dos sentidos", () => {
    for (const n of OFFSETS) {
      const end = iso(addDays(noon(START), n));
      expect(diffCalendarDays(START, end)).toBe(differenceInCalendarDays(noon(end), noon(START)));
      expect(diffCalendarDays(end, START)).toBe(n === 0 ? 0 : -n);
    }
    expect(diffCalendarDays("2028-02-28", "2028-03-01")).toBe(2);
    expect(diffCalendarDays("2027-02-30", START)).toBeNaN();
  });

  it("los tramos por mes cubren el intervalo sin huecos", () => {
    for (const n of OFFSETS) {
      const end = iso(addDays(noon(START), n));
      const segments = iterateMonthlySegments(START, end);
      expect(segments.reduce((a, s) => a + s.days, 0)).toBe(n);
      expect(segments.reduce((a, s) => a + s.businessDays, 0)).toBe(countArgBusinessDays(START, end));
      for (const s of segments) expect(s.daysInMonth).toBe(getDaysInMonth(noon(`${s.month}-01`)));
    }
  });

  it("los tramos del CER asignan cada día a su período 16→15", () => {
    for (const n of OFFSETS.filter((x) => x <= 1170)) {
      const byMonth: Record<string, number> = {};
      for (let i = 1; i <= n; i++) {
        const { ipcMonth } = cerOfficialPeriod(iso(addDays(noon(START), i)));
        byMonth[ipcMonth] = (byMonth[ipcMonth] ?? 0) + 1;
      }
      const segments = iterateCerPeriods(START, iso(addDays(noon(START), n)));
      expect(Object.fromEntries(segments.map((s) => [s.ipcMonth, s.days]))).toEqual(byMonth);
    }
  });
});
