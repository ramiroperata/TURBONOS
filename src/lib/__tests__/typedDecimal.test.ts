import { describe, expect, it } from "vitest";
import { typedDecimal } from "@/lib/format";

describe("typedDecimal", () => {
  it("con miles, el punto que separa de a tres no es un decimal", () => {
    const read = (raw: string) => Number(typedDecimal(raw, true));
    expect(["31.000", "1.850.000", "1.234.567,89", "31.000,"].map(read)).toEqual([31_000, 1_850_000, 1_234_567.89, 31_000]);
    expect(["64.95", "64,95", "0.125", "1.5", "1405", "1234.567", "12,500"].map(read)).toEqual([64.95, 64.95, 0.125, 1.5, 1405, 1234.567, 12.5]);
    expect(Number.isNaN(read("1.850.0"))).toBe(true);
  });

  it("sin miles, el punto siempre es decimal", () => {
    expect(["31.000", "2,5"].map((raw) => Number(typedDecimal(raw)))).toEqual([31, 2.5]);
  });
});
