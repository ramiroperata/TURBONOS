import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import remData from "@/data/rem_defaults.json";
import { cerReferenceDate } from "@/engine/cerProjection";
import { buildCerRealFlows, computeImpliedTEA, createGlobalFromRem, getSettlementDateTPlus1, valuateBond } from "@/engine/dcfEngine";
import { cerRealYieldAtDate, usdFlowsAtDate, usdYieldAtDate } from "@/engine/relativeValueEngine";
import { adjustFollowingBusinessDay } from "@/lib/calendarAR";
import {
  correctAoCouponDates,
  correctBankDayYield,
  correctCerBaseYield,
  correctDiscountArsYield,
  correctTamarIssueYield,
  correctUsdYield,
  FLOWS_REVISION,
  upgradeStoredSnapshot,
} from "@/lib/historyFlowFixes";
import { mergeDailySnapshots, readStoredSnapshots, upsertDailySnapshot } from "@/lib/historyStore";
import type { BondCatalogItem, DailyMarketSnapshot, MarketQuote, RemDefaults } from "@/types/turbonos";

const catalog = (catalogFile as unknown as { bonds: BondCatalogItem[] }).bonds;
const bond = (tk: string) => catalog.find((b) => b.ticker === tk)!;

/** Capitalización semestral de tasas anuales por tramo. */
const cap = (...legs: Array<[ratePct: number, semesters: number]>) =>
  legs.reduce((acc, [r, n]) => acc * Math.pow(1 + r / 200, n), 1);

describe("capitalización de los bonos del canje 2005", () => {
  it("Discount en pesos: 3,04% cinco años y 1,77% otros cinco (no la del Discount en dólares)", () => {
    for (const tk of ["DICP", "DIP0"]) {
      expect(bond(tk).capitalizationFactor).toBeCloseTo(cap([3.04, 10], [1.77, 10]), 6);
      const amort = bond(tk).cashflows.reduce((a, c) => a + (c.realAmortization ?? 0), 0);
      // 15 de las 20 cuotas al 21/12/2026.
      expect(amort).toBeCloseTo(75 * cap([3.04, 10], [1.77, 10]), 2);
    }
  });
  it("Cuasipar: 3,31% diez años", () => {
    expect(bond("CUAP").capitalizationFactor).toBeCloseTo(cap([3.31, 20]), 6);
  });
});

/** DICP tal como estaba en el catálogo: todos los flujos con la capitalización equivocada. */
const wrongDicp: BondCatalogItem = {
  ...bond("DICP"),
  cashflows: bond("DICP").cashflows.map((c) => {
    const k = 1.40203595 / 1.2699367;
    return {
      ...c,
      realInterest: c.realInterest! * k,
      realAmortization: c.realAmortization! * k,
      realAmount: c.realAmount! * k,
    };
  }),
};

describe("TIR de DICP guardadas con los flujos viejos", () => {
  const yieldWith = (b: BondCatalogItem, date: string, price: number) =>
    cerRealYieldAtDate(
      b,
      date,
      price,
      new Map([[cerReferenceDate(getSettlementDateTPlus1(date), b.cerLagBusinessDays), 870]])
    )!;

  it.each([
    ["2026-07-15", 45000],
    ["2026-10-01", 47000],
    ["2026-12-21", 49775],
  ])("%s: da la misma TIR que recalcular desde el precio", (date, price) => {
    const old = yieldWith(wrongDicp, date, price);
    const right = yieldWith(bond("DICP"), date, price);
    expect(old - right).toBeGreaterThan(3);
    expect(correctDiscountArsYield(date, old)).toBeCloseTo(right, 2);
  });
});

const day = (yieldPct: number): DailyMarketSnapshot => ({
  date: "2026-12-18",
  capturedAt: "2026-12-18T21:15:00.000Z",
  mep: 1500,
  ccl: null,
  embiBps: null,
  caucion1dTna: null,
  ggalPctChange: null,
  familyVolumesArsM: {},
  bonds: {
    DICP: { price: 49680, yieldPct, spreadVsCurveBps: 300, volumeArsM: 5 },
    TX28: { price: 1437, yieldPct: 10.8, spreadVsCurveBps: 10, volumeArsM: 60 },
  },
});

