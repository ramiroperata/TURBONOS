import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import { cerReferenceDate } from "@/engine/cerProjection";
import { getSettlementDateTPlus1 } from "@/engine/dcfEngine";
import { cerRealYieldAtDate } from "@/engine/relativeValueEngine";
import { correctDiscountArsYield, upgradeStoredSnapshot } from "@/lib/historyFlowFixes";
import { mergeDailySnapshots, readStoredSnapshots, upsertDailySnapshot } from "@/lib/historyStore";
import type { BondCatalogItem, DailyMarketSnapshot } from "@/types/turbonos";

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

  it("corrige DICP al leer y no toca precio, volumen ni otros bonos", async () => {
    const bonds = await stored();
    expect(bonds.DICP.yieldPct).toBeCloseTo(12.2, 0);
    expect(bonds.DICP).toMatchObject({ price: 49680, volumeArsM: 5, spreadVsCurveBps: null });
    expect(bonds.TX28).toEqual(day(16.4).bonds.TX28);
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
    expect(upgradeStoredSnapshot(noYield)).toEqual(noYield);
    expect(mergeDailySnapshots(undefined, noYield, "CRON_WINS")).toBe(noYield);
  });
});
