import { describe, expect, it } from "vitest";
import corporateData from "@/data/corporate_bonds_catalog.json";
import historyAnchorsData from "@/data/history_anchors.json";
import remDefaultsData from "@/data/rem_defaults.json";
import { createGlobalFromRem, valuateBond } from "@/engine/dcfEngine";
import { computeCorporateBondsRows } from "@/engine/ecosystemEngine";
import { computeFlowRecordDates, resolveRecordDateLag } from "@/engine/couponCutEngine";
import { computePortfolioCashflowCalendar } from "@/engine/portfolioCashflowEngine";
import { buildCorporateBondItem, type CorporateBondSpec } from "@/lib/catalogBuilder";
import { validateAllCatalogs, validateCorporateEntry } from "@/lib/catalogValidation";
import {
  corporateBondsWithSchedule,
  corporateToBondCatalogItem,
  isCorporateMatured,
  listRetiredCorporates,
} from "@/lib/corporateBonds";
import type { BondCatalogItem, CorporateBondItem, CorporateBondsFile, MarketQuote, PortfolioPosition, RemDefaults } from "@/types/turbonos";

const corporates = (corporateData as { bonds: unknown[] }).bonds as CorporateBondItem[];
const rem = remDefaultsData as RemDefaults;
const globalScenario = createGlobalFromRem(rem);
const TODAY = "2026-12-21";

/** Últimos de data912 /live/arg_corp del 21/12/2026 (especie D, USD c/100 VN). */
const SNAPSHOT: Record<string, number> = {
  VSCXD: 98.45, MGCRD: 97.43, YM34D: 107.55, TTCAD: 104.35, VSCVD: 105.25, IRCPD: 102.4,
  TLCPD: 104.5, TTCDD: 105.75, PLC4D: 106.25, TSC4D: 100, TSC3D: 109.65, BACGD: 107.95,
  YMCXD: 109.45, MGCMD: 107.6, TLCMD: 111.5, VSCRD: 106, IRCFD: 51.41, ARC1D: 106.1, DNC7D: 95.24,
  YM44D: 99.4, YM43D: 99.15, YM42D: 102, YM39D: 110.5, YM38D: 103.75, YMCID: 94.98,
  YMCJD: 100.75, YFCJD: 102.7, TLCTD: 100, TLCWD: 96.9, PLC7D: 101.5, PLC5D: 106,
  PLC6D: 100.9, PLC2D: 103.45, PLC1D: 102.8, TTCED: 99.05, TTCBD: 103.65, TTC9D: 102,
  VSCUD: 105.35, VSCPD: 105.9, VSCTD: 98.6, MGCOD: 100.85, MGCTD: 100, MGCQD: 108.3,
  LOC5D: 105.65, LOC6D: 102.4, DNCAD: 90, DNCBD: 90.35, DNC5D: 103.85, PN43D: 106.6,
  PN38D: 109.25, PN35D: 104.6, NPCDD: 96.25, PFC3D: 97.15, CP40D: 101,
  // Altas de la revisión semanal, con el último del 23/12/2026.
  VMC1D: 99.45, MGCVD: 100.7, OLC7D: 101.75, MCC3D: 98.59, OTS7D: 98,
  // Cierres del 30/12/2026.
  TLCXD: 105, LQC1D: 95.01, CS53D: 101.5, AERDD: 104.95, PLC3D: 105.9,
};

const quote = (ticker: string, last: number): MarketQuote => ({ ticker, bid: null, ask: null, last, mid: null });

const valuate = (bond: BondCatalogItem, price: number | null, valuationDateISO = TODAY) =>
  valuateBond({
    bond,
    rem,
    globalScenario,
    quote: price === null ? null : quote(bond.tickerMEP ?? bond.ticker, price),
    priceMode: "mid",
    valuationDateISO,
  });

const spec: CorporateBondSpec = {
  ticker: "TESTO",
  issuer: "Emisor",
  sector: "Energía",
  law: "NY",
  couponTnaPct: 8,
  maturityDate: "2030-03-31",
  paymentsPerYear: 2,
  residualPct: 100,
  issueDate: "2026-09-30",
  dayCount: "30/360",
  amortizationSchedule: [
    { date: "2029-03-31", amount: 40 },
    { date: "2030-03-31", amount: 60 },
  ],
  cashflowsAfter: "2026-06-30",
};

