import { addDays, format, parseISO } from "date-fns";
import { computeFlowRecordDates } from "@/engine/couponCutEngine";
import { adjustFollowingBusinessDay } from "@/lib/calendarAR";
import {
  computeBondRiskMetrics,
  computeCerRefAtSettlement,
  computeImpliedTEA,
  diffCalendarDays,
  resolveEffectiveScenario,
  selectMarketPrice,
  teaToSemiannualYield,
  teaToTem,
} from "@/engine/dcfEngine";
import {
  ARS_METRIC_LABEL,
  isArsNominalType,
  teaToUnit,
  unitToTea,
  usdYieldLabel,
} from "@/engine/yieldDisplay";
import type {
  BondCalculatorSnapshot,
  BondCatalogItem,
  BondPaybackSummary,
  BondValuation,
  CalculatorPricingFlow,
  CalculatorSpecies,
  HorizonReturnResult,
  LiveFxSnapshot,
  MarketQuote,
  PaybackBarItem,
  PriceMode,
  ReinvestmentRow,
  RemDefaults,
  ScenarioAssumptions,
  SensitivityMode,
  SensitivityRow,
  TickerOverride,
  ArsYieldMetric,
  UsdYieldConvention,
  YieldUnit,
} from "@/types/turbonos";

export interface CalculatorContext {
  bond: BondCatalogItem;
  species: CalculatorSpecies;
  quoteTicker: string;
  currency: "ARS" | "USD";
  fxApplied: number | null;
  yieldMode: "tea" | "real_cer" | "usd_a3500";
  settlementDate: string;
  pricingFlows: CalculatorPricingFlow[];
  nominalFlows: CalculatorPricingFlow[];
  accruedInterest: number;
  technicalValue: number | null;
  annualizedNextCoupon: number | null;
  marketPriceForSpecies: number;
  hasLiveQuote: boolean;
  /** Hay un PUT del tenedor por delante; `active` si los flujos terminan ahí. */
  putHorizon?: { date: string; active: boolean } | null;
}

function addDaysISO(isoDate: string, days: number): string {
  const base = parseISO(`${isoDate}T12:00:00`);
  return format(addDays(base, days), "yyyy-MM-dd");
}

/**
 * Punta con la que la tabla valuó el bono (ask/bid/mid). La calculadora usa la misma
 * para que un bono no muestre un precio en el Monitor y otro en la calculadora (antes
 * priorizaba el último operado, que puede ser de horas atrás).
 */
function priceModeOf(valuation: BondValuation): PriceMode {
  return valuation.marketPriceField === "ask"
    ? "ask"
    : valuation.marketPriceField === "bid"
      ? "bid"
      : "mid";
}

function inferCouponPeriodMonthsLocal(bond: BondCatalogItem): number {
  if (bond.cashflows.length < 2) return 6;
  const gapDays = diffCalendarDays(bond.cashflows[0].date, bond.cashflows[1].date);
  if (gapDays <= 45) return 1;
  if (gapDays <= 120) return 3;
  return 6;
}

export function getAvailableSpecies(bond: BondCatalogItem): CalculatorSpecies[] {
  if (bond.type === "HARD_DOLLAR" || bond.type === "BOPREAL") {
    const out: CalculatorSpecies[] = ["mep"];
    if (bond.tickerCCL) out.push("ccl");
    out.push("ars");
    return out;
  }
  return ["ars"];
}

export function getSpeciesQuoteTicker(
  bond: BondCatalogItem,
  species: CalculatorSpecies
): string {
  if (bond.type === "HARD_DOLLAR" || bond.type === "BOPREAL") {
    if (species === "mep") return bond.tickerMEP ?? bond.ticker;
    if (species === "ccl") return bond.tickerCCL ?? bond.tickerMEP ?? bond.ticker;
  }
  return bond.ticker;
}

export function getYieldLabel(
  yieldMode: "tea" | "real_cer" | "usd_a3500",
  convention: YieldUnit
): string {
  if (yieldMode === "real_cer") return "TIR Real (CER + %)";
  if (yieldMode === "usd_a3500") return "TIR A3500 (%)";
  if (convention === "tna" || convention === "tem") return `${ARS_METRIC_LABEL[convention]} (%)`;
  return `${usdYieldLabel(convention)} %`;
}

/**
 * Descuenta flujos futuros en base ACT/365 usando una tasa TEA (%).
 */
