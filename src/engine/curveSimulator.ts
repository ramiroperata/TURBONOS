import type {
  ArsYieldMetric,
  BondValuation,
  CrossCurveAnalytics,
  CurvePoint,
  UsdPriceBasis,
} from "@/types/turbonos";
import { formatNumberAR } from "@/lib/format";
import { durationDays } from "./analyticsEngine";
import { computeEmbeddedPutAnalysis } from "./optionsEngine";
import { ARS_METRIC_LABEL, teaToUnit, unitToTea } from "./yieldDisplay";

export type CurveFamilyKey =
  | "SOBERANOS"
  | "BOPREAL"
  | "FIXED"
  | "CER"
  | "TAMAR"
  | "DUAL"
  | "DL";

export type FixedYieldMetric = ArsYieldMetric;

export type CurveSimMode = "parallel" | "target";

export const CURVE_FAMILIES: CurveFamilyKey[] = [
  "SOBERANOS",
  "BOPREAL",
  "FIXED",
  "CER",
  "TAMAR",
  "DUAL",
  "DL",
];

export interface CurveFamilyMeta {
  key: CurveFamilyKey;
  label: string;
  shortLabel: string;
  xAxisKind: "md" | "days";
  xAxisLabel: string;
  yieldLabel: string;
  yieldShortLabel: string;
  currency: "USD" | "ARS";
  band: number;
  shockMinBps: number;
  shockMaxBps: number;
  shockStepBps: number;
  shockPresetsBps: number[];
  description: string;
}

/** PUT del tenedor todavía ejercible. Las tasas van en la unidad que muestra el gráfico. */
export interface CurveRowPut {
  /** true: el punto está en la fecha del PUT; false: en el vencimiento. */
  plotted: boolean;
  paymentDate: string;
  daysToPut: number;
  yieldToPutPct: number;
  yieldToMaturityPct: number;
  flows: Array<{ daysFromSettlement: number; nominalAmount: number }>;
}

export interface FamilyCurveRow {
  ticker: string;
  quoteTicker: string;
  name: string;
  family: CurveFamilyKey;
  group: "NY" | "ARG" | "SINGLE";
  x: number;
  yieldPct: number;
  price: number;
  pv: number;
  displayCurrency: "ARS" | "USD";
  edgePct: number;
  spreadBps: number | null;
  modifiedDuration: number | null;
  daysToMaturity: number;
  valuation: BondValuation;
  put?: CurveRowPut;
}

export interface SimulatedBondResult {
  row: FamilyCurveRow;
  baseYieldPct: number;
  simulatedYieldPct: number;
  deltaBps: number;
  simulatedPrice: number | null;
  priceChangePct: number | null;
}

export interface CurveSimulationResult {
  mode: CurveSimMode;
  value: number;
  isActive: boolean;
  items: SimulatedBondResult[];
  avgBaseYieldPct: number | null;
  avgSimYieldPct: number | null;
  avgPriceChangePct: number | null;
  bestWinner: SimulatedBondResult | null;
}

export interface FittedCurveLines {
  primary: CurvePoint[];
  primaryLabel: string;
  secondary?: CurvePoint[];
  secondaryLabel?: string;
  band: number;
}

export interface CurveInsightItem {
  title: string;
  body: string;
}

const CURVE_FAMILY_SET = new Set<string>(CURVE_FAMILIES);

export function isCurveFamilyKey(key: string): key is CurveFamilyKey {
  return CURVE_FAMILY_SET.has(key);
}

export function matchesCurveFamily(
  v: BondValuation,
  family: CurveFamilyKey
): boolean {
  switch (family) {
    case "SOBERANOS":
      return v.bond.type === "HARD_DOLLAR";
    case "BOPREAL":
      return v.bond.type === "BOPREAL";
    case "FIXED":
      return v.bond.type === "FIXED";
    case "CER":
      return v.bond.type === "CER";
    case "TAMAR":
      return v.bond.type === "TAMAR";
    case "DUAL":
      return (
        v.bond.type === "DUAL_CER_TAMAR" || v.bond.type === "DUAL_TAMAR_DL"
      );
    case "DL":
      return v.bond.type === "DOLLAR_LINKED";
  }
}