describe("lectura y escritura del histórico", () => {
  let hash: Record<string, string>;
  beforeEach(() => {
    hash = { "2026-12-18": JSON.stringify(day(16.4)) };
    vi.stubEnv("KV_REST_API_URL", "https://kv.example");
    vi.stubEnv("KV_REST_API_TOKEN", "t");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body: string }) => {
        const [op, , ...args] = JSON.parse(init.body) as string[];
        let result: unknown = null;
        if (op === "HGETALL") result = Object.entries(hash).flat();
        if (op === "HMGET") result = args.map((d) => hash[d] ?? null);
        if (op === "HKEYS") result = Object.keys(hash);
        if (op === "HSET") for (let i = 0; i < args.length; i += 2) hash[args[i]] = args[i + 1];
        return new Response(JSON.stringify({ result }));
      })
    );
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  const stored = async () => (await readStoredSnapshots()).snapshots[0].bonds;

  it("corrige DICP al leer; en TX28 sólo descarta el spread medido con la curva vieja", async () => {
    const bonds = await stored();
    expect(bonds.DICP.yieldPct).toBeCloseTo(12.2, 0);
    expect(bonds.DICP).toMatchObject({ price: 49680, volumeArsM: 5, spreadVsCurveBps: null });
    expect(bonds.TX28).toEqual({ ...day(16.4).bonds.TX28, spreadVsCurveBps: null });
  });

  it("lo guardado con los flujos nuevos no se vuelve a corregir", async () => {
    await upsertDailySnapshot(day(12.15));
    expect((await stored()).DICP).toMatchObject({ yieldPct: 12.15, spreadVsCurveBps: 300 });
  });

  it("un día viejo que se completa se corrige una sola vez", async () => {
    const fixed = (await stored()).DICP.yieldPct;
    await upsertDailySnapshot({ ...day(0), mep: 1510, bonds: {} });
    expect((await stored()).DICP.yieldPct).toBe(fixed);
    expect((await stored()).DICP.yieldPct).toBe(fixed);
  });

  it("datos corruptos o sin TIR pasan sin romper", () => {
    for (const raw of [null, 3, "x", {}, { date: "2026-12-18" }]) expect(upgradeStoredSnapshot(raw)).toBe(raw);
    const noYield = day(1);
    noYield.bonds.DICP.yieldPct = null;
    const { bonds } = upgradeStoredSnapshot(noYield) as DailyMarketSnapshot;
    expect(bonds.DICP).toEqual({ ...noYield.bonds.DICP, spreadVsCurveBps: null });
    expect(mergeDailySnapshots(undefined, noYield, "CRON_WINS")).toBe(noYield);
  });
});

describe("TIR de AE38, GD38 y GD46 guardadas con los flujos viejos", () => {
  /** AE38 y GD38 como estaban: 22 cuotas desde el 9/1/2028 en lugar del 9/7/2027. */
  const wrong38 = (tk: string): BondCatalogItem => ({
    ...bond(tk),
    maturityDate: "2038-07-09", // el contrato no aplica: usa los flujos de abajo
    cashflows: [
      { date: "2027-01-09", amount: 2.5 },
      { date: "2027-07-09", amount: 2.5 },
      ...Array.from({ length: 22 }, (_, i) => ({
        date: `${2028 + Math.floor(i / 2)}-${i % 2 === 0 ? "01" : "07"}-09`,
        amount: 100 / 22 + (100 - (100 / 22) * i) * 0.025,
      })),
    ],
  });
  it.each([
    ["AE38", "2026-08-03", 70],
    ["GD38", "2026-12-18", 77.5],
  ])("%s: da la misma TIR que recalcular desde el precio", (tk, date, price) => {
    const old = usdYieldAtDate(wrong38(tk), date, price)!;
    const right = usdYieldAtDate(bond(tk), date, price)!;
    expect(right - old).toBeGreaterThan(0.4);
    expect(correctUsdYield(tk, date, old)).toBeCloseTo(right, 2);
  });
  it("corrige lo de la revisión 2; en DICP sólo falta el CER base", () => {
    const snap = { ...day(12.15), flowsRevision: 2 };
    snap.bonds.GD38 = { price: 77.5, yieldPct: 11.16, spreadVsCurveBps: 5, volumeArsM: 1 };
    snap.bonds.GD30 = { price: 60, yieldPct: 9, spreadVsCurveBps: 5, volumeArsM: 1 };
    const { bonds } = upgradeStoredSnapshot(snap) as DailyMarketSnapshot;
    expect(bonds.DICP.yieldPct).toBe(correctCerBaseYield("DICP", snap.date, 12.15));
    expect(bonds.GD38.yieldPct!).toBeGreaterThan(11.5);
    expect(bonds.GD38.spreadVsCurveBps).toBeNull();
    expect(bonds.GD30).toEqual({ ...snap.bonds.GD30, spreadVsCurveBps: null });
  });
  it("lo guardado en la revisión 3 corrige el CER base y pierde los spreads no comparables", () => {
    const snap = { ...day(12.15), flowsRevision: 3 };
    snap.bonds.GD38 = { price: 77.5, yieldPct: 11.8, spreadVsCurveBps: 5, volumeArsM: 1 };
    snap.bonds.S29E7 = { price: 108, yieldPct: 2.3, spreadVsCurveBps: 4, volumeArsM: 1 };
    const { bonds } = upgradeStoredSnapshot(snap) as DailyMarketSnapshot;
    expect(bonds.DICP.yieldPct).toBe(correctCerBaseYield("DICP", snap.date, 12.15));
    expect(bonds.GD38).toMatchObject({ yieldPct: 11.8, spreadVsCurveBps: null });
    expect(bonds.S29E7).toEqual(snap.bonds.S29E7);
  });
});

