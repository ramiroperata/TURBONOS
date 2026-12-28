import { computeFlowRecordDates } from "@/engine/couponCutEngine";
import { buildCerRealFlows, computeImpliedTEA, diffCalendarDays } from "@/engine/dcfEngine";
import { atPutHorizon, horizonFlows } from "@/engine/putHorizon";
import { adjustFollowingBusinessDay } from "@/lib/calendarAR";
import type {
  BondCatalogItem,
  BondValuation,
  CostProfileId,
  ExecutionCostConfig,
  LiveFxSnapshot,
  NetExecutionMetrics,
  SwitchSimulationResult,
  SwitchSizingMode,
} from "@/types/turbonos";

/** IVA sobre la comisión del broker. */
export const IVA_RATE = 0.21;

/**
 * Perfiles de costo por punta (tarifario BYMA abr/may 2026 + comisiones de referencia):
 * - Institucional: comisión mínima, IVA recuperable, derechos BYMA de títulos (0,01%).
 * - Cuenta activa: ~0,10% + IVA.
 * - Minorista: ~0,30% + IVA (round-trip ≈ 0,75%, dentro del 0,5%–1,2% de mercado).
 */
export const COST_PROFILES: Record<
  CostProfileId,
  { label: string; brokerFeeBps: number; bymaFeeBps: number; ivaOnBroker: boolean }
> = {
  institucional: { label: "Institucional", brokerFeeBps: 1, bymaFeeBps: 1, ivaOnBroker: false },
  activa: { label: "Cuenta activa", brokerFeeBps: 10, bymaFeeBps: 1, ivaOnBroker: true },
  minorista: { label: "Minorista", brokerFeeBps: 30, bymaFeeBps: 1, ivaOnBroker: true },
};

/** Perfil que coincide con la configuración actual, o null si es personalizada. */
export function matchCostProfile(costs: ExecutionCostConfig): CostProfileId | null {
  for (const [id, p] of Object.entries(COST_PROFILES) as Array<[CostProfileId, (typeof COST_PROFILES)[CostProfileId]]>) {
    if (
      p.brokerFeeBps === costs.brokerFeeBps &&
      p.bymaFeeBps === costs.bymaFeeBps &&
      p.ivaOnBroker === !!costs.ivaOnBroker
    ) {
      return id;
    }
  }
  return null;
}

/** Las Letras del Tesoro (LECAP, LECER, LELINK, LETAMAR) pagan derechos BYMA 10 veces menores (0,001%). */
export function isTreasuryLetter(bond: BondCatalogItem | undefined): boolean {
  const st = bond?.subType ?? "";
  return st === "LECAP" || st === "LECER" || st === "LELINK" || st === "LETAMAR";
}

/** Costo por punta en pb: comisión (+ IVA si corresponde) + derechos de mercado. */
export function oneWayCostBps(costs: ExecutionCostConfig, bond?: BondCatalogItem): number {
  const broker = Math.max(0, costs.brokerFeeBps) * (costs.ivaOnBroker ? 1 + IVA_RATE : 1);
  const byma = Math.max(0, costs.bymaFeeBps) * (isTreasuryLetter(bond) ? 0.1 : 1);
  return Number((broker + byma).toFixed(3));
}