/** Bandas y shocks cuando la curva se muestra en tasa mensual. */
const MONTHLY_RATE_SHOCKS = {
  band: 0.1,
  shockMinBps: -150,
  shockMaxBps: 150,
  shockStepBps: 5,
  shockPresetsBps: [-100, -50, -25, -10, 0, 50],
};

/** Familias que rinden una tasa nominal en pesos y admiten TNA / TEM / TEA. */
export function isPesoRateFamily(family: CurveFamilyKey): boolean {
  return family === "FIXED" || family === "TAMAR" || family === "DUAL";
}

/** Sin métrica explícita, cada familia usa la unidad en que se ajusta su curva. */
function pesoUnit(family: CurveFamilyKey, metric?: FixedYieldMetric): FixedYieldMetric {
  return metric ?? (family === "FIXED" ? "tem" : "tea");
}

/** true si la curva se muestra en TEM, donde los movimientos relevantes son de pocos pb. */
export function isMonthlyRate(family: CurveFamilyKey, metric?: FixedYieldMetric): boolean {
  return isPesoRateFamily(family) && pesoUnit(family, metric) === "tem";
}

export function getCurveFamilyMeta(
  family: CurveFamilyKey,
  fixedMetric?: FixedYieldMetric,
  usdPriceBasis?: UsdPriceBasis
): CurveFamilyMeta {
  const usdBasisTag = usdPriceBasis
    ? usdPriceBasis === "mep"
      ? "MEP"
      : "CCL"
    : null;
  switch (family) {
    case "SOBERANOS":
      return {
        key: "SOBERANOS",
        label: "Soberanos (HD)",
        shortLabel: "Soberanos",
        xAxisKind: "md",
        xAxisLabel: "Duración modificada (años)",
        yieldLabel: usdBasisTag ? `TIR USD ${usdBasisTag} (TEA)` : "TIR USD (TEA)",
        yieldShortLabel: usdBasisTag ? `TIR ${usdBasisTag}` : "TIR USD",
        currency: "USD",
        band: 0.25,
        shockMinBps: -500,
        shockMaxBps: 300,
        shockStepBps: 25,
        shockPresetsBps: [-300, -200, -100, -50, 0, 100],
        description:
          "Ajuste por legislación. El bono que se sale de su banda está desalineado con sus pares.",
      };
    case "BOPREAL":
      return {
        key: "BOPREAL",
        label: "BOPREAL",
        shortLabel: "BOPREAL",
        xAxisKind: "md",
        xAxisLabel: "Duración modificada (años)",
        yieldLabel: usdBasisTag ? `TIR USD ${usdBasisTag} (TEA)` : "TIR USD (TEA)",
        yieldShortLabel: usdBasisTag ? `TIR ${usdBasisTag}` : "TIR USD",
        currency: "USD",
        band: 0.25,
        shockMinBps: -400,
        shockMaxBps: 300,
        shockStepBps: 25,
        shockPresetsBps: [-300, -200, -100, -50, 0, 100],
        description:
          "Curva de bonos BCRA en dólares. Sensible a compresión de riesgo soberano y canje.",
      };
    case "FIXED": {
      const unit = pesoUnit(family, fixedMetric);
      return {
        key: "FIXED",
        label: "Tasa Fija",
        shortLabel: "Tasa Fija",
        xAxisKind: "days",
        xAxisLabel: "Plazo al vencimiento (días)",
        yieldLabel:
          unit === "tna" ? "TNA (12 × TEM)" : unit === "tea" ? "TEA nominal" : "TEM mensual",
        yieldShortLabel: ARS_METRIC_LABEL[unit],
        currency: "ARS",
        ...(unit === "tem"
          ? MONTHLY_RATE_SHOCKS
          : {
              // En TNA la banda es la misma que en TEM (0,1 pp), por 12.
              band: unit === "tna" ? 1.2 : 1.0,
              shockMinBps: -1000,
              shockMaxBps: 500,
              shockStepBps: 50,
              shockPresetsBps: [-500, -300, -200, -100, 0, 200],
            }),
        description:
          "LECAPs y BONCAPs en pesos. Alterná entre TNA, TEM y TEA: es la misma tasa en otra unidad.",
      };
    }
    case "CER":
      return {
        key: "CER",
        label: "CER",
        shortLabel: "CER",
        xAxisKind: "days",
        xAxisLabel: "Duration (días)",
        yieldLabel: "TIR Real (CER + %)",
        yieldShortLabel: "TIR Real",
        currency: "ARS",
        band: 0.5,
        shockMinBps: -600,
        shockMaxBps: 400,
        shockStepBps: 25,
        shockPresetsBps: [-400, -200, -100, -50, 0, 100],
        description:
          "Tasa real sobre CER. La simulación repricia flujos manteniendo constante la inflación del escenario.",
      };
    case "TAMAR":
      return {
        key: "TAMAR",
        label: "TAMAR",
        shortLabel: "TAMAR",
        xAxisKind: "days",
        xAxisLabel: "Plazo al vencimiento (días)",
        yieldLabel: `${ARS_METRIC_LABEL[pesoUnit(family, fixedMetric)]} proyectada`,
        yieldShortLabel: ARS_METRIC_LABEL[pesoUnit(family, fixedMetric)],
        currency: "ARS",
        ...(isMonthlyRate(family, fixedMetric)
          ? MONTHLY_RATE_SHOCKS
          : {
              band: 0.75,
              shockMinBps: -800,
              shockMaxBps: 400,
              shockStepBps: 50,
              shockPresetsBps: [-500, -300, -200, -100, 0, 200],
            }),
        description:
          "Bonos a tasa variable TAMAR según el sendero proyectado del escenario activo.",
      };
    case "DUAL":
      return {
        key: "DUAL",
        label: "Duales",
        shortLabel: "Duales",
        xAxisKind: "days",
        xAxisLabel: "Plazo al vencimiento (días)",
        yieldLabel: `${ARS_METRIC_LABEL[pesoUnit(family, fixedMetric)]} proyectada`,
        yieldShortLabel: ARS_METRIC_LABEL[pesoUnit(family, fixedMetric)],
        currency: "ARS",
        ...(isMonthlyRate(family, fixedMetric)
          ? MONTHLY_RATE_SHOCKS
          : {
              band: 0.75,
              shockMinBps: -800,
              shockMaxBps: 400,
              shockStepBps: 50,
              shockPresetsBps: [-500, -300, -200, -100, 0, 200],
            }),
        description:
          "Bonos duales valuados según la pata ganadora bajo los supuestos vigentes.",
      };
    case "DL":
      return {
        key: "DL",
        label: "Dólar Linked",
        shortLabel: "Dólar Linked",
        xAxisKind: "days",
        xAxisLabel: "Plazo al vencimiento (días)",
        yieldLabel: "TIR USD A3500",
        yieldShortLabel: "TIR USD",
        currency: "ARS",
        band: 0.5,
        shockMinBps: -600,
        shockMaxBps: 400,
        shockStepBps: 25,
        shockPresetsBps: [-400, -200, -100, -50, 0, 100],
        description:
          "Rendimiento sobre dólar oficial A3500. La simulación mantiene constante la devaluación esperada.",
      };
  }
}

