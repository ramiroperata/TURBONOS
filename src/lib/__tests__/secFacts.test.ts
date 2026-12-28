import { describe, expect, it } from "vitest";
import { companyFactsUrl, filingUrl, joinCompanyFacts, parseCompanyFacts, parseDocuments, periodicFilings } from "@/lib/equity/secFacts";

const row = (end: string, accn: string, filed: string, form = "10-Q", val = 1) => ({ end, val, accn, filed, form });
const factsOf = (assets: unknown[], dei: Record<string, unknown> = {}) =>
  parseCompanyFacts({ cik: 7, entityName: "ABC INC", facts: { dei, "us-gaap": { Assets: { units: { USD: assets } } } } });

describe("datos de la SEC", () => {
  it("arma las direcciones con el número completo", () => {
    expect(companyFactsUrl(320193)).toBe("https://data.sec.gov/api/xbrl/companyfacts/CIK0000320193.json");
    expect(filingUrl(320193, "0000320193-26-000001", "aapl.htm")).toBe("https://www.sec.gov/Archives/edgar/data/320193/000032019326000001/aapl.htm");
    expect(filingUrl(320193, "0000320193-26-000001", undefined)).toMatch(/0000320193-26-000001-index\.htm$/);
  });

  it("lee por etiqueta y unidad, y saltea las filas rotas", () => {
    const facts = factsOf([row("2026-09-30", "a", "2026-10-30"), { end: "ayer", val: 1, filed: "2026-10-30" }, { end: "2026-09-30", val: "x", filed: "2026-10-30" }], {
      EntityCommonStockSharesOutstanding: { units: { shares: [row("2026-10-20", "a", "2026-10-30", "10-Q", 5e6)] } },
    });
    expect(facts.read("Assets")).toEqual([{ start: null, end: "2026-09-30", value: 1, accession: "a", form: "10-Q", filedISO: "2026-10-30" }]);
    expect(facts.read("EntityCommonStockSharesOutstanding", "shares")).toHaveLength(1);
    expect(facts.read("NoExiste")).toEqual([]);
  });

  it("deja afuera la convocatoria a la asamblea, que redondea el resultado", () => {
    expect(factsOf([row("2026-09-30", "a", "2026-10-30", "10-K", 1260), row("2026-09-30", "b", "2027-04-30", "DEF 14A", 1300)]).read("Assets").map((f) => f.value)).toEqual([1260]);
  });

  it("junta las presentaciones hechas con dos números", () => {
    const [now, before] = [factsOf([row("2026-09-30", "a", "2026-10-30")]), factsOf([row("2025-12-31", "k", "2026-02-10", "10-K")])];
    expect(periodicFilings(joinCompanyFacts([now, before])).map((f) => f.closeISO)).toEqual(["2025-12-31", "2026-09-30"]);
  });

  it("una respuesta sin normas de EE.UU. es un error, no una empresa vacía", () => {
    expect(() => parseCompanyFacts({ facts: { "ifrs-full": {} } })).toThrow("normas de EE.UU.");
    expect(() => periodicFilings(factsOf([row("2026-09-30", "a", "2026-10-30", "8-K")]))).toThrow("ningún 10-Q ni 10-K");
  });

  it("el cierre de cada presentación es el último que informa, sin correcciones", () => {
    const filings = periodicFilings(
      factsOf([
        row("2025-12-31", "q3", "2026-10-30"),
        row("2026-09-30", "q3", "2026-10-30"),
        row("2026-09-30", "q3a", "2026-11-20", "10-Q/A"),
        row("2025-12-31", "k", "2026-02-10", "10-K"),
      ])
    );
    expect(filings.map((f) => [f.closeISO, f.accession])).toEqual([["2025-12-31", "k"], ["2026-09-30", "q3"]]);
  });

  it("empareja cada presentación con su documento", () => {
    expect(parseDocuments({ filings: { recent: { accessionNumber: ["a", "b"], primaryDocument: ["a.htm"] } } })).toEqual(new Map([["a", "a.htm"], ["b", ""]]));
    expect(parseDocuments(null).size).toBe(0);
  });
});
