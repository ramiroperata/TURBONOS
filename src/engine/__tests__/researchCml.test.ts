import { describe, expect, it } from "vitest";
import { buildCapitalMarketLine, cmlMixPoint, evaluateManualPortfolio } from "@/engine/research/cml";
import type { CovarianceAnalysis, ExpectedReturn, ResearchAssetId } from "@/types/research";

describe("cml y evaluador manual de pesos", () => {
  const assetIds: ResearchAssetId[] = ["yahoo:SPY", "yahoo:TLT"];
  const expectedReturns: ExpectedReturn[] = [
    { value: 0.1, source: "historical" },
    { value: 0.04, source: "historical" },
  ];
  const covariance: CovarianceAnalysis = {
    method: "sample",
    assetIds,
    matrix: [
      [0.04, 0],
      [0, 0.01],
    ],
    correlation: [
      [1, 0],
      [0, 1],
    ],
    volatilities: [0.2, 0.1],
    shrinkage: 0,
    averageCorrelation: 0,
    observations: 252,
    isPositiveDefinite: true,
    warnings: [],
  };

  it("buildCapitalMarketLine traza la recta tangente y devuelve null sin rf o Sharpe positivo", () => {
    const cml = buildCapitalMarketLine({
      maxSharpe: { expectedReturn: 0.1, volatility: 0.2, sharpe: 0.3 },
      riskFreeAnnual: 0.04,
      maxVolatility: 0.3,
    });
    expect(cml).not.toBeNull();
    expect(cml!.slope).toBeCloseTo(0.3, 10);
    expect(cml!.points[0]).toEqual({ volatility: 0, expectedReturn: 0.04 });
    expect(cml!.points[1].volatility).toBeCloseTo(0.3, 10);
    expect(cml!.points[1].expectedReturn).toBeCloseTo(0.04 + 0.3 * 0.3, 10);

    expect(
      buildCapitalMarketLine({
        maxSharpe: { expectedReturn: 0.1, volatility: 0.2, sharpe: 0.3 },
        riskFreeAnnual: null,
        maxVolatility: 0.3,
      })
    ).toBeNull();
    expect(
      buildCapitalMarketLine({
        maxSharpe: { expectedReturn: 0.03, volatility: 0.2, sharpe: -0.05 },
        riskFreeAnnual: 0.04,
        maxVolatility: 0.3,
      })
    ).toBeNull();
  });

  it("cmlMixPoint interpola sin apalancamiento y mantiene el Sharpe constante", () => {
    const cml = buildCapitalMarketLine({
      maxSharpe: { expectedReturn: 0.12, volatility: 0.16, sharpe: 0.5 },
      riskFreeAnnual: 0.04,
      maxVolatility: 0.25,
    })!;

    expect(cmlMixPoint(cml, 0)).toEqual({
      riskyWeight: 0,
      cashWeight: 1,
      expectedReturn: 0.04,
      volatility: 0,
      sharpe: null,
    });
    expect(cmlMixPoint(cml, 1)).toMatchObject({
      riskyWeight: 1,
      cashWeight: 0,
      expectedReturn: 0.12,
      volatility: 0.16,
      sharpe: 0.5,
    });
    const half = cmlMixPoint(cml, 0.5);
    expect(half.expectedReturn).toBeCloseTo(0.08, 10);
    expect(half.volatility).toBeCloseTo(0.08, 10);
    expect(half.sharpe).toBeCloseTo(0.5, 10);
    // Clamping fuera de [0, 1]
    expect(cmlMixPoint(cml, 1.5).riskyWeight).toBe(1);
    expect(cmlMixPoint(cml, -0.2).riskyWeight).toBe(0);
  });

  it("evaluateManualPortfolio normaliza pesos, calcula VaR paramétrico 1d y rechaza pesos en cero", () => {
    const res = evaluateManualPortfolio({
      assetIds,
      rawWeights: [50, 50],
      expectedReturns,
      covariance,
      riskFreeAnnual: 0.04,
    });
    expect(res).not.toBeNull();
    expect(res!.normalizedWeights).toEqual([0.5, 0.5]);
    expect(res!.expectedReturn).toBeCloseTo(0.07, 10);
    // sqrt(0.25 * 0.04 + 0.25 * 0.01) = sqrt(0.0125)
    expect(res!.volatility).toBeCloseTo(Math.sqrt(0.0125), 10);
    expect(res!.sharpe).toBeCloseTo((0.07 - 0.04) / Math.sqrt(0.0125), 10);
    expect(res!.parametricVar95Daily).toBeLessThan(0);
    expect(res!.diversificationRatio).toBeGreaterThan(1);

    expect(
      evaluateManualPortfolio({
        assetIds,
        rawWeights: [0, 0],
        expectedReturns,
        covariance,
        riskFreeAnnual: 0.04,
      })
    ).toBeNull();
  });
});
