import { addMonths, format, parseISO } from "date-fns";
import { adjustFollowingBusinessDay } from "@/lib/calendarAR";
import {
  computeBondRiskMetrics,
  computeImpliedTEA,
  diffCalendarDays,
  getSettlementDateTPlus1,
  teaToSemiannualYield,
  teaToTem,
} from "@/engine/dcfEngine";
import type {
  BondValuation,
  CorporateBondItem,
  CorporateBondRow,
  CurveFitResult,
  MarketQuote,
  RofexArbitrageRow,
  RofexContractInput,
  UsdPriceBasis,
  UsdYieldConvention,
  UstCurvePoint,
} from "@/types/turbonos";

export function interpolateUstYield(
  ustCurve: UstCurvePoint[],
  years: number
): number {
  if (ustCurve.length === 0) return 4.35;
  const sorted = [...ustCurve].sort((a, b) => a.years - b.years);
  if (years <= sorted[0].years) return sorted[0].yieldPct;
  const last = sorted[sorted.length - 1];
  if (years >= last.years) return last.yieldPct;

  for (let i = 0; i < sorted.length - 1; i++) {
    const p0 = sorted[i];
    const p1 = sorted[i + 1];
    if (years >= p0.years && years <= p1.years) {
      const span = p1.years - p0.years;
      if (span <= 0) return p0.yieldPct;
      const t = (years - p0.years) / span;
      return p0.yieldPct + (p1.yieldPct - p0.yieldPct) * t;
    }
  }
  return last.yieldPct;
}

export function computeSovereignUstSpreads(
  valuations: BondValuation[],
  ustCurve: UstCurvePoint[],
  usdYieldConvention: UsdYieldConvention
): Record<string, { ustYieldPct: number; spreadOverUstBps: number }> {
  const out: Record<string, { ustYieldPct: number; spreadOverUstBps: number }> = {};
  for (const val of valuations) {
    if (val.bond.type !== "HARD_DOLLAR" && val.bond.type !== "BOPREAL") continue;
    const bondYield =
      usdYieldConvention === "sa" ? val.impliedTirSA : val.impliedTEA;
    if (bondYield === null || val.isAnomalousQuote) continue;
    const yrs =
      val.modifiedDuration !== null && val.modifiedDuration > 0
        ? val.modifiedDuration
        : Math.max(0.25, val.daysToMaturity / 365);
    const ustYieldPct = interpolateUstYield(ustCurve, yrs);
    out[val.bond.ticker] = {
      ustYieldPct: Number(ustYieldPct.toFixed(2)),
      spreadOverUstBps: Math.round((bondYield - ustYieldPct) * 100),
    };
  }
  return out;
}

function buildCorporateBulletFlows(
  item: CorporateBondItem,
  settlementDate: string
): Array<{ daysFromSettlement: number; nominalAmount: number }> {
  const residual = item.residualPct ?? 100;
  const freqMonths = Math.max(1, Math.round(12 / Math.max(1, item.paymentsPerYear)));
  const couponPerPeriod = (residual * (item.couponTnaPct / 100)) / item.paymentsPerYear;

  const dates: string[] = [];
  let cursor = parseISO(`${item.maturityDate}T12:00:00`);
  for (let i = 0; i < 60; i++) {
    const iso = format(cursor, "yyyy-MM-dd");
    if (iso <= settlementDate) break;
    dates.push(iso);
    cursor = addMonths(cursor, -freqMonths);
  }
  dates.reverse();

  return dates
    .map((d, idx) => {
      const payDate = adjustFollowingBusinessDay(d);
      const days = diffCalendarDays(settlementDate, payDate);
      if (days <= 0) return null;
      const isLast = idx === dates.length - 1;
      return {
        daysFromSettlement: days,
        nominalAmount: couponPerPeriod + (isLast ? residual : 0),
      };
    })
    .filter((f): f is { daysFromSettlement: number; nominalAmount: number } => f !== null);
}