/**
 * El spread vs curva se mide en la unidad del ajuste (TEM en tasa fija, TEA en TAMAR y
 * duales). Si el gráfico muestra otra, se pasa a pb de esa unidad: f(tasa) − f(tasa − spread).
 * Mostrar pb de TEM junto a TIRs en TEA lo subestimaba ~12 veces.
 */
function spreadInDisplayedMetric(
  v: BondValuation,
  spreadBps: number | null,
  family: CurveFamilyKey,
  metric?: FixedYieldMetric
): number | null {
  if (spreadBps === null || !isPesoRateFamily(family)) return spreadBps;
  const fitUnit = pesoUnit(family);
  const unit = pesoUnit(family, metric);
  if (unit === fitUnit) return spreadBps;
  if (v.impliedTEA === null) return null;
  const onCurveTea = unitToTea(teaToUnit(v.impliedTEA, fitUnit) - spreadBps / 100, fitUnit);
  return (teaToUnit(v.impliedTEA, unit) - teaToUnit(onCurveTea, unit)) * 100;
}

/** Tasa nominal en pesos del bono en la unidad mostrada. */
function nominalYield(
  v: BondValuation,
  family: CurveFamilyKey,
  metric?: FixedYieldMetric
): number | null {
  const unit = pesoUnit(family, metric);
  if (unit === "tem" && v.impliedTEM !== null) return v.impliedTEM;
  return v.impliedTEA !== null ? teaToUnit(v.impliedTEA, unit) : null;
}

