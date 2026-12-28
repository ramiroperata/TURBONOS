import { describe, expect, it } from "vitest";
import bondsCatalogData from "@/data/bonds_catalog.json";
import provincialesData from "@/data/provinciales_catalog.json";
import corporateData from "@/data/corporate_bonds_catalog.json";
import { resolveRecordDateLag } from "@/engine/couponCutEngine";
import { validateAllCatalogs } from "@/lib/catalogValidation";
import { MATURED_BONDS_FILE } from "@/lib/maturedBonds";
import auctions from "@/data/treasury_auctions.json";
import close from "./fixtures/close_2026-12-18.json";
import type {
  BaseCashFlow,
  BondCatalogItem,
  BondsCatalogFile,
  CorporateBondsFile,
  ProvincialBondItem,
} from "@/types/turbonos";

const sovereigns = (bondsCatalogData as BondsCatalogFile).bonds;

interface ProvincialEntry {
  ticker: string;
  tickerMEP?: string;
  tickerCCL?: string;
  maturityDate?: string;
}
interface CorporateEntry extends ProvincialEntry {
  maturityDate: string;
  couponTnaPct: number;
  paymentsPerYear: number;
  residualPct: number;
}
const provinciales = provincialesData as ProvincialEntry[];
const corporates = (corporateData as { bonds: CorporateEntry[] }).bonds;

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
function isValidIso(d: string): boolean {
  if (!ISO_RE.test(d)) return false;
  const t = Date.parse(`${d}T12:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === d;
}

/** Amortización contractual del flujo en la unidad del bono (VN real en CER, USD en DL). */
function amortOf(bond: BondCatalogItem, cf: BaseCashFlow): number {
  if (bond.type === "CER") return cf.realAmortization ?? 0;
  if (bond.type === "DOLLAR_LINKED") return cf.usdAmortization ?? cf.usdAmount ?? 0;
  return cf.amortization ?? 0;
}

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

describe("integridad del catálogo soberano", () => {
  it("sin tickers duplicados (incluidas las especies MEP / CCL)", () => {
    const seen = new Map<string, string>();
    const dups: string[] = [];
    for (const b of sovereigns) {
      for (const t of [b.ticker, b.tickerMEP, b.tickerCCL]) {
        if (!t) continue;
        const prev = seen.get(t);
        if (prev !== undefined && prev !== b.ticker) dups.push(`${t} (${prev} y ${b.ticker})`);
        if (prev === b.ticker && t !== b.ticker) dups.push(`${t} repetido en ${b.ticker}`);
        seen.set(t, b.ticker);
      }
    }
    const tickers = sovereigns.map((b) => b.ticker);
    expect(new Set(tickers).size).toBe(tickers.length);
    expect(dups).toEqual([]);
  });

  it.each(sovereigns.map((b) => [b.ticker, b] as const))(
    "%s: fechas YYYY-MM-DD válidas y estrictamente crecientes",
    (_t, bond) => {
      expect(isValidIso(bond.maturityDate)).toBe(true);
      if (bond.issueDate) expect(isValidIso(bond.issueDate)).toBe(true);
      expect(bond.cashflows.length).toBeGreaterThan(0);
      for (const cf of bond.cashflows) expect(isValidIso(cf.date), cf.date).toBe(true);
      for (let i = 1; i < bond.cashflows.length; i++) {
        expect(bond.cashflows[i].date > bond.cashflows[i - 1].date).toBe(true);
      }
      expect(bond.cashflows[bond.cashflows.length - 1].date).toBe(bond.maturityDate);
    }
  );

  it.each(sovereigns.map((b) => [b.ticker, b] as const))(
    "%s: amortizaciones no negativas y consistentes con el residual",
    (_t, bond) => {
      for (const cf of bond.cashflows) {
        expect(amortOf(bond, cf)).toBeGreaterThanOrEqual(0);
        for (const v of [cf.interest, cf.realInterest, cf.usdInterest, cf.amount, cf.realAmount, cf.usdAmount]) {
          if (v !== undefined) expect(v).toBeGreaterThanOrEqual(0);
        }
      }
      const sum = bond.cashflows.reduce((a, cf) => a + amortOf(bond, cf), 0);
      expect(sum).toBeGreaterThan(0);
      // residualPct en bonos con capitalización (DICP, DIP0, CUAP) está sobre el nominal capitalizado.
      const cap = bond.capitalizationFactor ?? 1;
      if (bond.residualPct !== undefined) {
        expect(sum).toBeCloseTo(bond.residualPct * cap, 1);
      } else {
        expect(sum).toBeLessThanOrEqual(100 + 1e-6);
      }
      // residualBefore encadenado: residual(i+1) = residual(i) − amortización(i).
      let expected = bond.cashflows[0].residualBefore;
      for (const cf of bond.cashflows) {
        if (cf.residualBefore !== undefined && expected !== undefined) {
          expect(cf.residualBefore).toBeCloseTo(expected, 2);
        }
        if (expected !== undefined) expected -= amortOf(bond, cf);
      }
    }
  );

  it.each(sovereigns.map((b) => [b.ticker, b] as const))(
    "%s: campos obligatorios de la familia",
    (_t, bond) => {
      switch (bond.type) {
        case "CER":
          expect(isNum(bond.cerBase) && bond.cerBase > 0).toBe(true);
          for (const cf of bond.cashflows) {
            expect(isNum(cf.realAmortization) || isNum(cf.realInterest)).toBe(true);
          }
          break;
        case "DUAL_CER_TAMAR":
          expect(isNum(bond.cerBase) && bond.cerBase > 0).toBe(true);
          expect(isNum(bond.spreadTNA)).toBe(true);
          break;
        case "TAMAR":
        case "DUAL_TAMAR_DL":
          expect(isNum(bond.spreadTNA)).toBe(true);
          break;
        case "DOLLAR_LINKED":
          for (const cf of bond.cashflows) {
            expect(isNum(cf.usdAmount) || isNum(cf.usdAmortization) || isNum(cf.usdInterest)).toBe(true);
          }
          break;
        case "HARD_DOLLAR":
        case "BOPREAL":
          // El catálogo expresa renta y amortización USD en interest / amortization (c/100 VN).
          for (const cf of bond.cashflows) {
            expect(isNum(cf.interest ?? cf.usdInterest)).toBe(true);
            expect(isNum(cf.amortization ?? cf.usdAmortization)).toBe(true);
          }
          break;
        case "FIXED":
          for (const cf of bond.cashflows) {
            expect(isNum(cf.amount) || isNum(cf.amortization) || isNum(cf.interest)).toBe(true);
          }
          break;
      }
    }
  );

  it.each(sovereigns.map((b) => [b.ticker, b] as const))(
    "%s: lag de registro entero positivo y con precedencia definida",
    (_t, bond) => {
      const { recordDateLagBdays: bd, recordDateLagCalendarDays: cal } = bond;
      if (bd !== undefined) expect(Number.isInteger(bd) && bd > 0).toBe(true);
      if (cal !== undefined) expect(Number.isInteger(cal) && cal > 0).toBe(true);
      const lag = resolveRecordDateLag(bond);
      // Si conviven, prevalecen los días corridos (documentado en el tipo).
      if (cal !== undefined) expect(lag.kind).toBe("calendar");
      else if (bd !== undefined) expect(lag).toEqual({ kind: "bdays", days: bd, isDefault: false });
      else expect(lag.isDefault).toBe(true);
    }
  );
});

describe("integridad de provinciales y ONs", () => {
  it("sin tickers duplicados entre catálogos", () => {
    const all = [
      ...sovereigns.flatMap((b) => [b.ticker, b.tickerMEP, b.tickerCCL]),
      ...provinciales.flatMap((b) => [b.ticker, b.tickerMEP, b.tickerCCL]),
      ...corporates.flatMap((b) => [b.ticker, b.tickerMEP, b.tickerCCL]),
    ].filter((t): t is string => typeof t === "string" && t.length > 0);
    const counts = new Map<string, number>();
    for (const t of all) counts.set(t, (counts.get(t) ?? 0) + 1);
    expect([...counts].filter(([, n]) => n > 1).map(([t]) => t)).toEqual([]);
  });

  it("provinciales: vencimiento válido cuando está cargado", () => {
    // PR17 (Consolidación Río Negro) no trae vencimiento en el catálogo: no se inventa.
    for (const p of provinciales) {
      if (p.maturityDate !== undefined) expect(isValidIso(p.maturityDate), p.ticker).toBe(true);
    }
  });

  it("ONs: vencimiento válido, cupón no negativo, residual en (0, 100]", () => {
    for (const c of corporates) {
      expect(isValidIso(c.maturityDate), c.ticker).toBe(true);
      expect(c.couponTnaPct).toBeGreaterThanOrEqual(0);
      expect(Number.isInteger(c.paymentsPerYear) && c.paymentsPerYear > 0).toBe(true);
      expect(c.residualPct).toBeGreaterThan(0);
      expect(c.residualPct).toBeLessThanOrEqual(100);
    }
  });
});

describe("bonos vencidos", () => {
  it("ningún bono licitado ni operado se pierde al salir del catálogo: Cartera necesita lo que pagó", () => {
    const known = new Set([...sovereigns, ...MATURED_BONDS_FILE.bonds].map((b) => b.ticker));
    const { fixed, cer, tamar, dl, usd } = close;
    const listed = [fixed, cer, tamar, dl, usd].flatMap((family) => Object.keys(family));
    // Los que vencieron antes del primer catálogo nunca estuvieron.
    const auctioned = auctions.auctions.flatMap((a) => a.instruments.filter((i) => i.maturityDate > "2026-12-18").map((i) => i.ticker));
    expect([...new Set([...listed, ...auctioned])].filter((t) => !known.has(t))).toEqual([]);
  });
});

describe("validador compartido (src/lib/catalogValidation.ts)", () => {
  it("los tres catálogos pasan las mismas reglas que usa npm run catalog:validate", () => {
    const report = validateAllCatalogs({
      sovereign: sovereigns,
      provincial: provincialesData as ProvincialBondItem[],
      corporate: (corporateData as CorporateBondsFile).bonds,
      retiredCorporate: (corporateData as CorporateBondsFile).retired,
      matured: MATURED_BONDS_FILE,
    });
    expect(report.errors).toEqual([]);
    expect(report.sovereignCount).toBe(sovereigns.length);
  });
});
