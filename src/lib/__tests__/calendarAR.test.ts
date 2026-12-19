import { describe, expect, it } from "vitest";
import { addDays as dfAddDays, format as dfFormat, parseISO as dfParseISO } from "date-fns";
import {
  ARG_HOLIDAYS_SET,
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

// Referencia: la implementación original día por día con date-fns, para
// verificar que la versión con aritmética entera da exactamente lo mismo.

const refNoon = (iso: string) => dfParseISO(`${iso}T12:00:00`);
const refIso = (d: Date) => dfFormat(d, "yyyy-MM-dd");
const refIsBiz = (iso: string) => {
  const dow = refNoon(iso).getDay();
  return dow !== 0 && dow !== 6 && !ARG_HOLIDAYS_SET.has(iso);
};
const refCount = (a: string, b: string) => {
  if (b <= a) return 0;
  let c = dfAddDays(refNoon(a), 1);
  const end = refNoon(b);
  let n = 0;
  while (c <= end) {
    if (refIsBiz(refIso(c))) n++;
    c = dfAddDays(c, 1);
  }
  return n;
};
const refAdd = (iso: string, n: number) => {
  if (n === 0) return iso;
  const step = n > 0 ? 1 : -1;
  let rem = Math.abs(n);
  let c = refNoon(iso);
  while (rem > 0) {
    c = dfAddDays(c, step);
    if (refIsBiz(refIso(c))) rem--;
  }
  return refIso(c);
};
const refFollowing = (iso: string) => {
  let c = refNoon(iso);
  while (!refIsBiz(refIso(c))) c = dfAddDays(c, 1);
  return refIso(c);
};

describe("calendarAR — equivalencia con la implementación date-fns", () => {
  // Generador determinístico para que el test sea reproducible.
  let seed = 12345;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed / 2 ** 31;
  };
  const base = dfParseISO("2021-06-01T12:00:00");
  const randomIso = () => refIso(dfAddDays(base, Math.floor(rnd() * 365 * 25)));

  it("coincide en 400 fechas y rangos aleatorios 2021–2046", () => {
    for (let i = 0; i < 400; i++) {
      const a = randomIso();
      const b = refIso(dfAddDays(refNoon(a), Math.floor(rnd() * 900) - 100));
      const k = Math.floor(rnd() * 30) - 15;
      expect(isArgBusinessDay(a)).toBe(refIsBiz(a));
      expect(countArgBusinessDays(a, b)).toBe(refCount(a, b));
      expect(addArgBusinessDays(a, k)).toBe(refAdd(a, k));
      expect(adjustFollowingBusinessDay(a)).toBe(refFollowing(a));
    }
  });

  it("cubre fechas fuera de la tabla precalculada", () => {
    expect(countArgBusinessDays("2100-12-01", "2101-01-15")).toBe(
      refCount("2100-12-01", "2101-01-15")
    );
    expect(countArgBusinessDays("1989-12-20", "1990-01-10")).toBe(
      refCount("1989-12-20", "1990-01-10")
    );
  });
});
