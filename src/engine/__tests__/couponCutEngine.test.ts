import { describe, expect, it } from "vitest";
import catalog from "@/data/bonds_catalog.json";
import { computeCouponCut, listUpcomingCouponCuts } from "@/engine/couponCutEngine";
import type { BondCatalogItem, BondsCatalogFile } from "@/types/turbonos";

const bonds = (catalog as unknown as BondsCatalogFile).bonds;
const byTicker = (t: string) => bonds.find((b) => b.ticker === t) as BondCatalogItem;

describe("couponCutEngine", () => {
  const gd30 = byTicker("GD30");

  it("pago contractual en sábado: se paga el lunes y el registro es el viernes", () => {
    const info = computeCouponCut(gd30, "2026-12-21")!;
    expect(info.contractualDate).toBe("2027-01-09");
    expect(info.paymentDate).toBe("2027-01-11");
    expect(info.recordDate).toBe("2027-01-08");
    expect(info.phase).toBe("far");
    expect(info.ci.lastCumTradeDate).toBe("2027-01-08");
    expect(info.h24.lastCumTradeDate).toBe("2027-01-07");
    expect(info.amountPer100).toBeCloseTo(8.24, 6);
    expect(info.amountCurrency).toBe("USD");
    expect(info.includesAmortization).toBe(true);
  });

  it("día previo al registro: ambos plazos cobran", () => {
    const info = computeCouponCut(gd30, "2027-01-07")!;
    expect(info.ci.status).toBe("cum");
    expect(info.h24.status).toBe("cum");
    expect(info.h24.settlementDate).toBe("2027-01-08");
    expect(info.phase).toBe("soon");
    expect(info.bdaysToRecord).toBe(1);
  });

  it("día de registro: CI con cupón, 24 hs ya ex", () => {
    const info = computeCouponCut(gd30, "2027-01-08")!;
    expect(info.ci.status).toBe("cum");
    expect(info.h24.status).toBe("ex");
    expect(info.h24.settlementDate).toBe("2027-01-11");
    expect(info.phase).toBe("split");
    expect(info.bdaysToRecord).toBe(0);
  });

  it("fin de semana usa la próxima rueda; el día de pago pasa al flujo siguiente", () => {
    const sat = computeCouponCut(gd30, "2027-01-09")!;
    expect(sat.tradeDate).toBe("2027-01-11");
    expect(sat.contractualDate).toBe("2027-07-09");
    const payDay = computeCouponCut(gd30, "2027-01-11")!;
    expect(payDay.contractualDate).toBe("2027-07-09");
    expect(payDay.phase).toBe("far");
  });

  it("registro con más días de anticipación deja ambos plazos ex antes del pago", () => {
    const info = computeCouponCut({ ...gd30, recordDateLagBdays: 3 }, "2027-01-07")!;
    expect(info.recordDate).toBe("2027-01-06");
    expect(info.ci.status).toBe("ex");
    expect(info.h24.status).toBe("ex");
    expect(info.phase).toBe("ex_pending");
  });

  it("bonos CER sin flujos proyectados no inventan monto", () => {
    const cer = bonds.find((b) => b.type === "CER")!;
    const info = computeCouponCut(cer, "2026-12-21");
    if (info) {
      expect(info.amountPer100).toBeNull();
      expect(info.amountCurrency).toBeNull();
    }
  });

  it("lista los cortes dentro de la ventana ordenados por registro", () => {
    const list = listUpcomingCouponCuts(bonds, "2027-01-04", { windowBdays: 5 });
    expect(list.some((x) => x.ticker === "GD30")).toBe(true);
    for (let i = 1; i < list.length; i++) {
      expect(list[i - 1].recordDate <= list[i].recordDate).toBe(true);
    }
    expect(list.every((x) => x.phase !== "far")).toBe(true);
  });
});

describe("couponCutEngine · vencimiento final", () => {
  it("el último flujo se informa como pago aunque no tenga amortización separada", () => {
    const dl = (catalog as unknown as BondsCatalogFile).bonds.find((b) => b.ticker === "D15E7")!;
    const info = computeCouponCut(dl, "2027-01-11")!;
    expect(info.includesAmortization).toBe(true);
  });
});
