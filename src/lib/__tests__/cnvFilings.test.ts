import { describe, expect, it } from "vitest";
import corporate from "@/data/corporate_bonds_catalog.json";
import financials from "@/data/credit/issuer_financials.json";
import { CREDIT_ISSUERS } from "@/data/credit/issuers";
import { FILING_ISSUES, buildIssuerCredit, type IssuerFinancialsFile } from "@/engine/issuerCredit";
import {
  checkAcrossQuarters,
  dateFilings,
  pairSeparateFilings,
  parseCnvAmount,
  parseCnvIssuerPage,
  parseCnvRows,
  pickFilings,
  readCnvIssuerPage,
  toDraftFiling,
  unitToMillions,
  type CnvFilingRef,
  type DraftFiling,
} from "@/lib/cnvFilings";

const NO_EQUITY_DATA = {
  capital: null, minorityInterest: null, netIncome: null, eps: null, operatingCashFlow: null, investingCashFlow: null, financingCashFlow: null,
};

const row = (filed: string, detail: string, id: string) =>
  `<tr class="x"><td>${filed} 11:33</td><td>${detail} - ESTADOS CONTABLES - NIIF</td><td> ${id} </td>` +
  `<td><a href="https://aif2.cnv.gov.ar/presentations/publicview/abc-${id}">ver</a>` +
  `<a href="/SitioWeb/Reportes/EstadosContables?presentacionId=${id}&amp;cucnv=30775">bajar</a></td></tr>`;
const detail = (basis: string, close: string) => `NORMA CONTABLE: NIIF - TIPO BALANCE: ${basis} - PERIODICIDAD: 3 - FECHA CIERRE: ${close}`;

describe("página de la empresa en la CNV", () => {
  it("lee fecha, tipo y enlace de cada balance, también en el formato viejo sin espacios", () => {
    const refs = parseCnvIssuerPage(
      row("4 nov. 2026", detail("CONSOLIDADO", "2026-09-30"), "3590001") +
        row("5 nov. 2025", "TIPO BALANCE:INDIVIDUAL - PERIODICIDAD:3 - FECHA CIERRE:2025-09-30", "3437575")
    );
    expect(refs.map((r) => [r.closeISO, r.basis, r.filedISO])).toEqual([
      ["2026-09-30", "CONSOLIDADO", "2026-11-04"],
      ["2025-09-30", "INDIVIDUAL", "2025-11-05"],
    ]);
    expect(refs[0].url).toBe("https://aif2.cnv.gov.ar/presentations/publicview/abc-3590001");
  });

  it("corrige una fecha de cierre que no es fin de trimestre", () => {
    const [ref] = parseCnvIssuerPage(row("12 nov. 2026", detail("CONSOLIDADO", "2026-11-12"), "3591000"));
    expect([ref.closeISO, ref.dateFixed]).toEqual(["2026-09-30", true]);
  });

  it("uno sin fecha ni tipo es el consolidado solo si el mismo día se presentó el individual", () => {
    const loose = row("8 may. 2026", "", "3520984");
    expect(parseCnvIssuerPage(loose)).toEqual([]);
    const refs = pickFilings(parseCnvIssuerPage(loose + row("8 may. 2026", detail("INDIVIDUAL", "2026-03-31"), "3521000")));
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({ id: "3520984", basis: "CONSOLIDADO", closeISO: "2026-03-31", inferred: true });
  });
});

describe("elección de balances", () => {
  const ref = (closeISO: string, basis: CnvFilingRef["basis"], id: string): CnvFilingRef => ({
    id, cnvId: "1", closeISO, basis, filedISO: "2026-12-01", url: "", dateFixed: false,
  });

  it("prefiere el consolidado y, entre iguales, el último presentado", () => {
    const picked = pickFilings([ref("2026-09-30", "INDIVIDUAL", "9"), ref("2026-09-30", "CONSOLIDADO", "5"), ref("2026-09-30", "CONSOLIDADO", "7")]);
    expect(picked.map((r) => r.id)).toEqual(["7"]);
  });

  it("deja afuera un individual suelto entre dos consolidados", () => {
    const picked = pickFilings([ref("2026-03-31", "CONSOLIDADO", "1"), ref("2026-06-30", "INDIVIDUAL", "2"), ref("2026-09-30", "CONSOLIDADO", "3")]);
    expect(picked.map((r) => r.id)).toEqual(["1", "3"]);
  });

  it("a cada consolidado le corresponde el último individual del mismo cierre", () => {
    const refs = [ref("2026-06-30", "INDIVIDUAL", "2"), ref("2026-09-30", "CONSOLIDADO", "7"), ref("2026-09-30", "INDIVIDUAL", "8"), ref("2026-09-30", "INDIVIDUAL", "9")];
    expect(Array.from(pairSeparateFilings(refs, pickFilings(refs)), ([id, r]) => [id, r.id])).toEqual([["7", "9"]]);
  });
});

