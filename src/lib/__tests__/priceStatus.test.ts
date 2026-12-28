import { describe, expect, it } from "vitest";
import { emptyPricesText, priceStatus } from "@/lib/priceStatus";

const at = (hasPrices: boolean, hasError: boolean, fromCache = false) => priceStatus({ hasPrices, hasError, fromCache });

describe("priceStatus", () => {
  it("separa lo que todavía no llegó de lo que falló", () => {
    expect(at(false, false)).toBe("loading");
    expect(at(false, true)).toBe("down");
  });

  it("con precios de antes, un error o el respaldo son un atraso, no una caída", () => {
    expect(at(true, false)).toBe("live");
    expect(at(true, true)).toBe("stale");
    expect(at(true, false, true)).toBe("stale");
  });

  it("solo dice que falta el dato cuando los precios llegaron", () => {
    const empty = "Sin cotizaciones válidas";
    expect(emptyPricesText("loading", empty)).toBe("Cargando precios…");
    expect(emptyPricesText("down", empty)).toMatch(/no respondió/);
    expect(emptyPricesText("live", empty)).toBe(empty);
    expect(emptyPricesText("stale", empty)).toBe(empty);
  });
});
