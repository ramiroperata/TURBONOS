import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import bondsCatalogData from "@/data/bonds_catalog.json";
import provincialesData from "@/data/provinciales_catalog.json";
import corporateData from "@/data/corporate_bonds_catalog.json";
import {
  buildBondCatalogItem,
  buildMissingTickersTemplate,
  cerBaseDateFor,
  parseCatalogBondSpec,
  archiveMatured,
  pruneExpiredBonds,
  serializeCatalogJson,
  serializeCorporateCatalog,
  specsFromPrimaryAuctionCall,
  upsertBondsIntoCatalog,
  type CatalogBondSpec,
} from "@/lib/catalogBuilder";
import { COUPON_TNA_MAX, validateAllCatalogs, validateBondCatalogItem } from "@/lib/catalogValidation";
import type {
  BondCatalogItem,
  BondsCatalogFile,
  CorporateBondItem,
  CorporateBondsFile,
  PrimaryAuctionCall,
  ProvincialBondItem,
} from "@/types/turbonos";

const catalog = bondsCatalogData as BondsCatalogFile;
const provinciales = provincialesData as ProvincialBondItem[];
const corporates = (corporateData as { bonds: CorporateBondItem[] }).bonds;

function build(spec: CatalogBondSpec, cerSeries?: Record<string, number>): BondCatalogItem {
  const r = buildBondCatalogItem(spec, cerSeries ? { cerSeries } : {});
  if (!r.ok) throw new Error(r.errors.join(" | "));
  return r.bond;
}

const lecapSpec: CatalogBondSpec = {
  ticker: "S30J7",
  name: "LECAP 30/06/2027",
  family: "FIXED",
  issueDate: "2027-01-15",
  maturityDate: "2027-06-30",
  structure: "ZERO_COUPON",
  issueTem: 2.5,
};

const usdStepSpec: CatalogBondSpec = {
  ticker: "GD30X",
  name: "Global de prueba 5% 2030",
  family: "HARD_DOLLAR",
  law: "NY",
  speciesD: "GD3XD",
  speciesC: "GD3XC",
  issueDate: "2027-01-09",
  maturityDate: "2030-01-09",
  structure: "COUPON_SCHEDULE",
  couponRateAnnual: 0.05,
  frequencyPerYear: 2,
  dayCount: "30/360",
  amortizationSchedule: [
    { date: "2028-07-09", amount: 25 },
    { date: "2029-01-09", amount: 25 },
    { date: "2029-07-09", amount: 25 },
    { date: "2030-01-09", amount: 25 },
  ],
};

