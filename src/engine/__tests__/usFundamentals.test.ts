import { describe, expect, it } from "vitest";
import { balanceAt, isShareCount, readUsPoint, trailingYear, type SecFact, type UsConcepts } from "@/engine/equity/usFundamentals";

const fact = (start: string | null, end: string, value: number, filedISO: string, form = "10-Q"): SecFact => ({
  start,
  end,
  value,
  filedISO,
  form,
  accession: `${filedISO}-${form}`,
});

/** Ejercicio calendario: 9 meses de este año, el año anterior y sus 9 meses. */
const calendar = [
  fact("2025-01-01", "2025-09-30", 70, "2025-10-30"),
  fact("2025-01-01", "2025-12-31", 100, "2026-02-10", "10-K"),
  fact("2026-01-01", "2026-09-30", 90, "2026-10-30"),
  fact("2026-07-01", "2026-09-30", 32, "2026-10-30"),
];

describe("trailingYear", () => {
  it("si el 10-K separó un negocio y abre los trimestres, usa esos", () => {
    // DuPont en 2025: el 10-Q de septiembre todavía sumaba Qnity y el 10-K ya no.
    const facts = [
      fact("2025-01-01", "2025-09-30", 8720, "2025-11-06"),
      fact("2025-10-01", "2025-12-31", 1693, "2026-02-17", "10-K"),
      fact("2025-01-01", "2025-12-31", 6849, "2026-02-17", "10-K"),
      fact("2025-01-01", "2025-09-30", 5156, "2026-11-03"),
      fact("2026-01-01", "2026-09-30", 5368, "2026-11-03"),
    ];
    expect(trailingYear(facts, "2026-09-30")).toEqual({ value: 7061 });
  });

  it("suma el acumulado, el ejercicio anterior y resta el mismo acumulado", () => {
    expect(trailingYear(calendar, "2026-09-30")).toEqual({ value: 120 });
  });

  it("al cierre del ejercicio usa el año informado, aunque también esté el cuarto trimestre", () => {
    const facts = [...calendar, fact("2025-10-01", "2025-12-31", 30, "2026-02-10", "10-K")];
    expect(trailingYear(facts, "2025-12-31")).toEqual({ value: 100 });
  });

  it("no anualiza: si falta el ejercicio anterior o su acumulado, no hay dato", () => {
    expect(trailingYear(calendar.filter((f) => f.form !== "10-K"), "2026-09-30")).toBeNull();
    expect(trailingYear(calendar.filter((f) => f.end !== "2025-09-30"), "2026-09-30")).toBeNull();
    expect(trailingYear(calendar, "2026-06-30")).toBeNull();
  });

  it("empareja ejercicios de 52 y 53 semanas que cierran distinto día", () => {
    const facts = [
      fact("2024-09-29", "2025-06-28", 270, "2025-08-01"),
      fact("2024-09-29", "2025-09-27", 400, "2025-10-31", "10-K"),
      fact("2025-09-28", "2026-07-04", 300, "2026-07-31"),
    ];
    expect(trailingYear(facts, "2026-07-04")).toEqual({ value: 430 });
  });

  it("si el 10-Q de este año reexpresa el acumulado anterior, resta el original y lo avisa", () => {
    const facts = [...calendar, fact("2025-01-01", "2025-09-30", 50, "2026-10-30")];
    expect(trailingYear(facts, "2026-09-30")).toEqual({ value: 120, issue: "reexpresado" });
  });

  it("una reclasificación chica no se marca", () => {
    const facts = [...calendar, fact("2025-01-01", "2025-09-30", 70.4, "2026-10-30")];
    expect(trailingYear(facts, "2026-09-30")).toEqual({ value: 120 });
  });

  it("si el ejercicio anterior también se reexpresó, usa las dos versiones nuevas", () => {
    const facts = [
      ...calendar,
      fact("2025-01-01", "2025-12-31", 80, "2026-06-01", "8-K"),
      fact("2025-01-01", "2025-09-30", 55, "2026-06-01", "8-K"),
      fact("2025-01-01", "2025-09-30", 55, "2026-10-30"),
    ];
    expect(trailingYear(facts, "2026-09-30")).toEqual({ value: 115 });
  });
});

