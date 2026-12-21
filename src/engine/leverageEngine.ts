import { IVA_RATE } from "./executionEngine";

/**
 * Apalancamiento con caución tomadora en BYMA.
 * - TNA tomadora: colocadora publicada + margen tomador (spread de mercado, sin comisiones).
 * - CFT: TNA tomadora + comisión del ALyC + gasto de administración de garantías (0,045% cada 30 días,
 *   prorrateable), con IVA sobre los gastos (los intereses de caución no llevan IVA).
 * - Margin call: con activos A, pasivo al vencimiento L y aforo a, la caída de precios que obliga a reponer
 *   garantías es d* = 1 − L / (A·a).
 */

export interface LeverageInputs {
  /** Capital propio (en pesos). */
  equity: number;
  /** Múltiplo de apalancamiento: activos totales / capital propio (1 = sin apalancar). */
  leverage: number;
  /** TEA del activo comprado (%). */
  assetTeaPct: number;
  /** TNA de la caución colocadora (%). */
  caucionTnaPct: number;
  /** Puntos de TNA sobre la colocadora para tomar (default 0). */
  takerMarginPct?: number;
  /** Comisión del ALyC sobre la caución, expresada como TNA (%). */
  brokerTnaPct: number;
  /** Gasto de administración de garantías cada 30 días (%). */
  guaranteeFeePct30d: number;
  /** Plazo de la caución en días corridos. */
  days: number;
  /** Aforo de la especie en garantía (0–1). */
  haircutFactor: number;
}

export const DEFAULT_LEVERAGE: Omit<LeverageInputs, "assetTeaPct" | "caucionTnaPct" | "takerMarginPct"> = {
  equity: 10_000_000,
  leverage: 1.5,
  brokerTnaPct: 2,
  guaranteeFeePct30d: 0.045,
  days: 7,
  haircutFactor: 0.9,
};

/** Aforos de referencia de la matriz de garantías BYMA. */
export const AFORO_PRESETS: Array<{ id: string; label: string; factor: number }> = [
  { id: "lecap", label: "LECAP / Renta fija L0–L2", factor: 0.9 },
  { id: "l3", label: "Lista L3", factor: 0.75 },
  { id: "l4", label: "Listas L4–L7", factor: 0.65 },
];

export interface LeverageResult {
  assets: number;
  borrowed: number;
  /** Costo financiero total anual (TNA %). */
  cftTnaPct: number;
  /** Pasivo al vencimiento de la caución. */
  liabilityAtMaturity: number;
  /** Caída de precios que dispara el margin call (%). null sin deuda. */
  marginCallDropPct: number | null;
  /** Misma caída con un recorte de aforo de `stressAforoPts` puntos. */
  marginCallDropStressPct: number | null;
  /** Ya en margin call desde el inicio (aforo insuficiente para el apalancamiento elegido). */
  immediateCall: boolean;
  /** Ganancia neta sobre capital propio en el plazo (%). */
  roePeriodPct: number;
  /** Misma ganancia anualizada (TEA %). */
  roeTeaPct: number;
  /** Ganancia del activo sin apalancar, anualizada (TEA %), para comparar. */
  unleveredTeaPct: number;
  /** Spread TEA activo − CFT en TEA (pp). */
  carrySpreadPct: number;
}

/** TNA que paga quien toma caución: colocadora + margen tomador. */
export function takerCaucionTna(placementTnaPct: number, takerMarginPct = 0): number {
  return placementTnaPct + Math.max(0, takerMarginPct);
}

export function computeCaucionCft(i: Pick<LeverageInputs, "caucionTnaPct" | "takerMarginPct" | "brokerTnaPct" | "guaranteeFeePct30d">): number {
  const guaranteeTna = i.guaranteeFeePct30d * (365 / 30);
  return takerCaucionTna(i.caucionTnaPct, i.takerMarginPct) + (i.brokerTnaPct + guaranteeTna) * (1 + IVA_RATE);
}

export function computeLeverage(i: LeverageInputs, stressAforoPts = 10): LeverageResult {
  const lev = Math.max(1, i.leverage);
  const days = Math.max(1, i.days);
  const assets = i.equity * lev;
  const borrowed = assets - i.equity;
  const cftTnaPct = computeCaucionCft(i);
  const liabilityAtMaturity = borrowed * (1 + (cftTnaPct / 100) * (days / 365));

  const dropFor = (a: number): number | null => {
    if (borrowed <= 0) return null;
    if (!(a > 0)) return 0;
    return (1 - liabilityAtMaturity / (assets * a)) * 100;
  };
  const marginCallDropPct = dropFor(i.haircutFactor);
  const marginCallDropStressPct = dropFor(Math.max(0, i.haircutFactor - stressAforoPts / 100));

  const assetGrowth = Math.pow(1 + i.assetTeaPct / 100, days / 365);
  const endEquity = assets * assetGrowth - liabilityAtMaturity;
  const roePeriodPct = (endEquity / i.equity - 1) * 100;
  const roeTeaPct =
    endEquity > 0 ? (Math.pow(endEquity / i.equity, 365 / days) - 1) * 100 : -100;
  const cftTea = (Math.pow(1 + (cftTnaPct / 100) * (days / 365), 365 / days) - 1) * 100;

  return {
    assets,
    borrowed,
    cftTnaPct,
    liabilityAtMaturity,
    marginCallDropPct,
    marginCallDropStressPct,
    immediateCall: marginCallDropPct !== null && marginCallDropPct <= 0,
    roePeriodPct,
    roeTeaPct,
    unleveredTeaPct: i.assetTeaPct,
    carrySpreadPct: i.assetTeaPct - cftTea,
  };
}

/** Tabla por múltiplo de apalancamiento para elegir un nivel prudente. */
export function leverageGrid(i: LeverageInputs, multiples = [1.25, 1.5, 2, 2.5, 3]) {
  return multiples.map((m) => ({ leverage: m, ...computeLeverage({ ...i, leverage: m }) }));
}