/**
 * PUT de un bono a tasa fija (TY30P) mientras se pueda ejercer. El punto va a la fecha del PUT
 * si el modelo espera que se ejerza; si conviene seguir, queda en el vencimiento. Pasado el
 * último día de aviso el bono ya no tiene PUT y es uno más a vencimiento.
 */
function liveFixedPut(v: BondValuation, metric?: FixedYieldMetric): CurveRowPut | undefined {
  const option = v.bond.embeddedPut;
  if (!option || v.settlementDate > (option.exerciseDeadline ?? option.date)) return undefined;
  const put = computeEmbeddedPutAnalysis(v);
  if (!put || put.ytpPct === null || v.impliedTEA === null) return undefined;
  const unit = pesoUnit("FIXED", metric);
  return {
    plotted: put.isPutInTheMoney,
    paymentDate: put.putPaymentDate,
    daysToPut: put.daysToPut,
    yieldToPutPct: teaToUnit(put.ytpPct, unit),
    yieldToMaturityPct: teaToUnit(v.impliedTEA, unit),
    flows: put.putFlows,
  };
}

export function buildFamilyCurveRows(
  valuations: BondValuation[],
  analytics: CrossCurveAnalytics,
  family: CurveFamilyKey,
  fixedMetric?: FixedYieldMetric
): FamilyCurveRow[] {
  const rows: FamilyCurveRow[] = [];

  for (const v of valuations) {
    if (v.isAnomalousQuote || !matchesCurveFamily(v, family)) continue;
    if (v.marketPrice === null || v.marketPrice <= 0) continue;

    let group: "NY" | "ARG" | "SINGLE" = "SINGLE";
    let x: number | null = null;
    let yieldPct: number | null = null;
    let put: CurveRowPut | undefined;

    if (family === "SOBERANOS") {
      if (v.bond.law !== "NY" && v.bond.law !== "ARG") continue;
      group = v.bond.law;
      x = v.modifiedDuration;
      yieldPct = v.impliedTEA;
    } else if (family === "BOPREAL") {
      x = v.modifiedDuration;
      yieldPct = v.impliedTEA;
    } else if (family === "FIXED") {
      put = liveFixedPut(v, fixedMetric);
      x = put?.plotted ? put.daysToPut : v.daysToMaturity;
      yieldPct = put?.plotted ? put.yieldToPutPct : nominalYield(v, family, fixedMetric);
    } else if (family === "CER") {
      x = durationDays(v);
      yieldPct = v.realTIR;
    } else if (family === "TAMAR" || family === "DUAL") {
      x = v.daysToMaturity;
      yieldPct = nominalYield(v, family, fixedMetric);
    } else if (family === "DL") {
      x = v.daysToMaturity;
      yieldPct = v.usdOfficialTIR;
    }

    if (
      x === null ||
      !Number.isFinite(x) ||
      x <= 0 ||
      yieldPct === null ||
      !Number.isFinite(yieldPct)
    ) {
      continue;
    }

    rows.push({
      ticker: v.bond.ticker,
      quoteTicker: v.quoteTicker,
      name: v.bond.name,
      family,
      group,
      x,
      yieldPct,
      price: v.marketPrice,
      pv: v.presentValue,
      displayCurrency: v.displayCurrency,
      edgePct: (v.presentValue / v.marketPrice - 1) * 100,
      spreadBps: spreadInDisplayedMetric(
        v,
        analytics.metricsByTicker[v.bond.ticker]?.spreadVsCurveBps ?? null,
        family,
        fixedMetric
      ),
      modifiedDuration: v.modifiedDuration,
      daysToMaturity: v.daysToMaturity,
      valuation: v,
      ...(put ? { put } : {}),
    });
  }

  return rows.sort((a, b) => a.x - b.x);
}