describe("balanceAt", () => {
  it("toma el saldo de la última presentación y no confunde un flujo con un saldo", () => {
    const facts = [fact(null, "2026-09-30", 10, "2026-10-30"), fact(null, "2026-09-30", 11, "2026-11-20", "10-Q/A"), ...calendar];
    expect(balanceAt(facts, "2026-09-30")).toBe(11);
    expect(balanceAt(facts, "2026-06-30")).toBeNull();
  });
});

describe("readUsPoint", () => {
  const M = 1e6;
  const filed = "2026-10-30";
  const facts: Record<string, SecFact[]> = {
    Ventas: calendar.map((f) => ({ ...f, value: f.value * M })),
    Costos: calendar.map((f) => ({ ...f, value: f.value * 0.4 * M })),
    DividendoPreferidas: [fact("2026-01-01", "2026-09-30", 3 * M, filed)],
    BonosLargos: [fact(null, "2026-09-30", 500 * M, filed)],
    Preferidas: [fact(null, "2026-09-30", 60 * M, filed)],
  };
  const read = (concepts: UsConcepts, closeISO = "2026-09-30") => readUsPoint(concepts, (concept) => facts[concept] ?? [], closeISO);

  it("suma y resta renglones, y perdona solo a los opcionales", () => {
    const cost = { anyOf: ["Costos"], minus: true as const };
    expect(read({ operatingIncome: { sumOf: [{ anyOf: ["Ventas"] }, cost] } }).operatingIncome).toBe(72);
    expect(read({ debt: { sumOf: [{ anyOf: ["BonosLargos"] }, { anyOf: ["BonosCortos"], optional: true }] } }).debt).toBe(500);
    expect(read({ debt: { sumOf: [{ anyOf: ["BonosLargos"] }, { anyOf: ["BonosCortos"] }] } }).debt).toBeNull();
  });

  it("sin regla queda sin dato, y 'no-tiene' vale cero", () => {
    expect(read({ minorityInterest: "no-tiene" })).toMatchObject({ minorityInterest: 0, revenue: null, debt: null });
  });

  it("un renglón nuevo vale cero antes de existir, y después suma sin pedir el año anterior", () => {
    const concepts: UsConcepts = {
      preferredDividends: { anyOf: ["DividendoPreferidas"], since: "2026-02-01" },
      preferredEquity: { anyOf: ["Preferidas"], since: "2026-02-01" },
    };
    expect(read(concepts)).toMatchObject({ preferredDividends: 3, preferredEquity: 60 });
    expect(read(concepts, "2025-12-31")).toMatchObject({ preferredDividends: 0, preferredEquity: 0 });
    expect(read({ preferredDividends: { anyOf: ["DividendoPreferidas"] } }).preferredDividends).toBeNull();
  });

  it("un renglón que la empresa dejó de tener vale cero desde esa fecha", () => {
    const debt = { anyOf: ["BonosLargos"], until: "2026-12-01" };
    expect(read({ debt }).debt).toBe(500);
    expect(read({ debt }, "2026-12-31").debt).toBe(0);
  });

  it("un saldo sale de las presentaciones con el balance de esa fecha, no de un estado de cambios posterior", () => {
    const own: Record<string, SecFact[]> = {
      Assets: [fact(null, "2026-09-30", 900 * M, filed)],
      Patrimonio: [fact(null, "2026-09-30", 400 * M, filed), fact(null, "2026-09-30", 950 * M, "2027-10-30")],
    };
    expect(readUsPoint({ equity: { anyOf: ["Patrimonio"] } }, (concept) => own[concept] ?? [], "2026-09-30").equity).toBe(400);
  });
});

describe("isShareCount", () => {
  it("descarta una tapa con las acciones multiplicadas por mil", () => {
    // Hecla, junio de 2023: la tapa dice 617.339.547.000 y tenía 617 millones.
    expect(isShareCount(617_339_547_000)).toBe(false);
    expect(isShareCount(617_339_547)).toBe(true);
    // Nvidia, la que más tiene.
    expect(isShareCount(24_300_000_000)).toBe(true);
  });
});