export function computeNetExecutionMetrics(
  valuation: BondValuation,
  costs: ExecutionCostConfig
): NetExecutionMetrics {
  const totalOneWayBps = oneWayCostBps(costs, valuation.bond);
  const feeFrac = totalOneWayBps / 10_000;
  const ask = valuation.quote?.ask ?? null;
  const bid = valuation.quote?.bid ?? null;
  const pv = valuation.presentValue;

  const effectiveAsk =
    ask !== null && ask > 0 ? ask * (1 + feeFrac) : null;
  const effectiveBidRotate =
    bid !== null && bid > 0 ? bid * (1 - feeFrac) : null;

  const netLongEdge =
    effectiveAsk !== null ? pv - effectiveAsk : null;
  const netLongEdgePct =
    effectiveAsk !== null && effectiveAsk > 0
      ? (pv / effectiveAsk - 1) * 100
      : null;
  const isNetLongExecutable =
    !valuation.isAnomalousQuote && !valuation.isExtrapolatedValue && netLongEdge !== null && netLongEdge > 0;

  const netRotateEdge =
    effectiveBidRotate !== null ? effectiveBidRotate - pv : null;
  const netRotateEdgePct =
    effectiveBidRotate !== null && bid !== null && bid > 0
      ? ((effectiveBidRotate - pv) / bid) * 100
      : null;
  const isNetRotateExecutable =
    !valuation.isAnomalousQuote && !valuation.isExtrapolatedValue && netRotateEdge !== null && netRotateEdge > 0;

  const borrowCostPct =
    (Math.max(0, costs.shortBorrowTnaPct) * Math.max(1, costs.shortHorizonDays)) /
    365;
  const netShortWithBorrowPct =
    bid !== null && bid > 0
      ? ((bid * (1 - 2 * feeFrac) - pv) / bid) * 100 - borrowCostPct
      : null;
  const isNetShortExecutable =
    !valuation.isAnomalousQuote && !valuation.isExtrapolatedValue &&
    netShortWithBorrowPct !== null &&
    netShortWithBorrowPct > 0;

  return {
    totalOneWayBps,
    effectiveAsk,
    effectiveBidRotate,
    netLongEdge,
    netLongEdgePct,
    isNetLongExecutable,
    netRotateEdge,
    netRotateEdgePct,
    isNetRotateExecutable,
    borrowCostPct,
    netShortWithBorrowPct,
    isNetShortExecutable,
  };
}

function computeYieldAtPrice(
  val: BondValuation,
  price: number
): number | null {
  if (price <= 0) return null;
  if (val.bond.type === "CER") {
    if (val.realTIR !== null && val.marketPrice !== null && val.marketPrice > 0) {
      const unscaled = buildCerRealFlows(val.bond, val.settlementDate, 1);
      if (unscaled.length > 0) {
        const y = val.realTIR / 100;
        const pvUnscaled = unscaled.reduce(
          (sum, f) => sum + f.nominalAmount / Math.pow(1 + y, f.daysFromSettlement / 365),
          0
        );
        if (pvUnscaled > 0) {
          const cerScale = val.marketPrice / pvUnscaled;
          return computeImpliedTEA(unscaled, price / cerScale);
        }
      }
      const md = val.modifiedDuration ?? 0;
      const pctChg = (price - val.marketPrice) / val.marketPrice;
      if (md > 0.02) {
        return val.realTIR - (pctChg / md) * 100;
      }
      return val.realTIR;
    }
    return computeImpliedTEA(val.projectedFlows, price);
  }
  if (val.bond.type === "DOLLAR_LINKED") {
    if (
      val.usdOfficialTIR !== null &&
      val.marketPrice !== null &&
      val.marketPrice > 0
    ) {
      const usdFlows = val.bond.cashflows
        .map((cf) => {
          const { adjustedPaymentDate: payDate, recordDate } = computeFlowRecordDates(
            cf.date,
            val.bond
          );
          const days = diffCalendarDays(val.settlementDate, adjustFollowingBusinessDay(payDate));
          const amt = (cf.usdAmortization ?? cf.usdAmount ?? 0) + (cf.usdInterest ?? 0);
          return { daysFromSettlement: days, nominalAmount: amt, recordDate };
        })
        .filter((f) => f.daysFromSettlement > 0 && val.settlementDate <= f.recordDate && f.nominalAmount > 0)
        .map(({ daysFromSettlement, nominalAmount }) => ({ daysFromSettlement, nominalAmount }));
      if (usdFlows.length > 0) {
        const y = val.usdOfficialTIR / 100;
        const pvUsd = usdFlows.reduce(
          (sum, f) => sum + f.nominalAmount / Math.pow(1 + y, f.daysFromSettlement / 365),
          0
        );
        if (pvUsd > 0) {
          const fxScale = val.marketPrice / pvUsd;
          return computeImpliedTEA(usdFlows, price / fxScale);
        }
      }
      const md = val.modifiedDuration ?? 0;
      const pctChg = (price - val.marketPrice) / val.marketPrice;
      if (md > 0.02) {
        return val.usdOfficialTIR - (pctChg / md) * 100;
      }
      return val.usdOfficialTIR;
    }
    return val.usdOfficialTIR;
  }
  return computeImpliedTEA(horizonFlows(val), price);
}

