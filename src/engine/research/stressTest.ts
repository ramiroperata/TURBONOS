/**
 * Pruebas de estrés hipotéticas por clase de activo, shocks editables por papel y shock condicional
 * basado en la matriz de covarianzas. Módulo puro, sin React, Next, red ni variables de entorno.
 */
import type {
  CovarianceAnalysis,
  ResearchAssetId,
  StressAssetImpact,
  StressGroupKey,
  StressScenarioPreset,
  StressTestResult,
} from "@/types/research";

const VAR_FLAT = 1e-12;
const MIN_SHOCK = -1;
const MAX_SHOCK = 5;

const clampShock = (s: number) => (Number.isFinite(s) ? Math.max(MIN_SHOCK, Math.min(MAX_SHOCK, s)) : 0);

export const STRESS_SCENARIOS: readonly StressScenarioPreset[] = [
  {
    id: "global_crash",
    label: "Crash bursátil global",
    note: "Fuerte caída de acciones globales y riesgo local, con cobertura parcial de bonos del Tesoro.",
    shocksByGroup: { equity: -0.3, bonds: 0.06, commodity: -0.1, argentina: -0.4 },
  },
  {
    id: "rate_hike",
    label: "Suba brusca de tasas (2022)",
    note: "Shock de inflación y endurecimiento monetario: caen tanto acciones como bonos.",
    shocksByGroup: { equity: -0.2, bonds: -0.15, commodity: 0.05, argentina: -0.25 },
  },
  {
    id: "argentina_stress",
    label: "Estrés local Argentina",
    note: "Evento local de riesgo soberano/acciones argentinas sin contagio al resto del mundo.",
    shocksByGroup: { equity: 0, bonds: 0, commodity: 0, argentina: -0.45 },
  },
  {
    id: "stagflation",
    label: "Estanflación",
    note: "Bajo crecimiento con inflación alta: suben materias primas y sufren acciones y bonos.",
    shocksByGroup: { equity: -0.18, bonds: -0.12, commodity: 0.2, argentina: -0.3 },
  },
];

/** Mapea un escenario predefinido a un shock por activo según su grupo conocido. */
export function shocksForScenario(
  assetIds: readonly ResearchAssetId[],
  scenario: StressScenarioPreset,
  groupByAsset: (id: ResearchAssetId) => StressGroupKey | null
): { shocksByAsset: Record<string, number>; ungroupedIds: ResearchAssetId[] } {
  const shocksByAsset: Record<string, number> = {};
  const ungroupedIds: ResearchAssetId[] = [];
  for (const id of assetIds) {
    const group = groupByAsset(id);
    if (group === null) {
      shocksByAsset[id] = 0;
      ungroupedIds.push(id);
    } else {
      shocksByAsset[id] = scenario.shocksByGroup[group];
    }
  }
  return { shocksByAsset, ungroupedIds };
}

export function runCustomStressTest(params: {
  label: string;
  assetIds: readonly ResearchAssetId[];
  weights: readonly number[];
  shocksByAsset: Readonly<Record<string, number>>;
  initialCapital: number;
  ungroupedIds?: readonly ResearchAssetId[];
}): StressTestResult {
  const { label, assetIds, weights, shocksByAsset, initialCapital, ungroupedIds = [] } = params;
  const ungroupedSet = new Set<string>(ungroupedIds);
  const rows: StressAssetImpact[] = assetIds.map((assetId, i) => {
    const weight = weights[i] ?? 0;
    const shock = clampShock(shocksByAsset[assetId] ?? 0);
    const contribution = weight * shock;
    return {
      assetId,
      weight,
      shock,
      contribution,
      pnlUsd: initialCapital * contribution,
      ...(ungroupedSet.has(assetId) ? { ungrouped: true } : {}),
    };
  });
  const rawReturn = rows.reduce((s, r) => s + r.contribution, 0);
  const portfolioReturn = Math.max(-1, rawReturn);
  const pnlUsd = initialCapital * portfolioReturn;
  const warnings: string[] = [];
  if (ungroupedIds.length > 0) {
    warnings.push("Hay activos sin grupo conocido: quedaron con shock 0% en este escenario (podés editarlos a mano).");
  }
  return {
    label,
    portfolioReturn,
    pnlUsd,
    postValue: Math.max(0, initialCapital + pnlUsd),
    rows,
    warnings,
  };
}

/**
 * Shock condicional lineal: dado un movimiento en el activo disparador `driverIndex`, proyecta el
 * impacto esperado sobre el resto con β_{i|j} = Cov(i, j) / Var(j).
 */
export function runConditionalStressTest(params: {
  covariance: CovarianceAnalysis;
  weights: readonly number[];
  driverIndex: number;
  driverShock: number;
  initialCapital: number;
  driverLabel: string;
}): StressTestResult | null {
  const { covariance, weights, driverIndex, driverShock, initialCapital, driverLabel } = params;
  const { assetIds, matrix, correlation } = covariance;
  if (driverIndex < 0 || driverIndex >= assetIds.length) return null;
  const varDriver = matrix[driverIndex]?.[driverIndex] ?? 0;
  if (!(varDriver > VAR_FLAT)) return null;

  const clampedDriverShock = clampShock(driverShock);
  const rows: StressAssetImpact[] = assetIds.map((assetId, i) => {
    const weight = weights[i] ?? 0;
    const beta = i === driverIndex ? 1 : matrix[i][driverIndex] / varDriver;
    const shock = clampShock(beta * clampedDriverShock);
    const contribution = weight * shock;
    return {
      assetId,
      weight,
      shock,
      contribution,
      pnlUsd: initialCapital * contribution,
      betaToDriver: beta,
      correlationToDriver: correlation[i]?.[driverIndex] ?? null,
    };
  });
  const rawReturn = rows.reduce((s, r) => s + r.contribution, 0);
  const portfolioReturn = Math.max(-1, rawReturn);
  const pnlUsd = initialCapital * portfolioReturn;
  return {
    label: `Shock condicional (${driverLabel})`,
    portfolioReturn,
    pnlUsd,
    postValue: Math.max(0, initialCapital + pnlUsd),
    rows,
    warnings: [
      "Aproximación lineal basada en la covarianza histórica estimada: en crisis severas las correlaciones suelen subir y amplificar las pérdidas.",
    ],
  };
}
