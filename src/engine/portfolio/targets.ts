/**
 * Objetivos de composición: cuánto pesa hoy cada grupo contra lo que el usuario se propuso, y cuánta plata separa
 * una cosa de la otra. Es una resta sobre sus propios objetivos: no elige papeles ni incluye costos.
 */
import { BOND_CLASS_LABELS } from "@/engine/portfolioEngine";
import { ASSET_CLASS_LABEL } from "./book";
import { DOLLAR_LINK_LABELS } from "./dollarLink";
import { CREDIT_LABELS, MATURITY_ORDER, RISK_CURRENCY_LABELS, type AllocationBar, type AllocationCut } from "./allocation";

/** Peso buscado de cada grupo, en %. Un grupo que no está no tiene objetivo; 0 es querer salir. */
export type TargetWeights = Record<string, number>;

export type TargetStatus = "in_range" | "over" | "under" | "no_target";

export interface TargetRow {
  label: string;
  valueArs: number;
  currentPct: number;
  targetPct: number | null;
  /** Puntos de más (positivo) o de menos sobre el objetivo. */
  gapPp: number | null;
  /** Lo que habría que sumar (positivo) o bajar para quedar justo en el objetivo. */
  moveArs: number | null;
  /** Lo mismo al MEP. null si falta el dólar. */
  moveUsd: number | null;
  status: TargetStatus;
}

export interface TargetComparison {
  rows: TargetRow[];
  /** Suma de los objetivos, en %. */
  assignedPct: number;
  /** Lo que hoy pesan los grupos sin objetivo, en %. */
  untargetedPct: number;
}

/** Los pesos se cargan con un decimal: lo que sobra es redondeo de la suma. */
const ROUNDING = 1e-6;

export const sumTargets = (targets: TargetWeights): number => Object.values(targets).reduce((s, v) => s + v, 0);
export const isOverAssigned = (targets: TargetWeights): boolean => sumTargets(targets) > 100 + ROUNDING;
export const isFullyAssigned = (targets: TargetWeights): boolean => Math.abs(sumTargets(targets) - 100) <= ROUNDING;

/** `tolerancePp`: hasta cuántos puntos de diferencia cuentan como estar en el objetivo. */
export function compareTargets(bars: readonly AllocationBar[], targets: TargetWeights, tolerancePp: number, mep: number | null): TargetComparison {
  const totalArs = bars.reduce((s, b) => s + b.valueArs, 0);
  const held = new Map(bars.map((b) => [b.label, b]));
  const labels = [...held.keys(), ...Object.keys(targets).filter((label) => !held.has(label))];
  const rows = labels.map((label): TargetRow => {
    const valueArs = held.get(label)?.valueArs ?? 0;
    const currentPct = held.get(label)?.weightPct ?? 0;
    if (!Object.hasOwn(targets, label)) {
      return { label, valueArs, currentPct, targetPct: null, gapPp: null, moveArs: null, moveUsd: null, status: "no_target" };
    }
    const targetPct = targets[label];
    const gapPp = currentPct - targetPct;
    const moveArs = (targetPct / 100) * totalArs - valueArs;
    return {
      label,
      valueArs,
      currentPct,
      targetPct,
      gapPp,
      moveArs,
      moveUsd: mep !== null && mep > 0 ? moveArs / mep : null,
      status: Math.abs(gapPp) <= tolerancePp + ROUNDING ? "in_range" : gapPp > 0 ? "over" : "under",
    };
  });
  return {
    rows,
    assignedPct: sumTargets(targets),
    untargetedPct: rows.reduce((s, r) => (r.status === "no_target" ? s + r.currentPct : s), 0),
  };
}

const KNOWN_LABELS: Partial<Record<AllocationCut, readonly string[]>> = {
  clase: [...BOND_CLASS_LABELS, "Provinciales", ...Object.values(ASSET_CLASS_LABEL).filter((label) => label !== ASSET_CLASS_LABEL.other)],
  vencimiento: MATURITY_ORDER,
  credito: CREDIT_LABELS,
  moneda: RISK_CURRENCY_LABELS,
  dolar: DOLLAR_LINK_LABELS,
};

/** Grupos que se pueden sumar aunque hoy no se tenga nada ahí. Sector, emisor y grupo solo ofrecen lo que hay. */
export const knownLabels = (cut: AllocationCut): readonly string[] => KNOWN_LABELS[cut] ?? [];