export function priceFromTea(
  flows: Array<{ daysFromSettlement: number; amount: number }>,
  teaPct: number
): number {
  const r = Math.max(-0.95, teaPct / 100);
  let pv = 0;
  for (const f of flows) {
    if (f.daysFromSettlement <= 0 || f.amount <= 0) continue;
    pv += f.amount / Math.pow(1 + r, f.daysFromSettlement / 365);
  }
  return pv;
}

function solveImpliedTeaForPricingFlows(
  flows: CalculatorPricingFlow[],
  price: number
): number | null {
  return computeImpliedTEA(
    flows.map((f) => ({
      daysFromSettlement: f.daysFromSettlement,
      nominalAmount: f.amount,
    })),
    price
  );
}

/** Flujos si el tenedor ejerce el PUT: los cupones hasta esa fecha y el strike. */
function flowsToPut(
  flows: CalculatorPricingFlow[],
  put: { date: string; strikePrice: number },
  paymentDate: string,
  days: number
): CalculatorPricingFlow[] {
  const coupon = flows.find((f) => f.date === put.date);
  const principal = put.strikePrice;
  return [
    ...flows.filter((f) => f.date < put.date),
    {
      date: put.date,
      paymentDate: coupon?.paymentDate ?? paymentDate,
      daysFromSettlement: coupon?.daysFromSettlement ?? days,
      amount: principal + (coupon?.coupon ?? 0),
      principal,
      coupon: coupon?.coupon ?? 0,
      label: coupon ? "Put (par) + Renta" : "Put (par)",
    },
  ];
}

/**
 * Construye el contexto de cálculo exacto y consistente con dcfEngine.ts
 * para cualquiera de los 8 tipos de bono y especie seleccionada (MEP / CCL / ARS).
 */
