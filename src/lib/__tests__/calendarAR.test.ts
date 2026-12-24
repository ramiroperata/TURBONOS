import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { addDays as dfAddDays, format as dfFormat, parseISO as dfParseISO } from "date-fns";
import {
  ALGORITHMIC_HOLIDAYS_FROM_YEAR,
  ARG_HOLIDAYS_SET,
  addArgBusinessDays,
  applyTrasladoLey27399,
  easterSundayISO,
  getHolidaysForYear,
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
  return dow !== 0 && dow !== 6 && !isArgHoliday(iso);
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

describe("calendarAR · tabla fija 2022–2030", () => {
  it("la tabla no cambia sin querer (cantidad y huella SHA-256)", () => {
    const sorted = [...ARG_HOLIDAYS_SET].sort();
    expect(sorted).toHaveLength(190);
    expect(sorted[0]).toBe("2022-01-01");
    expect(sorted[sorted.length - 1]).toBe("2030-12-31");
    expect(createHash("sha256").update(sorted.join(",")).digest("hex")).toBe(
      "5caf40950a33c4d111116532638c792dd2bd5c17ca21b039ff25d726bdf95e03"
    );
  });

  it("hasta 2030 getHolidaysForYear devuelve exactamente la tabla", () => {
    for (let y = 2022; y < ALGORITHMIC_HOLIDAYS_FROM_YEAR; y++) {
      const fromTable = [...ARG_HOLIDAYS_SET].filter((iso) => iso.startsWith(`${y}-`)).sort();
      expect([...getHolidaysForYear(y)].sort()).toEqual(fromTable);
    }
    expect(getHolidaysForYear(2021).size).toBe(0);
    // Puentes y asuetos de la tabla siguen vigentes.
    expect(isArgHoliday("2026-07-10")).toBe(true);
    expect(isArgHoliday("2030-12-24")).toBe(true);
  });
});

describe("calendarAR · Pascua (Butcher-Meeus)", () => {
  const known: Array<[number, string]> = [
    [2026, "2026-04-05"],
    [2027, "2027-03-28"],
    [2028, "2028-04-16"],
    [2029, "2029-04-01"],
    [2030, "2030-04-21"],
    [2031, "2031-04-13"],
    [2032, "2032-03-28"],
    [2033, "2033-04-17"],
    [2034, "2034-04-09"],
    [2035, "2035-03-25"],
  ];

  it.each(known)("Domingo de Pascua %i = %s", (year, iso) => {
    expect(easterSundayISO(year)).toBe(iso);
  });

  it("Carnaval y Viernes Santo derivados coinciden con la tabla publicada (2026–2030)", () => {
    for (const [year, carnavalLunes, carnavalMartes, viernesSanto] of [
      [2026, "2026-02-16", "2026-02-17", "2026-04-03"],
      [2027, "2027-02-08", "2027-02-09", "2027-03-26"],
      [2028, "2028-02-28", "2028-02-29", "2028-04-14"],
      [2029, "2029-02-12", "2029-02-13", "2029-03-30"],
      [2030, "2030-03-04", "2030-03-05", "2030-04-19"],
    ] as const) {
      const easter = Date.parse(`${easterSundayISO(year)}T00:00:00Z`);
      const shift = (days: number) => new Date(easter + days * 86_400_000).toISOString().slice(0, 10);
      expect([shift(-48), shift(-47), shift(-2)]).toEqual([carnavalLunes, carnavalMartes, viernesSanto]);
      for (const iso of [carnavalLunes, carnavalMartes, viernesSanto]) {
        expect(ARG_HOLIDAYS_SET.has(iso)).toBe(true);
      }
    }
  });

  it("el Jueves Santo no es hábil en ningún año: tabla y generador", () => {
    for (let year = 2022; year <= 2046; year++) {
      const easter = Date.parse(`${easterSundayISO(year)}T00:00:00Z`);
      const thursday = new Date(easter - 3 * 86_400_000).toISOString().slice(0, 10);
      expect(isArgBusinessDay(thursday), thursday).toBe(false);
    }
    // 2027: el 24/3 es feriado, así que lo operado el martes 23 liquida el lunes 29.
    expect(addArgBusinessDays("2027-03-23", 1)).toBe("2027-03-29");
  });

  it("noviembre de 2026: Día del Bancario y visita del Papa", () => {
    // BYMA: lo operado el jueves 5 y el viernes 6 liquidó el miércoles 11.
    for (const day of ["2026-11-05", "2026-11-06"]) expect(addArgBusinessDays(day, 1)).toBe("2026-11-11");
    expect(subArgBusinessDays("2026-11-13", 10)).toBe("2026-10-27");
  });

  it("los días sin A3500 del BCRA cerca del 6/11 y de las fiestas no son hábiles", () => {
    // Serie 5 del BCRA, consultada el 24/12/2026.
    for (const day of ["2023-11-06", "2024-11-06", "2025-11-06", "2026-11-06", "2024-12-24", "2025-12-24", "2024-12-31", "2025-12-31"]) {
      expect(isArgBusinessDay(day), day).toBe(false);
    }
    for (const day of ["2022-11-07", "2024-11-05", "2024-11-07", "2025-11-07", "2026-11-05", "2025-12-26", "2025-12-30"]) {
      expect(isArgBusinessDay(day), day).toBe(true);
    }
  });

  it("genera Carnaval y Viernes Santo desde 2031", () => {
    const y2031 = getHolidaysForYear(2031);
    expect(y2031.has("2031-02-24")).toBe(true);
    expect(y2031.has("2031-02-25")).toBe(true);
    expect(y2031.has("2031-04-11")).toBe(true);
    const y2032 = getHolidaysForYear(2032); // bisiesto
    expect(y2032.has("2032-02-09")).toBe(true);
    expect(y2032.has("2032-02-10")).toBe(true);
    expect(y2032.has("2032-03-26")).toBe(true);
    const y2035 = getHolidaysForYear(2035);
    expect(y2035.has("2035-02-05")).toBe(true);
    expect(y2035.has("2035-02-06")).toBe(true);
    expect(y2035.has("2035-03-23")).toBe(true);
  });
});

describe("calendarAR · trasladables (art. 6 Ley 27.399)", () => {
  it.each([
    ["martes → lunes anterior", "2031-06-17", "2031-06-16"],
    ["miércoles → lunes anterior", "2033-08-17", "2033-08-15"],
    ["jueves → lunes siguiente", "2031-11-20", "2031-11-24"],
    ["viernes → lunes siguiente", "2035-08-17", "2035-08-20"],
    ["sábado sin traslado", "2032-11-20", "2032-11-20"],
    ["domingo sin traslado", "2031-08-17", "2031-08-17"],
    ["lunes sin traslado", "2034-11-20", "2034-11-20"],
  ])("%s (%s → %s)", (_label, original, expected) => {
    expect(applyTrasladoLey27399(original)).toBe(expected);
  });

  it("el año generado usa la fecha trasladada y no la original", () => {
    expect(isArgHoliday("2031-06-16")).toBe(true);
    expect(isArgHoliday("2031-06-17")).toBe(false);
    expect(isArgBusinessDay("2031-06-17")).toBe(true);
    expect(isArgHoliday("2031-11-24")).toBe(true);
    expect(isArgBusinessDay("2031-11-20")).toBe(true);
  });

  it("inamovibles y asuetos bancarios 24/12 y 31/12 desde 2031, sin puentes", () => {
    const y = getHolidaysForYear(2036);
    for (const mmdd of ["01-01", "03-24", "04-02", "05-01", "05-25", "06-20", "07-09", "12-08", "12-25"]) {
      expect(y.has(`2036-${mmdd}`)).toBe(true);
    }
    expect(y.has("2036-12-24")).toBe(true);
    expect(y.has("2036-12-31")).toBe(true);
    expect(y.has("2036-11-06")).toBe(true);
    // 9 inamovibles + 4 religiosos + 4 trasladables + 3 días sin liquidación, sin puentes turísticos.
    expect(y.size).toBe(20);
  });

  it("los asuetos de fin de año mantienen la continuidad con la tabla 2022–2030", () => {
    for (let year = 2022; year <= 2040; year++) {
      expect(isArgHoliday(`${year}-12-24`)).toBe(true);
      expect(isArgHoliday(`${year}-12-31`)).toBe(true);
    }
    // 24/12/2031 es miércoles y 31/12/2031 también: T+1 del 23/12 salta al 26/12.
    expect(addArgBusinessDays("2031-12-23", 1)).toBe("2031-12-26");
    expect(adjustFollowingBusinessDay("2031-12-31")).toBe("2032-01-02");
  });

  it("es determinístico y cacheado por año", () => {
    expect(getHolidaysForYear(2077)).toBe(getHolidaysForYear(2077));
    expect([...getHolidaysForYear(2099)].every((iso) => iso.startsWith("2099-"))).toBe(true);
  });
});

describe("calendarAR · continuidad post-2030", () => {
  it("cruza de diciembre 2030 a enero 2031", () => {
    expect(adjustFollowingBusinessDay("2030-12-31")).toBe("2031-01-02");
    expect(addArgBusinessDays("2030-12-30", 1)).toBe("2031-01-02");
    expect(subArgBusinessDays("2031-01-02", 1)).toBe("2030-12-30");
    expect(countArgBusinessDays("2030-12-27", "2031-01-02")).toBe(2); // 30/12 y 2/1
  });

  it("ajusta vencimientos 2035 y 2041 que caen en feriado", () => {
    expect(adjustFollowingBusinessDay("2035-07-09")).toBe("2035-07-10"); // lunes feriado
    expect(adjustFollowingBusinessDay("2041-07-09")).toBe("2041-07-10"); // martes feriado
    expect(adjustFollowingBusinessDay("2035-01-09")).toBe("2035-01-09"); // martes hábil
    expect(adjustFollowingBusinessDay("2041-01-09")).toBe("2041-01-09"); // miércoles hábil
    expect(addArgBusinessDays("2035-07-06", 1)).toBe("2035-07-10");
    expect(addArgBusinessDays("2041-07-08", 1)).toBe("2041-07-10");
    expect(subArgBusinessDays("2041-07-10", 1)).toBe("2041-07-08");
  });

  it("funciona hasta 2100", () => {
    expect(isArgHoliday("2100-12-25")).toBe(true);
    expect(adjustFollowingBusinessDay("2100-12-25")).toBe("2100-12-27");
  });
});