export function priceFlowsAtNominalTea(
  v: { projectedFlows: Array<{ daysFromSettlement: number; nominalAmount: number }> },
  nominalTeaPct: number
): number | null {
  const r = nominalTeaPct / 100;
  if (!Number.isFinite(r) || r <= -0.95) return null;
  let sum = 0;
  let hasPositiveFlow = false;
  for (const f of v.projectedFlows) {
    if (f.daysFromSettlement <= 0) continue;
    hasPositiveFlow = true;
    sum += f.nominalAmount / Math.pow(1 + r, f.daysFromSettlement / 365);
  }
  return hasPositiveFlow && sum > 0 && Number.isFinite(sum) ? sum : null;
}

/**
 * Convierte la tasa nativa objetivo a TEA nominal para descontar `projectedFlows`,
 * usando la inversa exacta de la unidad mostrada en Tasa Fija, TAMAR y Duales y la identidad exacta de Fisher
 * para CER y Dólar Linked (manteniendo inflación / devaluación implícita del escenario).
 */
export function repriceBondAtNativeYield(
  v: BondValuation,
  family: CurveFamilyKey,
  targetNativeYieldPct: number,
  fixedMetric?: FixedYieldMetric
): number | null {
  if (!Number.isFinite(targetNativeYieldPct)) return null;
  const clampedTarget = Math.max(-50, targetNativeYieldPct);

  let nominalTeaPct: number | null = null;
  let baseNativePct: number | null = null;

  if (family === "SOBERANOS" || family === "BOPREAL") {
    baseNativePct = v.impliedTEA;
    nominalTeaPct = clampedTarget;
  } else if (isPesoRateFamily(family)) {
    baseNativePct = nominalYield(v, family, fixedMetric);
    nominalTeaPct = unitToTea(clampedTarget, pesoUnit(family, fixedMetric));
  } else if (family === "CER") {
    baseNativePct = v.realTIR;
    if (
      v.impliedTEA !== null &&
      v.realTIR !== null &&
      1 + v.realTIR / 100 > 0.05 &&
      1 + v.impliedTEA / 100 > 0.05
    ) {
      const grossNom =
        ((1 + v.impliedTEA / 100) * (1 + clampedTarget / 100)) /
        (1 + v.realTIR / 100);
      nominalTeaPct = (grossNom - 1) * 100;
    }
  } else if (family === "DL") {
    baseNativePct = v.usdOfficialTIR;
    if (
      v.impliedTEA !== null &&
      v.usdOfficialTIR !== null &&
      1 + v.usdOfficialTIR / 100 > 0.05 &&
      1 + v.impliedTEA / 100 > 0.05
    ) {
      const grossNom =
        ((1 + v.impliedTEA / 100) * (1 + clampedTarget / 100)) /
        (1 + v.usdOfficialTIR / 100);
      nominalTeaPct = (grossNom - 1) * 100;
    }
  }

  if (nominalTeaPct !== null) {
    const exact = priceFlowsAtNominalTea(v, nominalTeaPct);
    if (exact !== null) return exact;
  }

  // Fallback defensivo por duración + convexidad si faltan flujos o impliedTEA
  if (
    v.marketPrice !== null &&
    v.marketPrice > 0 &&
    v.modifiedDuration !== null &&
    baseNativePct !== null
  ) {
    const delta =
      isPesoRateFamily(family)
        ? (unitToTea(clampedTarget, pesoUnit(family, fixedMetric)) -
            unitToTea(baseNativePct, pesoUnit(family, fixedMetric))) /
          100
        : (clampedTarget - baseNativePct) / 100;
    const conv = v.convexity ?? 0;
    const px =
      v.marketPrice * (1 - v.modifiedDuration * delta + 0.5 * conv * delta * delta);
    return px > 0 && Number.isFinite(px) ? px : null;
  }

  return null;
}