describe("TIR guardadas con el CER base equivocado", () => {
  const OLD_BASE: Record<string, number> = { DICP: 1.4666, PARP: 1.4666, CUAP: 1.4666, TX31: 47.3827, TZXM8: 723.06, TZXM9: 723.06 };
  it.each([
    ["DICP", 49700],
    ["PARP", 32200],
    ["CUAP", 40600],
    ["TX31", 1453],
    ["TZXM8", 106.65],
    ["TZXM9", 97.22],
  ])("%s: da la misma TIR que recalcular desde el precio", (tk, price) => {
    for (const date of ["2026-10-14", "2026-12-18"]) {
      const settle = getSettlementDateTPlus1(date);
      const yieldWith = (base: number) => computeImpliedTEA(buildCerRealFlows(bond(tk), settle, 880 / base), price)!;
      const [old, right] = [yieldWith(OLD_BASE[tk]), yieldWith(bond(tk).cerBase!)];
      expect(Math.abs(right - old)).toBeGreaterThan(0.05);
      expect(correctCerBaseYield(tk, date, old)).toBeCloseTo(right, 2);
    }
  });
});

describe("TEA de TMF28 y TMG27 guardadas con la emisión equivocada", () => {
  const OLD: Record<string, Partial<BondCatalogItem>> = {
    TMF28: { issueDate: "2026-04-17", historicalTamarAvgTNA: 23.4778, historicalTamarObsDays: 172 },
    TMG27: { issueDate: "2026-03-30", historicalTamarAvgTNA: 23.7585, historicalTamarObsDays: 184 },
  };
  const rem = remData as unknown as RemDefaults;
  const tea = (b: BondCatalogItem, date: string) =>
    valuateBond({
      bond: b, rem, globalScenario: createGlobalFromRem(rem), priceMode: "mid", valuationDateISO: date,
      quote: { ticker: b.ticker, bid: 118, ask: 118, last: 118, mid: 118, volume: 1, pctChange: 0 } as MarketQuote,
    }).impliedTEA!;

  it.each(["TMF28", "TMG27"])("%s: da la misma TEA que recalcular desde el precio", (tk) => {
    for (const date of ["2026-12-18", "2026-12-22"]) {
      const [old, right] = [tea({ ...bond(tk), ...OLD[tk] }, date), tea(bond(tk), date)];
      expect(old - right).toBeGreaterThan(0.2);
      expect(correctTamarIssueYield(tk, date, old)).toBeCloseTo(right, 2);
    }
  });

  it("corrige una sola vez y no vuelve a tocar TY30P", () => {
    const snap = { ...day(12.15), flowsRevision: 5 };
    snap.bonds.TMF28 = { price: 118, yieldPct: 38, spreadVsCurveBps: 5, volumeArsM: 1 };
    snap.bonds.TY30P = { price: 118, yieldPct: 1.23, spreadVsCurveBps: 5, volumeArsM: 1 };
    const { bonds } = upgradeStoredSnapshot(snap) as DailyMarketSnapshot;
    expect(bonds.TMF28.yieldPct).toBe(correctTamarIssueYield("TMF28", snap.date, 38));
    expect(bonds.TMF28.spreadVsCurveBps).toBeNull();
    expect(bonds.TY30P).toEqual(snap.bonds.TY30P);
    const current = { ...snap, flowsRevision: FLOWS_REVISION };
    expect(upgradeStoredSnapshot(current)).toBe(current);
  });
});