export function buildCalculatorContext(params: {
  valuation: BondValuation;
  rem: RemDefaults;
  globalScenario: ScenarioAssumptions;
  tickerOverride?: TickerOverride;
  species: CalculatorSpecies;
  quotes: Record<string, MarketQuote>;
  liveFx: LiveFxSnapshot;
  /** En bonos en pesos con PUT del tenedor por delante: medir hasta el PUT (por defecto) o al vencimiento. */
  toPut?: boolean;
}): CalculatorContext {
  const {
    valuation,
    rem,
    globalScenario,
    tickerOverride,
    species,
    quotes,
    liveFx,
    toPut = true,
  } = params;

  const { bond, settlementDate } = valuation;
  const available = getAvailableSpecies(bond);
  const safeSpecies: CalculatorSpecies = available.includes(species)
    ? species
    : available[0];
  const quoteTicker = getSpeciesQuoteTicker(bond, safeSpecies);
  const isUsdBond = bond.type === "HARD_DOLLAR" || bond.type === "BOPREAL";

  const { scenario } = resolveEffectiveScenario(
    rem,
    globalScenario,
    tickerOverride
  );

  const nominalFlowsBase: CalculatorPricingFlow[] = valuation.projectedFlows.map(
    (f) => ({
      date: f.date,
      paymentDate: f.paymentDate ?? f.date,
      daysFromSettlement: f.daysFromSettlement,
      amount: f.nominalAmount,
      principal: f.nominalPrincipal,
      coupon: f.nominalCoupon,
      label: f.label,
    })
  );

  const periodMonths = inferCouponPeriodMonthsLocal(bond);
  const annualFactor = 12 / periodMonths;

  let currency: "ARS" | "USD" = isUsdBond ? "USD" : "ARS";
  let fxApplied: number | null = null;
  let yieldMode: "tea" | "real_cer" | "usd_a3500" = "tea";
  let pricingFlows: CalculatorPricingFlow[] = nominalFlowsBase;
  let nominalFlows: CalculatorPricingFlow[] = nominalFlowsBase;
  let accruedInterest = valuation.accruedInterest ?? 0;
  let technicalValue = valuation.technicalValue;
  let annualizedNextCoupon: number | null = null;

  if (isUsdBond) {
    yieldMode = "tea";
    if (safeSpecies === "ars") {
      // Tipo de cambio implícito del propio par (GD35 / GD35D), con mids de ambas
      // patas: así la TIR en pesos coincide con la del bono en dólares. El MEP de
      // referencia (AL30) es solo respaldo si falta una de las dos puntas.
      const qArsMid = selectMarketPrice(quotes[bond.ticker] ?? null, "mid").price;
      const mepTicker = bond.tickerMEP ?? "";
      const qMepMid = mepTicker
        ? selectMarketPrice(quotes[mepTicker] ?? null, "mid").price
        : null;
      const derivedPairFx =
        qArsMid !== null && qMepMid !== null && qMepMid > 0
          ? qArsMid / qMepMid
          : null;
      const fxSpot = derivedPairFx ?? liveFx.mep ?? rem.fxA3500Current;
      currency = "ARS";
      fxApplied = fxSpot;

      pricingFlows = nominalFlowsBase.map((f) => ({
        ...f,
        amount: f.amount * fxSpot,
        principal: f.principal * fxSpot,
        coupon: f.coupon * fxSpot,
      }));
      nominalFlows = pricingFlows;
      accruedInterest = (valuation.accruedInterest ?? 0) * fxSpot;
      technicalValue =
        valuation.technicalValue !== null ? valuation.technicalValue * fxSpot : null;
    } else {
      currency = "USD";
      fxApplied = null;
      pricingFlows = nominalFlowsBase;
      nominalFlows = nominalFlowsBase;
    }
    const firstCoupon = pricingFlows[0]?.coupon ?? 0;
    annualizedNextCoupon =
      bond.cashflows.length > 1 && firstCoupon > 0
        ? firstCoupon * annualFactor
        : null;
  } else if (bond.type === "CER") {
    currency = "ARS";
    yieldMode = "real_cer";
    const cerRefAtSettlement = computeCerRefAtSettlement(
      bond,
      rem,
      scenario,
      settlementDate
    );
    const cerBase =
      bond.cerBase && bond.cerBase > 0 ? bond.cerBase : scenario.cerCurrent;
    const cerRatioRef = cerRefAtSettlement / cerBase;

    const realFlows: CalculatorPricingFlow[] = [];
    for (let i = 0; i < bond.cashflows.length; i++) {
      const f = bond.cashflows[i];
      // Misma regla que dcfEngine: la liquidación cobra el flujo sii settlementDate <= registro.
      const { adjustedPaymentDate: payDate, recordDate } = computeFlowRecordDates(f.date, bond);
      const days = diffCalendarDays(settlementDate, payDate);
      if (days <= 0 || settlementDate > recordDate) continue;
      const principal = (f.realAmortization ?? 0) * cerRatioRef;
      const coupon = (f.realInterest ?? 0) * cerRatioRef;
      const amount = (f.realAmount ?? (f.realAmortization ?? 0) + (f.realInterest ?? 0)) * cerRatioRef;
      realFlows.push({
        date: f.date,
        paymentDate: payDate,
        daysFromSettlement: days,
        amount,
        principal,
        coupon,
        label: f.label ?? (principal > 0 && coupon > 0 ? "Amortización + Renta" : principal > 0 ? "Amortización CER" : "Cupón CER"),
      });
    }
    pricingFlows = realFlows;
    nominalFlows = nominalFlowsBase;
    const firstCoupon = pricingFlows[0]?.coupon ?? 0;
    annualizedNextCoupon =
      bond.cashflows.length > 1 && firstCoupon > 0
        ? firstCoupon * annualFactor
        : null;
  } else if (bond.type === "DOLLAR_LINKED") {
    currency = "ARS";
    yieldMode = "usd_a3500";
    const fxSpot = scenario.fxA3500Current;
    const dlFlows: CalculatorPricingFlow[] = [];
    for (let i = 0; i < bond.cashflows.length; i++) {
      const f = bond.cashflows[i];
      // Misma regla que dcfEngine: la liquidación cobra el flujo sii settlementDate <= registro.
      const { adjustedPaymentDate: payDate, recordDate } = computeFlowRecordDates(f.date, bond);
      const days = diffCalendarDays(settlementDate, payDate);
      if (days <= 0 || settlementDate > recordDate) continue;
      const principal = (f.usdAmortization ?? f.usdAmount ?? 0) * fxSpot;
      const coupon = (f.usdInterest ?? 0) * fxSpot;
      const amount = principal + coupon;
      dlFlows.push({
        date: f.date,
        paymentDate: payDate,
        daysFromSettlement: days,
        amount,
        principal,
        coupon,
        label: f.label ?? "Flujo vinculado a A3500",
      });
    }
    pricingFlows = dlFlows;
    nominalFlows = nominalFlowsBase;
    const firstCoupon = pricingFlows[0]?.coupon ?? 0;
    annualizedNextCoupon =
      bond.cashflows.length > 1 && firstCoupon > 0
        ? firstCoupon * annualFactor
        : null;
  } else {
    currency = "ARS";
    yieldMode = "tea";
    pricingFlows = nominalFlowsBase;
    nominalFlows = nominalFlowsBase;
    const firstCoupon = pricingFlows[0]?.coupon ?? 0;
    annualizedNextCoupon =
      bond.type === "FIXED" && bond.cashflows.length > 1 && firstCoupon > 0
        ? firstCoupon * annualFactor
        : null;
  }

  const put = bond.type === "FIXED" ? bond.embeddedPut : undefined;
  const putPaymentDate = put ? adjustFollowingBusinessDay(put.date) : null;
  const daysToPut = putPaymentDate ? diffCalendarDays(settlementDate, putPaymentDate) : 0;
  const putHorizon =
    put && putPaymentDate && daysToPut > 0
      ? { date: put.date, active: toPut }
      : null;
  if (put && putPaymentDate && putHorizon?.active) {
    pricingFlows = flowsToPut(pricingFlows, put, putPaymentDate, daysToPut);
    nominalFlows = pricingFlows;
  }

  const quote = quotes[quoteTicker];
  const rawQuotePrice = selectMarketPrice(quote ?? null, priceModeOf(valuation)).price;
  const fallbackPv = valuation.presentValue * (fxApplied ?? 1);
  const isReasonable =
    rawQuotePrice !== null &&
    fallbackPv > 0 &&
    rawQuotePrice / fallbackPv >= 0.05 &&
    rawQuotePrice / fallbackPv <= 20;

  const marketPriceForSpecies = isReasonable ? rawQuotePrice! : fallbackPv;

  return {
    bond,
    species: safeSpecies,
    quoteTicker,
    currency,
    fxApplied,
    yieldMode,
    settlementDate,
    pricingFlows,
    nominalFlows,
    accruedInterest,
    technicalValue,
    annualizedNextCoupon,
    marketPriceForSpecies,
    hasLiveQuote: isReasonable,
    putHorizon,
  };
}