/**
 * Precio simulado de una fila. Con un PUT vigente el tenedor elige lo que más vale: si las
 * tasas suben, el rescate pone el piso; si bajan, conviene quedarse hasta el vencimiento.
 */
function simulatedRowPrice(
  row: FamilyCurveRow,
  family: CurveFamilyKey,
  mode: CurveSimMode,
  value: number,
  simulatedYieldPct: number,
  fixedMetric?: FixedYieldMetric
): number | null {
  if (!row.put) {
    return repriceBondAtNativeYield(row.valuation, family, simulatedYieldPct, fixedMetric);
  }
  const shifted = (basePct: number) =>
    Math.max(-50, mode === "parallel" ? basePct + value / 100 : value);
  const toMaturity = repriceBondAtNativeYield(
    row.valuation,
    family,
    shifted(row.put.yieldToMaturityPct),
    fixedMetric
  );
  const toPut = priceFlowsAtNominalTea(
    { projectedFlows: row.put.flows },
    unitToTea(shifted(row.put.yieldToPutPct), pesoUnit(family, fixedMetric))
  );
  if (toMaturity === null || toPut === null) return toMaturity ?? toPut;
  return Math.max(toMaturity, toPut);
}

export function simulateCurve(
  rows: FamilyCurveRow[],
  family: CurveFamilyKey,
  mode: CurveSimMode,
  value: number,
  fixedMetric?: FixedYieldMetric
): CurveSimulationResult {
  const isActive = mode === "target" ? rows.length > 0 : Math.abs(value) >= 0.5;

  const items: SimulatedBondResult[] = rows.map((row) => {
    const rawSimYield = mode === "parallel" ? row.yieldPct + value / 100 : value;
    const simulatedYieldPct = Math.max(-50, rawSimYield);
    const deltaBps = (simulatedYieldPct - row.yieldPct) * 100;

    if (!isActive) {
      return {
        row,
        baseYieldPct: row.yieldPct,
        simulatedYieldPct: row.yieldPct,
        deltaBps: 0,
        simulatedPrice: row.price,
        priceChangePct: 0,
      };
    }

    const simulatedPrice = simulatedRowPrice(
      row,
      family,
      mode,
      value,
      simulatedYieldPct,
      fixedMetric
    );
    const priceChangePct =
      simulatedPrice !== null && row.price > 0
        ? (simulatedPrice / row.price - 1) * 100
        : null;

    return {
      row,
      baseYieldPct: row.yieldPct,
      simulatedYieldPct,
      deltaBps,
      simulatedPrice,
      priceChangePct,
    };
  });

  if (items.length === 0) {
    return {
      mode,
      value,
      isActive,
      items: [],
      avgBaseYieldPct: null,
      avgSimYieldPct: null,
      avgPriceChangePct: null,
      bestWinner: null,
    };
  }

  const avgBaseYieldPct =
    items.reduce((acc, it) => acc + it.baseYieldPct, 0) / items.length;
  const avgSimYieldPct =
    items.reduce((acc, it) => acc + it.simulatedYieldPct, 0) / items.length;

  const withChange = items.filter((it) => it.priceChangePct !== null);
  const avgPriceChangePct =
    withChange.length > 0
      ? withChange.reduce((acc, it) => acc + it.priceChangePct!, 0) /
        withChange.length
      : null;

  const bestWinner =
    withChange.length > 0
      ? [...withChange].sort((a, b) => b.priceChangePct! - a.priceChangePct!)[0]
      : null;

  return {
    mode,
    value,
    isActive,
    items,
    avgBaseYieldPct,
    avgSimYieldPct,
    avgPriceChangePct,
    bestWinner,
  };
}