describe("ONs del catálogo en dcfEngine y cartera", () => {
  it.each(corporates.map((c) => [c.ticker, c] as const))("%s valúa sin NaN y amortiza su residual", (_t, item) => {
    const bond = corporateToBondCatalogItem(item, TODAY);
    const amort = bond.cashflows.reduce((a, cf) => a + (cf.amortization ?? 0), 0);
    expect(amort).toBeCloseTo(item.residualPct ?? 100, 6);

    const pending = bond.cashflows.filter((cf) => cf.date > TODAY).reduce((a, cf) => a + (cf.amortization ?? 0), 0);
    const val = valuate(bond, null);
    expect(Number.isFinite(val.presentValue)).toBe(true);
    const position: PortfolioPosition = { id: "1", ticker: item.ticker, species: "mep", nominalVN: 1_000, avgCostPrice: 100 };
    const calendar = computePortfolioCashflowCalendar({ trades: [], legacyPositions: [position], valuations: [val], todayDate: TODAY });
    expect(val.presentValue).toBeGreaterThan(0);
    expect(calendar.events.length).toBeGreaterThan(0);
    expect(calendar.windows.allFuture.usdAmortization).toBeCloseTo(pending * 10, 4);
    expect(calendar.windows.allFuture.arsTotal).toBe(0);
    for (const e of calendar.events) {
      expect(e.family).toBe("ONs");
      expect(e.recordDate < e.paymentDate).toBe(true);
    }
  });

  it("con precios reales: TIR, paridad y tabla coherentes con dcfEngine", () => {
    const quotes = Object.fromEntries(Object.entries(SNAPSHOT).map(([tk, px]) => [tk, quote(tk, px)]));
    const rows = computeCorporateBondsRows({
      catalog: corporates,
      corpQuotes: quotes,
      ustCurve: historyAnchorsData.ustCurve,
      usdPriceBasis: "mep",
      usdYieldConvention: "tea",
      valuationDateISO: TODAY,
    });
    // PNDCO está en su último pago (test aparte).
    const scheduled = corporateBondsWithSchedule(corporates).filter((b) => b.ticker !== "PNDCO");
    expect(scheduled.map((b) => b.tickerMEP).sort()).toEqual(Object.keys(SNAPSHOT).sort());
    for (const bond of scheduled) {
      const val = valuate(bond, SNAPSHOT[bond.tickerMEP ?? ""]);
      const row = rows.find((r) => r.item.ticker === bond.ticker);
      expect(row?.impliedTirTeaPct, bond.ticker).toBeCloseTo(val.impliedTEA ?? Number.NaN, 6);
      // PN38 vence en ocho meses y cotiza a 109 (punta compradora 109): rinde negativo de verdad.
      if (bond.ticker !== "PN38O") expect(val.impliedTEA, bond.ticker).toBeGreaterThan(0);
      // Edenor (DNCB) es la más castigada: 14,3%.
      expect(val.impliedTEA, bond.ticker).toBeLessThan(15);
      const parity = (SNAPSHOT[bond.tickerMEP ?? ""] / (val.technicalValue ?? Number.NaN)) * 100;
      expect(parity, bond.ticker).toBeGreaterThan(85);
      expect(parity, bond.ticker).toBeLessThan(112);
    }
  });

  it("respeta recordDateLagCalendarDays: ex-cupón 15 días corridos antes del pago", () => {
    const item = corporates.find((c) => c.ticker === "TLCPO");
    if (!item) throw new Error("falta TLCPO");
    const firstFlow = (extra: Partial<CorporateBondItem>) =>
      valuate(corporateToBondCatalogItem({ ...item, ...extra }), 104, "2027-05-18").projectedFlows[0].date;
    expect(firstFlow({ recordDateLagCalendarDays: undefined })).toBe("2027-05-28");
    // Lo que dice el aviso de resultados: 13 de mayo y 13 de noviembre para pagos del 28.
    expect(item.recordDateLagCalendarDays).toBe(15);
    expect(firstFlow({})).toBe("2027-11-28");
  });
});

