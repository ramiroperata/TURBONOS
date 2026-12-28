"use client";

import { useMemo } from "react";
import { deriveMarketImpliedMacroCurves } from "@/engine/curveEngine";
import { buildFuturesCurve } from "@/engine/futures/curve";
import { applyRofexOverrides } from "@/engine/syntheticsEngine";
import { futuresSpotOf } from "@/lib/matbaRofex";
import type { MarketSessionAR } from "@/lib/calendarAR";
import { buildQuoteQualityMap } from "@/lib/quoteMid";
import {
  DEFAULT_APP_DISCOUNT_MODE,
  parseGlobalScenario,
  readStoredScenarioPrefs,
} from "@/lib/storage";
import type {
  BondCatalogItem,
  BondType,
  LongTermAssumptions,
  MarketQuote,
  RemDefaults,
  RofexApiResponse,
  SyntheticsRofexOverrides,
} from "@/types/turbonos";

type MacroPath = Pick<RemDefaults, "monthly" | "longTerm">;

const sameMacroPath = (a: MacroPath, b: MacroPath) => {
  const same = (x: LongTermAssumptions, y: LongTermAssumptions) =>
    x.inflationMonthlyPct === y.inflationMonthlyPct &&
    x.tamarTNA === y.tamarTNA &&
    x.devalMonthlyPct === y.devalMonthlyPct;
  return (
    a.monthly.length === b.monthly.length &&
    a.monthly.every((m, i) => same(m, b.monthly[i])) &&
    same(a.longTerm, b.longTerm)
  );
};

/**
 * Escenario global compartido por Renta fija y la ficha /bono/[ticker]: mismo modo de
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
  marketSession: MarketSessionAR;
}) {
  const { catalog, quotes, effectiveRem, rawGlobal, rofexData, syntheticsOverrides, valuationDateISO, marketSession } =
    params;

  const storedScenarioPrefs = useMemo(
    () => readStoredScenarioPrefs(rawGlobal, DEFAULT_APP_DISCOUNT_MODE),
    [rawGlobal]
  );

  const appliedRofex = useMemo(
    () => applyRofexOverrides(rofexData.futures, rofexData.spotA3500.value, syntheticsOverrides),
    [rofexData, syntheticsOverrides]
  );
  const futuresCurve = useMemo(
    () =>
      buildFuturesCurve({
        futures: appliedRofex.futures,
        spot: appliedRofex.isSpotOverridden ? appliedRofex.spotA3500 : futuresSpotOf(rofexData).value,
        priceDateISO: rofexData.futuresDate,
      }),
    [appliedRofex, rofexData]
  );

  // Calidad de cada cotización: el mismo diagnóstico pondera los senderos implícitos, la
  // curva de descuento, las valuaciones y las señales.
  const quoteQualityByTicker = useMemo(() => {
    const familyByTicker: Record<string, BondType> = {};
    for (const b of catalog) {
      for (const tk of [b.ticker, b.tickerMEP, b.tickerCCL]) {
        if (tk) familyByTicker[tk] = b.type;
      }
    }
    return buildQuoteQualityMap({ quotes, familyByTicker, marketSession });
  }, [catalog, quotes, marketSession]);

  const marketImpliedCurves = useMemo(
    () =>
      deriveMarketImpliedMacroCurves({
        catalog,
        quotes,
        rem: effectiveRem,
        futures: futuresCurve,
        valuationDateISO,
        priceMode: "mid",
        devalSource: storedScenarioPrefs.marketDevalSource,
        quoteQuality: quoteQualityByTicker,
      }),
    [catalog, quotes, effectiveRem, futuresCurve, valuationDateISO, storedScenarioPrefs.marketDevalSource, quoteQualityByTicker]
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

  /**
   * true si el escenario es, sin cambios, el sendero que descuentan los precios. Comparar el
   * mercado contra ese sendero da cero por construcción: ahí la referencia pasa a ser el REM.
   */
  const isMarketScenario = useMemo(
    () => activeBaseRem !== effectiveRem && sameMacroPath(globalScenario, activeBaseRem),
    [activeBaseRem, effectiveRem, globalScenario]
  );

  return {
    quoteQualityByTicker,
    storedScenarioPrefs,
    futuresCurve,
    marketImpliedCurves,
    marketBaseRem,
    activeBaseRem,
    globalScenario,
    isMarketScenario,
  };
}