export function getFittedCurveLines(
  analytics: CrossCurveAnalytics,
  family: CurveFamilyKey,
  fixedMetric?: FixedYieldMetric
): FittedCurveLines {
  const meta = getCurveFamilyMeta(family, fixedMetric);
  const unit = pesoUnit(family, fixedMetric);
  const fromTea = (points: CurvePoint[]) =>
    unit === "tea" ? points : points.map((p) => ({ x: p.x, y: teaToUnit(p.y, unit) }));
  switch (family) {
    case "SOBERANOS":
      return {
        primary: analytics.sovereignNyCurve.points,
        primaryLabel: "Ley NY (GD)",
        secondary: analytics.sovereignArgCurve.points,
        secondaryLabel: "Ley arg (AL/AE)",
        band: meta.band,
      };
    case "BOPREAL":
      return {
        primary: analytics.boprealCurve.points,
        primaryLabel: "Curva BOPREAL",
        band: meta.band,
      };
    case "FIXED":
      return {
        primary:
          unit === "tem"
            ? analytics.fixedTemCurve.points
            : unit === "tea"
              ? analytics.fixedTeaCurve.points
              : analytics.fixedTemCurve.points.map((p) => ({ x: p.x, y: p.y * 12 })),
        primaryLabel: `Curva Tasa Fija (${ARS_METRIC_LABEL[unit]})`,
        band: meta.band,
      };
    case "CER":
      return {
        primary: analytics.cerRealCurve.points,
        primaryLabel: "Curva CER real",
        band: meta.band,
      };
    case "TAMAR":
      return {
        primary: fromTea(analytics.tamarCurve.points),
        primaryLabel: "Curva TAMAR",
        band: meta.band,
      };
    case "DUAL":
      return {
        primary: fromTea(analytics.dualCurve.points),
        primaryLabel: "Curva Duales",
        band: meta.band,
      };
    case "DL":
      return {
        primary: analytics.dlCurve.points,
        primaryLabel: "Curva Dólar Linked",
        band: meta.band,
      };
  }
}

export function buildSimulatedCurveLine(
  points: CurvePoint[],
  mode: CurveSimMode,
  value: number,
  fallbackRows?: FamilyCurveRow[]
): CurvePoint[] {
  if (mode === "target") {
    const xs =
      points.length >= 2
        ? points.map((p) => p.x)
        : (fallbackRows ?? []).map((r) => r.x);
    if (xs.length === 0) return [];
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const y = Math.max(-50, value);
    return [
      { x: Number(minX.toFixed(3)), y: Number(y.toFixed(3)) },
      { x: Number(maxX.toFixed(3)), y: Number(y.toFixed(3)) },
    ];
  }

  const deltaPct = value / 100;
  return points.map((p) => ({
    x: Number(p.x.toFixed(3)),
    y: Number(Math.max(-50, p.y + deltaPct).toFixed(3)),
  }));
}