describe("importes", () => {
  it.each([
    [" 3595.00", 3595],
    ["4.149.54000", 4149540],
    ["955.781.66800", 955781668],
    ["1.234.567,89", 1234567.89],
    ["1,234,567.89", 1234567.89],
    ["(2.500.000)", -2500000],
    ["12,5", 12.5],
    ["1.234", 1234],
    ["-", null],
    ["", null],
  ])("lee %s", (raw, value) => expect(parseCnvAmount(raw)).toBe(value));

  it("lo que no se puede leer sin adivinar es NaN", () => expect(parseCnvAmount("12.34.5")).toBeNaN());

  it("reconoce la unidad por el tamaño del activo", () => {
    expect(unitToMillions(5_000_000, 1000)).toBe(1);
    expect(unitToMillions(5_000_000_000, 1000)).toBe(1e-3);
    expect(unitToMillions(5_000_000_000_000, 1000)).toBe(1e-6);
    expect(() => unitToMillions(10, 1000)).toThrow();
  });
});

describe("una planilla con el formulario dos veces", () => {
  const form = (assets: number, equity: number, minority: string, ebitda: number): Array<[string, unknown]> => [
    ["Nro", "Monto"],
    ["1122500", 10],
    ["1999999", assets],
    ["2211300", minority],
    ["2299999", equity],
    ["2399999", assets - equity],
    ["8000004", ebitda],
  ];

  it("si es el mismo balance, vale el último", () => {
    const { values, separate } = parseCnvRows([...form(1000, 400, "5", 70), ...form(1000, 400, "5", 90)]);
    expect(values.ebitda).toBe(90);
    expect(separate).toBeUndefined();
  });

  it("si son dos balances, el que separa a los terceros es el consolidado y el otro, el individual", () => {
    const [group, own] = [form(1000, 400, "5", 70), form(900, 396, "-", 60)];
    for (const rows of [[...group, ...own], [...own, ...group]]) {
      const { values, separate } = parseCnvRows(rows);
      expect(values).toMatchObject({ assets: 1000, equity: 400, minorityInterest: 5 });
      expect(separate).toMatchObject({ assets: 900, equity: 396 });
    }
  });
});

describe("controles", () => {
  const draft = (closeISO: string, over: Partial<DraftFiling> = {}): DraftFiling => ({
    closeISO, basis: "CONSOLIDADO", filingId: "1", filedISO: closeISO, url: "", fxClose: 1000, fxAverage: 1000, assets: 1e6, equity: 4e5,
    cash: 1, investments: 1, debtShort: 1e5, debtLong: 2e5, revenue: 1, operatingResult: 100, ebitda: 150, financeCosts: 1, depreciation: 50, ...over,
  });

  it("descarta una deuda que se cae y vuelve en un solo trimestre", () => {
    const [, middle] = checkAcrossQuarters(
      [draft("2025-12-31"), draft("2026-03-31", { debtShort: 100, debtLong: 200 }), draft("2026-06-30", { operatingResult: 200, ebitda: 300, depreciation: 100 })],
      12
    );
    expect([middle.debtShort, middle.debtLong, middle.issues]).toEqual([null, null, ["deuda-dudosa"]]);
  });

  it("no duda de una deuda que se leyó del balance", () => {
    const [, middle] = checkAcrossQuarters(
      [draft("2025-12-31"), draft("2026-03-31", { debtShort: 1, debtLong: 0, issues: ["leido-del-balance"] }), draft("2026-06-30", { operatingResult: 200, ebitda: 300, depreciation: 100 })],
      12
    );
    expect([middle.debtShort, middle.issues]).toEqual([1, ["leido-del-balance"]]);
  });

  it("descarta un EBITDA acumulado que repite las amortizaciones del trimestre anterior", () => {
    const [, second] = checkAcrossQuarters([draft("2026-03-31"), draft("2026-06-30", { operatingResult: 200, ebitda: 250 })], 12);
    expect([second.ebitda, second.issues]).toEqual([null, ["ebitda-dudoso"]]);
  });

  it("descarta un EBITDA que quedó copiado del trimestre anterior", () => {
    const [, second] = checkAcrossQuarters([draft("2026-03-31", { ebitda: 150 }), draft("2026-06-30", { operatingResult: 100, ebitda: 150, depreciation: 80 })], 12);
    expect([second.ebitda, second.issues]).toEqual([null, ["ebitda-dudoso"]]);
  });

  it("un EBITDA en cero es un campo sin completar, y un costo con signo positivo no se usa", () => {
    const statement = {
      unreadable: false,
      lines: {},
      values: {
        assets: 1e6, liabilities: 6e5, equity: 4e5, liabilitiesAndEquity: 1e6, cash: 1, investments: null, debtShort: 1, debtLong: 1,
        revenue: 1, operatingResult: 1, ebitda: 0, financeCosts: 20, depreciation: 0, ...NO_EQUITY_DATA,
      },
    };
    const ref: CnvFilingRef = { id: "1", cnvId: "1", closeISO: "2026-09-30", basis: "CONSOLIDADO", filedISO: "2026-11-01", url: "", dateFixed: false };
    const out = toDraftFiling(ref, statement, { fxClose: 1000, fxAverage: 1000 });
    expect([out.ebitda, out.financeCosts, out.investments, out.issues]).toEqual([null, null, null, ["costos-netos"]]);
  });
});

