import { describe, expect, it } from "vitest";
import { sectionOfSymbol } from "@/components/equity/equityLocation";
import { MACRO_SECTIONS } from "@/components/macro/sections";
import { MACRO_CATALOG } from "@/data/macro/catalog";
import { STOCKS_WITH_ADR } from "@/lib/equity/catalog";
import { equitySearchItems } from "@/lib/equity/search";
import { searchPalette } from "@/lib/paletteSearch";

const BONDS = [
  { label: "TMF27", subtitle: "Bono dual del Tesoro TAMAR", keywords: "TMF27 DUAL" },
  { label: "AL30", subtitle: "Bonar 2030", keywords: "AL30 HARD_DOLLAR" },
  { label: "AL30C", subtitle: "Bonar 2030 cable", keywords: "AL30 HARD_DOLLAR" },
];
const OPTIONS = [
  ...BONDS,
  ...MACRO_SECTIONS.map((s) => ({ label: s.label, subtitle: s.desc, keywords: `macro ${s.keywords}` })),
  ...MACRO_CATALOG.map((d) => ({ label: d.label, subtitle: d.definition, keywords: `macro serie ${d.group}` })),
];
const labels = (query: string) => searchPalette(OPTIONS, query, 20).map((o) => o.label);

describe("buscador", () => {
  it("encuentra lo que más se busca, sin importar el orden, los acentos ni las mayúsculas", () => {
    for (const query of ["CCL", "mep", "brecha", "canje", "caución", "riesgo país", "EMBI", "ipc", "reservas netas", "rem"]) {
      expect(labels(query).length, query).toBeGreaterThan(0);
    }
    expect(labels("dólar futuro")).toContain("Futuros contra el techo de la banda");
    expect(labels("FUTURO DOLAR")).toEqual(labels("dólar futuro"));
  });

  it("pone primero lo que coincide en el nombre", () => {
    expect(labels("tamar")[0]).toBe("TAMAR de bancos privados");
    expect(labels("tamar")).toContain("TMF27");
    expect(labels("riesgo")[0]).toMatch(/^Riesgo país/);
  });

  it("un ticker sigue saliendo primero, en el orden de la lista", () => {
    expect(labels("al30").slice(0, 2)).toEqual(["AL30", "AL30C"]);
  });

  it("si falta una palabra no coincide, y vacío no trae nada", () => {
    expect(labels("dólar zzz")).toEqual([]);
    expect(labels("   ")).toEqual([]);
    expect(searchPalette(OPTIONS, "a", 3)).toHaveLength(3);
  });
});

describe("buscador de acciones y CEDEARs", () => {
  const papers = equitySearchItems().map((p) => ({ label: p.symbol, subtitle: p.name, keywords: p.keywords }));
  const find = (query: string) => searchPalette([...BONDS, ...papers], query, 20).map((o) => o.label);

  it("encuentra un papel por código, por empresa y por el símbolo del ADR", () => {
    expect(find("ggal")[0]).toBe("GGAL");
    expect(find("ypf")[0]).toBe("YPFD");
    expect(find("banco macro")).toContain("BMA");
    expect(find("apple")[0]).toBe("AAPL");
    for (const { ticker, adr } of STOCKS_WITH_ADR) expect(find(adr!.symbol), ticker).toContain(ticker);
  });

  it("cada papel del buscador abre una sección que existe", () => {
    for (const { symbol, section } of equitySearchItems()) expect(sectionOfSymbol(symbol), symbol).toBe(section);
  });
});