describe("buildBondCatalogItem", () => {
  it("LECAP cero cupón: F = 100 · (1 + TEM)^(d/30) con días 30/360, como fija la resolución", () => {
    const r = buildBondCatalogItem(lecapSpec);
    if (!r.ok) throw new Error(r.errors.join(" | "));
    const F = Number((100 * Math.pow(1.025, 165 / 30)).toFixed(4)); // 5 meses y 15 días
    expect(r.bond.cashflows).toEqual([{ date: "2027-06-30", interest: Number((F - 100).toFixed(10)), amortization: 100, amount: F }]);
    expect(r.bond).toMatchObject({ type: "FIXED", subType: "LECAP", currency: "ARS", law: "ARG", dayCount: "ACT/365", priceUnit: 100 });
    expect(Object.keys(r.bond).slice(0, 8)).toEqual(["ticker", "name", "type", "subType", "currency", "law", "issueDate", "maturityDate"]);
    // El pago final cargado tiene prioridad sobre la TEM.
    const withF = build({ ...lecapSpec, finalPaymentPer100VN: 113.25 });
    expect(withF.cashflows[0].amount).toBe(113.25);
    expect(validateBondCatalogItem(r.bond)).toEqual([]);
  });

  it("CER cero cupón: cerBase = CER(emisión − 10 hábiles) salteando feriados", () => {
    // 05/04/2027 − 10 hábiles cruza el 24/03, Jueves y Viernes Santo y el 02/04 → 16/03 (contando solo fines de semana daría 22/03).
    expect(cerBaseDateFor("2027-04-05")).toBe("2027-03-16");
    const spec: CatalogBondSpec = {
      ticker: "X30N7",
      name: "LECER 30/11/2027",
      family: "CER",
      issueDate: "2027-04-05",
      maturityDate: "2027-11-30",
      structure: "ZERO_COUPON",
    };
    const series = { "2027-03-15": 990.1, "2027-03-16": 991.2345, "2027-03-22": 995.5 };
    const r = buildBondCatalogItem(spec, { cerSeries: series });
    if (!r.ok) throw new Error(r.errors.join(" | "));
    expect(r.bond.cerBase).toBe(991.2345);
    expect(r.cerBaseDate).toBe("2027-03-16");
    expect(r.bond.cerLagBusinessDays).toBe(10);
    expect(r.bond.cashflows).toEqual([{ date: "2027-11-30", realInterest: 0, realAmortization: 100, realAmount: 100 }]);
    // Sin cerBase ni serie: error explícito, nunca un valor inventado.
    const none = buildBondCatalogItem(spec);
    expect(none.ok).toBe(false);
    if (!none.ok) expect(none.errors[0]).toContain("falta cerBase");
    // Serie sin el dato exacto: error, no interpola.
    const gap = buildBondCatalogItem(spec, { cerSeries: { "2027-03-15": 990.1 } });
    expect(gap.ok).toBe(false);
  });

  it("cupones semestrales con amortización escalonada: Σ amortizaciones = 100 y residual encadenado", () => {
    const bond = build(usdStepSpec);
    expect(bond.cashflows.map((c) => c.date)).toEqual([
      "2027-07-09",
      "2028-01-09",
      "2028-07-09",
      "2029-01-09",
      "2029-07-09",
      "2030-01-09",
    ]);
    expect(bond.cashflows.reduce((a, c) => a + (c.amortization ?? 0), 0)).toBe(100);
    expect(bond.cashflows.map((c) => c.interest)).toEqual([2.5, 2.5, 2.5, 1.875, 1.25, 0.625]);
    expect(bond.cashflows.map((c) => c.residualBefore)).toEqual([100, 100, 100, 75, 50, 25]);
    expect(bond).toMatchObject({ tickerMEP: "GD3XD", tickerCCL: "GD3XC", law: "NY", couponTNA: 0.05, residualPct: 100, dayCount: "30/360" });
    expect(validateBondCatalogItem(bond)).toEqual([]);
  });

  it("rechaza amortizaciones que no suman 100 y vencimiento ≤ emisión", () => {
    const bad = buildBondCatalogItem({
      ...usdStepSpec,
      amortizationSchedule: [
        { date: "2029-07-09", amount: 50 },
        { date: "2030-01-09", amount: 49 },
      ],
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.join(" ")).toContain("tienen que sumar exactamente 100");
    const inverted = buildBondCatalogItem({ ...lecapSpec, maturityDate: "2027-01-15" });
    expect(inverted.ok).toBe(false);
    if (!inverted.ok) expect(inverted.errors.join(" ")).toContain("posterior a la emisión");
    const fraction = buildBondCatalogItem({ ...lecapSpec, issueTem: 0.025 });
    expect(fraction.ok).toBe(false);
  });

  it("upsert: duplicado rechazado sin force, reemplazado con force, alta en el bloque de su familia", () => {
    const lecap = build(lecapSpec);
    const first = upsertBondsIntoCatalog(catalog, [lecap]);
    expect(first.added).toEqual(["S30J7"]);
    expect(first.catalog._metadata?.totalBonds).toBe(catalog.bonds.length + 1);
    const idx = first.catalog.bonds.findIndex((b) => b.ticker === "S30J7");
    expect(first.catalog.bonds[idx - 1].ticker).toBe("T30J7");
    expect(first.catalog.bonds[idx + 1].type).toBe("FIXED");
    // Los existentes no se reordenan.
    expect(first.catalog.bonds.filter((b) => b.ticker !== "S30J7").map((b) => b.ticker)).toEqual(catalog.bonds.map((b) => b.ticker));

    const again = upsertBondsIntoCatalog(first.catalog, [lecap]);
    expect(again.skipped).toEqual(["S30J7"]);
    expect(again.added).toEqual([]);
    expect(again.catalog.bonds.length).toBe(first.catalog.bonds.length);

    const forced = upsertBondsIntoCatalog(first.catalog, [{ ...lecap, name: "LECAP 30/06/2027 (corregida)" }], { force: true, cutDate: "2027-01-16" });
    expect(forced.updated).toEqual(["S30J7"]);
    expect(forced.catalog.bonds[idx].name).toContain("corregida");
    expect(forced.catalog._metadata?.asOfDate).toBe("2027-01-16");

    // Una especie D/C repetida choca aunque el ticker sea nuevo.
    const clash = upsertBondsIntoCatalog(catalog, [{ ...build(usdStepSpec), tickerMEP: "GD30D" }]);
    expect(clash.skipped).toEqual(["GD30X"]);
  });

  it("los bonos generados pasan el validador de integridad del catálogo completo", () => {
    const cer = build(
      { ticker: "X30N7", name: "LECER 30/11/2027", family: "CER", issueDate: "2027-04-05", maturityDate: "2027-11-30", structure: "ZERO_COUPON" },
      { "2027-03-16": 991.2345 }
    );
    const tamar = build({ ticker: "M31G8", name: "Letra TAMAR + 3%", family: "TAMAR", issueDate: "2027-02-01", maturityDate: "2028-08-31", structure: "ZERO_COUPON", spreadTNA: 0.03 });
    const dl = build({ ticker: "D30S7", name: "LELINK 30/09/2027", family: "DOLLAR_LINKED", issueDate: "2027-02-01", maturityDate: "2027-09-30", structure: "ZERO_COUPON" });
    const res = upsertBondsIntoCatalog(catalog, [build(lecapSpec), cer, tamar, dl, build(usdStepSpec)]);
    expect(res.added).toHaveLength(5);
    const report = validateAllCatalogs({ sovereign: res.catalog.bonds, provincial: provinciales, corporate: corporates });
    expect(report.errors).toEqual([]);
    expect(tamar).toMatchObject({ compounding: "MONTHLY_TEM_CAPITALIZED", tamarLagBusinessDays: 10, dayCount: "30/360" });
    expect(dl.cashflows).toEqual([{ date: "2027-09-30", usdAmount: 100 }]);
  });
});

describe("specsFromPrimaryAuctionCall", () => {
  const call: PrimaryAuctionCall = {
    schemaVersion: 1,
    title: "Licitación de prueba",
    auctionDate: "2027-01-12",
    settlementDate: "2027-01-15",
    primaryCommissionPct: 0,
    items: [
      { id: "a", label: "T30J7", mode: "REOPENING", entryType: "CASH", family: "FIXED", reopeningTicker: "T30J7", bidInputMode: "RATE", bidValue: 2.3 },
      { id: "b", label: "S30J7", mode: "NEW_ISSUE", entryType: "CASH", family: "FIXED", maturityDate: "2027-06-30", finalPaymentPer100VN: 113.4, bidInputMode: "RATE", bidValue: 2.4 },
      { id: "c", label: "Nueva LECER noviembre", mode: "NEW_ISSUE", entryType: "CASH", family: "CER", maturityDate: "2027-11-30", cerBase: 950.5, bidInputMode: "RATE", bidValue: 1 },
      { id: "d", label: "M31G8", mode: "NEW_ISSUE", entryType: "CASH", family: "TAMAR", maturityDate: "2028-08-31", tamarSpreadTNA: 4, bidInputMode: "RATE", bidValue: 30 },
    ],
  };

  it("toma solo NEW_ISSUE, ignora REOPENING y respeta unidades del llamado", () => {
    const specs = specsFromPrimaryAuctionCall(call);
    expect(specs.map((s) => s.ticker)).toEqual(["S30J7", "", "M31G8"]);
    expect(specs.every((s) => s.issueDate === "2027-01-15")).toBe(true);
    const [lecap, cer, tamar] = specs;
    expect(lecap.structure === "ZERO_COUPON" && lecap.finalPaymentPer100VN).toBe(113.4);
    expect(cer.cerBase).toBe(950.5);
    expect(tamar.spreadTNA).toBe(0.04);
    expect(build(lecap).cashflows[0].amount).toBe(113.4);
    // Sin ticker asignado no se da de alta: hay que completarlo.
    const pending = buildBondCatalogItem(cer);
    expect(pending.ok).toBe(false);
    if (!pending.ok) expect(pending.errors[0]).toContain("ticker inválido o pendiente");
    expect(build({ ...cer, ticker: "X30N7" }).cerBase).toBe(950.5);
  });
});

describe("pruneExpiredBonds", () => {
  it("borde exacto: 30 días se conserva, 31 se saca", () => {
    const lecap = build({ ...lecapSpec, maturityDate: "2027-06-30", issueTem: 2.5 }); // 30/06/2027 es hábil
    const file: BondsCatalogFile = { _metadata: { totalBonds: 1 }, bonds: [lecap] };
    expect(pruneExpiredBonds(file, "2027-07-30", 30).pruned).toEqual([]);
    const out = pruneExpiredBonds(file, "2027-07-31", 30);
    // Sale entero, con sus flujos, y archivarlo dos veces no lo repite.
    expect(out.pruned).toEqual([lecap]);
    const archived = archiveMatured({ bonds: [], corporate: [] }, out.pruned);
    expect(archiveMatured(archived, out.pruned)).toEqual({ bonds: [lecap], corporate: [] });
    expect(out.catalog._metadata?.totalBonds).toBe(0);
    // El último pago se mide en fecha Following (30/05/2027 domingo → 31/05).
    const sunday = build({ ...lecapSpec, ticker: "S30Y7", maturityDate: "2027-05-30" });
    expect(pruneExpiredBonds({ bonds: [sunday] }, "2027-06-30", 30).pruned).toEqual([]);
    expect(pruneExpiredBonds({ bonds: [sunday] }, "2027-07-01", 30).pruned).toEqual([sunday]);
  });
});

describe("plantilla, lectura de specs y formato de archivos", () => {
  it("plantilla limpia para los tickers sin catalogar (sin datos inventados)", () => {
    const t = buildMissingTickersTemplate(["s31o7", { ticker: "TZXO8" }, "S31O7", "bad ticker"]);
    expect(t.bonds.map((b) => b.ticker)).toEqual(["S31O7", "TZXO8"]);
    expect(t.bonds[0]).toMatchObject({ name: "", family: "", issueDate: "", maturityDate: "", finalPaymentPer100VN: null });
    // Cargada tal cual, el alta la rechaza hasta completarla.
    const parsed = parseCatalogBondSpec(t.bonds[0]);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(buildBondCatalogItem(parsed.spec).ok).toBe(false);
  });

  it("parseCatalogBondSpec reconstruye un spec con cronograma", () => {
    const parsed = parseCatalogBondSpec(JSON.parse(JSON.stringify(usdStepSpec)));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(build(parsed.spec)).toEqual(build(usdStepSpec));
  });

  it("serializar los catálogos actuales reproduce los archivos byte a byte (diffs limpios)", () => {
    const dir = path.resolve(import.meta.dirname, "../../data");
    const read = (f: string) => fs.readFileSync(path.join(dir, f), "utf8");
    expect(serializeCatalogJson(catalog)).toBe(read("bonds_catalog.json"));
    expect(serializeCatalogJson(provinciales)).toBe(read("provinciales_catalog.json"));
    expect(serializeCorporateCatalog(corporateData as CorporateBondsFile)).toBe(
      read("corporate_bonds_catalog.json")
    );
  });
});

describe("techo defensivo de couponTNA (decimal, no % como issueTem)", () => {
  it("couponRateAnnual 5 (en %) se rechaza con mensaje de unidad; 0.05 y 0 pasan", () => {
    const bad = buildBondCatalogItem({ ...usdStepSpec, couponRateAnnual: 5 } as CatalogBondSpec);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.join(" ")).toMatch(/decimal \(0\.05 = 5,00% TNA\).*porcentaje/);
    expect(buildBondCatalogItem({ ...usdStepSpec, couponRateAnnual: 1 } as CatalogBondSpec).ok).toBe(false);
    expect(buildBondCatalogItem({ ...usdStepSpec, couponRateAnnual: -0.01 } as CatalogBondSpec).ok).toBe(false);
    expect(buildBondCatalogItem({ ...usdStepSpec, couponRateAnnual: 0.05 } as CatalogBondSpec).ok).toBe(true);
    expect(buildBondCatalogItem({ ...usdStepSpec, couponRateAnnual: 0 } as CatalogBondSpec).ok).toBe(true);
  });

  it("EXPLICIT_FLOWS: couponTNA 5 se rechaza (antes no se validaba)", () => {
    const flows = build(usdStepSpec).cashflows;
    const spec = {
      ...usdStepSpec,
      structure: "EXPLICIT_FLOWS",
      couponTNA: 5,
      flows,
    } as unknown as CatalogBondSpec;
    const r = buildBondCatalogItem(spec);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(" ")).toMatch(/couponTNA = 5 va en decimal/);
    expect(buildBondCatalogItem({ ...spec, couponTNA: 0.05 } as CatalogBondSpec).ok).toBe(true);
  });

  it("catálogo existente: todos los couponTNA bajo el techo; un 5 cargado a mano se detecta", () => {
    for (const b of catalog.bonds) {
      if (b.couponTNA !== undefined) expect(b.couponTNA).toBeLessThan(COUPON_TNA_MAX);
    }
    const ao27 = catalog.bonds.find((b) => b.ticker === "AO27");
    expect(ao27).toBeDefined();
    if (!ao27) return;
    expect(validateBondCatalogItem(ao27)).toEqual([]);
    expect(validateBondCatalogItem({ ...ao27, couponTNA: 6 }).join(" ")).toMatch(/AO27: couponTNA = 6 va en decimal/);
  });
});
