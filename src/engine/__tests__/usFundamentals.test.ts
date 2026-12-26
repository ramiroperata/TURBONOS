import { describe, expect, it } from "vitest";
import { balanceAt, trailingYear, type SecFact } from "@/engine/equity/usFundamentals";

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
