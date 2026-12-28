import { describe, expect, it } from "vitest";
import { allocationBars, type AllocationReference, tagHoldings } from "@/engine/portfolio/allocation";
import { compareTargets, isFullyAssigned, isOverAssigned, knownLabels } from "@/engine/portfolio/targets";
import { createBackupPayload, mergeTargets, parseAndValidateBackup, serializeBackup } from "@/lib/portfolioBackup";
import { buildPortfolioReport, cellText, NO_DATA, printableSections, reportFileName, type PortfolioReportInput } from "@/lib/portfolio/portfolioReport";
import { reportSheets } from "@/lib/portfolio/reportSheets";
import { sanitizeTargets } from "@/lib/portfolio/targetsStorage";
import { readXlsx } from "@/lib/portfolio/xlsxTable";
import { sheetNames, writeXlsx } from "@/lib/xlsxWriter";
import type { BookHolding, PortfolioBook } from "@/types/portfolio";

const MEP = 1000;
const holding = (symbol: string, familyLabel: string, valueArs: number, extra: Partial<BookHolding> = {}): BookHolding =>
  ({
    key: symbol,
    holdingClass: "stock",
    symbol,
    name: symbol,
    familyLabel,
    species: null,
    currency: "ARS",
    quantity: 10,
    price: valueArs / 10,
    priceSource: "live",
    priceDate: null,
    valueArs,
    valueUsd: valueArs / MEP,
    weightPct: valueArs / 10_000,
    costArs: null,
    pnlArs: null,
    pnlArsPct: null,
    pnlUsd: null,
    maturityDate: null,
    ...extra,
  }) as BookHolding;

const REFERENCE: AllocationReference = { todayISO: "2026-12-23", bonds: new Map(), assets: () => null, corporates: () => null, provincials: () => null };
const HOLDINGS = [
  holding("GGAL", "Acciones", 600_000),
  holding("AAPL", "CEDEARs", 300_000, { holdingClass: "cedear", name: 'Apple & "Co" <Inc>' }),
  holding("ARS", "Efectivo", 100_000, { holdingClass: "cash", price: null }),
  holding("XYZ", "Acciones", 0, { price: null, priceSource: "missing", valueUsd: null, maturityDate: "2030-07-09" }),
];
const rows = tagHoldings(HOLDINGS, REFERENCE);
const bars = allocationBars(rows, "clase");

describe("objetivos de composición", () => {
  it("mide la diferencia en puntos y en plata, con los grupos que hoy no se tienen", () => {
    const { rows: compared, assignedPct, untargetedPct } = compareTargets(bars, { Acciones: 50, CEDEARs: 28, Fondos: 22 }, 5, MEP);
    const by = Object.fromEntries(compared.map((r) => [r.label, r]));
    expect(by.Acciones).toMatchObject({ gapPp: 10, moveArs: -100_000, moveUsd: -100, status: "over" });
    expect(by.CEDEARs.status).toBe("in_range");
    expect(by.Fondos).toMatchObject({ currentPct: 0, gapPp: -22, moveArs: 220_000, status: "under" });
    expect(by.Efectivo).toMatchObject({ targetPct: null, moveArs: null, status: "no_target" });
    expect(assignedPct).toBe(100);
    expect(untargetedPct).toBeCloseTo(10, 9);
  });

  it("con todo asignado, lo que falta y lo que sobra se compensan", () => {
    const { rows: compared } = compareTargets(bars, { Acciones: 33.3, CEDEARs: 33.3, Efectivo: 33.4 }, 1, MEP);
    expect(compared.reduce((s, r) => s + (r.moveArs ?? 0), 0)).toBeCloseTo(0, 6);
  });

  it("0 es un objetivo y sin MEP no hay monto en dólares", () => {
    const [stocks] = compareTargets(bars, { Acciones: 0 }, 5, null).rows;
    expect(stocks).toMatchObject({ targetPct: 0, moveArs: -600_000, moveUsd: null, status: "over" });
  });

  it("no acusa de más a una suma con redondeo", () => {
    const thirds = { a: 33.3, b: 33.3, c: 33.4 };
    expect(isOverAssigned(thirds)).toBe(false);
    expect(isFullyAssigned(thirds)).toBe(true);
    expect(isOverAssigned({ a: 60, b: 40.1 })).toBe(true);
  });

  it("ofrece los grupos con el mismo nombre con que se agrupa la cartera", () => {
    expect(knownLabels("clase")).toEqual(expect.arrayContaining(["Acciones", "CEDEARs", "Efectivo", "ONs", "Provinciales"]));
    expect(new Set(knownLabels("clase")).size).toBe(knownLabels("clase").length);
    expect(knownLabels("emisor")).toEqual([]);
  });

  it("descarta lo guardado que no se entiende y respeta lo propio al restaurar", () => {
    const clean = sanitizeTargets({ p1: { tolerancePp: 3, cuts: { clase: { Acciones: 40, Malo: 140, Peor: "x" }, otro: { a: 1 } } }, p2: { cuts: { clase: {} } }, p3: 7 });
    expect(clean).toEqual({ p1: { tolerancePp: 5, cuts: { clase: { Acciones: 40 } } } });
    const other = { p1: { tolerancePp: 1, cuts: { clase: { Bonos: 10 } } }, p9: { tolerancePp: 1, cuts: { moneda: { Dólares: 60 } } } };
    expect(mergeTargets(clean, other)).toEqual({ ...clean, p9: other.p9 });
    const parsed = parseAndValidateBackup(serializeBackup(createBackupPayload({ portfolioTrades: [], portfolioTargets: clean })));
    expect(parsed.ok && parsed.data.portfolioTargets).toEqual(clean);
  });
});

