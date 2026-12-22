import { describe, expect, it } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import { buildBondTrack, historicalSettlementDate } from "@/engine/bondTrack";
import { usdYieldAtDate } from "@/engine/relativeValueEngine";
import { contractualUsdFlows, fullUsdFlows } from "@/lib/sovereignUsdTerms";
import type { BondCatalogItem } from "@/types/turbonos";

const catalog = (catalogFile as unknown as { bonds: BondCatalogItem[] }).bonds;
const bond = (tk: string) => catalog.find((b) => b.ticker === tk)!;
const CANJE_2020 = catalog.filter((b) => b.subType === "GLOBAL_2020" || b.subType === "BONAR_2020");

describe("contratos de los soberanos en dólares del canje 2020", () => {
  it("cubre todos los Globales y Bonares del catálogo", () => {
    expect(CANJE_2020.map((b) => b.ticker).sort()).toEqual(
      ["AE38", "AL29", "AL30", "AL35", "AL41", "GD29", "GD30", "GD35", "GD38", "GD41", "GD46"]
    );
    for (const b of CANJE_2020) expect(contractualUsdFlows(b), b.ticker).not.toBeNull();
  });

  it.each(CANJE_2020.map((b) => [b.ticker, b] as const))("%s: los flujos futuros son los del catálogo", (_, b) => {
    const contract = contractualUsdFlows(b)!;
    const pending = contract.filter((f) => f.date >= b.cashflows[0].date);
    expect(pending.map((f) => f.date)).toEqual(b.cashflows.map((f) => f.date));
    pending.forEach((f, i) => expect(Math.abs(f.amount! - b.cashflows[i].amount!)).toBeLessThan(3e-4));
    expect(contract.reduce((a, f) => a + f.amortization!, 0)).toBeCloseTo(100, 6);
  });

  it("pagos ya cobrados conocidos: 4,375 de AL30 en julio de 2024 y 10,5 de AL29 en enero de 2025", () => {
    const paid = (tk: string, date: string) => fullUsdFlows(bond(tk)).find((f) => f.date === date)!.amount;
    expect(paid("AL30", "2024-07-09")).toBeCloseTo(4.375, 6);
    expect(paid("AL29", "2025-01-09")).toBeCloseTo(10.5, 6);
    expect(paid("GD35", "2024-07-09")).toBeCloseTo(3.625 / 2, 6);
  });

  it("un bono fuera del canje no se toca", () => {
    const other = catalog.find((b) => !CANJE_2020.includes(b))!;
    expect(contractualUsdFlows(other)).toBeNull();
    expect(fullUsdFlows(other)).toBe(other.cashflows);
  });
});

describe("historia de TIR", () => {
  it("liquida a 48 hs antes del 27/5/2024 y a 24 hs después", () => {
    expect(historicalSettlementDate("2024-05-23")).toBe("2024-05-27");
    expect(historicalSettlementDate("2024-05-27")).toBe("2024-05-28");
  });

  it("la pasada rápida da la misma TIR que la cuenta general y la duration correcta", () => {
    const b = bond("GD35");
    const closes = [
      { date: "2022-03-10", close: 28.4 },
      { date: "2023-08-03", close: 27.5 },
      { date: "2025-01-08", close: 66 },
      { date: "2026-12-18", close: 76.2 },
    ];
    const track = buildBondTrack(b, closes);
    for (const { date, close } of closes) {
      const p = track.get(date)!;
      expect(p.yieldPct).toBeCloseTo(usdYieldAtDate(b, date, close)!, 4);
      const down = usdYieldAtDate(b, date, close * 1.0001)!;
      expect(p.duration).toBeCloseTo(0.01 / (p.yieldPct - down), 1);
    }
  });

  it("un corte de cupón y amortización pasa a cobrado sin mover la TIR", () => {
    const b = bond("AL30");
    // Rueda que liquida antes y rueda que liquida después del pago del 9/7/2025.
    const before = buildBondTrack(b, [{ date: "2025-07-04", close: 66 }]).get("2025-07-04")!;
    const paid = fullUsdFlows(b).find((f) => f.date === "2025-07-09")!.amount!;
    const after = buildBondTrack(b, [{ date: "2025-07-10", close: 66 - paid }]).get("2025-07-10")!;
    expect(after.collected - before.collected).toBeCloseTo(paid, 6);
    expect(Math.abs(after.yieldPct - before.yieldPct)).toBeLessThan(0.4);
  });
});
