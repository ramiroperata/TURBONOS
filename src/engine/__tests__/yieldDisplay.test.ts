import { describe, expect, it } from "vitest";
import {
  displayYieldForBond,
  historyDisplayForType,
  sideYieldForBond,
  teaToUnit,
  unitToTea,
  usdYieldLabel,
} from "@/engine/yieldDisplay";
import {
  buildFamilyCurveRows,
  getCurveFamilyMeta,
  simulateCurve,
} from "@/engine/curveSimulator";
import type { BondType, BondValuation, CrossCurveAnalytics, YieldUnit } from "@/types/turbonos";

function bond(type: BondType, tea: number, spreadBps: number | null = null) {
  const tem = teaToUnit(tea, "tem");
  const v = {
    bond: { ticker: "X", name: "X", type, law: "NY" },
    quoteTicker: "X",
    marketPrice: 100,
    presentValue: 100,
    displayCurrency: "ARS",
    daysToMaturity: 365,
    modifiedDuration: 0.8,
    convexity: 1,
    impliedTEA: tea,
    impliedTEM: tem,
    impliedTirSA: teaToUnit(tea, "sa"),
    realTIR: 7,
    usdOfficialTIR: 5,
    projectedFlows: [{ daysFromSettlement: 365, nominalAmount: 100 * (1 + tea / 100) }],
  } as unknown as BondValuation;
  const analytics = {
    metricsByTicker: { X: { spreadVsCurveBps: spreadBps } },
  } as unknown as CrossCurveAnalytics;
  return { v, analytics };
}

describe("yieldDisplay", () => {
  it("convierte ida y vuelta en todas las unidades", () => {
    for (const unit of ["tea", "sa", "tna", "tem"] as YieldUnit[]) {
      for (const tea of [-5, 0, 9, 32.5, 80]) {
        expect(unitToTea(teaToUnit(tea, unit), unit)).toBeCloseTo(tea, 8);
      }
    }
  });

  it("usa TNA = 12 × TEM y 9% TEA = 8,81% semestral", () => {
    expect(teaToUnit(30, "tna")).toBeCloseTo(((1.3 ** (30 / 365) - 1) * 100) * 12, 10);
    expect(teaToUnit(9, "sa")).toBeCloseTo(8.806, 3);
  });

  it("aplica TNA solo a tasas nominales en pesos", () => {
    for (const t of ["FIXED", "TAMAR", "DUAL_CER_TAMAR", "DUAL_TAMAR_DL"] as BondType[]) {
      const shown = displayYieldForBond(bond(t, 30).v, "tea", "tna");
      expect(shown.label).toBe("TNA");
      expect(shown.value).toBeCloseTo(teaToUnit(30, "tna"), 10);
    }
    expect(displayYieldForBond(bond("CER", 30).v, "sa", "tna")).toEqual({ value: 7, label: "TIR Real" });
    expect(displayYieldForBond(bond("DOLLAR_LINKED", 30).v, "sa", "tna").value).toBe(5);
    expect(displayYieldForBond(bond("HARD_DOLLAR", 9).v, "sa", "tna").label).toBe("TIR (semestral)");
    expect(usdYieldLabel("tea")).toBe("TIR (TEA)");
  });

  it("no presenta la TIR nominal de una punta CER como TIR real", () => {
    expect(sideYieldForBond("CER", 36, "sa", "tna")).toEqual({ value: 36, label: "TIR (TEA)" });
  });

  it("los históricos parten de la unidad guardada y respetan la elegida", () => {
    expect(historyDisplayForType("FIXED", "tea", "tna")).toMatchObject({ storedUnit: "tem", displayUnit: "tna" });
    expect(historyDisplayForType("TAMAR", "tea", "tna")).toMatchObject({ storedUnit: "tea", displayUnit: "tna" });
    expect(historyDisplayForType("HARD_DOLLAR", "sa", "tna")).toMatchObject({
      label: "TIR (semestral) MEP",
      displayUnit: "sa",
    });
  });
});

describe("curva y simulador en TNA", () => {
  it("un shock de 120 pb de TNA mueve el precio igual que 10 pb de TEM", () => {
    const { v, analytics } = bond("FIXED", 32);
    const tna = simulateCurve(buildFamilyCurveRows([v], analytics, "FIXED", "tna"), "FIXED", "parallel", -120, "tna");
    const tem = simulateCurve(buildFamilyCurveRows([v], analytics, "FIXED", "tem"), "FIXED", "parallel", -10, "tem");
    expect(tna.items[0].simulatedPrice!).toBeCloseTo(tem.items[0].simulatedPrice!, 8);
  });

  it("sin shock devuelve el precio de mercado en TAMAR para cada unidad", () => {
    const { v, analytics } = bond("TAMAR", 32);
    for (const m of ["tna", "tem", "tea"] as const) {
      const rows = buildFamilyCurveRows([v], analytics, "TAMAR", m);
      const sim = simulateCurve(rows, "TAMAR", "target", rows[0].yieldPct, m);
      expect(sim.items[0].simulatedPrice!).toBeCloseTo(100, 6);
    }
  });

  it("expresa el spread vs curva en pb de la unidad mostrada", () => {
    const fixed = bond("FIXED", 32, 5);
    expect(buildFamilyCurveRows([fixed.v], fixed.analytics, "FIXED", "tna")[0].spreadBps!).toBeCloseTo(60, 6);
    const tamar = bond("TAMAR", 32, 50);
    expect(buildFamilyCurveRows([tamar.v], tamar.analytics, "TAMAR", "tea")[0].spreadBps).toBe(50);
    expect(buildFamilyCurveRows([tamar.v], tamar.analytics, "TAMAR", "tna")[0].spreadBps!).toBeCloseTo(
      (teaToUnit(32, "tna") - teaToUnit(31.5, "tna")) * 100,
      6
    );
  });

  it("etiqueta la curva según la unidad", () => {
    expect(getCurveFamilyMeta("FIXED", "tna").yieldShortLabel).toBe("TNA");
    expect(getCurveFamilyMeta("DUAL", "tna").yieldLabel).toBe("TNA proyectada");
  });
});
