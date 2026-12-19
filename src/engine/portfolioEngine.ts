import { addDays, format, parseISO } from "date-fns";
import type {
  BondType,
  BondValuation,
  LiveFxSnapshot,
  MarketQuote,
  PortfolioAnalytics,
  PortfolioCashflowItem,
  PortfolioHoldingValuation,
  PortfolioPosition,
} from "@/types/turbonos";

const FAMILY_META: Record<string, { label: string; color: string }> = {
  HARD_DOLLAR: { label: "Soberanos", color: "#2563EB" },
  BOPREAL: { label: "BOPREAL", color: "#1E293B" },
  FIXED: { label: "Tasa fija", color: "#0284C7" },
  CER: { label: "CER", color: "#B48400" },
  TAMAR: { label: "TAMAR", color: "#16A34A" },
  DUAL_CER_TAMAR: { label: "Duales", color: "#9A3412" },
  DUAL_TAMAR_DL: { label: "Duales", color: "#9A3412" },
  DOLLAR_LINKED: { label: "Dólar linked", color: "#7C3AED" },
};

function nativeYieldFor(v: BondValuation): { value: number | null; label: string } {
  switch (v.bond.type) {
    case "FIXED":
      return { value: v.impliedTEM, label: "TEM" };
    case "CER":
      return { value: v.realTIR, label: "Real" };
    case "DOLLAR_LINKED":
      return { value: v.usdOfficialTIR, label: "USD" };
    default:
      return { value: v.impliedTEA, label: "TEA" };
  }
}

function resolveSpeciesQuote(
  val: BondValuation,
  species: PortfolioPosition["species"],
  quotes: Record<string, MarketQuote>
): { pricePer100: number | null; currency: "ARS" | "USD" } {
  const isUsdBond = val.bond.type === "HARD_DOLLAR" || val.bond.type === "BOPREAL";
  if (species === "mep" && isUsdBond) {
    const q = quotes[val.bond.tickerMEP ?? ""];
    const px = q?.last ?? q?.mid ?? q?.bid ?? q?.ask ?? val.marketPrice;
    return { pricePer100: px ?? null, currency: "USD" };
  }
  if (species === "ccl" && isUsdBond) {
    const q = quotes[val.bond.tickerCCL ?? ""];
    const px = q?.last ?? q?.mid ?? q?.bid ?? q?.ask ?? val.marketPrice;
    return { pricePer100: px ?? null, currency: "USD" };
  }
  const q = quotes[val.bond.ticker];
  const px = q?.last ?? q?.mid ?? q?.bid ?? q?.ask ?? val.marketPrice;
  return { pricePer100: px ?? null, currency: "ARS" };
}

function familyInfo(type: BondType): { label: string; color: string } {
  return FAMILY_META[type] ?? { label: type, color: "#64748B" };
}

