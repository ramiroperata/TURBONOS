import type {
  ArsYieldMetric,
  BondType,
  BondValuation,
  UsdPriceBasis,
  UsdYieldConvention,
  YieldUnit,
} from "@/types/turbonos";
import { semiannualYieldToTea, teaToSemiannualYield, teaToTem } from "./dcfEngine";

/**
 * Unidades en que se muestra una misma tasa. El motor calcula y compara siempre en TEA;
 * esto es solo presentación. TNA = 12 × TEM, igual que `impliedTNA` (Secretaría de Finanzas).
 */
export function teaToUnit(teaPct: number, unit: YieldUnit): number {
  switch (unit) {
    case "tem":
      return teaToTem(teaPct);
    case "tna":
      return teaToTem(teaPct) * 12;
    case "sa":
      return teaToSemiannualYield(teaPct);
    default:
      return teaPct;
  }
}

/** Inversa de `teaToUnit`. */
export function unitToTea(valuePct: number, unit: YieldUnit): number {
  switch (unit) {
    case "tem":
    case "tna": {
      const tem = (unit === "tna" ? valuePct / 12 : valuePct) / 100;
      return tem <= -0.95 ? -99 : (Math.pow(1 + tem, 12) - 1) * 100;
    }
    case "sa":
      return semiannualYieldToTea(valuePct);
    default:
      return valuePct;
  }
}

/** TEA a la que se llega si la tasa, medida en `unit`, sube `bps`. 100 pb de TNA son más que 100 pb de TEA. */
export function teaAfterRise(teaPct: number, bps: number, unit: YieldUnit): number {
  return unitToTea(teaToUnit(teaPct, unit) + bps / 100, unit);
}

/** Suba de tasa de la columna "+100 pb" de las tablas. */
export const TABLE_RATE_RISE_BPS = 100;

/** Unidad de esa suba en pesos: la que se muestra, salvo con TEM, donde 100 pb serían más de 12 puntos de TNA. */
export const arsRiseUnit = (metric: ArsYieldMetric): "tna" | "tea" => (metric === "tea" ? "tea" : "tna");

export const ARS_METRICS: ArsYieldMetric[] = ["tna", "tem", "tea"];

export const ARS_METRIC_LABEL: Record<ArsYieldMetric, string> = {
  tna: "TNA",
  tem: "TEM",
  tea: "TEA",
};

/** Nombre del dólar de cada especie, para usar en una frase: "sin precio en cable". */
export const DOLLAR_NAME: Record<UsdPriceBasis, string> = { mep: "MEP", ccl: "cable" };

export function usdYieldLabel(convention: UsdYieldConvention): string {
  return convention === "sa" ? "TIR (semestral)" : "TIR (TEA)";
}

/** Tipos que rinden una tasa nominal en pesos: los únicos a los que aplica TNA / TEM / TEA. */
export function isArsNominalType(type: BondType): boolean {
  return (
    type === "FIXED" ||
    type === "TAMAR" ||
    type === "DUAL_CER_TAMAR" ||
    type === "DUAL_TAMAR_DL"
  );
}

/** Tasa principal de un bono con su etiqueta corta, en la unidad elegida para su moneda. */
export function displayYieldForBond(
  v: BondValuation,
  usdConvention: UsdYieldConvention,
  arsMetric: ArsYieldMetric
): { value: number | null; label: string } {
  if (isArsNominalType(v.bond.type)) {
    return {
      value: v.impliedTEA !== null ? teaToUnit(v.impliedTEA, arsMetric) : null,
      label: ARS_METRIC_LABEL[arsMetric],
    };
  }
  if (v.bond.type === "CER") return { value: v.realTIR, label: "TIR Real" };
  if (v.bond.type === "DOLLAR_LINKED") return { value: v.usdOfficialTIR, label: "TIR A3500" };
  return {
    value: usdConvention === "sa" ? v.impliedTirSA : v.impliedTEA,
    label: usdYieldLabel(usdConvention),
  };
}

/**
 * TIR de una punta (bid o ask), que el motor da en TEA nominal. CER y dólar linked quedan en
 * TEA porque la punta incluye la inflación o la devaluación proyectada: no es su TIR real.
 */
export function sideYieldForBond(
  type: BondType,
  teaPct: number | null,
  usdConvention: UsdYieldConvention,
  arsMetric: ArsYieldMetric
): { value: number | null; label: string } {
  if (isArsNominalType(type)) {
    return {
      value: teaPct !== null ? teaToUnit(teaPct, arsMetric) : null,
      label: ARS_METRIC_LABEL[arsMetric],
    };
  }
  const unit = type === "HARD_DOLLAR" || type === "BOPREAL" ? usdConvention : "tea";
  return { value: teaPct !== null ? teaToUnit(teaPct, unit) : null, label: usdYieldLabel(unit) };
}

/**
 * Etiqueta y conversión para los históricos, que se guardan en TEM (tasa fija), TIR real (CER),
 * TIR A3500 (dólar linked) y TEA (el resto).
 */
export function historyDisplayForType(
  type: BondType,
  usdConvention: UsdYieldConvention,
  arsMetric: ArsYieldMetric
): { label: string; storedUnit: YieldUnit; displayUnit: YieldUnit } {
  if (type === "CER") return { label: "TIR Real", storedUnit: "tea", displayUnit: "tea" };
  if (type === "DOLLAR_LINKED") {
    return { label: "TIR A3500", storedUnit: "tea", displayUnit: "tea" };
  }
  if (isArsNominalType(type)) {
    return {
      label: type === "FIXED" ? ARS_METRIC_LABEL[arsMetric] : `${ARS_METRIC_LABEL[arsMetric]} proyectada`,
      storedUnit: type === "FIXED" ? "tem" : "tea",
      displayUnit: arsMetric,
    };
  }
  // Los cierres se guardan siempre en MEP, aunque la pantalla esté en cable.
  return { label: `${usdYieldLabel(usdConvention)} MEP`, storedUnit: "tea", displayUnit: usdConvention };
}