const input: PortfolioReportInput = {
  portfolioName: "Jubilación 2040",
  accountName: null,
  book: { dateISO: "2026-12-23", holdings: HOLDINGS, withoutPrice: ["XYZ"], withoutFx: [], investedArs: 0, cashResult: { ars: 0, usd: 0, missingFx: 0 }, totalUsd: 1000, ledger: { pendingIndexCashflows: [] }, fx: { mep: MEP, ccl: null, official: null } } as unknown as PortfolioBook,
  totalArs: 1_000_000,
  coveragePct: 87.5,
  health: {
    overallStatus: "warn",
    okCount: 0,
    warnCount: 1,
    errorCount: 0,
    indicators: [
      { id: "stale_prices", label: "Precios viejos", severity: "warn", summary: "XYZ", affectedIds: [] },
      { id: "negative_cash", label: "Caja", severity: "ok", summary: "Bien", affectedIds: [] },
    ],
  },
  isInvestedOnly: false,
  rows,
  plan: { tolerancePp: 5, cuts: { clase: { Acciones: 50 } } },
};

describe("informe de la cartera", () => {
  const report = buildPortfolioReport(input);
  const fact = (label: string) => report.facts.find((f) => f.label === label)?.value;

  it("lleva la fecha de corte, la cobertura y los avisos", () => {
    expect(fact("Fecha de corte")).toBe("2026-12-23");
    expect(fact("Valor con precio de mercado")).toBe(87.5);
    expect(fact("Activos sin precio")).toBe("XYZ");
    expect(report.warnings).toEqual(["Precios viejos: XYZ"]);
    expect(reportFileName(report)).toBe("turbonos-cartera-jubilacion-2040-2026-12-23");
  });

  it("avisa el pago que no se pudo sumar", () => {
    const ledger = { pendingIndexCashflows: [{ ticker: "TX28", date: "2026-11-09", nominalHeld: 1000, reason: "" }] } as unknown as PortfolioBook["ledger"];
    expect(buildPortfolioReport({ ...input, book: { ...input.book, ledger } }).warnings[0]).toMatch(/^Hay un pago sin sumar: TX28 del 09\/11\/2026\..*dan de menos\.$/);
  });

  it("lo que falta es sin dato, no cero", () => {
    expect(fact("Dólar CCL")).toBeNull();
    expect(fact("Resultado en pesos")).toBeNull();
    const [holdings] = report.sections;
    const unpriced = holdings.rows.find((r) => r[0] === "XYZ")!;
    const at = (header: string) => unpriced[holdings.columns.findIndex((c) => c.header === header)];
    expect([at("Precio"), at("Valor en pesos"), at("Peso")]).toEqual([null, null, null]);
    expect(cellText(null, "ars")).toBe(NO_DATA);
    expect(buildPortfolioReport({ ...input, totalArs: null }).facts.find((f) => f.label === "Patrimonio en USD MEP")?.value).toBeNull();
  });

  it("en papel van menos columnas y las filas siguen alineadas", () => {
    for (const s of printableSections(report)) for (const row of s.rows) expect(row).toHaveLength(s.columns.length);
    expect(printableSections(report).map((s) => s.name)).toEqual(["Tenencias", "Objetivos por clase", "Por clase", "Por vencimiento", "Por crédito", "Por moneda"]);
  });

  it("la planilla se vuelve a leer igual, con acentos, signos y fechas", async () => {
    const { sheets, problem } = await readXlsx(writeXlsx(reportSheets(report)));
    expect(problem).toBeNull();
    expect(sheets.map((s) => s.name)).toEqual(["Resumen", ...report.sections.map((s) => s.name)]);
    const cells = (name: string) => sheets.find((s) => s.name === name)!.table.rows.map((r) => (Array.isArray(r) ? r : r.cells));
    const flat = cells("Tenencias").flat();
    expect(flat).toContain('Apple & "Co" <Inc>');
    expect(flat).toContain("2030-07-09");
    expect(flat).toContain("600000");
    expect(flat).toContain(NO_DATA);
    expect(cells("Resumen").flat()).toContain("2026-12-23");
  });

  it("no repite nombres de hoja ni pasa de 31 letras", () => {
    expect(sheetNames(["A/B", "a b", "x".repeat(40), "x".repeat(40)])).toEqual(["A B", "a b 2", "x".repeat(31), `${"x".repeat(29)} 2`]);
  });
});
