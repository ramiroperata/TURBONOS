import type { AllocationCut } from "@/engine/portfolio/allocation";
import type { TargetWeights } from "@/engine/portfolio/targets";
import { readPortfolioPref, writePortfolioPref } from "@/lib/storage";

/** Objetivos de composición que carga el usuario. Viven en el navegador, como la cartera. */

export interface TargetPlan {
  /** Hasta cuántos puntos de diferencia cuentan como estar en el objetivo. */
  tolerancePp: number;
  /** Un juego de objetivos por cada forma de agrupar: por clase, por moneda… */
  cuts: Partial<Record<AllocationCut, TargetWeights>>;
}

/** Por id de cartera. */
export type PortfolioTargets = Record<string, TargetPlan>;

export const TOLERANCES_PP = [1, 2, 5, 10] as const;
export const EMPTY_PLAN: TargetPlan = { tolerancePp: 5, cuts: {} };

const CUTS: readonly AllocationCut[] = ["clase", "sector", "vencimiento", "credito", "moneda", "dolar", "emisor", "grupo"];
const MAX_LABELS = 60;
const MAX_LABEL_LENGTH = 120;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function readWeights(raw: unknown): TargetWeights | null {
  if (!isRecord(raw)) return null;
  const entries = Object.entries(raw).filter(
    (e): e is [string, number] => e[0] !== "" && e[0].length <= MAX_LABEL_LENGTH && typeof e[1] === "number" && e[1] >= 0 && e[1] <= 100
  );
  return entries.length > 0 ? Object.fromEntries(entries.slice(0, MAX_LABELS)) : null;
}

/** Descarta lo que no se puede leer. Una cartera sin ningún objetivo no se guarda. */
export function sanitizeTargets(raw: unknown): PortfolioTargets {
  if (!isRecord(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw).flatMap(([portfolioId, plan]) => {
      if (!isRecord(plan) || !isRecord(plan.cuts)) return [];
      const saved = plan.cuts;
      const cuts = Object.fromEntries(
        CUTS.flatMap((cut) => {
          const weights = readWeights(saved[cut]);
          return weights ? [[cut, weights]] : [];
        })
      );
      if (Object.keys(cuts).length === 0) return [];
      const tolerancePp = TOLERANCES_PP.find((t) => t === plan.tolerancePp) ?? EMPTY_PLAN.tolerancePp;
      return [[portfolioId, { tolerancePp, cuts }]];
    })
  );
}

export const readRawTargets = (): string | null => readPortfolioPref("targets");

export function parseTargets(raw: string | null): PortfolioTargets {
  if (!raw) return {};
  try {
    return sanitizeTargets(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function saveTargets(targets: PortfolioTargets): boolean {
  const clean = sanitizeTargets(targets);
  return writePortfolioPref("targets", Object.keys(clean).length === 0 ? null : JSON.stringify(clean));
}