/**
 * Calcula resumen de payback y desglose barra por barra (recupero vs ganancia neta).
 */
export function computePaybackSummary(
  flows: CalculatorPricingFlow[],
  pricePer100: number,
  nominalVN: number
): BondPaybackSummary {
  const safeNominal = Math.max(0, nominalVN);
  const totalNominalPer100 = flows.reduce((s, f) => s + f.amount, 0);

  let cumulative = 0;
  let paybackDate: string | null = null;
  let paybackDays: number | null = null;
  let paybackYears: number | null = null;

  const bars: PaybackBarItem[] = flows.map((f, idx) => {
    const cumulativeBefore = cumulative;
    const recoveryAmount =
      pricePer100 > 0
        ? Math.max(0, Math.min(f.amount, pricePer100 - cumulativeBefore))
        : 0;
    const profitAmount = Math.max(0, f.amount - recoveryAmount);
    const cumulativeAfter = cumulativeBefore + f.amount;
    const isPaybackFlow =
      pricePer100 > 0 &&
      cumulativeBefore < pricePer100 &&
      cumulativeAfter >= pricePer100;

    if (isPaybackFlow && paybackDate === null) {
      paybackDate = f.paymentDate;
      paybackDays = f.daysFromSettlement;
      paybackYears = f.daysFromSettlement / 365;
    }

    cumulative = cumulativeAfter;

    return {
      date: f.date,
      paymentDate: f.paymentDate,
      label: f.label,
      daysFromSettlement: f.daysFromSettlement,
      amount: f.amount,
      recoveryAmount,
      profitAmount,
      cumulativeBefore,
      cumulativeAfter,
      isFirst: idx === 0,
      isPaybackFlow,
    };
  });

  const first = flows[0] ?? null;
  const nextPaymentDays = first ? first.daysFromSettlement : null;
  const nextPaymentDate = first ? first.paymentDate : null;
  const nextPaymentAmountPer100 = first ? first.amount : null;
  const nextPaymentRecoveryPer100 =
    first && pricePer100 > 0 ? (first.amount / pricePer100) * 100 : null;
  const nextPaymentForPosition = first ? first.amount * (safeNominal / 100) : null;
  const totalReturnPer100Invested =
    pricePer100 > 0 ? (totalNominalPer100 / pricePer100) * 100 : null;

  return {
    nextPaymentDays,
    nextPaymentDate,
    nextPaymentAmountPer100,
    nextPaymentRecoveryPer100,
    nextPaymentForPosition,
    paybackDate,
    paybackDays,
    paybackYears,
    totalNominalPer100,
    totalReturnPer100Invested,
    bars,
  };
}