export function simulateBondSwitch(params: {
  sellVal: BondValuation;
  buyVal: BondValuation;
  nominalSellVN: number;
  costs: ExecutionCostConfig;
  liveFx: LiveFxSnapshot;
  sizingMode: SwitchSizingMode;
}): SwitchSimulationResult | null {
  const { nominalSellVN, costs, liveFx, sizingMode } = params;
  const sellVal = atPutHorizon(params.sellVal);
  const buyVal = atPutHorizon(params.buyVal);

  const sellBidGross =
    sellVal.quote?.bid !== null &&
    sellVal.quote?.bid !== undefined &&
    sellVal.quote.bid > 0
      ? sellVal.quote.bid
      : sellVal.marketPrice;
  const buyAskGross =
    buyVal.quote?.ask !== null &&
    buyVal.quote?.ask !== undefined &&
    buyVal.quote.ask > 0
      ? buyVal.quote.ask
      : buyVal.marketPrice;

  if (
    sellBidGross === null ||
    sellBidGross <= 0 ||
    buyAskGross === null ||
    buyAskGross <= 0
  ) {
    return null;
  }

  const safeNominalSell = Math.max(100, nominalSellVN);
  const sellOneWayBps = oneWayCostBps(costs, sellVal.bond);
  const buyOneWayBps = oneWayCostBps(costs, buyVal.bond);
  const totalOneWayBps = (sellOneWayBps + buyOneWayBps) / 2;

  const sellBidNet = sellBidGross * (1 - sellOneWayBps / 10_000);
  const buyAskNet = buyAskGross * (1 + buyOneWayBps / 10_000);

  const fxMep = liveFx.mep ?? 1500;
  let sellToBuyFactor = 1;
  let fxConversionUsed: number | null = null;
  if (sellVal.displayCurrency === "ARS" && buyVal.displayCurrency === "USD") {
    sellToBuyFactor = 1 / fxMep;
    fxConversionUsed = fxMep;
  } else if (
    sellVal.displayCurrency === "USD" &&
    buyVal.displayCurrency === "ARS"
  ) {
    sellToBuyFactor = fxMep;
    fxConversionUsed = fxMep;
  }

  const sellGrossProceeds = (safeNominalSell / 100) * sellBidGross;
  const sellNetProceeds = (safeNominalSell / 100) * sellBidNet;
  const sellNetProceedsInBuy = sellNetProceeds * sellToBuyFactor;
  const sellGrossProceedsInBuy = sellGrossProceeds * sellToBuyFactor;

  let nominalBuyVN: number;
  if (
    sizingMode === "dv01_neutral" &&
    sellVal.dv01 !== null &&
    sellVal.dv01 > 0 &&
    buyVal.dv01 !== null &&
    buyVal.dv01 > 0
  ) {
    const sellDv01InBuy = sellVal.dv01 * sellToBuyFactor;
    nominalBuyVN = (safeNominalSell * sellDv01InBuy) / buyVal.dv01;
  } else {
    nominalBuyVN = (sellNetProceedsInBuy / buyAskNet) * 100;
  }

  const switchRatio = safeNominalSell > 0 ? nominalBuyVN / safeNominalSell : 0;
  const buyGrossCost = (nominalBuyVN / 100) * buyAskGross;
  const buyNetCost = (nominalBuyVN / 100) * buyAskNet;
  const cashDeltaInBuyCurrency = sellNetProceedsInBuy - buyNetCost;

  const sellFeeInBuy = (sellGrossProceeds - sellNetProceeds) * sellToBuyFactor;
  const buyFeeInBuy = buyNetCost - buyGrossCost;
  const totalFeesInBuyCurrency = sellFeeInBuy + buyFeeInBuy;
  const totalFrictionBps =
    sellGrossProceedsInBuy > 0
      ? (totalFeesInBuyCurrency / sellGrossProceedsInBuy) * 10_000
      : totalOneWayBps * 2;

  const sameFamily = sellVal.bond.type === buyVal.bond.type;
  const yieldMetricLabel = sameFamily
    ? sellVal.bond.type === "CER"
      ? "TIR Real"
      : sellVal.bond.type === "DOLLAR_LINKED"
        ? "TIR A3500"
        : "TIR (TEA)"
    : "TIR (TEA)";

  // Misma familia: métrica propia (TIR real en CER, TIR A3500 en DL). Entre
  // familias distintas ambas patas en TEA nominal de los flujos proyectados: restar
  // una TIR real de una TEA nominal no es un pickup.
  const yieldAt = (val: BondValuation, price: number) =>
    sameFamily
      ? computeYieldAtPrice(val, price)
      : price > 0
        ? computeImpliedTEA(horizonFlows(val), price)
        : null;
  const sellYieldGross = yieldAt(sellVal, sellBidGross);
  // Vender neto de comisión equivale a salir a un precio menor, es decir, a
  // resignar una TIR mayor: el pickup neto descuenta las dos comisiones.
  const sellYieldNet = yieldAt(sellVal, sellBidNet);
  const buyYieldGross = yieldAt(buyVal, buyAskGross);
  const buyYieldNet = yieldAt(buyVal, buyAskNet);

  const canCompareYields =
    sellVal.displayCurrency === buyVal.displayCurrency &&
    sellYieldGross !== null &&
    sellYieldNet !== null &&
    buyYieldGross !== null &&
    buyYieldNet !== null;

  const yieldPickupGrossBps = canCompareYields
    ? (buyYieldGross - sellYieldGross) * 100
    : null;
  const yieldPickupNetBps = canCompareYields
    ? (buyYieldNet - sellYieldNet) * 100
    : null;

  const sellPvInBuy = (safeNominalSell / 100) * sellVal.presentValue * sellToBuyFactor;
  const buyPvInBuy = (nominalBuyVN / 100) * buyVal.presentValue;
  const netPvGainInBuyCurrency =
    buyPvInBuy + cashDeltaInBuyCurrency - sellPvInBuy;
  const netPvGainPct =
    sellGrossProceedsInBuy > 0
      ? (netPvGainInBuyCurrency / sellGrossProceedsInBuy) * 100
      : 0;

  const deltaModDuration =
    buyVal.modifiedDuration !== null && sellVal.modifiedDuration !== null
      ? buyVal.modifiedDuration - sellVal.modifiedDuration
      : null;
  const deltaParityPct =
    buyVal.parityPct !== null && sellVal.parityPct !== null
      ? buyVal.parityPct - sellVal.parityPct
      : null;

  const sellBidSize = sellVal.quote?.bidSize ?? null;
  const buyAskSize = buyVal.quote?.askSize ?? null;
  let maxExecutableSellVN: number | null = null;
  let limitingLeg: SwitchSimulationResult["limitingLeg"] = "unknown";

  if (sellBidSize !== null && sellBidSize > 0 && buyAskSize !== null && buyAskSize > 0) {
    const buyAskMaxSellVN =
      switchRatio > 0 ? buyAskSize / switchRatio : sellBidSize;
    if (sellBidSize <= buyAskMaxSellVN) {
      maxExecutableSellVN = sellBidSize;
      limitingLeg = "sell_bid";
    } else {
      maxExecutableSellVN = buyAskMaxSellVN;
      limitingLeg = "buy_ask";
    }
  } else if (sellBidSize !== null && sellBidSize > 0) {
    maxExecutableSellVN = sellBidSize;
    limitingLeg = "sell_bid";
  } else if (buyAskSize !== null && buyAskSize > 0 && switchRatio > 0) {
    maxExecutableSellVN = buyAskSize / switchRatio;
    limitingLeg = "buy_ask";
  }

  const maxExecutableMoneySell =
    maxExecutableSellVN !== null
      ? (maxExecutableSellVN / 100) * sellBidGross
      : null;
  const exceedsTopOfBook =
    maxExecutableSellVN !== null && safeNominalSell > maxExecutableSellVN;

  return {
    sellTicker: sellVal.bond.ticker,
    buyTicker: buyVal.bond.ticker,
    sellQuoteTicker: sellVal.quoteTicker,
    buyQuoteTicker: buyVal.quoteTicker,
    sellCurrency: sellVal.displayCurrency,
    buyCurrency: buyVal.displayCurrency,
    fxConversionUsed,
    sizingMode,
    nominalSellVN: safeNominalSell,
    nominalBuyVN,
    switchRatio,
    sellBidGross,
    sellBidNet,
    buyAskGross,
    buyAskNet,
    sellGrossProceeds,
    sellNetProceeds,
    buyGrossCost,
    buyNetCost,
    cashDeltaInBuyCurrency,
    totalFeesInBuyCurrency,
    totalFrictionBps,
    sellYieldPct: sellYieldGross,
    buyYieldPct: buyYieldNet,
    yieldPickupGrossBps,
    yieldPickupNetBps,
    yieldMetricLabel,
    netPvGainInBuyCurrency,
    netPvGainPct,
    deltaModDuration,
    deltaParityPct,
    maxExecutableSellVN,
    maxExecutableMoneySell,
    limitingLeg,
    exceedsTopOfBook,
  };
}

