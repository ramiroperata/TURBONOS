import { describe, expect, it } from "vitest";
import corporateData from "@/data/corporate_bonds_catalog.json";
import { formatIndicator, indicator } from "@/components/credit/indicators";
import { findIssuerCredit } from "@/components/credit/issuerCredits";
import { STOCK_LISTINGS } from "@/lib/equity/catalog";
import { hasCompanyData, insiderCodeOf, isCoveredStock, issuerOf, paperOfIssuer } from "@/lib/equity/companies";
import { COMPANY_PAPERS, companyDataOf } from "@/lib/equity/companyData";
import { fundamentalsOf } from "@/lib/equity/fundamentals";

const ISSUERS = [...new Set(corporateData.bonds.map((b) => b.issuer))];

describe("la empresa detrás de cada papel", () => {
  it("de la ON se llega a la acción y de la acción a la ON", () => {
    const papers = Object.fromEntries(ISSUERS.flatMap((name) => (paperOfIssuer(name) ? [[name, paperOfIssuer(name)!.symbol]] : [])));
    expect(papers).toMatchObject({ YPF: "YPFD", "Banco Macro": "BMA" });
    expect(Object.values(papers).sort()).toEqual(["BMA", "CEPU", "CRES", "EDN", "IRSA", "LOMA", "PAMP", "TECO2", "TGSU2", "VIST", "YPFD"]);
    for (const name of Object.keys(papers)) {
      const { list, symbol } = paperOfIssuer(name)!;
      expect(issuerOf(list, symbol)?.name).toBe(name);
    }
  });

  it("el código de insiders es el de Nueva York: AGRO es Agrometal acá y Adecoagro allá", () => {
    expect(insiderCodeOf("stocks", "YPFD")).toBe("YPF");
    expect(insiderCodeOf("stocks", "AGRO")).toBeNull();
    expect(insiderCodeOf("cedears", "ADGO")).toBe("AGRO");
    expect(insiderCodeOf("cedears", "AAPL")).toBeNull();
  });

  it("se sabe qué acciones se pueden valuar sin leer los balances, y coincide con los balances", () => {
    for (const { ticker, nominalValue } of STOCK_LISTINGS) {
      expect([ticker, isCoveredStock("stocks", ticker)]).toEqual([ticker, nominalValue !== null && fundamentalsOf(ticker)?.latest != null]);
    }
  });
});

describe("datos de la ficha", () => {
  it("los indicadores de deuda son los mismos de la ficha del emisor", () => {
    for (const name of ["YPF", "Pampa Energía", "Telecom Argentina"].filter((n) => ISSUERS.includes(n))) {
      const { credit } = companyDataOf(paperOfIssuer(name)!);
      const sheet = findIssuerCredit(name)!;
      const key = indicator("netDebtToEbitda");
      expect(formatIndicator(credit!, credit!.latest, key)).toBe(formatIndicator(sheet, sheet.latest, key));
      expect(credit!.latest).toEqual(sheet.latest);
    }
  });

  it("un banco sin balances cargados trae igual la mora, y un CEDEAR de un emisor, su deuda", () => {
    expect(companyDataOf({ list: "stocks", symbol: "BHIP" })).toMatchObject({ fundamentals: null, credit: null, bank: { name: "Banco Hipotecario S.A." } });
    const vist = companyDataOf({ list: "cedears", symbol: "VIST" });
    expect(vist.fundamentals).toBeNull();
    expect(vist.credit?.latest?.debt).toBeGreaterThan(0);
  });

  it("hay una respuesta por cada papel que la pide, y pesa poco", () => {
    const answered = new Set(COMPANY_PAPERS.map((p) => p.symbol));
    expect(STOCK_LISTINGS.every((s) => hasCompanyData("stocks", s.ticker) && answered.has(s.ticker))).toBe(true);
    expect(answered.has("VIST")).toBe(true);
    for (const paper of COMPANY_PAPERS) expect(JSON.stringify(companyDataOf(paper)).length).toBeLessThan(40_000);
  });
});
