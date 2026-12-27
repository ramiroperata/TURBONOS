import { describe, expect, it } from "vitest";
import { COMPARABLE_TABLES, keepAmounts, sortForView } from "@/components/equity/comparablesSpec";
import { COMPARABILITY_NOTES } from "@/data/equity/comparability_notes";
import { buildBankMetrics, returnOnEquityPct } from "@/engine/equity/bankMetrics";
import { buildCapitalStructure } from "@/engine/equity/capitalStructure";
import {
  buildComparables,
  comparableSectors,
  medianMetric,
  NO_CCL,
  sortComparables,
  type ComparableCompany,
  type ComparableRow,
} from "@/engine/equity/comparables";
import { companyResults } from "@/engine/equity/companyResults";
import { netDebtToEbitda, yearGrowthPct } from "@/engine/equity/fundamentals";
import { computeMultiples, MULTIPLE_GAPS } from "@/engine/equity/multiples";
import { stockListing } from "@/lib/equity/catalog";
import { isCovered } from "@/lib/equity/companies";
import { companyDataOf } from "@/lib/equity/companyData";
import { comparablesResponse } from "@/lib/equity/comparables";
import { fundamentalsOf } from "@/lib/equity/fundamentals";

const CCL = 1757;
/** Un precio cualquiera, distinto para cada papel: lo que se prueba es que la cuenta sea la misma, no el valor. */
const priceOf = (symbol: string) => 1000 + symbol.charCodeAt(0) * 10 + symbol.charCodeAt(1);
const { companies, bankSystem, sources } = comparablesResponse();
const quotes = new Map(companies.map((c) => [c.symbol, { priceArs: priceOf(c.symbol), priceISO: "2026-12-24" }]));
const rows = buildComparables(companies, quotes, CCL);
const row = (symbol: string) => rows.find((r) => r.symbol === symbol)!;
const of = (group: ComparableRow["group"]) => rows.filter((r) => r.group === group);

describe("cobertura", () => {
  it("están todas las acciones que se pueden valuar, cada una en un solo grupo", () => {
    expect(companies.every((c) => isCovered("stocks", c.symbol))).toBe(true);
    expect(rows).toHaveLength(23);
    expect([of("no_financieras").length, of("bancos").length, of("otras").length]).toEqual([15, 5, 3]);
    expect(of("otras").map((r) => r.symbol).sort()).toEqual(["BYMA", "CRES", "IRSA"]);
    expect([sources.filings, sources.ipc, sources.bank].every(Boolean)).toBe(true);
  });

  it("manda poco: el último balance y el de un año antes", () => {
    for (const { accounts } of companies) expect(accounts.points.length).toBeLessThanOrEqual(2);
    expect(JSON.stringify(comparablesResponse()).length).toBeLessThan(80_000);
  });
});