function evalCurveAt(curve: CurveFitResult | undefined, x: number): number | null {
  if (!curve || curve.points.length === 0) return null;
  const pts = curve.points;
  if (x <= pts[0].x) return pts[0].y;
  const last = pts[pts.length - 1];
  if (x >= last.x) return last.y;
  for (let i = 0; i < pts.length - 1; i++) {
    if (x >= pts[i].x && x <= pts[i + 1].x) {
      const t = (x - pts[i].x) / Math.max(1e-6, pts[i + 1].x - pts[i].x);
      return pts[i].y + (pts[i + 1].y - pts[i].y) * t;
    }
  }
  return null;
}

export function computeCorporateBondsRows(params: {
  catalog: CorporateBondItem[];
  corpQuotes: Record<string, MarketQuote>;
  ustCurve: UstCurvePoint[];
  sovereignNyCurve?: CurveFitResult;
  usdPriceBasis: UsdPriceBasis;
  usdYieldConvention: UsdYieldConvention;
  valuationDateISO: string;
  /** MEP para llevar a ARS el volumen de las especies D/C (operan en USD). */
  fxMep?: number | null;
}): CorporateBondRow[] {
  const {
    catalog,
    corpQuotes,
    ustCurve,
    sovereignNyCurve,
    usdPriceBasis,
    usdYieldConvention,
    valuationDateISO,
  } = params;
  const fxMep = params.fxMep && params.fxMep > 0 ? params.fxMep : null;
  const settlementDate = getSettlementDateTPlus1(valuationDateISO);

  return catalog
    .map((item): CorporateBondRow => {
      const preferredTicker =
        usdPriceBasis === "ccl" && item.tickerCCL
          ? item.tickerCCL
          : item.tickerMEP ?? item.ticker;
      const quote =
        corpQuotes[preferredTicker] ??
        corpQuotes[item.tickerMEP ?? ""] ??
        corpQuotes[item.ticker] ??
        null;
      const displayTicker = quote?.ticker ?? preferredTicker;
      const price = quote?.last ?? quote?.mid ?? quote?.ask ?? quote?.bid ?? null;
      const bid = quote?.bid ?? null;
      const ask = quote?.ask ?? null;
      const spreadPct =
        bid !== null && ask !== null && ask > 0
          ? ((ask - bid) / ask) * 100
          : null;
      // Especies D/C cotizan en USD: su monto operado se pasa a ARS con el MEP para
      // que el ranking por volumen no mezcle millones de USD con millones de ARS.
      const isUsdSpecies =
        !!quote &&
        (quote.ticker === item.tickerMEP || quote.ticker === item.tickerCCL);
      const tradedMoney =
        quote?.volume && price !== null ? (quote.volume * price) / 100 : null;
      const volumeArsM =
        tradedMoney === null
          ? null
          : isUsdSpecies
            ? fxMep !== null
              ? Number(((tradedMoney * fxMep) / 1_000_000).toFixed(2))
              : null
            : Number((tradedMoney / 1_000_000).toFixed(2));

      let impliedTirTeaPct: number | null = null;
      let impliedTirSaPct: number | null = null;
      let modifiedDuration: number | null = null;
      let spreadOverUstBps: number | null = null;
      let spreadVsSovereignNyBps: number | null = null;

      if (price !== null && price > 20 && price < 160) {
        const flows = buildCorporateBulletFlows(item, settlementDate);
        if (flows.length > 0) {
          impliedTirTeaPct = computeImpliedTEA(flows, price);
          if (impliedTirTeaPct !== null) {
            impliedTirSaPct = teaToSemiannualYield(impliedTirTeaPct);
            modifiedDuration = computeBondRiskMetrics(
              flows,
              price,
              impliedTirTeaPct
            ).modifiedDuration;
            const refYield =
              usdYieldConvention === "sa" ? impliedTirSaPct : impliedTirTeaPct;
            const yrs = modifiedDuration ?? Math.max(0.25, flows[flows.length - 1].daysFromSettlement / 365);
            // Los rendimientos del Tesoro de EE.UU. son semestrales (bond-equivalent):
            // se comparan en la misma convención que la TIR de la ON.
            const ustSa = interpolateUstYield(ustCurve, yrs);
            const ust =
              usdYieldConvention === "sa"
                ? ustSa
                : (Math.pow(1 + ustSa / 200, 2) - 1) * 100;
            spreadOverUstBps = Math.round((refYield - ust) * 100);

            const sovNy = evalCurveAt(sovereignNyCurve, yrs);
            if (sovNy !== null) {
              spreadVsSovereignNyBps = Math.round((impliedTirTeaPct - sovNy) * 100);
            }
          }
        }
      }

      return {
        item,
        displayTicker,
        price,
        bid,
        ask,
        spreadPct,
        pctChange: quote?.pctChange ?? null,
        volumeArsM,
        impliedTirTeaPct,
        impliedTirSaPct,
        modifiedDuration,
        spreadOverUstBps,
        spreadVsSovereignNyBps,
      };
    })
    .sort((a, b) => (b.volumeArsM ?? 0) - (a.volumeArsM ?? 0));
}

