import { describe, expect, it } from "vitest";
import {
  clearEquityParams,
  readEquityPlace,
  redirectInsiders,
  sectionOfSymbol,
  writeEquityPlace,
} from "@/components/equity/equityLocation";

const read = (query: string) => readEquityPlace(new URLSearchParams(query));

describe("enlaces de Acciones", () => {
  it("lee la sección y el papel, y lo escribe igual", () => {
    expect(read("view=equity")).toEqual({ section: "panel", symbol: null });
    expect(read("view=equity&sec=dolar&papel=GGAL")).toEqual({ section: "dolar", symbol: "GGAL" });
    expect(read("view=equity&sec=fundamentales&papel=YPFD")).toEqual({ section: "fundamentales", symbol: "YPFD" });
    const params = new URLSearchParams("view=equity&sec=insiders");
    writeEquityPlace(params, { section: "cedears", symbol: "AAPL" });
    expect(params.toString()).toBe("view=equity&sec=cedears&papel=AAPL");
    writeEquityPlace(params, { section: "panel", symbol: null });
    expect(params.toString()).toBe("view=equity");
  });

  it("un papel abre en su lista, aunque el enlace diga otra", () => {
    expect(read("view=equity&papel=AAPL")).toEqual({ section: "cedears", symbol: "AAPL" });
    expect(read("view=equity&sec=cedears&papel=ggal")).toEqual({ section: "panel", symbol: "GGAL" });
    expect(read("view=equity&sec=fundamentales&papel=AAPL")).toEqual({ section: "cedears", symbol: "AAPL" });
    expect(sectionOfSymbol("YPFD")).toBe("panel");
    expect(sectionOfSymbol("SPY")).toBe("cedears");
  });

  it("en el buscador y en estrategias se abre un papel de cualquiera de las dos listas sin salir", () => {
    for (const sec of ["buscador", "estrategias"] as const) {
      for (const symbol of ["GGAL", "AAPL"]) {
        expect(read(`view=equity&sec=${sec}&papel=${symbol}`)).toEqual({ section: sec, symbol });
      }
    }
  });

  it("ignora lo que no existe", () => {
    expect(read("view=equity&sec=otra&papel=NOEXISTE")).toEqual({ section: "panel", symbol: null });
    expect(read("view=equity&sec=cedears&papel=")).toEqual({ section: "cedears", symbol: null });
    expect(sectionOfSymbol("toString")).toBeNull();
  });

  it("los enlaces viejos de Insiders siguen andando", () => {
    const params = new URLSearchParams("view=insiders");
    expect(redirectInsiders(params)).toBe(true);
    expect(params.toString()).toBe("view=equity&sec=insiders");
    expect(redirectInsiders(new URLSearchParams("view=macro"))).toBe(false);
  });

  it("al salir de la vista no deja rastros en la dirección", () => {
    const params = new URLSearchParams("view=equity&sec=cedears&papel=AAPL");
    clearEquityParams(params);
    expect(params.toString()).toBe("view=equity");
  });
});
