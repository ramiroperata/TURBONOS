import { DAYS_PER_MONTH } from "@/lib/dayCount";
import { durationDays } from "@/engine/analyticsEngine";
import { atPutHorizon } from "@/engine/putHorizon";
import {
  addDaysISO,
  buildDiscountTermStructure,
  projectCumulativeInflationFactor,
  projectFxPath,
} from "@/engine/curveEngine";
import { isCerFixed } from "@/engine/cerProjection";
import { getSettlementDateTPlus1, projectA3500Fixing, resolveBondCer, teaToTem, type DiscountCurveResolver } from "@/engine/dcfEngine";
import { adjustFollowingBusinessDay } from "@/lib/calendarAR";
import type {
  BondCatalogItem,
  BondValuation,
  BreakevenInflationRow,
  CarryTradeRow,
  ImpliedDevalRow,
  LiveFxSnapshot,
  MarketQuote,
  PriceMode,
  QuoteQuality,
  RemDefaults,
  ScenarioAssumptions,
  StrategiesAnalytics,
  StrategyFxBasis,
  UsdPriceBasis,
} from "@/types/turbonos";

function fmtNumES(val: number, decimals = 2): string {
  return val.toLocaleString("es-AR", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

/** La curva de tasa fija, y hasta cuántos días llega con bonos propios. */
export interface FixedReference {
  resolver: Pick<DiscountCurveResolver, "getArsDiscountFactor">;
  untilDays: number;
}

/** La curva de mercado con los precios de los parámetros. */
function marketReference(params: Parameters<typeof computeBreakevenInflationCurve>[0]): FixedReference {
  const resolver = buildDiscountTermStructure({
    catalog: params.catalog,
    quotes: params.quotes,
    rem: params.rem,
    scenario: params.globalScenario,
    valuationDateISO: params.valuationDateISO,
    usdPriceBasis: params.usdPriceBasis ?? "mep",
    priceMode: params.priceMode ?? "mid",
    overrideMode: "market_curve",
    quoteQuality: params.quoteQuality,
  });
  return { resolver, untilDays: resolver.summary.maxLecapDays };
}

/**
 * La tasa fija al día en que paga un bono: la de la Lecap o Boncap que paga ese mismo día y, si no hay,
 * la de la curva. La curva es un ajuste que pasa cerca de cada bono, no por cada uno: contra ella, dos
 * bonos que vencen juntos empataban corridos unas centésimas.
 */
function fixedRateAt(valuations: readonly BondValuation[], { resolver, untilDays }: FixedReference) {
  const own = new Map(
    valuations.flatMap((v) =>
      v.bond.type === "FIXED" && v.bond.cashflows.length === 1 && v.impliedTEA !== null && !v.isAnomalousQuote && !v.quoteQuality?.excludedFromCurve
        ? [[adjustFollowingBusinessDay(v.bond.maturityDate), v.impliedTEA] as const]
        : []
    )
  );
  return (days: number, payDate: string): { teaPct: number; source: "fixed_curve" | "tamar_splice" } => ({
    teaPct: own.get(payDate) ?? resolver.getArsDiscountFactor(days, payDate).spotTeaPct,
    source: own.has(payDate) || (untilDays > 0 && days <= untilDays) ? "fixed_curve" : "tamar_splice",
  });
}

function median(values: number[]): number | null {
  const valid = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (valid.length === 0) return null;
  const mid = Math.floor(valid.length / 2);
  return valid.length % 2 === 0
    ? (valid[mid - 1] + valid[mid]) / 2
    : valid[mid];
}

export function computeBreakevenInflationCurve(params: {
  valuations: BondValuation[];
  catalog: BondCatalogItem[];
  quotes: Record<string, MarketQuote>;
  rem: RemDefaults;
  globalScenario: ScenarioAssumptions;
  valuationDateISO: string;
  usdPriceBasis?: UsdPriceBasis;
  priceMode?: PriceMode;
  quoteQuality?: Record<string, QuoteQuality>;
  /** Sendero contra el que se compara el mercado. Por defecto, el escenario. */
  expectations?: ScenarioAssumptions;
  /** La curva de tasa fija, si ya está armada. Por defecto se arma con estos precios. */
  fixedReference?: FixedReference;
}): BreakevenInflationRow[] {
  const { valuations, rem, globalScenario, valuationDateISO, expectations = globalScenario } = params;
  const settlementDate = getSettlementDateTPlus1(valuationDateISO);
  const fixedAt = fixedRateAt(valuations, params.fixedReference ?? marketReference(params));

  const rows: BreakevenInflationRow[] = [];
  for (const v of valuations) {
    if (
      v.bond.type !== "CER" ||
      v.isAnomalousQuote ||
      v.realTIR === null ||
      v.daysToMaturity < 15
    ) {
      continue;
    }

    // Mismo horizonte para mercado y escenario: T = días corridos de la liquidación al pago
    // ajustado del vencimiento, o la duration si el bono paga cupones o amortiza (TX28 vence
    // en 2028 pero devuelve la mitad antes: a su vencimiento se lo comparaba con una tasa de
    // un plazo que no tiene). La tasa fija se lee en T y la inflación se anualiza con ese T.
    const maturityPayDate = adjustFollowingBusinessDay(v.bond.maturityDate);
    const horizonDays = durationDays(v);
    const horizonDate =
      horizonDays === v.daysToMaturity
        ? maturityPayDate
        : adjustFollowingBusinessDay(addDaysISO(settlementDate, horizonDays));
    const { teaPct: fixedRefTeaPct, source: fixedRefSource } = fixedAt(horizonDays, horizonDate);

    if (1 + v.realTIR / 100 <= 0.05) continue;

    const beiTeaPct =
      ((1 + fixedRefTeaPct / 100) / (1 + v.realTIR / 100) - 1) * 100;
    const beiMonthlyPct =
      beiTeaPct > -95 ? (Math.pow(1 + beiTeaPct / 100, 1 / 12) - 1) * 100 : -99;

    // Inflación esperada medida como la mide el bono: CER(vto − lag) / CER(liq − lag),
    // con la misma proyección oficial 16→15 que usa el DCF (sin lógica duplicada).
    const cerAtSettlement = resolveBondCer(v.bond, rem, expectations, settlementDate).cerValue;
    const cerAtMaturity = resolveBondCer(
      v.bond,
      rem,
      expectations,
      horizonDate,
      settlementDate
    ).cerValue;
    const cpiFactor =
      cerAtSettlement > 0 && Number.isFinite(cerAtMaturity)
        ? cerAtMaturity / cerAtSettlement
        : projectCumulativeInflationFactor(settlementDate, horizonDate, expectations);
    const scenarioAvgIpcMonthlyPct =
      (Math.pow(cpiFactor, DAYS_PER_MONTH / horizonDays) - 1) * 100;
    const gapMonthlyPct = scenarioAvgIpcMonthlyPct - beiMonthlyPct;
    const cerFixed = isCerFixed(maturityPayDate, rem, v.bond.cerLagBusinessDays);
    const signal: BreakevenInflationRow["signal"] = cerFixed
      ? "NEUTRAL"
      : gapMonthlyPct > 0.12
        ? "CER"
        : gapMonthlyPct < -0.12
          ? "FIXED"
          : "NEUTRAL";

    rows.push({
      ticker: v.bond.ticker,
      maturityDate: v.bond.maturityDate,
      daysToMaturity: v.daysToMaturity,
      horizonDays,
      realTirPct: v.realTIR,
      fixedRefTeaPct,
      fixedRefSource,
      beiTeaPct,
      beiMonthlyPct,
      scenarioAvgIpcMonthlyPct,
      gapMonthlyPct,
      signal,
      cerFixed,
    });
  }

  return rows.sort((a, b) => a.horizonDays - b.horizonDays);
}

export function computeImpliedDevaluationCurve(params: {
  valuations: BondValuation[];
  catalog: BondCatalogItem[];
  quotes: Record<string, MarketQuote>;
  rem: RemDefaults;
  globalScenario: ScenarioAssumptions;
  valuationDateISO: string;
  usdPriceBasis?: UsdPriceBasis;
  priceMode?: PriceMode;
  quoteQuality?: Record<string, QuoteQuality>;
  /** Sendero contra el que se compara el mercado. Por defecto, el escenario. */
  expectations?: ScenarioAssumptions;
  /** La curva de tasa fija, si ya está armada. Por defecto se arma con estos precios. */
  fixedReference?: FixedReference;
}): ImpliedDevalRow[] {
  const { valuations, rem, globalScenario, valuationDateISO, expectations = globalScenario } = params;
  const settlementDate = getSettlementDateTPlus1(valuationDateISO);
  const fixedAt = fixedRateAt(valuations, params.fixedReference ?? marketReference(params));
  const spotA3500 = globalScenario.fxA3500Current;

  const rows: ImpliedDevalRow[] = [];
  for (const v of valuations) {
    if (
      v.bond.type !== "DOLLAR_LINKED" ||
      v.isAnomalousQuote ||
      v.usdOfficialTIR === null ||
      v.daysToMaturity < 15
    ) {
      continue;
    }

    const payDate = adjustFollowingBusinessDay(v.bond.maturityDate);
    const { teaPct: arsRefTeaPct, source: arsRefSource } = fixedAt(v.daysToMaturity, payDate);

    if (1 + v.usdOfficialTIR / 100 <= 0.05) continue;

    const impliedDevalTeaPct =
      ((1 + arsRefTeaPct / 100) / (1 + v.usdOfficialTIR / 100) - 1) * 100;
    const impliedDevalMonthlyPct =
      impliedDevalTeaPct > -95
        ? (Math.pow(1 + impliedDevalTeaPct / 100, 1 / 12) - 1) * 100
        : -99;
    const impliedFxAtMaturity =
      impliedDevalTeaPct > -95
        ? spotA3500 * Math.pow(1 + impliedDevalTeaPct / 100, v.daysToMaturity / 365)
        : 0;

    // El dólar que cobra el bono: desde el último publicado hasta tres hábiles antes del pago, como en
    // la valuación. Contado de la liquidación al vencimiento, los más cortos parecían baratos.
    const scenarioFxAtMaturity = projectA3500Fixing(rem, expectations, payDate, settlementDate).projectedFx;
    const scenarioAvgDevalMonthlyPct =
      (Math.pow(scenarioFxAtMaturity / spotA3500, DAYS_PER_MONTH / v.daysToMaturity) - 1) * 100;
    const gapMonthlyPct = scenarioAvgDevalMonthlyPct - impliedDevalMonthlyPct;
    const signal: ImpliedDevalRow["signal"] =
      gapMonthlyPct > 0.12
        ? "DL"
        : gapMonthlyPct < -0.12
          ? "FIXED"
          : "NEUTRAL";

    rows.push({
      ticker: v.bond.ticker,
      maturityDate: v.bond.maturityDate,
      daysToMaturity: v.daysToMaturity,
      usdOfficialTirPct: v.usdOfficialTIR,
      arsRefTeaPct,
      arsRefSource,
      impliedDevalTeaPct,
      impliedDevalMonthlyPct,
      impliedFxAtMaturity,
      scenarioAvgDevalMonthlyPct,
      scenarioFxAtMaturity,
      gapMonthlyPct,
      signal,
    });
  }

  return rows.sort((a, b) => a.daysToMaturity - b.daysToMaturity);
}

/** Dólar con el que la tasa en pesos no gana ni pierde contra quedarse en dólares. */
export const breakevenFxAt = (spotFx: number, teaPct: number, days: number) => spotFx * Math.pow(1 + teaPct / 100, days / 365);

export function computeCarryTradeTable(params: {
  valuations: BondValuation[];
  globalScenario: ScenarioAssumptions;
  liveFx: LiveFxSnapshot;
  valuationDateISO: string;
  fxBasis: StrategyFxBasis;
  includeAllArs?: boolean;
  customTargetFx12m?: number | null;
}): {
  rows: CarryTradeRow[];
  spotFxUsed: number;
  currentBrechaPct: number;
  targetBrecha12mPct: number;
} {
  const {
    valuations,
    globalScenario,
    liveFx,
    valuationDateISO,
    fxBasis,
    includeAllArs = false,
    customTargetFx12m = null,
  } = params;

  const settlementDate = getSettlementDateTPlus1(valuationDateISO);
  const basePath = projectFxPath({
    settlementDate,
    targetDateISO: settlementDate,
    daysFromSettlement: 0,
    scenario: globalScenario,
    liveFx,
    fxBasis,
    customTargetFx12m,
  });

  const rows: CarryTradeRow[] = [];
  for (const base of valuations) {
    // El PUT fija cuántos pesos se cobran y cuándo; a 2030 el carry dependería de reinvertir cupones.
    const v = atPutHorizon(base);
    const endDate = v.putHorizon?.date ?? v.bond.maturityDate;
    const isArsEligible = includeAllArs
      ? v.bond.type === "FIXED" ||
        v.bond.type === "CER" ||
        v.bond.type === "TAMAR" ||
        v.bond.type === "DUAL_CER_TAMAR" ||
        v.bond.type === "DUAL_TAMAR_DL"
      : v.bond.type === "FIXED";

    if (
      !isArsEligible ||
      v.isAnomalousQuote ||
      v.marketPrice === null ||
      v.marketPrice <= 0 ||
      v.impliedTEA === null ||
      v.daysToMaturity < 7
    ) {
      continue;
    }

    const fxPath = projectFxPath({
      settlementDate,
      targetDateISO: endDate,
      daysFromSettlement: v.daysToMaturity,
      scenario: globalScenario,
      liveFx,
      fxBasis,
      customTargetFx12m,
    });

    if (fxPath.spotFx <= 0 || fxPath.projectedFx <= 0) continue;

    const breakevenFx = breakevenFxAt(fxPath.spotFx, v.impliedTEA, v.daysToMaturity);
    const cushionVsSpotPct = (breakevenFx / fxPath.spotFx - 1) * 100;
    const marginVsScenarioPct = (breakevenFx / fxPath.projectedFx - 1) * 100;
    const projectedUsdDirectPct = marginVsScenarioPct;
    const projectedUsdTeaPct =
      breakevenFx > 0
        ? (Math.pow(breakevenFx / fxPath.projectedFx, 365 / v.daysToMaturity) - 1) *
          100
        : -100;

    rows.push({
      ticker: v.bond.ticker,
      quoteTicker: v.quoteTicker,
      bondType: v.bond.type,
      maturityDate: endDate,
      daysToMaturity: v.daysToMaturity,
      ...(v.putHorizon ? { toPut: true } : {}),
      marketPrice: v.marketPrice,
      impliedArsTeaPct: v.impliedTEA,
      impliedArsTemPct: teaToTem(v.impliedTEA),
      spotFx: fxPath.spotFx,
      breakevenFx,
      cushionVsSpotPct,
      projectedFxAtMaturity: fxPath.projectedFx,
      marginVsScenarioPct,
      projectedUsdDirectPct,
      projectedUsdTeaPct,
    });
  }

  return {
    rows: rows.sort((a, b) => a.daysToMaturity - b.daysToMaturity),
    spotFxUsed: basePath.spotFx,
    currentBrechaPct: basePath.currentBrechaPct,
    targetBrecha12mPct: basePath.targetBrecha12mPct,
  };
}

export function computeStrategiesAnalytics(params: {
  valuations: BondValuation[];
  catalog: BondCatalogItem[];
  quotes: Record<string, MarketQuote>;
  rem: RemDefaults;
  globalScenario: ScenarioAssumptions;
  liveFx: LiveFxSnapshot;
  valuationDateISO: string;
  fxBasis: StrategyFxBasis;
  includeAllArs?: boolean;
  customTargetFx12m?: number | null;
  usdPriceBasis?: UsdPriceBasis;
  priceMode?: PriceMode;
  quoteQuality?: Record<string, QuoteQuality>;
  /**
   * Comparar el mercado con el REM en vez del escenario. Hace falta cuando el escenario es el
   * que descuentan los propios precios: ahí la diferencia da cero por construcción.
   */
  compareWithRem?: boolean;
}): StrategiesAnalytics {
  const expectations: ScenarioAssumptions = params.compareWithRem
    ? { ...params.globalScenario, monthly: params.rem.monthly, longTerm: params.rem.longTerm }
    : params.globalScenario;
  const benchmark = params.compareWithRem ? "rem" : "scenario";
  const benchmarkText = params.compareWithRem ? "con la inflación del REM" : "en tu escenario";
  const fixedReference = marketReference(params);
  const beiRows = computeBreakevenInflationCurve({ ...params, expectations, fixedReference });
  const devalRows = computeImpliedDevaluationCurve({ ...params, expectations, fixedReference });
  const carryRes = computeCarryTradeTable({
    valuations: params.valuations,
    globalScenario: expectations,
    liveFx: params.liveFx,
    valuationDateISO: params.valuationDateISO,
    fxBasis: params.fxBasis,
    includeAllArs: params.includeAllArs,
    customTargetFx12m: params.customTargetFx12m,
  });

  const openBei = beiRows.filter((r) => !r.cerFixed);
  const cerWins = openBei.filter((r) => r.signal === "CER").length;
  const medBei = median(openBei.map((r) => r.beiMonthlyPct));
  const headlineBei =
    openBei.length > 0 && medBei !== null
      ? `Inflación implícita mediana en ${fmtNumES(medBei, 2)}%/m · ${cerWins} de ${openBei.length} CER le ganan a la fija ${benchmarkText}`
      : "Sin suficientes cotizaciones CER y tasa fija para calcular BEI.";

  const dlWins = devalRows.filter((r) => r.signal === "DL").length;
  const medDeval = median(devalRows.map((r) => r.impliedDevalMonthlyPct));
  const headlineDeval =
    devalRows.length > 0 && medDeval !== null
      ? `Devaluación implícita mediana en ${fmtNumES(medDeval, 2)}%/m · ${dlWins} de ${devalRows.length} DL le ganan a la fija ${params.compareWithRem ? "con el dólar del REM" : "en tu escenario"}`
      : "Sin suficientes cotizaciones Dollar Linked para calcular devaluación implícita.";

  const fxLabel =
    params.fxBasis === "a3500"
      ? "A3500"
      : params.fxBasis === "mep"
        ? "MEP"
        : "CCL";
  const bestCarry = [...carryRes.rows].sort(
    (a, b) => b.projectedUsdTeaPct - a.projectedUsdTeaPct
  )[0];
  const headlineCarry = bestCarry
    ? `Mejor carry proyectado en ${fxLabel}: ${bestCarry.ticker} (${bestCarry.projectedUsdTeaPct > 0 ? "+" : ""}${fmtNumES(bestCarry.projectedUsdTeaPct, 1)}% TEA USD · dólar equilibrio $${fmtNumES(bestCarry.breakevenFx, 0)})`
    : `Cargando oportunidades de carry trade en ${fxLabel}…`;

  return {
    benchmark,
    beiRows,
    devalRows,
    carryRows: carryRes.rows,
    fxBasis: params.fxBasis,
    spotFxUsed: carryRes.spotFxUsed,
    currentBrechaPct: carryRes.currentBrechaPct,
    targetBrecha12mPct: carryRes.targetBrecha12mPct,
    headlineBei,
    headlineDeval,
    headlineCarry,
  };
}