function findClosestByDays<T extends { daysToMaturity: number }>(
  items: T[],
  targetDays: number,
  maxGapDays = 95
): T | null {
  let best: T | null = null;
  let bestDiff = Infinity;
  for (const item of items) {
    const d = Math.abs(item.daysToMaturity - targetDays);
    if (d < bestDiff && d <= maxGapDays) {
      best = item;
      bestDiff = d;
    }
  }
  return best;
}

export function computeRofexSyntheticComparison(params: {
  contracts: RofexContractInput[];
  spotA3500: number;
  valuations: BondValuation[];
  valuationDateISO: string;
}): RofexArbitrageRow[] {
  const { contracts, spotA3500, valuations, valuationDateISO } = params;
  if (spotA3500 <= 0) return [];
  const settlementDate = getSettlementDateTPlus1(valuationDateISO);

  const fixedCandidates = valuations.filter(
    (v) =>
      !v.isAnomalousQuote &&
      v.bond.type === "FIXED" &&
      v.bond.cashflows.length === 1 &&
      v.impliedTEA !== null &&
      v.daysToMaturity > 0
  );
  const dlCandidates = valuations.filter(
    (v) =>
      !v.isAnomalousQuote &&
      v.bond.type === "DOLLAR_LINKED" &&
      v.usdOfficialTIR !== null &&
      v.daysToMaturity > 0
  );

  return contracts
    .map((contract): RofexArbitrageRow | null => {
      const daysToExpiry = diffCalendarDays(settlementDate, contract.expiryDate);
      if (daysToExpiry <= 0 || contract.price <= 0) return null;

      const fxFactor = contract.price / spotA3500;
      const directDevalPct = (fxFactor - 1) * 100;
      const impliedTnaPct = (directDevalPct * 365) / daysToExpiry;
      const impliedTeaPct = (Math.pow(fxFactor, 365 / daysToExpiry) - 1) * 100;
      const impliedTemPct = teaToTem(impliedTeaPct);

      const matchedArs = findClosestByDays(fixedCandidates, daysToExpiry, 120);
      const matchedArsTeaPct = matchedArs?.impliedTEA ?? null;
      const syntheticUsdTirPct =
        matchedArsTeaPct !== null
          ? ((1 + matchedArsTeaPct / 100) / (1 + impliedTeaPct / 100) - 1) * 100
          : null;

      const matchedDl = findClosestByDays(dlCandidates, daysToExpiry, 120);
      const matchedDlUsdTirPct = matchedDl?.usdOfficialTIR ?? null;

      const arbitrageBps =
        syntheticUsdTirPct !== null && matchedDlUsdTirPct !== null
          ? Math.round((syntheticUsdTirPct - matchedDlUsdTirPct) * 100)
          : null;

      let winner: RofexArbitrageRow["winner"] = "NEUTRAL";
      if (arbitrageBps !== null) {
        if (arbitrageBps > 25) winner = "SYNTHETIC";
        else if (arbitrageBps < -25) winner = "DL";
      }

      return {
        symbol: contract.symbol,
        label: contract.label,
        expiryDate: contract.expiryDate,
        daysToExpiry,
        futuresPrice: contract.price,
        directDevalPct,
        impliedTnaPct,
        impliedTeaPct,
        impliedTemPct,
        matchedArsTicker: matchedArs?.bond.ticker ?? null,
        matchedArsTeaPct,
        syntheticUsdTirPct,
        matchedDlTicker: matchedDl?.bond.ticker ?? null,
        matchedDlUsdTirPct,
        arbitrageBps,
        winner,
      };
    })
    .filter((r): r is RofexArbitrageRow => r !== null);
}
