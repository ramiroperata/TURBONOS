import { addDays, format, parseISO } from "date-fns";
import { corporatePrice, corporateSpeciesTicker } from "@/engine/corporatePrice";
import { CORPORATE_SUBTYPE } from "@/lib/corporateBonds";
import { computeFlowRecordDates } from "@/engine/couponCutEngine";
import {
  contractualAmortUnits,
  resolveRealizedCashflow,
  type IndexHistory,
} from "@/engine/realizedFlowEngine";
import { atPutHorizon } from "@/engine/putHorizon";
import { buildLotMoves, lotNominalsAtRecord } from "@/engine/tradeSettlement";
import { bondFlowsSince, type DatedFlow } from "@/lib/pastBondFlows";
import type {
  BondType,
  BondValuation,
  CollectedCashflowItem,
  PendingIndexCashflow,
  LiveFxSnapshot,
  MarketQuote,
  PortfolioAnalytics,
  PortfolioCashflowItem,
  PortfolioHoldingValuation,
  PortfolioLedgerAnalytics,
  PortfolioLedgerHolding,
  PortfolioLotResult,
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

/**
 * Precio de una ON en la especie que se tiene, con el mismo criterio que la tabla. Si esa especie no
 * cotiza se pasa el precio de otra con el MEP y el CCL: en dólares cable no es el mismo número que en MEP.
 */
function resolveCorporateQuote(
  bond: BondValuation["bond"],
  species: PortfolioPosition["species"],
  quotes: Record<string, MarketQuote>,
  fxMep: number,
  fxCcl: number
): { pricePer100: number | null; currency: "ARS" | "USD" } {
  const legs = {
    mep: { ticker: corporateSpeciesTicker(bond, "mep"), toArs: fxMep },
    ccl: { ticker: corporateSpeciesTicker(bond, "ccl"), toArs: fxCcl },
    ars: { ticker: bond.ticker, toArs: 1 },
  };
  for (const key of [species, "mep", "ccl", "ars"] as const) {
    const { ticker, toArs } = legs[key];
    const { price } = corporatePrice(ticker ? quotes[ticker] : null);
    if (price !== null) {
      return {
        pricePer100: key === species ? price : (price * toArs) / legs[species].toArs,
        currency: species === "ars" ? "ARS" : "USD",
      };
    }
  }
  return { pricePer100: null, currency: species === "ars" ? "ARS" : "USD" };
}

function resolveSpeciesQuote(
  val: BondValuation,
  species: PortfolioPosition["species"],
  quotes: Record<string, MarketQuote>,
  fxMep: number,
  fxCcl: number
): { pricePer100: number | null; currency: "ARS" | "USD" } {
  if (val.bond.subType === CORPORATE_SUBTYPE) return resolveCorporateQuote(val.bond, species, quotes, fxMep, fxCcl);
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
  const liveArsPx = q?.last ?? q?.mid ?? q?.bid ?? q?.ask ?? null;
  if (liveArsPx !== null) {
    return { pricePer100: liveArsPx, currency: "ARS" };
  }
  const fallbackPx =
    val.marketPrice !== null
      ? isUsdBond
        ? val.marketPrice * fxMep
        : val.marketPrice
      : null;
  return { pricePer100: fallbackPx, currency: "ARS" };
}

/** Las ONs se valúan como HARD_DOLLAR: el subtipo las separa de los soberanos. */
export function familyInfo(type: BondType, subType?: string): { label: string; color: string } {
  if (type === "HARD_DOLLAR" && subType === CORPORATE_SUBTYPE) return { label: "ONs", color: "#0D9488" };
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

    const isUsdBond = val.bond.type === "HARD_DOLLAR" || val.bond.type === "BOPREAL";
    const { pricePer100, currency } = resolveSpeciesQuote(
      val,
      position.species,
      quotes,
      fxMep,
      fxCcl
    );
    const pvFallback =
      isUsdBond && currency === "ARS" ? val.presentValue * fxMep : val.presentValue;
    const px = pricePer100 ?? pvFallback;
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

    const rated = atPutHorizon(val);
    const md = rated.modifiedDuration;
    const dv01Native = rated.dv01 !== null ? (position.nominalVN / 100) * rated.dv01 : 0;
    const dv01Usd = isUsdBond ? dv01Native : fxMep > 0 ? dv01Native / fxMep : 0;
    const dv01Ars = isUsdBond ? dv01Native * fxMep : dv01Native;
    totalDv01Ars += dv01Ars;
    totalDv01Usd += dv01Usd;

    if (md !== null && marketValueArs > 0) {
      weightedMdNum += md * marketValueArs;
      weightedMdDen += marketValueArs;
    }

    const native = nativeYieldFor(rated);
    if (isUsdBond && rated.impliedTEA !== null && marketValueArs > 0) {
      weightedUsdYieldNum += rated.impliedTEA * marketValueArs;
      weightedUsdYieldDen += marketValueArs;
    } else if (!isUsdBond && rated.impliedTEA !== null && marketValueArs > 0) {
      weightedArsYieldNum += rated.impliedTEA * marketValueArs;
      weightedArsYieldDen += marketValueArs;
    }

    const fam = familyInfo(val.bond.type, val.bond.subType);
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
    // Flujos ex-cupón con pago pendiente: la tenencia actual los cobra (no están en el VP).
    for (const flow of [...val.projectedFlows, ...(val.exCouponFlows ?? [])]) {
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
  /** Series BCRA publicadas (CER, TAMAR, A3500) para liquidar flujos vencidos indexados */
  indexHistory?: IndexHistory;
  /** MEP de cierre de una fecha, para pasar un cobro a la otra moneda. null: no hay dato. */
  mepAt?: (dateISO: string) => number | null;
}): PortfolioLedgerAnalytics {
  const { trades, legacyPositions, valuations, quotes, liveFx, valuationDateISO } = params;
  const indexHistory: IndexHistory = params.indexHistory ?? {};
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
    investedArs: number;
    investedUsd: number;
    realizedArs: number;
    realizedUsd: number;
    couponsArs: number;
    couponsUsd: number;
  }
  const NO_RESULT = { investedArs: 0, investedUsd: 0, realizedArs: 0, realizedUsd: 0, couponsArs: 0, couponsUsd: 0 };

  const lots = new Map<string, LotState>();
  const lotKey = (tk: string, sp: PortfolioTrade["species"]) => `${tk}|${sp}`;

  const sortedTrades = [...trades].sort(
    (a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)
  );

  let realizedPnlArs = 0;
  let realizedPnlUsd = 0;
  // Capital aportado en compras (con comisiones), base del retorno total acumulado.
  let investedArs = 0;
  let investedUsd = 0;
  const oversoldTrades: Array<{ date: string; ticker: string; excessVN: number }> = [];
  let totalFeesArs = 0;
  let totalFeesUsd = 0;

  // Cupones y amortizaciones cobrados (se procesan en orden cronológico junto a las operaciones)
  const collectedCashflows: CollectedCashflowItem[] = [];
  const pendingIndexCashflows: PendingIndexCashflow[] = [];
  let collectedCouponsArs = 0;
  let collectedCouponsUsd = 0;
  let collectedAmortArs = 0;
  let collectedAmortUsd = 0;

  // Sin el MEP de la fecha de pago se aproxima con el de la operación más cercana en el
  // tiempo (fallback: MEP de hoy).
  const fxSamples = sortedTrades
    .filter((t) => t.fxMepAtTrade > 0)
    .map((t) => ({ ms: parseISO(`${t.date}T12:00:00`).getTime(), fx: t.fxMepAtTrade }));
  const fxMepAt = (dateISO: string): number => {
    const known = params.mepAt?.(dateISO) ?? null;
    if (known !== null && known > 0) return known;
    if (fxSamples.length === 0) return fxMepNow;
    const ms = parseISO(`${dateISO}T12:00:00`).getTime();
    let best = fxSamples[0];
    for (const s of fxSamples) {
      if (Math.abs(s.ms - ms) < Math.abs(best.ms - ms)) best = s;
    }
    return best.fx;
  };

  const movesByTicker = buildLotMoves(trades);

  // Índice de próximo flujo a procesar por lote
  const nextCfIdx = new Map<string, number>();

  // El catálogo solo trae lo que falta cobrar: los pagos desde la primera compra se reconstruyen.
  const flowsByLot = new Map<string, DatedFlow[]>();
  const firstTradeDate = new Map<string, string>();
  for (const t of sortedTrades) {
    const key = lotKey(t.ticker, t.species);
    if (!firstTradeDate.has(key)) firstTradeDate.set(key, t.date);
  }
  const flowsOf = (key: string, bond: BondValuation["bond"]): DatedFlow[] => {
    let flows = flowsByLot.get(key);
    if (!flows) {
      const since = firstTradeDate.get(key);
      flows = (since === undefined ? bond.cashflows : bondFlowsSince(bond, since))
        .filter((cf) => !!cf.date && (since === undefined || cf.date >= since))
        .sort((a, b) => a.date.localeCompare(b.date));
      flowsByLot.set(key, flows);
    }
    return flows;
  };

  /**
   * Acredita los flujos del lote cuya fecha de registro ya quedó fijada, liquidados con
   * el índice efectivamente publicado (CER/TAMAR/A3500); si falta el índice queda como
   * pendiente. El derecho al cobro es de los nominales liquidados a más tardar en la
   * fecha de registro (misma regla que el calendario de cobros: 24 hs liquida T+1 hábil;
   * CI y las operaciones sin plazo, en el día). El plazo solo define ese derecho: precio,
   * costo y P&L de cada operación siguen a la fecha de concertación.
   * Antes de aplicar una operación del día d se procesan los registros < d, y al cierre
   * los registros <= fecha de valuación. Si el pago todavía no se hizo, el flujo queda
   * como cobro a recibir (pendingPayment): los precios ya cotizan ex y la valuación DCF
   * lo excluye, así no hay doble conteo ni agujero.
   * Las amortizaciones son devolución de capital: bajan el costo del lote
   * proporcionalmente al residual amortizado y el resultado va a P&L realizado. Los
   * nominales abiertos sin derecho (comprados ex) no bajan costo.
   */
  const accrueCashflows = (
    key: string,
    lot: LotState,
    untilISO: string,
    includeUntil: boolean
  ) => {
    const val = valByTicker.get(lot.ticker);
    if (!val) return;
    const bond = val.bond;
    const lotMoves = movesByTicker.get(lot.ticker)?.get(lot.species) ?? [];
    const cfs = flowsOf(key, bond);

    // El residual inicial es la suma de las amortizaciones desde la primera compra (no 100),
    // en la unidad contractual del bono.
    const listedResidual = cfs.reduce((a, cf) => a + contractualAmortUnits(bond, cf), 0);
    const rawRes = bond.residualPct;
    const fallbackResidual =
      rawRes !== undefined && rawRes > 0 ? (rawRes <= 1 ? rawRes * 100 : rawRes) : 100;

    let i = nextCfIdx.get(key) ?? 0;
    let residualUnits = listedResidual > 0 ? listedResidual : fallbackResidual;
    for (let j = 0; j < i; j++) residualUnits -= contractualAmortUnits(bond, cfs[j]);

    for (; i < cfs.length; i++) {
      const cf = cfs[i];
      const { adjustedPaymentDate, recordDate } = computeFlowRecordDates(cf.date, bond);
      const pastCutoff = includeUntil ? recordDate > untilISO : recordDate >= untilISO;
      if (pastCutoff || recordDate > valuationDateISO) break;
      const pendingPayment = adjustedPaymentDate > valuationDateISO;
      const amortUnits = contractualAmortUnits(bond, cf);
      const residualBefore = residualUnits;
      residualUnits -= amortUnits;
      const heldVN = lotNominalsAtRecord(lotMoves, recordDate);
      if (!(heldVN > 0)) continue;

      const res = cf.isUnknown
        ? ({ ok: false, reason: "Pago anterior al catálogo, sin el monto" } as const)
        : resolveRealizedCashflow(bond, cf, indexHistory);
      if (!res.ok) {
        pendingIndexCashflows.push({
          date: cf.date,
          ticker: lot.ticker,
          nominalHeld: heldVN,
          reason: res.reason,
        });
        continue;
      }
      const flow = res.flow;
      if (!(flow.totalPer100 > 0)) continue;

      const scale = heldVN / 100;
      const couponAmt = flow.couponPer100 * scale;
      const amortAmt = flow.amortPer100 * scale;
      const totalAmt = flow.totalPer100 * scale;
      const fxPay = fxMepAt(cf.date);
      const toArs = (x: number) => (flow.currency === "USD" ? x * fxPay : x);
      const toUsd = (x: number) => (flow.currency === "USD" ? x : fxPay > 0 ? x / fxPay : 0);

      collectedCouponsArs += toArs(couponAmt);
      collectedCouponsUsd += toUsd(couponAmt);
      lot.couponsArs += toArs(couponAmt);
      lot.couponsUsd += toUsd(couponAmt);
      collectedAmortArs += toArs(amortAmt);
      collectedAmortUsd += toUsd(amortAmt);

      if (amortAmt > 0 && amortUnits > 0 && residualBefore > 0) {
        // Vendidos con derecho al cobro: su costo ya salió con la venta. Comprados ex: conservan
        // el suyo, salvo que el bono se cancele y el lote se cierre.
        const entitledShare =
          residualUnits <= 1e-9 || lot.openVN <= 0 ? 1 : Math.min(1, heldVN / lot.openVN);
        const frac = Math.min(1, amortUnits / residualBefore) * entitledShare;
        const costRemovedArs = lot.openCostArs * frac;
        const costRemovedUsd = lot.openCostUsd * frac;
        realizedPnlArs += toArs(amortAmt) - costRemovedArs;
        realizedPnlUsd += toUsd(amortAmt) - costRemovedUsd;
        lot.realizedArs += toArs(amortAmt) - costRemovedArs;
        lot.realizedUsd += toUsd(amortAmt) - costRemovedUsd;
        lot.openCostArs = Math.max(0, lot.openCostArs - costRemovedArs);
        lot.openCostUsd = Math.max(0, lot.openCostUsd - costRemovedUsd);
      }

      collectedCashflows.push({
        date: cf.date,
        ticker: lot.ticker,
        species: lot.species,
        currency: flow.currency,
        nominalHeld: heldVN,
        couponAmount: couponAmt,
        principalAmount: amortAmt,
        totalAmount: totalAmt,
        amountArs: toArs(totalAmt),
        amountUsd: toUsd(totalAmt),
        detail: flow.detail,
        recordDate,
        paymentDate: adjustedPaymentDate,
        pendingPayment,
      });

      // Bono totalmente amortizado: el lote se cierra (evita contar el capital dos veces
      // si la fuente de precios sigue mostrando la última cotización del ticker vencido)
      if (amortUnits > 0 && residualUnits <= 1e-9) {
        lot.openVN = 0;
        lot.openCostArs = 0;
        lot.openCostUsd = 0;
      }
    }
    nextCfIdx.set(key, i);
  };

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
        ...NO_RESULT,
      };
      lots.set(key, lot);
    }

    // Registros anteriores a la liquidación de la operación corresponden a la tenencia previa
    accrueCashflows(key, lot, tr.date, false);

    if (tr.side === "BUY") {
      lot.openVN += tr.nominalVN;
      lot.openCostArs += grossArs + feeArs;
      lot.openCostUsd += grossUsd + feeUsd;
      investedArs += grossArs + feeArs;
      investedUsd += grossUsd + feeUsd;
      lot.investedArs += grossArs + feeArs;
      lot.investedUsd += grossUsd + feeUsd;
      if (!lot.firstBuyDate || tr.date < lot.firstBuyDate) {
        lot.firstBuyDate = tr.date;
      }
    } else {
      if (tr.nominalVN > lot.openVN + 1e-9) {
        oversoldTrades.push({
          date: tr.date,
          ticker: tr.ticker,
          excessVN: tr.nominalVN - lot.openVN,
        });
      }
      if (lot.openVN <= 0) continue;
      const sellVN = Math.min(lot.openVN, tr.nominalVN);
      const frac = sellVN / lot.openVN;
      const costRemovedArs = lot.openCostArs * frac;
      const costRemovedUsd = lot.openCostUsd * frac;
      const proceedsFrac = tr.nominalVN > 0 ? sellVN / tr.nominalVN : 0;
      const netProceedsArs = (grossArs - feeArs) * proceedsFrac;
      const netProceedsUsd = (grossUsd - feeUsd) * proceedsFrac;

      realizedPnlArs += netProceedsArs - costRemovedArs;
      realizedPnlUsd += netProceedsUsd - costRemovedUsd;
      lot.realizedArs += netProceedsArs - costRemovedArs;
      lot.realizedUsd += netProceedsUsd - costRemovedUsd;
      lot.openVN = Math.max(0, lot.openVN - sellVN);
      lot.openCostArs = Math.max(0, lot.openCostArs - costRemovedArs);
      lot.openCostUsd = Math.max(0, lot.openCostUsd - costRemovedUsd);
    }
  }

  // Acreditar flujos pendientes hasta la fecha de valuación
  for (const [key, lot] of lots) {
    if (lot.isFromTrades) accrueCashflows(key, lot, valuationDateISO, true);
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
    investedArs += costArs;
    investedUsd += costUsd;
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
      ...NO_RESULT,
      investedArs: costArs,
      investedUsd: costUsd,
    });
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

    const isUsdBond = val.bond.type === "HARD_DOLLAR" || val.bond.type === "BOPREAL";
    const { pricePer100, currency } = resolveSpeciesQuote(
      val,
      lot.species,
      quotes,
      fxMepNow,
      fxCclNow
    );
    const pvFallback =
      isUsdBond && currency === "ARS" ? val.presentValue * fxMepNow : val.presentValue;
    const px = pricePer100 ?? pvFallback;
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

    const rated = atPutHorizon(val);
    const md = rated.modifiedDuration;
    const dv01Native = rated.dv01 !== null ? (lot.openVN / 100) * rated.dv01 : 0;
    const dv01Usd = isUsdBond ? dv01Native : fxMepNow > 0 ? dv01Native / fxMepNow : 0;
    const dv01Ars = isUsdBond ? dv01Native * fxMepNow : dv01Native;
    totalDv01Ars += dv01Ars;
    totalDv01Usd += dv01Usd;

    if (md !== null && marketValueArs > 0) {
      weightedMdNum += md * marketValueArs;
      weightedMdDen += marketValueArs;
    }

    const native = nativeYieldFor(rated);
    if (isUsdBond && rated.impliedTEA !== null && marketValueArs > 0) {
      weightedUsdYieldNum += rated.impliedTEA * marketValueArs;
      weightedUsdYieldDen += marketValueArs;
    } else if (!isUsdBond && rated.impliedTEA !== null && marketValueArs > 0) {
      weightedArsYieldNum += rated.impliedTEA * marketValueArs;
      weightedArsYieldDen += marketValueArs;
    }

    const fam = familyInfo(val.bond.type, val.bond.subType);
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
    // Lotes con operaciones: los ex-cupón pendientes ya figuran como cobro a recibir
    // en collectedCashflows. Posiciones sin operaciones: se suman al calendario.
    const calendarFlows = lot.isFromTrades
      ? val.projectedFlows
      : [...val.projectedFlows, ...(val.exCouponFlows ?? [])];
    for (const flow of calendarFlows) {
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

  // Las amortizaciones ya impactan en P&L realizado (devolución de capital contra costo); solo los cupones suman aparte
  const totalPnlArs = unrealizedPnlArs + realizedPnlArs + collectedCouponsArs;
  const totalPnlUsd = unrealizedPnlUsd + realizedPnlUsd + collectedCouponsUsd;

  const lotResults: PortfolioLotResult[] = Array.from(lots.values()).flatMap((lot) => {
    const bond = valByTicker.get(lot.ticker)?.bond;
    if (!bond) return [];
    return {
      ticker: lot.ticker,
      species: lot.species,
      bondName: bond.name,
      familyLabel: familyInfo(bond.type, bond.subType).label,
      isOpen: lot.openVN > 0,
      isFromTrades: lot.isFromTrades,
      investedArs: lot.investedArs,
      investedUsd: lot.investedUsd,
      realizedArs: lot.realizedArs,
      realizedUsd: lot.realizedUsd,
      couponsArs: lot.couponsArs,
      couponsUsd: lot.couponsUsd,
    };
  });

  return {
    holdings,
    lotResults,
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
    // P&L acumulado (realizado + no realizado + cobros) sobre el capital total aportado.
    // Dividir por el costo de lo que sigue abierto explotaba al vender casi todo.
    totalReturnArsPct: investedArs > 0 ? (totalPnlArs / investedArs) * 100 : null,
    totalReturnUsdPct: investedUsd > 0 ? (totalPnlUsd / investedUsd) * 100 : null,
    weightedModDuration: weightedMdDen > 0 ? weightedMdNum / weightedMdDen : null,
    weightedTirArsPct: weightedArsYieldDen > 0 ? weightedArsYieldNum / weightedArsYieldDen : null,
    weightedTirUsdPct: weightedUsdYieldDen > 0 ? weightedUsdYieldNum / weightedUsdYieldDen : null,
    totalDv01Ars,
    totalDv01Usd,
    allocationByFamily,
    allocationByCurrency,
    upcomingCashflows,
    collectedCashflows,
    pendingIndexCashflows,
    oversoldTrades,
    next12mArs,
    next12mUsd,
  };
}
