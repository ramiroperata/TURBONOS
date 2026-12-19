import { describe, expect, it } from "vitest";
import {
  addArgBusinessDays,
  adjustFollowingBusinessDay,
  countArgBusinessDays,
  isArgBusinessDay,
  isArgHoliday,
  subArgBusinessDays,
} from "@/lib/calendarAR";

describe("calendarAR", () => {
  it("recognizes Argentine holidays, banking asuetos, and weekends", () => {
    expect(isArgHoliday("2026-12-24")).toBe(true);
    expect(isArgHoliday("2026-12-25")).toBe(true);
    expect(isArgHoliday("2026-12-31")).toBe(true);
    expect(isArgHoliday("2027-01-01")).toBe(true);
    expect(isArgHoliday("2026-12-21")).toBe(false);

    expect(isArgBusinessDay("2026-12-18")).toBe(true); // viernes
    expect(isArgBusinessDay("2026-12-19")).toBe(false); // sábado
    expect(isArgBusinessDay("2026-12-20")).toBe(false); // domingo
    expect(isArgBusinessDay("2026-12-24")).toBe(false); // asueto bancario
    expect(isArgBusinessDay("2026-12-25")).toBe(false); // navidad
  });

  it("computes T+1 crossing weekends and holidays", () => {
    expect(addArgBusinessDays("2026-12-18", 1)).toBe("2026-12-21");
    expect(addArgBusinessDays("2026-12-23", 1)).toBe("2026-12-28");
    expect(addArgBusinessDays("2026-12-30", 1)).toBe("2027-01-04");
  });

  it("subtracts 10 and 3 Argentine business days skipping holidays", () => {
    // 2027-01-29 -> 10 business days back is 2027-01-15 (no AR holidays in Jan 16-29)
    expect(subArgBusinessDays("2027-01-29", 10)).toBe("2027-01-15");
    // 2026-12-28 -> 3 business days back skips Dec 26/27 (weekend) and Dec 24/25 (holidays)
    expect(subArgBusinessDays("2026-12-28", 3)).toBe("2026-12-21");
  });

  it("applies Following Business Day convention on weekends and holidays", () => {
    expect(adjustFollowingBusinessDay("2027-01-09")).toBe("2027-01-11"); // sáb -> lun
    expect(adjustFollowingBusinessDay("2027-05-30")).toBe("2027-05-31"); // dom -> lun
    expect(adjustFollowingBusinessDay("2026-12-31")).toBe("2027-01-04"); // asueto -> lun
    expect(adjustFollowingBusinessDay("2027-01-29")).toBe("2027-01-29"); // hábil
  });

  it("counts Argentine business days accurately on (start, end]", () => {
    expect(countArgBusinessDays("2026-12-28", "2026-12-28")).toBe(0);
    expect(countArgBusinessDays("2026-12-28", "2026-12-20")).toBe(0);
    // (2026-12-23, 2026-12-28]: 24(F), 25(F), 26(S), 27(D), 28(H) => 1
    expect(countArgBusinessDays("2026-12-23", "2026-12-28")).toBe(1);
    // (2026-12-18, 2026-12-23]: 21, 22, 23 => 3
    expect(countArgBusinessDays("2026-12-18", "2026-12-23")).toBe(3);
  });
});