/**
 * Calcula un snapshot completo de la calculadora bidireccional (Precio ⇄ TIR).
 */
export function computeCalculatorSnapshot(params: {
  context: CalculatorContext;
  input:
    | { inputMode: "price"; pricePer100: number }
    | { inputMode: "yield"; displayYieldPct: number };
  nominalVN: number;
  usdYieldConvention: UsdYieldConvention;
  /** Unidad para tasa fija, TAMAR y duales cotizados en pesos. */
  arsYieldMetric?: ArsYieldMetric;
}): BondCalculatorSnapshot {
  const { context, input, nominalVN, usdYieldConvention, arsYieldMetric = "tea" } = params;
  const safeNominal = Math.max(0, Number.isFinite(nominalVN) ? nominalVN : 0);
  const isUsdConventionApplicable =
    context.bond.type === "HARD_DOLLAR" || context.bond.type === "BOPREAL";
  const effectiveConvention: YieldUnit = isUsdConventionApplicable
    ? usdYieldConvention
    : isArsNominalType(context.bond.type) && context.currency === "ARS"
      ? arsYieldMetric
      : "tea";

  let pricePer100: number;
  let yieldTeaPct: number;
  let yieldSolved = true;

  if (input.inputMode === "price") {
    pricePer100 = Math.max(0.0001, input.pricePer100);
    const solved = solveImpliedTeaForPricingFlows(context.pricingFlows, pricePer100);
    // Sin solución no se inventa una TIR de 0%: se marca y la UI muestra "—".
    yieldSolved = solved !== null && Number.isFinite(solved);
    yieldTeaPct = yieldSolved ? solved! : 0;
  } else {
    const targetTea = unitToTea(input.displayYieldPct, effectiveConvention);
    yieldTeaPct = Math.max(-95, Math.min(500, targetTea));
    pricePer100 = Math.max(
      0.0001,
      priceFromTea(context.pricingFlows, yieldTeaPct)
    );
  }

  const yieldSaPct = teaToSemiannualYield(yieldTeaPct);
  const displayYieldPct = teaToUnit(yieldTeaPct, effectiveConvention);
  const temPct = teaToTem(yieldTeaPct);
  const tnaPct = temPct * 12;

  const cleanPrice = Math.max(0, pricePer100 - context.accruedInterest);
  const parityPct =
    context.technicalValue !== null && context.technicalValue > 0
      ? (pricePer100 / context.technicalValue) * 100
      : null;
  const currentYieldPct =
    context.annualizedNextCoupon !== null && pricePer100 > 0
      ? (context.annualizedNextCoupon / pricePer100) * 100
      : null;

  const risk = yieldSolved
    ? computeBondRiskMetrics(
        context.pricingFlows.map((f) => ({
          daysFromSettlement: f.daysFromSettlement,
          nominalAmount: f.amount,
        })),
        pricePer100,
        yieldTeaPct
      )
    : { macaulayDuration: null, modifiedDuration: null, convexity: null, dv01: null };

  const investmentAmount = (safeNominal / 100) * pricePer100;
  const payback = computePaybackSummary(
    context.pricingFlows,
    pricePer100,
    safeNominal
  );
  const totalNominalForPosition = payback.totalNominalPer100 * (safeNominal / 100);

  return {
    species: context.species,
    quoteTicker: context.quoteTicker,
    currency: context.currency,
    fxApplied: context.fxApplied,
    yieldMode: context.yieldMode,
    yieldConvention: effectiveConvention,
    yieldLabel: `${getYieldLabel(context.yieldMode, effectiveConvention)}${context.putHorizon?.active ? " al put" : ""}`,
    pricePer100,
    yieldSolved,
    yieldTeaPct,
    yieldSaPct,
    displayYieldPct,
    temPct,
    tnaPct,
    accruedInterest: context.accruedInterest,
    technicalValue: context.technicalValue,
    cleanPrice,
    parityPct,
    currentYieldPct,
    macaulayDuration: risk.macaulayDuration,
    modifiedDuration: risk.modifiedDuration,
    convexity: risk.convexity,
    dv01: risk.dv01,
    nominalVN: safeNominal,
    investmentAmount,
    totalNominalForPosition,
    payback,
  };
}