export function buildFamilyCurveInsights(
  family: CurveFamilyKey,
  rows: FamilyCurveRow[],
  analytics: CrossCurveAnalytics,
  fixedMetric?: FixedYieldMetric,
  usdPriceBasis?: UsdPriceBasis
): CurveInsightItem[] {
  const out: CurveInsightItem[] = [];

  if (family === "SOBERANOS") {
    const s = analytics.sovereignStats;
    if (s.shortLegTirPct !== null && s.longLegTirPct !== null) {
      const slope = (s.longLegTirPct - s.shortLegTirPct) * 100;
      out.push({
        title:
          slope > 0
            ? `La curva tiene pendiente positiva: el tramo largo paga ${formatNumberAR(slope, 0)} pb más.`
            : `La curva está invertida: el tramo corto paga ${formatNumberAR(-slope, 0)} pb más.`,
        body:
          slope > 0
            ? "Alargar duración suma rendimiento, a cambio de más sensibilidad a la tasa."
            : "El mercado cobra más por el corto plazo: suele señalar estrés de refinanciación.",
      });
    }
    if (s.medianLegislationSpreadBps !== null) {
      out.push({
        title: `Ley argentina rinde ${formatNumberAR(s.medianLegislationSpreadBps, 0)} pb más que Ley NY (mediana).`,
        body: "Es la prima por riesgo legal. Si se comprime, los AL/AE ganan contra sus pares GD.",
      });
    }
    const outlier = [...rows]
      .filter((r) => r.spreadBps !== null)
      .sort((a, b) => Math.abs(b.spreadBps!) - Math.abs(a.spreadBps!))[0];
    if (outlier && outlier.spreadBps !== null) {
      const above = outlier.spreadBps > 0;
      out.push({
        title: `${outlier.ticker} es el bono más alejado de su curva (${above ? "+" : ""}${formatNumberAR(outlier.spreadBps, 0)} pb).`,
        body: above
          ? "Rinde por encima de lo que su plazo justifica: candidato si esperás compresión."
          : "Rinde por debajo de su curva: está caro contra sus pares.",
      });
    }
    return out;
  }

  const meta = getCurveFamilyMeta(family, fixedMetric, usdPriceBasis);

  if (rows.length >= 2) {
    const first = rows[0];
    const last = rows[rows.length - 1];
    const slopeBps = (last.yieldPct - first.yieldPct) * 100;
    const isFlat = Math.abs(slopeBps) < 5;
    out.push({
      title: isFlat
        ? `Curva ${meta.shortLabel} prácticamente plana entre ${first.ticker} y ${last.ticker}.`
        : slopeBps > 0
          ? `Pendiente positiva: ${last.ticker} rinde ${formatNumberAR(slopeBps, 0)} pb más que ${first.ticker}.`
          : `Curva invertida: ${first.ticker} paga ${formatNumberAR(-slopeBps, 0)} pb más que ${last.ticker}.`,
      body: isFlat
        ? "Diferencia mínima entre el tramo corto y el largo de la curva."
        : slopeBps > 0
          ? "El tramo largo compensa más duración con mayor tasa implícita."
          : "El mercado exige mayor rendimiento en el corto plazo que en los vencimientos largos.",
    });
  }

  if (rows.length > 0) {
    const avgYield =
      rows.reduce((acc, r) => acc + r.yieldPct, 0) / rows.length;
    const headline = analytics.headlinesByFamily[family];
    out.push({
      title: `Nivel promedio de la curva: ${formatNumberAR(avgYield, 2)}% ${meta.yieldShortLabel}.`,
      body: headline || meta.description,
    });
  }

  const outlier = [...rows]
    .filter((r) => r.spreadBps !== null)
    .sort((a, b) => Math.abs(b.spreadBps!) - Math.abs(a.spreadBps!))[0];
  if (outlier && outlier.spreadBps !== null) {
    const above = outlier.spreadBps > 0;
    out.push({
      title: `${outlier.ticker} es el más desalineado (${above ? "+" : ""}${formatNumberAR(outlier.spreadBps, 0)} pb vs curva).`,
      body: above
        ? "Rinde por encima de su curva ajustada: potencial compresión si arbitra con pares."
        : "Rinde por debajo de su curva ajustada: luce exigente frente al resto de la familia.",
    });
  }

  return out;
}
