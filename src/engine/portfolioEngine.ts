import { addDays, format, parseISO } from "date-fns";
import type {
  BondType,
  BondValuation,
  CollectedCashflowItem,
  LiveFxSnapshot,
  MarketQuote,
  PortfolioAnalytics,
  PortfolioCashflowItem,
  PortfolioHoldingValuation,
  PortfolioLedgerAnalytics,
  PortfolioLedgerHolding,
  PortfolioPosition,
  PortfolioTrade,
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

/**
 * Libro liviano de operaciones con PPP (precio promedio ponderado),
 * FX histórico por operación (separa P&L en ARS vs USD MEP),
 * P&L realizado en ventas, comisiones y cupones/amortizaciones cobrados.
 * También fusiona posiciones legacy que no tengan operaciones cargadas.
 */
export function computePortfolioLedgerAnalytics(params: {
  trades: PortfolioTrade[];
  legacyPositions: PortfolioPosition[];
  valuations: BondValuation[];
  quotes: Record<string, MarketQuote>;
  liveFx: LiveFxSnapshot;
  valuationDateISO: string;
}): PortfolioLedgerAnalytics {
  const { trades, legacyPositions, valuations, quotes, liveFx, valuationDateISO } = params;
  const valByTicker = new Map(valuations.map((v) => [v.bond.ticker, v]));
  const fxMepNow = liveFx.mep ?? 1500;
  const fxCclNow = liveFx.ccl ?? fxMepNow;
  const cutoff12m = format(addDays(parseISO(`${valuationDateISO}T12:00:00`), 365), "yyyy-MM-dd");

  interface LotState {
    ticker: string;
    species: PortfolioTrade["species"];
    currency: "ARS" | "USD";
    openVN: number;
    openCostArs: number;
    openCostUsd: number;
    firstBuyDate: string | null;
    isFromTrades: boolean;
    id: string;
  }

  const lots = new Map<string, LotState>();
  const lotKey = (tk: string, sp: PortfolioTrade["species"]) => `${tk}|${sp}`;

  const sortedTrades = [...trades].sort(
    (a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)
  );

  let realizedPnlArs = 0;
  let realizedPnlUsd = 0;
  let totalFeesArs = 0;
  let totalFeesUsd = 0;

  for (const tr of sortedTrades) {
    const val = valByTicker.get(tr.ticker);
    if (!val) continue;
    const isUsdBond = val.bond.type === "HARD_DOLLAR" || val.bond.type === "BOPREAL";
    const isUsdSpecies = (tr.species === "mep" || tr.species === "ccl") && isUsdBond;
    const currency: "ARS" | "USD" = isUsdSpecies ? "USD" : "ARS";
    const fxTrade = tr.fxMepAtTrade > 0 ? tr.fxMepAtTrade : fxMepNow;

    const grossNative = (tr.nominalVN / 100) * tr.pricePer100;
    const feeNative = grossNative * (tr.feePct / 100);
    const grossArs = currency === "USD" ? grossNative * fxTrade : grossNative;
    const grossUsd = currency === "USD" ? grossNative : fxTrade > 0 ? grossNative / fxTrade : 0;
    const feeArs = currency === "USD" ? feeNative * fxTrade : feeNative;
    const feeUsd = currency === "USD" ? feeNative : fxTrade > 0 ? feeNative / fxTrade : 0;

    totalFeesArs += feeArs;
    totalFeesUsd += feeUsd;

    const key = lotKey(tr.ticker, tr.species);
    let lot = lots.get(key);
    if (!lot) {
      lot = {
        ticker: tr.ticker,
        species: tr.species,
        currency,
        openVN: 0,
        openCostArs: 0,
        openCostUsd: 0,
        firstBuyDate: null,
        isFromTrades: true,
        id: tr.id,
      };
      lots.set(key, lot);
    }

    if (tr.side === "BUY") {
      lot.openVN += tr.nominalVN;
      lot.openCostArs += grossArs + feeArs;
      lot.openCostUsd += grossUsd + feeUsd;
      if (!lot.firstBuyDate || tr.date < lot.firstBuyDate) {
        lot.firstBuyDate = tr.date;
      }
    } else if (lot.openVN > 0) {
      const sellVN = Math.min(lot.openVN, tr.nominalVN);
      const frac = sellVN / lot.openVN;
      const costRemovedArs = lot.openCostArs * frac;
      const costRemovedUsd = lot.openCostUsd * frac;
      const proceedsFrac = tr.nominalVN > 0 ? sellVN / tr.nominalVN : 0;
      const netProceedsArs = (grossArs - feeArs) * proceedsFrac;
      const netProceedsUsd = (grossUsd - feeUsd) * proceedsFrac;

      realizedPnlArs += netProceedsArs - costRemovedArs;
      realizedPnlUsd += netProceedsUsd - costRemovedUsd;
      lot.openVN = Math.max(0, lot.openVN - sellVN);
      lot.openCostArs = Math.max(0, lot.openCostArs - costRemovedArs);
      lot.openCostUsd = Math.max(0, lot.openCostUsd - costRemovedUsd);
    }
  }

  // Fusionar posiciones legacy que no tengan trades registrados
  for (const pos of legacyPositions) {
    const key = lotKey(pos.ticker, pos.species);
    if (lots.has(key)) continue;
    const val = valByTicker.get(pos.ticker);
    if (!val) continue;
    const isUsdBond = val.bond.type === "HARD_DOLLAR" || val.bond.type === "BOPREAL";
    const isUsdSpecies = (pos.species === "mep" || pos.species === "ccl") && isUsdBond;
    const currency: "ARS" | "USD" = isUsdSpecies ? "USD" : "ARS";
    const hasCost = pos.avgCostPrice !== undefined && pos.avgCostPrice > 0;
    const costNative = hasCost ? (pos.nominalVN / 100) * pos.avgCostPrice! : 0;
    const costArs = currency === "USD" ? costNative * fxMepNow : costNative;
    const costUsd = currency === "USD" ? costNative : fxMepNow > 0 ? costNative / fxMepNow : 0;
    lots.set(key, {
      ticker: pos.ticker,
      species: pos.species,
      currency,
      openVN: pos.nominalVN,
      openCostArs: costArs,
      openCostUsd: costUsd,
      firstBuyDate: null,
      isFromTrades: false,
      id: pos.id,
    });
  }

  // Detectar cupones y amortizaciones cobrados desde la primera compra hasta hoy
  const collectedCashflows: CollectedCashflowItem[] = [];
  let collectedCouponsArs = 0;
  let collectedCouponsUsd = 0;
  let collectedAmortArs = 0;
  let collectedAmortUsd = 0;

  for (const lot of lots.values()) {
    if (!lot.isFromTrades || !lot.firstBuyDate || lot.openVN <= 0) continue;
    const val = valByTicker.get(lot.ticker);
    if (!val) continue;
    const flowCurrency: "ARS" | "USD" =
      val.bond.type === "HARD_DOLLAR" || val.bond.type === "BOPREAL" ? "USD" : "ARS";

    for (const cf of val.bond.cashflows) {
      if (!cf.date || cf.date <= lot.firstBuyDate || cf.date > valuationDateISO) continue;
      // Calcular nominales efectivamente abiertos en la fecha del pago
      let heldVN = 0;
      for (const tr of sortedTrades) {
        if (tr.ticker !== lot.ticker || tr.species !== lot.species) continue;
        if (tr.date >= cf.date) continue;
        heldVN += tr.side === "BUY" ? tr.nominalVN : -tr.nominalVN;
      }
      if (heldVN <= 0) continue;
      const scale = heldVN / 100;
      const couponPer100 = cf.usdInterest ?? cf.interest ?? 0;
      const amortPer100 = cf.usdAmortization ?? cf.amortization ?? 0;
      const totalPer100 =
        cf.usdAmount ?? cf.amount ?? couponPer100 + amortPer100;
      if (!(totalPer100 > 0)) continue;

      const couponAmt = couponPer100 * scale;
      const amortAmt = amortPer100 * scale;
      const totalAmt = totalPer100 * scale;
      const amtArs = flowCurrency === "USD" ? totalAmt * fxMepNow : totalAmt;
      const amtUsd = flowCurrency === "USD" ? totalAmt : fxMepNow > 0 ? totalAmt / fxMepNow : 0;

      if (flowCurrency === "USD") {
        collectedCouponsUsd += couponAmt;
        collectedAmortUsd += amortAmt;
        collectedCouponsArs += couponAmt * fxMepNow;
        collectedAmortArs += amortAmt * fxMepNow;
      } else {
        collectedCouponsArs += couponAmt;
        collectedAmortArs += amortAmt;
        collectedCouponsUsd += fxMepNow > 0 ? couponAmt / fxMepNow : 0;
        collectedAmortUsd += fxMepNow > 0 ? amortAmt / fxMepNow : 0;
      }

      collectedCashflows.push({
        date: cf.date,
        ticker: lot.ticker,
        currency: flowCurrency,
        nominalHeld: heldVN,
        couponAmount: couponAmt,
        principalAmount: amortAmt,
        totalAmount: totalAmt,
        amountArs: amtArs,
        amountUsd: amtUsd,
      });
    }
  }

  collectedCashflows.sort((a, b) => b.date.localeCompare(a.date));

  // Valuar tenencias abiertas actuales
  const prelimHoldings: PortfolioLedgerHolding[] = [];
  const familyTotals = new Map<string, { label: string; color: string; valueArs: number }>();
  const cashflowMap = new Map<string, PortfolioCashflowItem>();
  let arsTotal = 0;
  let usdInArsTotal = 0;
  let openCostArs = 0;
  let openCostUsd = 0;
  let unrealizedPnlArs = 0;
  let unrealizedPnlUsd = 0;
  let totalDv01Ars = 0;
  let totalDv01Usd = 0;
  let weightedMdNum = 0;
  let weightedMdDen = 0;
  let weightedArsYieldNum = 0;
  let weightedArsYieldDen = 0;
  let weightedUsdYieldNum = 0;
  let weightedUsdYieldDen = 0;
  let next12mArs = 0;
  let next12mUsd = 0;

  for (const lot of lots.values()) {
    if (lot.openVN <= 0) continue;
    const val = valByTicker.get(lot.ticker);
    if (!val) continue;

    const { pricePer100, currency } = resolveSpeciesQuote(val, lot.species, quotes);
    const px = pricePer100 ?? val.presentValue;
    const marketValueNative = (lot.openVN / 100) * px;
    const fxToArs = currency === "USD" ? (lot.species === "ccl" ? fxCclNow : fxMepNow) : 1;
    const marketValueArs = marketValueNative * fxToArs;
    const marketValueUsd = fxMepNow > 0 ? marketValueArs / fxMepNow : 0;

    const hasCost = lot.openCostArs > 0 || lot.openCostUsd > 0;
    const costValueArs = hasCost ? lot.openCostArs : null;
    const costValueUsd = hasCost ? lot.openCostUsd : null;
    const hUnrealArs = costValueArs !== null ? marketValueArs - costValueArs : null;
    const hUnrealUsd = costValueUsd !== null ? marketValueUsd - costValueUsd : null;
    const hUnrealArsPct =
      costValueArs !== null && costValueArs > 0 && hUnrealArs !== null
        ? (hUnrealArs / costValueArs) * 100
        : null;
    const hUnrealUsdPct =
      costValueUsd !== null && costValueUsd > 0 && hUnrealUsd !== null
        ? (hUnrealUsd / costValueUsd) * 100
        : null;

    if (hasCost) {
      openCostArs += lot.openCostArs;
      openCostUsd += lot.openCostUsd;
      unrealizedPnlArs += hUnrealArs ?? 0;
      unrealizedPnlUsd += hUnrealUsd ?? 0;
    }

    const md = val.modifiedDuration;
    const dv01Native = val.dv01 !== null ? (lot.openVN / 100) * val.dv01 : 0;
    const dv01Ars = dv01Native * fxToArs;
    const dv01Usd = fxMepNow > 0 ? dv01Ars / fxMepNow : 0;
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

    const scale = lot.openVN / 100;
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

    const avgCostNative =
      hasCost && lot.openVN > 0
        ? currency === "USD"
          ? (lot.openCostUsd / lot.openVN) * 100
          : (lot.openCostArs / lot.openVN) * 100
        : null;
    const avgFx =
      hasCost && lot.openCostUsd > 0 ? lot.openCostArs / lot.openCostUsd : null;

    prelimHoldings.push({
      position: {
        id: lot.id,
        ticker: lot.ticker,
        species: lot.species,
        nominalVN: lot.openVN,
        avgCostPrice: avgCostNative ?? undefined,
      },
      bondName: val.bond.name,
      familyLabel: fam.label,
      currency,
      pricePer100: pricePer100 ?? null,
      marketValueArs,
      marketValueUsd,
      costValueArs,
      costValueUsd,
      unrealizedPnlArs: hUnrealArs,
      unrealizedPnlPct: hUnrealArsPct,
      unrealizedPnlUsd: hUnrealUsd,
      unrealizedPnlUsdPct: hUnrealUsdPct,
      avgCostPriceNative: avgCostNative,
      avgFxMep: avgFx,
      firstBuyDate: lot.firstBuyDate,
      isFromTrades: lot.isFromTrades,
      weightPct: 0,
      modifiedDuration: md,
      dv01Ars,
      dv01Usd,
      nativeYieldPct: native.value,
      nativeYieldLabel: native.label,
    });
  }

  const totalValueArs = prelimHoldings.reduce((s, h) => s + h.marketValueArs, 0);
  const totalValueUsd = fxMepNow > 0 ? totalValueArs / fxMepNow : 0;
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

  const totalCollectedArs = collectedCouponsArs + collectedAmortArs;
  const totalCollectedUsd = collectedCouponsUsd + collectedAmortUsd;
  const totalPnlArs = unrealizedPnlArs + realizedPnlArs + totalCollectedArs;
  const totalPnlUsd = unrealizedPnlUsd + realizedPnlUsd + totalCollectedUsd;

  return {
    holdings,
    totalValueArs,
    totalValueUsd,
    openCostArs,
    openCostUsd,
    unrealizedPnlArs,
    unrealizedPnlUsd,
    realizedPnlArs,
    realizedPnlUsd,
    totalFeesArs,
    totalFeesUsd,
    collectedCouponsArs,
    collectedCouponsUsd,
    collectedAmortArs,
    collectedAmortUsd,
    totalPnlArs,
    totalPnlUsd,
    totalReturnArsPct: openCostArs > 0 ? (totalPnlArs / openCostArs) * 100 : null,
    totalReturnUsdPct: openCostUsd > 0 ? (totalPnlUsd / openCostUsd) * 100 : null,
    weightedModDuration: weightedMdDen > 0 ? weightedMdNum / weightedMdDen : null,
    weightedTirArsPct: weightedArsYieldDen > 0 ? weightedArsYieldNum / weightedArsYieldDen : null,
    weightedTirUsdPct: weightedUsdYieldDen > 0 ? weightedUsdYieldNum / weightedUsdYieldDen : null,
    totalDv01Ars,
    totalDv01Usd,
    allocationByFamily,
    allocationByCurrency,
    upcomingCashflows,
    collectedCashflows,
    next12mArs,
    next12mUsd,
  };
}