/**
 * Grilla simétrica de 9 escenarios (k = -4..4) para sensibilidad y convexidad.
 */
export function computeSensitivityGrid(params: {
  snapshot: BondCalculatorSnapshot;
  pricingFlows: CalculatorPricingFlow[];
  mode: SensitivityMode;
  stepBps: number;
  stepPricePct: number;
}): SensitivityRow[] {
  const { snapshot, pricingFlows, mode, stepBps, stepPricePct } = params;
  if (!snapshot.yieldSolved) return [];
  const md = snapshot.modifiedDuration ?? 0;
  const unit = snapshot.yieldConvention;
  const rows: SensitivityRow[] = [];

  for (let k = -4; k <= 4; k++) {
    const isBase = k === 0;
    if (mode === "yield") {
      const safeStep = Math.max(1, Number.isFinite(stepBps) ? stepBps : 100);
      const deltaBps = k * safeStep;
      const scenarioDisplayYield = snapshot.displayYieldPct + deltaBps / 100;
      const rawTea = unitToTea(scenarioDisplayYield, unit);
      const scenarioTeaPct = Math.max(-95, rawTea);
      const exactPrice = isBase
        ? snapshot.pricePer100
        : priceFromTea(pricingFlows, scenarioTeaPct);
      const deltaTeaDecimal = (scenarioTeaPct - snapshot.yieldTeaPct) / 100;
      const approxPrice = isBase
        ? snapshot.pricePer100
        : Math.max(0, snapshot.pricePer100 * (1 - md * deltaTeaDecimal));
      const convexityDiff = isBase ? 0 : approxPrice - exactPrice;
      const pnlPosition = isBase
        ? 0
        : (exactPrice - snapshot.pricePer100) * (snapshot.nominalVN / 100);
      const pnlPct = isBase
        ? 0
        : snapshot.pricePer100 > 0
          ? (exactPrice / snapshot.pricePer100 - 1) * 100
          : 0;

      rows.push({
        isBase,
        deltaBps,
        deltaPricePct: pnlPct,
        yieldPct: teaToUnit(scenarioTeaPct, unit),
        yieldTeaPct: scenarioTeaPct,
        exactPrice,
        approxPrice,
        convexityDiff,
        pnlPosition,
        pnlPct,
      });
    } else {
      const safePctStep = Math.max(
        0.1,
        Number.isFinite(stepPricePct) ? stepPricePct : 5
      );
      const deltaPricePct = k * safePctStep;
      const exactPrice = Math.max(
        0.0001,
        snapshot.pricePer100 * (1 + deltaPricePct / 100)
      );
      const scenarioTeaPct =
        solveImpliedTeaForPricingFlows(pricingFlows, exactPrice) ??
        snapshot.yieldTeaPct;
      const scenarioDisplayYield = teaToUnit(scenarioTeaPct, unit);
      const deltaBps = (scenarioDisplayYield - snapshot.displayYieldPct) * 100;
      const deltaTeaDecimal = (scenarioTeaPct - snapshot.yieldTeaPct) / 100;
      const approxPrice = Math.max(
        0,
        snapshot.pricePer100 * (1 - md * deltaTeaDecimal)
      );
      const convexityDiff = approxPrice - exactPrice;
      const pnlPosition =
        (exactPrice - snapshot.pricePer100) * (snapshot.nominalVN / 100);

      rows.push({
        isBase,
        deltaBps,
        deltaPricePct,
        yieldPct: scenarioDisplayYield,
        yieldTeaPct: scenarioTeaPct,
        exactPrice,
        approxPrice,
        convexityDiff,
        pnlPosition,
        pnlPct: deltaPricePct,
      });
    }
  }

  return rows;
}

/**
 * Calcula el retorno compuesto realizado (Realized Compound Yield)
 * según la tasa a la que se reinvierta cada pago intermedio.
 */