describe("alta de ONs con cronograma (catalog:add --target corporate)", () => {
  it("genera cupones sobre el residual, incluso a fin de mes", () => {
    const r = buildCorporateBondItem(spec);
    if (!r.ok) throw new Error(r.errors.join(" "));
    const flows = r.item.cashflows ?? [];
    expect(flows.map((f) => f.date)).toEqual([
      "2027-03-31", "2027-09-30", "2028-03-31", "2028-09-30", "2029-03-31", "2029-09-30", "2030-03-31",
    ]);
    expect(flows.map((f) => f.interest)).toEqual([4, 4, 4, 4, 4, 2.4, 2.4]);
    expect(flows.reduce((a, f) => a + (f.amortization ?? 0), 0)).toBe(100);
    expect(r.item).not.toHaveProperty("amortizationSchedule");
  });

  it("rechaza sumas, fechas y unidades incorrectas", () => {
    const errorsOf = (extra: Partial<CorporateBondSpec>) => {
      const r = buildCorporateBondItem({ ...spec, ...extra });
      return r.ok ? "" : r.errors.join(" ");
    };
    expect(errorsOf({ residualPct: 90 })).toMatch(/suman 100 y el residual es 90/);
    expect(errorsOf({ amortizationSchedule: [{ date: "2030-02-28", amount: 100 }] })).toMatch(/no cae en una fecha de cupón/);
    expect(errorsOf({ couponTnaPct: 0.08 })).toMatch(/va en %/);
  });

  it("cupones irregulares: primero a 9 meses y último a 3, según las fechas del aviso", () => {
    const r = buildCorporateBondItem({
      ...spec,
      law: "ARG",
      dayCount: "ACT/365",
      issueDate: "2026-04-14",
      maturityDate: "2028-04-14",
      amortizationSchedule: [{ date: "2028-04-14", amount: 100 }],
      couponSchedule: ["2027-01-14", "2027-07-14", "2028-01-14", "2028-04-14"],
    });
    if (!r.ok) throw new Error(r.errors.join(" "));
    const flows = r.item.cashflows ?? [];
    expect(flows[0].accrualStart).toBe("2026-04-14");
    expect(flows.map((f) => f.interest)).toEqual(
      [275, 181, 184, 91].map((days) => expect.closeTo((8 * days) / 365, 5))
    );
    const bad = buildCorporateBondItem({ ...spec, couponSchedule: ["2027-03-31", "2029-03-31"] });
    expect(bad.ok ? "" : bad.errors.join(" ")).toMatch(/terminar en el vencimiento/);
  });

  it("valor técnico igual al que publica Dolarito al 21/12/2026", () => {
    const published = { YM42O: 100.3644, YM43O: 103.7822, PLC2O: 101.1301, VSCXO: 101.5969 };
    for (const [ticker, expected] of Object.entries(published)) {
      const item = corporates.find((c) => c.ticker === ticker);
      if (!item) throw new Error(`falta ${ticker}`);
      // Concertación del viernes 18: liquida el lunes 21.
      const val = valuate(corporateToBondCatalogItem(item, "2026-12-18"), 100, "2026-12-18");
      expect(val.settlementDate, ticker).toBe("2026-12-21");
      expect(val.technicalValue, ticker).toBeCloseTo(expected, 3);
    }
  });

  it("el validador rechaza un cupón en la fecha de emisión", () => {
    const item = corporates.find((c) => c.ticker === "DNCBO");
    if (!item?.cashflows) throw new Error("falta DNCBO");
    expect(item.cashflows[0].date).toBe("2027-01-03");
    const phantom = { ...item.cashflows[0], date: "2026-07-03", interest: 3.719178, amount: 3.719178 };
    const errors = validateCorporateEntry({ ...item, cashflows: [phantom, ...item.cashflows] });
    expect(errors.join(" ")).toMatch(/no es posterior a la emisión/);
  });

  it("el validador detecta renta que no corresponde al cupón", () => {
    const r = buildCorporateBondItem(spec);
    if (!r.ok) throw new Error(r.errors.join(" "));
    const flows = (r.item.cashflows ?? []).map((f, i) => (i === 6 ? { ...f, interest: 4 } : f));
    expect(validateCorporateEntry({ ...r.item, cashflows: flows }).join(" ")).toMatch(/la renta del 2030-03-31 es 4/);
  });
});