describe("los números son los de la ficha", () => {
  it.each(companies.map((c) => c.symbol))("%s", (symbol) => {
    const { model, nominalValue } = stockListing(symbol)!;
    const full = fundamentalsOf(symbol)!;
    const structure = buildCapitalStructure(full, { model, nominalValue: nominalValue! }, { priceArs: priceOf(symbol), priceISO: "2026-12-24", ccl: CCL })!;
    const { metrics, structure: own } = row(symbol);
    expect(own).toEqual(structure);
    expect([metrics.pe.value, metrics.pb.value, metrics.evEbitda.value]).toEqual([structure.multiples.pe.value, structure.multiples.pb.value, structure.multiples.evEbitda.value]);
    expect(metrics.roe.value).toBe(returnOnEquityPct(full));
    expect(metrics.revenueGrowth.value).toBe(yearGrowthPct(full, "revenue"));
    expect(metrics.roa.value).toBe(buildBankMetrics(full)?.roaPct ?? null);
    const margin = companyResults(full, model).find((r) => r.key === "margin");
    if (margin?.label === "Margen de EBITDA" && model === "no_financiera") expect(metrics.ebitdaMargin.value).toBe(margin.now);
    const leverage = companyDataOf({ list: "stocks", symbol }).credit?.latest?.netDebtToEbitda ?? null;
    if (model === "no_financiera") expect(metrics.netDebtToEbitda.value?.toFixed(8)).toBe(leverage?.toFixed(8));
  });

  it("todo lo que falta dice por qué, y todo múltiplo tiene la fecha y el enlace de su balance", () => {
    for (const { metrics, structure, symbol } of rows) {
      for (const [key, { value, why }] of Object.entries(metrics)) expect([symbol, key, (value === null) === (why !== null)]).toEqual([symbol, key, true]);
      expect(structure.closeISO).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(structure.filingUrl).toMatch(/^https:\/\//);
    }
  });
});

describe("lo que no se compara", () => {
  it("un banco, una inmobiliaria y BYMA nunca reciben EV/EBITDA, margen ni deuda sobre EBITDA", () => {
    for (const { metrics } of [...of("bancos"), ...of("otras")]) {
      expect([metrics.evEbitda.value, metrics.ebitdaMargin.value, metrics.netDebtToEbitda.value]).toEqual([null, null, null]);
    }
    for (const { metrics } of of("bancos")) expect(metrics.enterpriseValue.value).toBeNull();
  });

  it("la mora y el ROA son solo de los bancos, y el sistema es del mismo mes", () => {
    for (const { metrics } of of("bancos")) expect(metrics.arrears.value).not.toBeNull();
    for (const { metrics } of [...of("no_financieras"), ...of("otras")]) expect([metrics.arrears.value, metrics.roa.value]).toEqual([null, null]);
    const months = new Set(companies.flatMap((c) => c.bank?.month ?? []));
    expect(months.size === 1 ? bankSystem?.month : null).toBe(months.size === 1 ? [...months][0] : null);
  });

  it("si la empresa cambió de moneda, el motivo es ese", () => {
    const { metrics } = row("CEPU");
    expect([metrics.revenueGrowth.value, metrics.roe.value]).toEqual([null, null]);
    expect(metrics.roe.why).toContain("cuentas en dólares");
  });

  it("sin precio quedan los números del balance, y sin CCL los tamaños en dólares no salen", () => {
    const noPrice = buildComparables(companies, new Map(), CCL).find((r) => r.symbol === "TRAN")!;
    expect([noPrice.metrics.marketCap.value, noPrice.metrics.pe.value, noPrice.metrics.pe.why]).toEqual([null, null, "Falta el precio, la cantidad de acciones o el tipo de cambio."]);
    expect(noPrice.metrics.roe.value).toBe(row("TRAN").metrics.roe.value);
    const noCcl = buildComparables(companies, quotes, null);
    const tran = noCcl.find((r) => r.symbol === "TRAN")!;
    expect([tran.metrics.marketCap.value, tran.metrics.marketCap.why, tran.metrics.pe.value]).toEqual([null, "Falta el dólar CCL.", row("TRAN").metrics.pe.value]);
    // La que lleva sus cuentas en dólares necesita el CCL también para el múltiplo.
    const ypf = noCcl.find((r) => r.symbol === "YPFD")!.metrics;
    expect([ypf.pe.value, ypf.pe.why, ypf.enterpriseValue.why]).toEqual([null, NO_CCL, NO_CCL]);
  });
});

describe("cuando falta un número, el motivo es el que corresponde", () => {
  /** Una fila con el último balance cambiado, y el de un año antes si hace falta. */
  const withLatest = (symbol: string, latest: Partial<ComparableRow["accounts"]["points"][number]>, before: typeof latest = {}) => {
    const company = companies.find((c) => c.symbol === symbol)!;
    const points = company.accounts.points.map((p) => ({ ...p, ...(p.closeISO === company.accounts.latest!.closeISO ? latest : before) }));
    return buildComparables([{ ...company, accounts: { ...company.accounts, points, latest: points.at(-1)! } }], quotes, CCL)[0].metrics;
  };

  it("faltan las ventas y hay EBITDA", () => {
    expect(withLatest("TRAN", { revenue: null }).ebitdaMargin.why).toBe("Faltan las ventas de algún balance de los últimos 12 meses.");
  });

  it("el patrimonio es negativo, no falta un balance", () => {
    const { roe, pb } = withLatest("TRAN", { equityOwners: -10 }, { equityOwners: -5 });
    expect([roe.value, roe.why, pb.why]).toEqual([null, MULTIPLE_GAPS["patrimonio-negativo"], MULTIPLE_GAPS["patrimonio-negativo"]]);
  });

  it("a una inmobiliaria le falta la deuda, no es que el valor empresa no se le aplique", () => {
    const { enterpriseValue, netDebtToEv, evEbitda } = withLatest("IRSA", { netDebt: null });
    expect([enterpriseValue.why, netDebtToEv.why, evEbitda.why]).toEqual([MULTIPLE_GAPS["sin-deuda"], MULTIPLE_GAPS["sin-deuda"], MULTIPLE_GAPS["no-aplica-inmobiliaria"]]);
  });

  it("con más caja neta que valor de mercado no hay EV/EBITDA: uno negativo sería el más bajo de la tabla", () => {
    const { enterpriseValue, evEbitda, netDebtToEv } = withLatest("TRAN", { netDebt: -1e9 });
    expect(enterpriseValue.value).toBeLessThan(0);
    expect([evEbitda.value, evEbitda.why, netDebtToEv.why]).toEqual([null, MULTIPLE_GAPS["empresa-negativo"], MULTIPLE_GAPS["empresa-negativo"]]);
  });
});

const fake = (symbol: string, pe: number | null, over: { base?: "ARS" | "USD"; roe?: number | null; sector?: string } = {}) =>
  ({
    symbol,
    sector: over.sector ?? "Energía",
    structure: { base: over.base ?? "ARS" },
    metrics: { ...row("TRAN").metrics, pe: { value: pe, why: pe === null ? "Pérdida." : null }, roe: { value: over.roe ?? 10, why: null } },
  }) as ComparableRow;

describe("mediana", () => {
  it("deja afuera a las que no tienen el dato y dice cuántas entran", () => {
    expect(medianMetric([fake("A", 4), fake("B", null), fake("C", 6), fake("D", 20)], "pe")).toEqual({ value: 6, why: null, count: 3 });
    expect(medianMetric([fake("A", 4), fake("B", null), fake("C", 6)], "pe")).toMatchObject({ value: null, count: 2 });
  });

  it("no mezcla lo real con lo que está en dólares, ni saca mediana de tamaños", () => {
    const pesos = [fake("A", 4, { roe: 5 }), fake("B", 5, { roe: 7 }), fake("C", 6, { roe: 9 })];
    expect(medianMetric(pesos, "roe").value).toBe(7);
    const mixed = [...pesos, fake("D", 7, { base: "USD" })];
    expect(medianMetric(mixed, "roe").value).toBeNull();
    expect(medianMetric(mixed, "pe").value).toBe(5.5);
    expect(medianMetric(pesos, "marketCap").value).toBeNull();
  });
});

describe("orden y sectores", () => {
  const sample = [fake("B", 6), fake("C", null), fake("A", 6), fake("D", 2)];
  const order = (desc: boolean) => sortComparables(sample, { key: "pe", desc }).map((r) => r.symbol).join("");

  it("las que no tienen el dato van al final en los dos sentidos", () => {
    expect([order(true), order(false)]).toEqual(["ABDC", "DABC"]);
    expect(sortComparables(sample, { key: "symbol", desc: true }).map((r) => r.symbol).join("")).toBe("DCBA");
  });

  it("por fecha del balance, y a igual fecha por código", () => {
    const closed = (symbol: string, closeISO: string) => ({ symbol, structure: { closeISO } }) as ComparableRow;
    const filed = [closed("B", "2026-09-30"), closed("C", "2026-06-30"), closed("A", "2026-09-30")];
    const byClose = (desc: boolean) => sortComparables(filed, { key: "closeISO", desc }).map((r) => r.symbol).join("");
    expect([byClose(true), byClose(false)]).toEqual(["ABC", "CAB"]);
  });

  it("solo se ofrecen los sectores con tres empresas o más", () => {
    expect(comparableSectors(of("no_financieras"))).toEqual([
      { sector: "Servicios públicos", count: 6 },
      { sector: "Energía", count: 3 },
      { sector: "Materiales", count: 3 },
    ]);
  });
});

/** Para que la prueba de arriba no pase por no tener qué comparar. */
it("los balances traen el año anterior de casi todas", () => {
  const withPast = (companies as ComparableCompany[]).filter((c) => netDebtToEbitda(c.accounts.latest) !== null || c.model !== "no_financiera");
  expect(withPast.length).toBeGreaterThan(18);
});

describe("textos y orden de la pantalla", () => {
  it("en el celular ordena una columna que se ve", () => {
    const spec = COMPARABLE_TABLES.find((t) => t.group === "bancos")!;
    expect(sortForView(spec, "mora", { key: "marketCap", desc: true })).toEqual({ key: "arrears", desc: true });
    expect(sortForView(spec, "rentabilidad", { key: "roa", desc: false })).toEqual({ key: "roa", desc: false });
    expect(sortForView(spec, "mora", { key: "symbol", desc: false })).toEqual({ key: "symbol", desc: false });
  });

  it("un importe no se parte entre renglones", () => {
    expect(keepAmounts("valen US$ 2.236 M y $ 1,52 billones, de 12 meses")).toBe("valen US$\u00a02.236\u00a0M y $\u00a01,52\u00a0billones, de 12 meses");
  });
});

describe("lo que distorsiona un múltiplo", () => {
  it("la nota de cada empresa es de su último balance: si entró uno nuevo, hay que releerla", () => {
    for (const [symbol, { text, source, closeISO }] of Object.entries(COMPARABILITY_NOTES)) {
      const { note, structure } = row(symbol);
      expect([symbol, closeISO]).toEqual([symbol, structure.closeISO]);
      expect(note).toEqual({ text, source });
      expect(source).toMatch(/hojas? \d/);
    }
  });

  it("sin EV/EBITDA si más de la mitad del valor empresa son participaciones que el EBITDA no incluye", () => {
    for (const symbol of ["TXAR", "COME"]) {
      const { metrics, structure } = buildComparables(companies, new Map([[symbol, { priceArs: symbol === "TXAR" ? 704 : 39, priceISO: "2026-12-24" }]]), CCL).find((r) => r.symbol === symbol)!;
      expect(structure.enterpriseValue).toBeGreaterThan(0);
      expect([metrics.evEbitda.value, metrics.evEbitda.why]).toEqual([null, MULTIPLE_GAPS.participaciones]);
      expect(metrics.netDebtToEbitda.value).not.toBeNull();
    }
    const inputs = { model: "no_financiera", marketCap: 100, netIncomeOwners: 10, equityOwners: 80, minorityInterest: 0, netDebt: 0, ebitda: 20 } as const;
    expect(computeMultiples({ ...inputs, associates: 40 }).evEbitda.value).toBe(5);
    expect(computeMultiples({ ...inputs, associates: 60 }).evEbitda).toMatchObject({ value: null, gap: "participaciones" });
  });
});
