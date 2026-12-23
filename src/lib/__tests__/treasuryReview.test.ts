import { describe, expect, it } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import ignored from "@/data/treasury_review_ignored.json";
import fixture from "./fixtures/byma_sheets_2026-12-22.json";
import { buildBondCatalogItem, parseCatalogBondSpec } from "@/lib/catalogBuilder";
import {
  compareCatalogDates,
  compareWithNeighbors,
  draftFromSheet,
  familyFromName,
  findNewTreasuryBonds,
  maturityFromName,
  parseBymaSheet,
  tickerMatchesMaturity,
  type SheetsBySymbol,
} from "@/lib/treasuryReview";
import type { BondCatalogItem } from "@/types/turbonos";

const catalog = (catalogFile as unknown as { bonds: BondCatalogItem[] }).bonds;
const sheets = fixture.sheets as SheetsBySymbol;
const today = "2026-12-22";
const review = (without: string[], source = sheets) =>
  findNewTreasuryBonds({ sheets: source, catalog: catalog.filter((b) => !without.includes(b.ticker)), ignored, today });

describe("revisión de bonos nuevos del Tesoro", () => {
  it("con el catálogo completo no hay novedades: ni especies en dólares, ni BOPREAL, ni ignorados", () => {
    expect(review([])).toEqual([]);
  });

  it("encuentra los tres bonos nuevos de la licitación del 11/12/2026, una vez cada uno", () => {
    const found = review(["S16A7", "S31G7", "D30N7"]);
    expect(found.map((f) => f.draft.ticker)).toEqual(["D30N7", "S16A7", "S31G7"]);
    expect(found[2].symbols).toEqual(["S31G7", "SG7X"]);
    expect(found[2].draft).toEqual({
      ticker: "S31G7", name: "LECAP 31/08/2027", family: "FIXED", law: "ARG",
      issueDate: "2026-12-15", maturityDate: "2027-08-31", structure: "ZERO_COUPON", issueTem: null,
    });
  });

  it("completado con la TEM de corte oficial, el borrador da los mismos flujos que el catálogo", () => {
    // Resultado de la Secretaría de Finanzas: licitaciones del 26/11 y del 11/12/2026.
    const cut: Record<string, number> = { S16F7: 2.2, S16L7: 2.5, S16A7: 2.36, S31G7: 2.6 };
    for (const f of review(Object.keys(cut))) {
      const spec = parseCatalogBondSpec({ ...f.draft, issueTem: cut[f.draft.ticker] });
      if (!spec.ok) throw new Error(spec.error);
      const built = buildBondCatalogItem(spec.spec);
      if (!built.ok) throw new Error(built.errors.join(" | "));
      const ours = catalog.find((b) => b.ticker === f.draft.ticker)!;
      expect(built.bond.cashflows[0].date).toBe(ours.cashflows[0].date);
      expect(Math.abs(built.bond.cashflows[0].amount! - ours.cashflows[0].amount!), f.draft.ticker).toBeLessThan(0.011);
    }
  });

  it("un borrador sin completar no se puede dar de alta", () => {
    for (const f of review(["S31G7", "M10Y7", "TXMD8", "TMVE8", "TY30P"])) {
      expect(f.missing.length, f.draft.ticker).toBeGreaterThan(0);
      const spec = parseCatalogBondSpec(f.draft);
      if (spec.ok) expect(buildBondCatalogItem(spec.spec).ok, f.draft.ticker).toBe(false);
    }
  });

  it("reconoce la familia de cada bono del catálogo cuya denominación la dice", () => {
    // Dos títulos del canje de 2005 no nombran el ajuste: un caso así queda para completar a mano.
    const unnamed = catalog.filter((b) => b.type !== "BOPREAL" && familyFromName(sheets[b.ticker]!.name) === "").map((b) => b.ticker);
    expect(unnamed.sort()).toEqual(["CUAP", "PARP"]);
    for (const b of catalog) {
      const family = familyFromName(sheets[b.ticker]!.name);
      if (family !== "" && b.type !== "BOPREAL") expect(family, b.ticker).toBe(b.type);
    }
  });

  it("si la ficha se contradice, el vencimiento queda sin completar", () => {
    // TMF28: BYMA cargó 15/02/2028; la denominación y la Res. Conjunta 21/2026 dicen 25/02/2028.
    const [tmf28] = review(["TMF28"]);
    expect(tmf28.draft.maturityDate).toBe("");
    expect(tmf28.warnings.join()).toContain("BYMA se contradice");
    const wrongTicker = draftFromSheet(["S30G7"], sheets.S31G7!);
    expect(wrongTicker.draft.maturityDate).toBe("");
  });

  it("lee el vencimiento de la denominación y del ticker", () => {
    expect(maturityFromName("BONO CON VENCIMIENTO 30 DE JUNIO 2027")).toBe("2027-06-30");
    expect(maturityFromName("LETRA CON VTO. 30.11.2027")).toBe("2027-11-30");
    expect(maturityFromName("BONO CON VENCIMIENTO 31 DE JUNIO DE 2027")).toBeNull();
    expect(tickerMatchesMaturity("T31Y7", "2027-05-31")).toBe(true);
    expect(tickerMatchesMaturity("T31Y7", "2027-06-30")).toBe(false);
    expect(tickerMatchesMaturity("TZXD7", "2027-12-15")).toBeNull();
    for (const b of catalog) expect(tickerMatchesMaturity(b.ticker, b.maturityDate), b.ticker).not.toBe(false);
  });

  it("compara las fechas del catálogo con BYMA y dice cuándo el error es de la ficha", () => {
    const wrong = catalog.map((b) => (b.ticker === "S31G7" ? { ...b, maturityDate: "2027-08-30" } : b));
    const diffs = compareCatalogDates(wrong, sheets);
    expect(diffs).toContainEqual({ ticker: "S31G7", field: "maturityDate", catalog: "2027-08-30", byma: "2027-08-31", sheetInconsistent: false });
    expect(diffs).toContainEqual({ ticker: "TMF28", field: "maturityDate", catalog: "2028-02-25", byma: "2028-02-15", sheetInconsistent: true });
  });

  it("una respuesta sin formato es una falla, no un bono sin ficha", () => {
    expect(parseBymaSheet({ data: [] })).toBeNull();
    expect(() => parseBymaSheet({ error: "mantenimiento" })).toThrow();
  });

  it("compara la tasa con la recta entre los dos vecinos", () => {
    const at = (ticker: string, maturityDate: string, ratePct: number) => ({ ticker, maturityDate, ratePct });
    const family = [at("A", "2027-01-01", 30), at("B", "2027-01-11", 32), at("C", "2027-01-06", 33)];
    const c = compareWithNeighbors(family[2], family);
    expect(c.expectedPct).toBeCloseTo(31, 9);
    expect(c.diffBps).toBeCloseTo(200, 6);
    expect(compareWithNeighbors(family[1], family)).toMatchObject({ expectedPct: null, neighbors: ["C"] });
  });
});
