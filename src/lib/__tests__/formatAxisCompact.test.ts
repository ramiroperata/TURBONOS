import { describe, expect, it } from "vitest";
import { formatAxisCompact } from "@/lib/format";

describe("formatAxisCompact", () => {
  it("0, NaN e Infinity", () => {
    expect(formatAxisCompact(0)).toBe("0");
    expect(formatAxisCompact(-0)).toBe("0");
    expect(formatAxisCompact(0.3)).toBe("0");
    expect(formatAxisCompact(-0.4, { prefix: "$" })).toBe("$0");
    expect(formatAxisCompact(Number.NaN)).toBe("—");
    expect(formatAxisCompact(Number.POSITIVE_INFINITY)).toBe("—");
    expect(formatAxisCompact(Number.NEGATIVE_INFINITY)).toBe("—");
  });

  it("menos de mil: entero redondeado", () => {
    expect(formatAxisCompact(999)).toBe("999");
    expect(formatAxisCompact(12.6)).toBe("13");
    expect(formatAxisCompact(-250, { prefix: "US$" })).toBe("-US$250");
  });

  it("una escala por rango, coma decimal y sin ceros sobrantes", () => {
    expect(formatAxisCompact(1_000)).toBe("1 k");
    expect(formatAxisCompact(1_500)).toBe("1,5 k");
    expect(formatAxisCompact(-1_500)).toBe("-1,5 k");
    expect(formatAxisCompact(12_000_000)).toBe("12 M");
    expect(formatAxisCompact(12_500_000)).toBe("12,5 M");
    expect(formatAxisCompact(150_000_000_000)).toBe("150 MM");
    expect(formatAxisCompact(2_500_000_000_000)).toBe("2,5 B");
    expect(formatAxisCompact(5_000_000_000_000_000)).toBe("5.000 B");
  });

  it("promueve a la escala siguiente en el borde de redondeo", () => {
    expect(formatAxisCompact(999.6)).toBe("1 k");
    expect(formatAxisCompact(999_950)).toBe("1 M");
    expect(formatAxisCompact(999_990)).toBe("1 M");
    expect(formatAxisCompact(999_990)).not.toContain("1000");
    expect(formatAxisCompact(999_999_999)).toBe("1 MM");
    expect(formatAxisCompact(999_999_999_999)).toBe("1 B");
  });

  it("nunca duplica escalas", () => {
    for (const v of [150_000_000_000, 1_234_567_890, 45_000_000]) {
      expect(formatAxisCompact(v)).not.toMatch(/k M|M M|\d{4,}k/);
    }
  });

  it("prefijo, sufijo y decimales", () => {
    expect(formatAxisCompact(1_234_567, { prefix: "$" })).toBe("$1,2 M");
    expect(formatAxisCompact(1_234_567, { decimals: 2 })).toBe("1,23 M");
    expect(formatAxisCompact(1_234_567, { decimals: 0 })).toBe("1 M");
    expect(formatAxisCompact(2_500, { suffix: " VN" })).toBe("2,5 k VN");
  });
});