describe("revisión 7: cupones de los Bonares del 6% y Día del Bancario", () => {
  it.each([
    ["AO27", 103.4, ["2026-12-29", "2027-01-29", "2027-03-01"]],
    ["AO28", 84.89, ["2027-01-04", "2027-02-01", "2027-03-01"]],
    ["AO29", 78.12, ["2027-01-04", "2027-02-01", "2027-03-01"]],
  ])("%s: da la misma TIR que recalcular desde el precio", (tk, price, firstOldPayments) => {
    const oldBond = {
      ...bond(tk),
      cashflows: bond(tk).cashflows.map((c) => {
        const [y, m] = c.date.split("-").map(Number);
        const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
        return { ...c, date: `${c.date.slice(0, 8)}${Math.min(tk === "AO27" ? 29 : 31, last)}` };
      }),
    };
    expect(oldBond.cashflows.slice(0, 3).map((c) => adjustFollowingBusinessDay(c.date))).toEqual(firstOldPayments);
    const [old, right] = [oldBond, bond(tk)].map((b) => usdYieldAtDate(b, "2026-12-22", price)!);
    expect(old).not.toBeCloseTo(right, 4);
    expect(correctAoCouponDates(tk, "2026-12-22", old)).toBeCloseTo(right, 3);
  });

  it("GD30 del 5/11/2026: liquidó el 11 y no el 6", () => {
    const right = usdYieldAtDate(bond("GD30"), "2026-11-05", 60)!;
    // Con la liquidación vieja, cada flujo quedaba cinco días más lejos.
    const flows = usdFlowsAtDate(bond("GD30"), "2026-11-05").map((f) => ({ ...f, daysFromSettlement: f.daysFromSettlement + 5 }));
    const old = computeImpliedTEA(flows, 60)!;
    expect(Math.abs(right - old)).toBeGreaterThan(0.02);
    expect(correctBankDayYield("GD30", "2026-11-05", old)).toBeCloseTo(right, 2);
    expect(correctBankDayYield("GD30", "2026-11-06", old)).toBe(old);
    expect(correctBankDayYield("GD30", "2026-11-04", old)).toBe(old);
  });

  it("DICP y TX28: el CER es el de un día hábil antes, hasta que el 6/11 sale del rezago", () => {
    // Serie 30 del BCRA.
    const cer = new Map([["2026-10-26", 860.18437604432], ["2026-10-27", 860.70679845991], ["2026-11-05", 865.42290125649], ["2026-11-06", 865.94850522602]]);
    for (const [tk, price] of [["DICP", 49700], ["TX28", 1900]] as const) {
      for (const [date, right, wrong] of [["2026-11-11", "2026-10-26", "2026-10-27"], ["2026-11-24", "2026-11-05", "2026-11-06"]] as const) {
        const settle = getSettlementDateTPlus1(date);
        if (cerReferenceDate(settle, 10) !== right) continue;
        const y = (d: string) => computeImpliedTEA(buildCerRealFlows(bond(tk), settle, cer.get(d)! / bond(tk).cerBase!), price)!;
        expect(correctBankDayYield(tk, date, y(wrong))).toBeCloseTo(y(right), 2);
      }
      expect(correctBankDayYield(tk, "2026-11-25", 9.5)).toBe(9.5);
    }
    expect(cerReferenceDate(getSettlementDateTPlus1("2026-11-11"), 10)).toBe("2026-10-26");
  });

  it("corrige una vez, y lo que no cambia conserva su spread", () => {
    const entry = (yieldPct: number) => ({ price: 60, yieldPct, spreadVsCurveBps: 5, volumeArsM: 1 });
    const snap = { ...day(12.15), date: "2026-11-12", flowsRevision: 6 };
    snap.bonds = { DICP: entry(8), GD30: entry(9) };
    const { bonds } = upgradeStoredSnapshot(snap) as DailyMarketSnapshot;
    expect(bonds.DICP.yieldPct).toBe(correctBankDayYield("DICP", "2026-11-12", 8));
    expect(bonds.DICP.spreadVsCurveBps).toBeNull();
    expect(bonds.GD30).toEqual(snap.bonds.GD30);
    const current = { ...snap, flowsRevision: 7 };
    expect(upgradeStoredSnapshot(current)).toBe(current);
  });
});