export function computeReinvestmentScenarios(params: {
  snapshot: BondCalculatorSnapshot;
  pricingFlows: CalculatorPricingFlow[];
}): { rows: ReinvestmentRow[]; isBullet: boolean } {
  const { snapshot, pricingFlows } = params;
  const isBullet = pricingFlows.length <= 1;
  if (pricingFlows.length === 0 || snapshot.pricePer100 <= 0 || !snapshot.yieldSolved) {
    return { rows: [], isBullet };
  }

  const T = pricingFlows[pricingFlows.length - 1].daysFromSettlement;
  if (T <= 0) return { rows: [], isBullet };

  const usesLowRates =
    snapshot.yieldMode === "real_cer" ||
    snapshot.yieldMode === "usd_a3500" ||
    snapshot.currency === "USD" ||
    snapshot.fxApplied !== null;

  // En pesos las tasas de reinversión se leen en la misma unidad que la TIR mostrada.
  const presetUnit: YieldUnit = snapshot.yieldConvention === "sa" ? "tea" : snapshot.yieldConvention;
  const presets = usesLowRates
    ? [0, 2, 4, 6]
    : presetUnit === "tem"
      ? [0, 1, 2, 3]
      : [0, 15, 25, 35];
  const calcRow = (
    rPct: number,
    label: string,
    isBaseTir: boolean
  ): ReinvestmentRow => {
    const r = Math.max(-0.95, rPct / 100);
    let fv = 0;
    for (const f of pricingFlows) {
      const remDays = Math.max(0, T - f.daysFromSettlement);
      fv += f.amount * Math.pow(1 + r, remDays / 365);
    }
    const terminalValuePer100 = (100 / snapshot.pricePer100) * fv;
    const teaRealized =
      terminalValuePer100 > 0
        ? (Math.pow(terminalValuePer100 / 100, 365 / T) - 1) * 100
        : -100;
    const realizedYieldPct = teaToUnit(teaRealized, snapshot.yieldConvention);

    return {
      label,
      reinvestRatePct: rPct,
      terminalValuePer100,
      realizedYieldPct,
      isBaseTir,
    };
  };

  const rows: ReinvestmentRow[] = [];
  if (!isBullet) {
    for (const rate of presets) {
      const rateTea = unitToTea(rate, presetUnit);
      if (Math.abs(rateTea - snapshot.yieldTeaPct) < 0.15) continue;
      rows.push(
        calcRow(
          rateTea,
          rate === 0 ? "lo guardás" : `lo ponés al ${rate}%`,
          false
        )
      );
    }
  }

  const baseLabel = isBullet
    ? snapshot.yieldLabel.endsWith(" al put")
      ? "pago único al put"
      : "pago único al vto."
    : `lo ponés al ${snapshot.displayYieldPct.toLocaleString("es-AR", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}%`;
  rows.push(calcRow(snapshot.yieldTeaPct, baseLabel, true));

  return { rows, isBullet };
}

/**
 * Precio teórico de salida en `horizonDays` manteniendo constante la tasa TEA.
 */
export function computeConstantYieldExitPrice(
  flows: CalculatorPricingFlow[],
  baseTeaPct: number,
  horizonDays: number
): number {
  const r = Math.max(-0.95, baseTeaPct / 100);
  let pv = 0;
  for (const f of flows) {
    if (f.daysFromSettlement <= horizonDays || f.amount <= 0) continue;
    pv +=
      f.amount / Math.pow(1 + r, (f.daysFromSettlement - horizonDays) / 365);
  }
  return pv;
}

/**
 * Crecimiento proyectado del índice (CER o A3500) entre la liquidación y `days`:
 * cada flujo nominal proyectado dividido su equivalente a índice de hoy da el factor
 * a esa fecha; entre fechas se interpola log-linealmente (factor 1 en t = 0).
 */
export function projectedIndexGrowth(
  nominalFlows: CalculatorPricingFlow[],
  pricingFlows: CalculatorPricingFlow[],
  days: number
): number | null {
  const pricingByDay = new Map(pricingFlows.map((f) => [f.daysFromSettlement, f.amount]));
  const nodes: Array<{ d: number; lnF: number }> = [{ d: 0, lnF: 0 }];
  for (const f of nominalFlows) {
    const base = pricingByDay.get(f.daysFromSettlement);
    if (f.daysFromSettlement > 0 && base !== undefined && base > 0 && f.amount > 0) {
      nodes.push({ d: f.daysFromSettlement, lnF: Math.log(f.amount / base) });
    }
  }
  if (nodes.length < 2) return null;
  nodes.sort((a, b) => a.d - b.d);
  for (let i = 1; i < nodes.length; i++) {
    if (days <= nodes[i].d) {
      const a = nodes[i - 1];
      const b = nodes[i];
      const w = b.d > a.d ? (days - a.d) / (b.d - a.d) : 1;
      return Math.exp(a.lnF + w * (b.lnF - a.lnF));
    }
  }
  return Math.exp(nodes[nodes.length - 1].lnF);
}