export function computePortfolioAnalytics(params: {
  positions: PortfolioPosition[];
  valuations: BondValuation[];
  quotes: Record<string, MarketQuote>;
  liveFx: LiveFxSnapshot;
  valuationDateISO: string;
}): PortfolioAnalytics {
  const { positions, valuations, quotes, liveFx, valuationDateISO } = params;
  const valByTicker = new Map(valuations.map((v) => [v.bond.ticker, v]));
  const fxMep = liveFx.mep ?? 1500;
  const fxCcl = liveFx.ccl ?? fxMep;
  const cutoff12m = format(addDays(parseISO(`${valuationDateISO}T12:00:00`), 365), "yyyy-MM-dd");

  const prelimHoldings: PortfolioHoldingValuation[] = [];
  const familyTotals = new Map<string, { label: string; color: string; valueArs: number }>();
  let arsTotal = 0;
  let usdInArsTotal = 0;
  let totalCostArs = 0;
  let hasAnyCost = false;
  let totalDv01Ars = 0;
  let totalDv01Usd = 0;
  let weightedMdNum = 0;
  let weightedMdDen = 0;
  let weightedArsYieldNum = 0;
  let weightedArsYieldDen = 0;
  let weightedUsdYieldNum = 0;
  let weightedUsdYieldDen = 0;
  const cashflowMap = new Map<string, PortfolioCashflowItem>();
  let next12mArs = 0;
  let next12mUsd = 0;

  for (const position of positions) {
    const val = valByTicker.get(position.ticker);
    if (!val) continue;

    const { pricePer100, currency } = resolveSpeciesQuote(val, position.species, quotes);
    const px = pricePer100 ?? val.presentValue;
    const marketValueNative = (position.nominalVN / 100) * px;
    const fxToArs =
      currency === "USD" ? (position.species === "ccl" ? fxCcl : fxMep) : 1;
    const marketValueArs = marketValueNative * fxToArs;
    const marketValueUsd = fxMep > 0 ? marketValueArs / fxMep : 0;

    let costValueArs: number | null = null;
    let unrealizedPnlArs: number | null = null;
    let unrealizedPnlPct: number | null = null;
    if (position.avgCostPrice !== undefined && position.avgCostPrice > 0) {
      costValueArs = (position.nominalVN / 100) * position.avgCostPrice * fxToArs;
      unrealizedPnlArs = marketValueArs - costValueArs;
      unrealizedPnlPct = costValueArs > 0 ? (unrealizedPnlArs / costValueArs) * 100 : null;
      totalCostArs += costValueArs;
      hasAnyCost = true;
    }

    const md = val.modifiedDuration;
    const dv01Native = val.dv01 !== null ? (position.nominalVN / 100) * val.dv01 : 0;
    const dv01Ars = dv01Native * fxToArs;
    const dv01Usd = fxMep > 0 ? dv01Ars / fxMep : 0;
    totalDv01Ars += dv01Ars;
    totalDv01Usd += dv01Usd;

    if (md !== null && marketValueArs > 0) {
      weightedMdNum += md * marketValueArs;
      weightedMdDen += marketValueArs;
    }

    const native = nativeYieldFor(val);
    if (currency === "USD" && val.impliedTEA !== null && marketValueArs > 0) {
      weightedUsdYieldNum += val.impliedTEA * marketValueArs;
      weightedUsdYieldDen += marketValueArs;
    } else if (currency === "ARS" && val.impliedTEA !== null && marketValueArs > 0) {
      weightedArsYieldNum += val.impliedTEA * marketValueArs;
      weightedArsYieldDen += marketValueArs;
    }

    const fam = familyInfo(val.bond.type);
    const prevFam = familyTotals.get(fam.label) ?? {
      label: fam.label,
      color: fam.color,
      valueArs: 0,
    };
    prevFam.valueArs += marketValueArs;
    familyTotals.set(fam.label, prevFam);

    if (val.bond.type === "HARD_DOLLAR" || val.bond.type === "BOPREAL") {
      usdInArsTotal += marketValueArs;
    } else {
      arsTotal += marketValueArs;
    }

    const scale = position.nominalVN / 100;
    const flowCurrency: "ARS" | "USD" =
      val.bond.type === "HARD_DOLLAR" || val.bond.type === "BOPREAL" ? "USD" : "ARS";
    for (const flow of val.projectedFlows) {
      const date = flow.paymentDate ?? flow.date;
      const couponAmount = flow.nominalCoupon * scale;
      const principalAmount = flow.nominalPrincipal * scale;
      const totalAmount = flow.nominalAmount * scale;
      const key = `${date}|${val.bond.ticker}|${flowCurrency}`;
      const existing = cashflowMap.get(key);
      if (existing) {
        existing.couponAmount += couponAmount;
        existing.principalAmount += principalAmount;
        existing.totalAmount += totalAmount;
      } else {
        cashflowMap.set(key, {
          date,
          ticker: val.bond.ticker,
          currency: flowCurrency,
          couponAmount,
          principalAmount,
          totalAmount,
        });
      }
      if (date <= cutoff12m) {
        if (flowCurrency === "USD") next12mUsd += totalAmount;
        else next12mArs += totalAmount;
      }
    }

    prelimHoldings.push({
      position,
      bondName: val.bond.name,
      familyLabel: fam.label,
      currency,
      pricePer100: pricePer100 ?? null,
      marketValueArs,
      marketValueUsd,
      costValueArs,
      unrealizedPnlArs,
      unrealizedPnlPct,
      weightPct: 0,
      modifiedDuration: md,
      dv01Ars,
      dv01Usd,
      nativeYieldPct: native.value,
      nativeYieldLabel: native.label,
    });
  }

  const totalValueArs = prelimHoldings.reduce((sum, h) => sum + h.marketValueArs, 0);
  const totalValueUsd = fxMep > 0 ? totalValueArs / fxMep : 0;
  const holdings = prelimHoldings
    .map((h) => ({
      ...h,
      weightPct: totalValueArs > 0 ? (h.marketValueArs / totalValueArs) * 100 : 0,
    }))
    .sort((a, b) => b.marketValueArs - a.marketValueArs);

  const allocationByFamily = Array.from(familyTotals.values())
    .map((f) => ({
      ...f,
      sharePct: totalValueArs > 0 ? (f.valueArs / totalValueArs) * 100 : 0,
    }))
    .sort((a, b) => b.valueArs - a.valueArs);

  const allocationByCurrency = [
    {
      label: "Pesos / CER / DL",
      valueArs: arsTotal,
      sharePct: totalValueArs > 0 ? (arsTotal / totalValueArs) * 100 : 0,
    },
    {
      label: "Hard Dollar / BOPREAL",
      valueArs: usdInArsTotal,
      sharePct: totalValueArs > 0 ? (usdInArsTotal / totalValueArs) * 100 : 0,
    },
  ].filter((c) => c.valueArs > 0);

  const upcomingCashflows = Array.from(cashflowMap.values()).sort(
    (a, b) => a.date.localeCompare(b.date) || a.ticker.localeCompare(b.ticker)
  );

  const totalPnlArs = hasAnyCost
    ? holdings.reduce((sum, h) => sum + (h.unrealizedPnlArs ?? 0), 0)
    : null;
  const totalPnlPct =
    hasAnyCost && totalCostArs > 0 && totalPnlArs !== null
      ? (totalPnlArs / totalCostArs) * 100
      : null;

  return {
    holdings,
    totalValueArs,
    totalValueUsd,
    totalCostArs: hasAnyCost ? totalCostArs : null,
    totalPnlArs,
    totalPnlPct,
    weightedModDuration: weightedMdDen > 0 ? weightedMdNum / weightedMdDen : null,
    weightedTirArsPct:
      weightedArsYieldDen > 0 ? weightedArsYieldNum / weightedArsYieldDen : null,
    weightedTirUsdPct:
      weightedUsdYieldDen > 0 ? weightedUsdYieldNum / weightedUsdYieldDen : null,
    totalDv01Ars,
    totalDv01Usd,
    allocationByFamily,
    allocationByCurrency,
    upcomingCashflows,
    next12mArs,
    next12mUsd,
  };
}