function familyBucket(val: BondValuation): string {
  if (val.bond.type === "DUAL_CER_TAMAR" || val.bond.type === "DUAL_TAMAR_DL") {
    return "DUAL";
  }
  return val.bond.type;
}

export function findTopIntraFamilySwitches(
  valuations: BondValuation[],
  costs: ExecutionCostConfig,
  liveFx: LiveFxSnapshot,
  limit = 8
): SwitchSimulationResult[] {
  const byFamily = new Map<string, BondValuation[]>();
  for (const v of valuations) {
    if (
      v.isAnomalousQuote ||
      v.isExtrapolatedValue ||
      !v.quote?.bid ||
      v.quote.bid <= 0 ||
      !v.quote?.ask ||
      v.quote.ask <= 0
    ) {
      continue;
    }
    const key = familyBucket(v);
    const list = byFamily.get(key) ?? [];
    list.push(v);
    byFamily.set(key, list);
  }

  const results: SwitchSimulationResult[] = [];
  for (const [, list] of byFamily) {
    if (list.length < 2) continue;
    // Evaluar hasta los 8 más líquidos/extremos por lado para velocidad instantánea
    const ranked = [...list].sort(
      (a, b) => (b.longEdgePct ?? -999) - (a.longEdgePct ?? -999)
    );
    const topBuys = ranked.slice(0, Math.min(6, ranked.length));
    const topSells = [...list]
      .sort((a, b) => (b.shortEdgePct ?? -999) - (a.shortEdgePct ?? -999))
      .slice(0, Math.min(6, list.length));

    for (const sellVal of topSells) {
      for (const buyVal of topBuys) {
        if (sellVal.bond.ticker === buyVal.bond.ticker) continue;
        const sim = simulateBondSwitch({
          sellVal,
          buyVal,
          nominalSellVN: 100_000,
          costs,
          liveFx,
          sizingMode: "cash_neutral",
        });
        if (!sim) continue;
        if (
          sim.netPvGainPct > 0.15 &&
          (sim.yieldPickupNetBps === null || sim.yieldPickupNetBps > -50)
        ) {
          results.push(sim);
        }
      }
    }
  }

  return results
    .sort((a, b) => b.netPvGainPct - a.netPvGainPct)
    .slice(0, limit);
}
