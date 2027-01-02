import { describe, expect, it } from "vitest";
import bondsData from "@/data/bonds_catalog.json";
import corporateData from "@/data/corporate_bonds_catalog.json";
import { allocationBars, tagHoldings, UNCLASSIFIED } from "@/engine/portfolio/allocation";
import { DOLLAR_LINK, dollarLink } from "@/engine/portfolio/dollarLink";
import { allocationReference } from "@/lib/portfolio/allocationReference";
import type { BookHolding, HoldingClass } from "@/types/portfolio";
import type { BondCatalogItem } from "@/types/turbonos";

const CATALOG = bondsData.bonds as unknown as BondCatalogItem[];
const REF = allocationReference(CATALOG, "2027-01-04", new Set(["Ahorro"]));
const holding = (holdingClass: HoldingClass, symbol: string, extra: Partial<BookHolding> = {}) =>
  ({ key: `${holdingClass}:${symbol}`, holdingClass, symbol, name: symbol, familyLabel: holdingClass, species: null, currency: "ARS", valueArs: 100, valueUsd: 0.1, maturityDate: null, ...extra }) as BookHolding;
const labelOf = (...args: Parameters<typeof holding>) => dollarLink(holding(...args), REF)?.label;

describe("a qué dólar está atada cada tenencia", () => {
  it("bonos: oficial, MEP, CCL o ninguno, según el contrato", () => {
    const labels = Object.fromEntries(["D31M7", "TMVE8", "AL30", "AO27", "BPOA8", "GD30", "S29E7", "TX28"].map((s) => [s, labelOf("bond", s)]));
    expect(labels).toEqual({
      D31M7: DOLLAR_LINK.official,
      TMVE8: DOLLAR_LINK.officialOrTamar,
      AL30: DOLLAR_LINK.mep,
      AO27: DOLLAR_LINK.mep,
      BPOA8: DOLLAR_LINK.mep,
      GD30: DOLLAR_LINK.ccl,
      S29E7: DOLLAR_LINK.pesos,
      TX28: DOLLAR_LINK.pesos,
    });
  });

  it("la especie que se compró no cambia el dólar en que paga", () => {
    expect(labelOf("bond", "AL30", { species: "ccl" })).toBe(DOLLAR_LINK.mep);
    expect(labelOf("bond", "GD30", { species: "mep" })).toBe(DOLLAR_LINK.ccl);
  });

  it("todos los bonos del catálogo tienen respuesta", () => {
    for (const b of CATALOG) expect(labelOf("bond", b.ticker), b.ticker).toBeDefined();
  });

  it("las ONs van según dónde pagan, no según su ley", () => {
    // YM39O y YM43O son las dos de YPF y de ley argentina: una paga en Nueva York y la otra en el país.
    expect([labelOf("on", "YMCXO"), labelOf("on", "YM39O"), labelOf("on", "YM43O")]).toEqual([DOLLAR_LINK.ccl, DOLLAR_LINK.ccl, DOLLAR_LINK.mep]);
    const unknown = corporateData.bonds.filter((b) => labelOf("on", b.ticker) === DOLLAR_LINK.unknown).map((b) => b.ticker);
    expect(unknown).toEqual(["LOC5O"]);
    expect(labelOf("on", "ZZZ9O")).toBe(DOLLAR_LINK.unknown);
  });

  it("un bono provincial en dólares va sin dato aunque sea de ley Nueva York", () => {
    const ref = { ...REF, bonds: new Map([["BA37D", { type: "HARD_DOLLAR", law: "NY", subType: "PROVINCIAL" } as const]]) };
    expect(dollarLink(holding("bond", "BA37D"), ref)?.label).toBe(DOLLAR_LINK.unknown);
    expect(labelOf("other", "CO2D7")).toBe(DOLLAR_LINK.official);
  });

  it("el CEDEAR sigue al CCL por su precio, aparte de lo contractual", () => {
    expect(labelOf("cedear", "AAPL")).toBe(DOLLAR_LINK.cclByPrice);
    expect(DOLLAR_LINK.cclByPrice).not.toBe(DOLLAR_LINK.ccl);
  });

  it("los dólares en efectivo se separan por cuenta", () => {
    expect(labelOf("cash", "Dólares MEP", { currency: "USD", cashCurrency: "USD_MEP" })).toBe(DOLLAR_LINK.mep);
    expect(labelOf("cash", "Dólares cable", { currency: "USD", cashCurrency: "USD_CCL" })).toBe(DOLLAR_LINK.ccl);
    expect(labelOf("cash", "Dólares en el exterior", { currency: "USD", cashCurrency: "USD_EXT" })).toBe(DOLLAR_LINK.ccl);
  });

  it("un fondo solo tiene respuesta si es de mercado de dinero en pesos", () => {
    expect([labelOf("fci", "Ahorro"), labelOf("fci", "Mixto"), labelOf("fci", "Renta USD", { currency: "USD" })]).toEqual([DOLLAR_LINK.pesos, DOLLAR_LINK.funds, DOLLAR_LINK.unknown]);
  });

  it("lo que no tiene dato va al final, pese lo que pese", () => {
    const rows = tagHoldings([holding("on", "LOC5O", { valueArs: 900 }), holding("other", "ZZZ", { valueArs: 950 }), holding("bond", "AL30")], REF);
    expect(allocationBars(rows, "dolar").map((b) => b.label)).toEqual([DOLLAR_LINK.mep, DOLLAR_LINK.unknown, UNCLASSIFIED]);
  });
});