describe("balances guardados", () => {
  const file = financials as unknown as IssuerFinancialsFile;
  const credits = CREDIT_ISSUERS.map((i) => buildIssuerCredit(i, file.issuers[i.name] ?? [], file.ipc));

  it("todo emisor con una ON en el catálogo tiene su ficha, con el mismo sector", () => {
    for (const { issuer, sector } of corporate.bonds) {
      expect(CREDIT_ISSUERS.find((i) => i.name === issuer)?.sector, `Falta ${issuer} en src/data/credit/issuers.ts`).toBe(sector);
    }
  });

  it("cada balance tiene fuente, cierre de trimestre y activo mayor que el patrimonio", () => {
    for (const { issuer, points } of credits) {
      expect(points.length, issuer.name).toBeGreaterThan(0);
      expect(new Set(points.map((p) => p.closeISO)).size, issuer.name).toBe(points.length);
      for (const { filing } of points) {
        expect(filing.url, issuer.name).toMatch(/^https:\/\/(aif2|www)\.cnv\.gov\.ar\//);
        expect(filing.closeISO).toMatch(/-(03-31|06-30|09-30|12-31)$/);
        expect(filing.filedISO > filing.closeISO, `${issuer.name} ${filing.closeISO}`).toBe(true);
        expect(filing.assets).toBeGreaterThan(filing.equity);
        for (const issue of filing.issues ?? []) expect(FILING_ISSUES).toHaveProperty(issue);
      }
    }
  });

  it("coincide con lo que publicaron las empresas al 30/9/2026", () => {
    const at = (name: string) => credits.find((c) => c.issuer.name === name)!.points.find((p) => p.closeISO === "2026-09-30")!;
    // Loma Negra informa 1,00x; Central Puerto, préstamos por $1.033.852 millones en su 6-K.
    expect(at("Loma Negra").netDebtToEbitda!).toBeCloseTo(1, 1);
    expect(at("Central Puerto").filing.debtShort! + at("Central Puerto").filing.debtLong!).toBeCloseTo(1033852.2, 0);
  });
});

describe("balances que la CNV lista sin fecha de cierre", () => {
  const ref = (over: Partial<CnvFilingRef>): CnvFilingRef => ({ id: "1", cnvId: "30775", closeISO: "2022-12-31", filedISO: "2023-03-10", basis: "CONSOLIDADO", url: "u", inferred: false, dateFixed: false, ...over });
  const undated = (id: string, closeISO: string, assets: number) => ({ id, cnvId: "30775", filedISO: "2023-05-10", url: "u", closeISO, assets });

  it("van aparte de los identificados", () => {
    const { refs, undated: loose } = readCnvIssuerPage(row("10 mar. 2023", detail("CONSOLIDADO", "2022-12-31"), "3000001") + row("10 may. 2023", "PERIODICIDAD: 3", "3000002"));
    expect(refs.map((r) => r.closeISO)).toEqual(["2022-12-31"]);
    expect(loose.map((r) => [r.id, r.filedISO])).toEqual([["3000002", "2023-05-10"]]);
  });

  it("del mismo cierre, el de más activo es el consolidado", () => {
    const dated = dateFilings([undated("a", "2023-03-31", 80), undated("b", "2023-03-31", 100)], [ref({})]);
    expect(dated.map((d) => [d.id, d.basis, d.inferred])).toEqual([["a", "INDIVIDUAL", true], ["b", "CONSOLIDADO", true]]);
  });

  it("no pisan un cierre que ya está, y la que no consolida sigue individual", () => {
    expect(dateFilings([undated("a", "2022-12-31", 80)], [ref({})])).toEqual([]);
    expect(dateFilings([undated("a", "2023-03-31", 80)], [ref({ basis: "INDIVIDUAL" })])[0].basis).toBe("INDIVIDUAL");
  });
});