describe("ONs vencidas, rescatadas y fecha de registro", () => {
  const { retired = [] } = corporateData as CorporateBondsFile;
  const byTicker = (ticker: string) => {
    const item = corporates.find((c) => c.ticker === ticker);
    if (!item) throw new Error(`falta ${ticker}`);
    return item;
  };
  const rowsAt = (valuationDateISO: string, corpQuotes: Record<string, MarketQuote> = {}) =>
    computeCorporateBondsRows({
      catalog: corporates,
      corpQuotes,
      ustCurve: historyAnchorsData.ustCurve,
      usdPriceBasis: "mep",
      usdYieldConvention: "tea",
      valuationDateISO,
    });

  it("el catálogo no lista como vigente ninguna ON vencida y todas tienen cronograma", () => {
    expect(corporates.filter((c) => isCorporateMatured(c, TODAY)).map((c) => c.ticker)).toEqual([]);
    expect(corporates.filter((c) => !c.cashflows).map((c) => c.ticker)).toEqual([]);
    expect(retired.map((r) => r.ticker).sort()).toEqual([
      "CS38O", "CS44O", "DNC3O", "GNCXO", "LOC3O", "MGC9O", "TLC1O", "YMCHO", "YMCQO",
    ]);
  });

  it("una ON sale sola de la tabla el día de su último pago (PLC3O: 30/04/2028 es domingo y el lunes, feriado)", () => {
    const listed = (date: string) => rowsAt(date).some((r) => r.item.ticker === "PLC3O");
    expect(listed("2028-05-01")).toBe(true);
    expect(listed("2028-05-02")).toBe(false);
    expect(listRetiredCorporates(corporates, retired, "2028-05-02")[0]).toMatchObject({
      ticker: "PLC3O",
      status: "MATURED",
      endedOn: "2028-04-30",
    });
    expect(listRetiredCorporates(corporates, retired, TODAY)).toHaveLength(retired.length);
  });

  it("el validador rechaza una ON vigente y dada de baja a la vez", () => {
    const report = validateAllCatalogs({
      sovereign: [],
      provincial: [],
      corporate: corporates,
      retiredCorporate: [{ ticker: "YMCXO", issuer: "YPF", status: "MATURED", endedOn: "2026-13", source: "" }],
    });
    expect(report.errors).toHaveLength(3);
  });

  it("PNDCO: el rango de precio se mide sobre el residual (20%), no sobre 100", () => {
    const row = (last: number) =>
      rowsAt(TODAY, { PNDCD: quote("PNDCD", last) }).find((r) => r.item.ticker === "PNDCO");
    expect(row(19.8)?.impliedTirTeaPct).toBeGreaterThan(0);
    expect(row(22.999)?.impliedTirTeaPct).toBeLessThan(0);
    expect(row(100)?.impliedTirTeaPct).toBeNull();
  });

  it("registro según prospecto: YPF 2031 un día corrido, Pampa 2037 un día hábil; sin verificar usa el default", () => {
    // El 11/09/2027 es sábado: el registro es el día inmediatamente anterior, hábil o no.
    expect(computeFlowRecordDates("2027-09-11", byTicker("YMCXO"))).toEqual({
      adjustedPaymentDate: "2027-09-13",
      recordDate: "2027-09-10",
    });
    expect(resolveRecordDateLag(byTicker("MGCRO"))).toEqual({ kind: "bdays", days: 1, isDefault: false });
    // YM34O paga el domingo 17/01/2027: el suplemento cuenta el día anterior sea o no hábil.
    expect(resolveRecordDateLag(byTicker("YM34O"))).toEqual({ kind: "calendar", days: 1, isDefault: false });
    const unverified = corporates.filter((c) => resolveRecordDateLag(c).isDefault).map((c) => c.ticker);
    expect(unverified.sort()).toEqual([
      "CP40O", "CS53O", "DNC7O", "DNCBO", "MGCTO", "MGCVO", "NPCDO", "OLC7O", "PFC3O", "PLC1O", "PLC2O", "PLC3O", "PLC6O",
      "PN35O", "TLCWO", "TLCXO", "TTC9O", "TTCBO", "TTCEO", "VMC1O", "YFCJO", "YM38O", "YM42O", "YM43O",
    ]);
    // Edenor: el documento da dos plazos y no se elige uno.
    expect(corporates.filter((c) => c.recordDateSource?.conflict).map((c) => c.ticker).sort()).toEqual(["DNC7O", "DNCBO"]);
  });

  it("lugar de pago: todas lo tienen leído; las de ley Nueva York pagan en el exterior y siete de ley argentina también", () => {
    expect(corporates.filter((c) => !c.paymentPlace).map((c) => c.ticker)).toEqual([]);
    expect(corporates.filter((c) => c.law === "NY" && c.paymentPlace?.where !== "ABROAD").map((c) => c.ticker)).toEqual([]);
    expect(corporates.filter((c) => c.law === "ARG" && c.paymentPlace?.where === "ABROAD").map((c) => c.ticker).sort()).toEqual([
      "DNCBO", "MGCQO", "PN38O", "VSCPO", "VSCRO", "VSCUO", "YM39O",
    ]);
  });
});
