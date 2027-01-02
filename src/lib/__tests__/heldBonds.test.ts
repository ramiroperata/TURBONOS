import { describe, expect, it } from "vitest";
import bondsCatalog from "@/data/bonds_catalog.json";
import corporateCatalog from "@/data/corporate_bonds_catalog.json";
import { heldAmong, heldBondsOf, heldInText, heldText } from "@/lib/portfolio/heldBonds";
import type { BookHolding } from "@/types/portfolio";
import type { BondCatalogItem } from "@/types/turbonos";

const bonds = [...bondsCatalog.bonds, ...corporateCatalog.bonds] as unknown as BondCatalogItem[];
const holding = (symbol: string, species: BookHolding["species"], quantity: number) => ({ symbol, species, quantity }) as BookHolding;
const held = heldBondsOf(
  [holding("AL30", "ars", 10_000), holding("AL30", "mep", 5_000), holding("GD35", "ccl", 300), holding("TX28", "ars", 0), holding("GGAL", null, 10)],
  bonds
);
const names = (rows: ReturnType<typeof heldAmong>) => rows.map((h) => h.ticker);

describe("lo que Estrategias marca como en cartera", () => {
  it("reconoce el bono por el código de cualquiera de sus especies, y suma lo que hay de cada una", () => {
    expect(names(heldAmong(held, ["AL30D", "AL30C", "GD30"]))).toEqual(["AL30"]);
    expect(held.get("GD35D")?.ticker).toBe("GD35");
    expect(heldText(held.get("AL30C")!)).toBe("AL30: 10.000 VN en pesos y 5.000 VN en D");
  });

  it("no marca lo que ya se vendió ni lo que no es un bono", () => {
    expect(held.has("TX28")).toBe(false);
    expect(held.has("GGAL")).toBe(false);
  });

  it("marca los papeles que nombra una señal, también con barra o signo menos pegado", () => {
    expect(names(heldInText(held, "Tramo largo (GD35/AL35, GD41)"))).toEqual(["GD35"]);
    expect(names(heldInText(held, "AL30−GD30 45 pb · AL35−GD35 20 pb"))).toEqual(["AL30", "GD35"]);
    expect(heldInText(held, "AL300 y XGD35 no existen")).toEqual([]);
  });

  it("ningún código del catálogo es una palabra de las señales ni nombra a dos papeles", () => {
    const owner = new Map<string, string>();
    for (const b of bonds) {
      for (const code of [b.ticker, b.tickerMEP, b.tickerCCL]) {
        if (!code) continue;
        expect(owner.get(code) ?? b.ticker).toBe(b.ticker);
        owner.set(code, b.ticker);
      }
    }
    for (const word of ["CER", "DL", "ARG", "NY", "TEA", "TIR", "MEP", "EMBI", "REM", "BOPREAL", "BYMA", "C", "D"]) expect(owner.has(word)).toBe(false);
  });
});