/**
 * Simulador de salida (Horizon Return): desglosa P&L por precio + cobros del plazo.
 */
export function computeHorizonReturn(params: {
  snapshot: BondCalculatorSnapshot;
  nominalFlows: CalculatorPricingFlow[];
  pricingFlows: CalculatorPricingFlow[];
  settlementDate: string;
  horizonDays: number;
  targetPrice?: number | null;
}): HorizonReturnResult {
  const {
    snapshot,
    nominalFlows,
    pricingFlows,
    settlementDate,
    horizonDays,
    targetPrice,
  } = params;

  const safeHorizon = Math.max(
    1,
    Math.round(Number.isFinite(horizonDays) ? horizonDays : 90)
  );
  const exitDateISO = addDaysISO(settlementDate, safeHorizon);
  const usesNominalForCarry =
    snapshot.yieldMode === "real_cer" || snapshot.yieldMode === "usd_a3500";
  const carryFlows = usesNominalForCarry ? nominalFlows : pricingFlows;
  const lastDays = carryFlows[carryFlows.length - 1]?.daysFromSettlement ?? 0;
  const isPastMaturity = lastDays > 0 && safeHorizon >= lastDays;

  let carryRateTea = snapshot.yieldTeaPct;
  if (usesNominalForCarry) {
    carryRateTea =
      solveImpliedTeaForPricingFlows(nominalFlows, snapshot.pricePer100) ??
      snapshot.yieldTeaPct;
  }

  const defaultConstantYieldPrice = isPastMaturity
    ? 0
    : computeConstantYieldExitPrice(carryFlows, carryRateTea, safeHorizon);

  const effectiveTarget =
    isPastMaturity
      ? 0
      : targetPrice !== null &&
          targetPrice !== undefined &&
          Number.isFinite(targetPrice) &&
          targetPrice >= 0
        ? targetPrice
        : defaultConstantYieldPrice;

  const scale = snapshot.nominalVN / 100;
  let couponsCollected = 0;
  let couponsCount = 0;
  for (const f of nominalFlows) {
    if (f.daysFromSettlement > 0 && f.daysFromSettlement <= safeHorizon) {
      couponsCollected += f.amount * scale;
      couponsCount += 1;
    }
  }

  const pricePnl = (effectiveTarget - snapshot.pricePer100) * scale;
  const totalPnl = pricePnl + couponsCollected;
  const simpleReturnPct =
    snapshot.investmentAmount > 0
      ? (totalPnl / snapshot.investmentAmount) * 100
      : 0;
  const annualizedTeaPct =
    safeHorizon > 0 && simpleReturnPct > -99
      ? (Math.pow(1 + simpleReturnPct / 100, 365 / safeHorizon) - 1) * 100
      : null;

  let exitImpliedYieldPct: number | null = null;
  if (!isPastMaturity && effectiveTarget > 0) {
    // La TIR de salida va en la misma unidad que la de entrada: en CER/A3500 es real
    // (o en USD), así que se descuenta el índice proyectado hasta la salida del precio
    // nominal y se usan los flujos de pricing, no los nominales.
    const indexGrowth = usesNominalForCarry
      ? projectedIndexGrowth(nominalFlows, pricingFlows, safeHorizon)
      : 1;
    const exitFlows = usesNominalForCarry ? pricingFlows : carryFlows;
    const shifted = exitFlows
      .filter((f) => f.daysFromSettlement > safeHorizon)
      .map((f) => ({
        daysFromSettlement: f.daysFromSettlement - safeHorizon,
        nominalAmount: f.amount,
      }));
    const rawExitTea =
      indexGrowth !== null ? computeImpliedTEA(shifted, effectiveTarget / indexGrowth) : null;
    if (rawExitTea !== null) {
      exitImpliedYieldPct =
        teaToUnit(rawExitTea, snapshot.yieldConvention);
    }
  }

  return {
    horizonDays: safeHorizon,
    exitDateISO,
    targetPrice: effectiveTarget,
    defaultConstantYieldPrice,
    exitImpliedYieldPct,
    pricePnl,
    couponsCollected,
    couponsCount,
    totalPnl,
    simpleReturnPct,
    annualizedTeaPct,
    isPastMaturity,
  };
}
