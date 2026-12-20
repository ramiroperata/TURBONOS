"use client";

import { useMemo } from "react";
import { deriveMarketImpliedMacroCurves } from "@/engine/curveEngine";
import { applyRofexOverrides } from "@/engine/syntheticsEngine";
import {
  DEFAULT_APP_DISCOUNT_MODE,
  parseGlobalScenario,
  readStoredScenarioPrefs,
} from "@/lib/storage";
import type {
  BondCatalogItem,
  MarketQuote,
  RemDefaults,
  RofexApiResponse,
  SyntheticsRofexOverrides,
} from "@/types/turbonos";

/**
 * Escenario global compartido por el Monitor y la ficha /bono/[ticker]: mismo modo de
 * descuento por defecto, misma curva de mercado implícita (LECAP/CER/TAMAR + ROFEX o
 * DL) y mismo precio de calibración (mid). Antes la ficha armaba su propio escenario
 * en modo "flat", sin ROFEX y calibrando con ask/bid, y un mismo bono mostraba VP y
 * upside distintos según dónde se lo mirara.
 */
export function useScenarioPipeline(params: {
  catalog: BondCatalogItem[];
  quotes: Record<string, MarketQuote>;
  effectiveRem: RemDefaults;
  rawGlobal: string | null;
  rofexData: RofexApiResponse;
  syntheticsOverrides: SyntheticsRofexOverrides;
  valuationDateISO: string;
}) {
  const { catalog, quotes, effectiveRem, rawGlobal, rofexData, syntheticsOverrides, valuationDateISO } =
    params;

  const storedScenarioPrefs = useMemo(
    () => readStoredScenarioPrefs(rawGlobal, DEFAULT_APP_DISCOUNT_MODE),
    [rawGlobal]
  );

  const appliedRofex = useMemo(
    () => applyRofexOverrides(rofexData.futures, rofexData.spotA3500.value, syntheticsOverrides),
    [rofexData, syntheticsOverrides]
  );

  const marketImpliedCurves = useMemo(
    () =>
      deriveMarketImpliedMacroCurves({
        catalog,
        quotes,
        rem: effectiveRem,
        rofexFutures: appliedRofex.futures,
        spotA3500: appliedRofex.spotA3500 || effectiveRem.fxA3500Current,
        valuationDateISO,
        priceMode: "mid",
        devalSource: storedScenarioPrefs.marketDevalSource,
      }),
    [catalog, quotes, effectiveRem, appliedRofex, valuationDateISO, storedScenarioPrefs.marketDevalSource]
  );

  const marketBaseRem = useMemo<RemDefaults>(
    () =>
      marketImpliedCurves.meta.hasLiveMarketData
        ? {
            ...effectiveRem,
            referenceLabel: "Curva de Mercado (en vivo)",
            monthly: marketImpliedCurves.monthly,
            longTerm: marketImpliedCurves.longTerm,
          }
        : effectiveRem,
    [effectiveRem, marketImpliedCurves]
  );

  const activeBaseRem = useMemo<RemDefaults>(
    () => (storedScenarioPrefs.discountCurveMode === "market_curve" ? marketBaseRem : effectiveRem),
    [storedScenarioPrefs.discountCurveMode, marketBaseRem, effectiveRem]
  );

  const globalScenario = useMemo(
    () => parseGlobalScenario(rawGlobal, activeBaseRem, DEFAULT_APP_DISCOUNT_MODE),
    [rawGlobal, activeBaseRem]
  );

  return {
    storedScenarioPrefs,
    appliedRofex,
    marketImpliedCurves,
    marketBaseRem,
    activeBaseRem,
    globalScenario,
  };
}
