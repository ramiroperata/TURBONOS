import {
  addBusinessDays,
  addMonths,
  differenceInBusinessDays,
  differenceInCalendarDays,
  format,
  getDaysInMonth,
  isBefore,
  min as minDate,
  parseISO,
  startOfMonth,
  subBusinessDays,
} from "date-fns";
import type {
  BaseCashFlow,
  BondCatalogItem,
  BondValuation,
  DualPayoffBreakdown,
  MacroApiResponse,
  MarketQuote,
  MonthlyMacroPoint,
  OverridesByTicker,
  PriceMode,
  ProjectedCashFlow,
  RemDefaults,
  ScenarioAssumptions,
  ScenarioSource,
  TickerOverride,
} from "@/types/turbonos";

const EPSILON = 1e-6;

/**
 * Devuelve la fecha actual en horario de Buenos Aires (YYYY-MM-DD).
 */
export function getTodayBuenosAiresISO(now: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Argentina/Buenos_Aires",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return formatter.format(now);
}

/**
 * Calcula la fecha de liquidación T+1 (siguiente día hábil lunes–viernes) usando date-fns.
 */
export function getSettlementDateTPlus1(valuationDateISO: string): string {
  const base = parseISO(valuationDateISO);
  return format(addBusinessDays(base, 1), "yyyy-MM-dd");
}

export function diffCalendarDays(startISO: string, endISO: string): number {
  return differenceInCalendarDays(parseISO(endISO), parseISO(startISO));
}

/**
 * Calcula días bajo convención europea 30E/360 utilizada por la Secretaría de Finanzas
 * en letras/bonos TAMAR y bonos Duales.
 */
export function diffDays30_360(startISO: string, endISO: string): number {
  const [y1, m1, d1Raw] = startISO.split("-").map(Number);
  const [y2, m2, d2Raw] = endISO.split("-").map(Number);
  const d1 = Math.min(d1Raw, 30);
  const d2 = Math.min(d2Raw, 30);
  return Math.max(0, (y2 - y1) * 360 + (m2 - m1) * 30 + (d2 - d1));
}

/**
 * Fórmula oficial de la Secretaría de Finanzas para convertir TAMAR TNA promedio (+ margen)
 * a la Tasa Efectiva Mensual (TEM) capitalizable mensualmente en base 30/360:
 * TAMAR_TEM = [(1 + (TAMAR_prom + margen) / (365/32))^(365/32)]^(1/12) - 1
 */
export function tamarTnaToOfficialTem(
  avgTamarTnaPct: number,
  spreadPct: number
): number {
  const annual = Math.max(-0.99, (avgTamarTnaPct + spreadPct) / 100);
  const k = 365 / 32;
  return Math.pow(Math.pow(1 + annual / k, k), 1 / 12) - 1;
}

interface MonthlySegment {
  month: string; // YYYY-MM
  days: number;
  businessDays: number;
  daysInMonth: number;
}

/**
 * Divide un intervalo (startISO, endISO] en segmentos exactos por mes calendario usando date-fns.
 */
export function iterateMonthlySegments(
  startISO: string,
  endISO: string
): MonthlySegment[] {
  let cursor = parseISO(startISO);
  const end = parseISO(endISO);
  if (!isBefore(cursor, end)) return [];

  const segments: MonthlySegment[] = [];

  while (isBefore(cursor, end)) {
    const nextMonthStart = startOfMonth(addMonths(cursor, 1));
    const segmentEnd = minDate([nextMonthStart, end]);
    const days = differenceInCalendarDays(segmentEnd, cursor);

    if (days > 0) {
      segments.push({
        month: format(cursor, "yyyy-MM"),
        days,
        businessDays: Math.max(0, differenceInBusinessDays(segmentEnd, cursor)),
        daysInMonth: getDaysInMonth(cursor),
      });
    }

    cursor = segmentEnd;
  }

  return segments;
}

/**
 * Ancla Capa 1 (REM) con el último CER, TAMAR TNA y TC A3500 reales publicados por el BCRA (/api/macro).
 */
export function applyLiveMacroAnchor(
  rem: RemDefaults,
  macro: MacroApiResponse | null,
  valuationDateISO: string
): RemDefaults {
  if (!macro) return rem;

  const currentMonth = format(parseISO(valuationDateISO), "yyyy-MM");
  const hasCurrentMonth = rem.monthly.some((m) => m.month === currentMonth);

  const monthly = rem.monthly.map((pt, index) => {
    const isAnchorMonth = hasCurrentMonth
      ? pt.month === currentMonth
      : index === 0;
    if (isAnchorMonth) {
      return { ...pt, tamarTNA: macro.tamarTNA.value };
    }
    return { ...pt };
  });

  return {
    ...rem,
    cerCurrent: macro.cer.value,
    fxA3500Current: macro.fxA3500?.value ?? rem.fxA3500Current,
    asOfDate: macro.cer.date,
    monthly,
  };
}

/**
 * Crea una copia profunda editable de Capa 2 (Global) a partir de Capa 1 (REM).
 */
export function createGlobalFromRem(rem: RemDefaults): ScenarioAssumptions {
  return {
    cerCurrent: rem.cerCurrent,
    fxA3500Current: rem.fxA3500Current,
    discountRateTNA: rem.defaultDiscountRateTNA,
    discountRateUSD: rem.defaultDiscountRateUSD,
    monthly: rem.monthly.map((m) => ({ ...m })),
    longTerm: { ...rem.longTerm },
  };
}

/**
 * Cuenta cuántos campos del Escenario Global difieren del REM por defecto.
 */
export function countGlobalDifferences(
  globalScenario: ScenarioAssumptions,
  rem: RemDefaults
): number {
  let diffs = 0;
  if (Math.abs(globalScenario.discountRateTNA - rem.defaultDiscountRateTNA) > EPSILON) {
    diffs += 1;
  }
  if (Math.abs(globalScenario.discountRateUSD - rem.defaultDiscountRateUSD) > EPSILON) {
    diffs += 1;
  }
  if (Math.abs(globalScenario.cerCurrent - rem.cerCurrent) > EPSILON) {
    diffs += 1;
  }
  if (Math.abs(globalScenario.fxA3500Current - rem.fxA3500Current) > EPSILON) {
    diffs += 1;
  }
  if (
    Math.abs(
      globalScenario.longTerm.inflationMonthlyPct - rem.longTerm.inflationMonthlyPct
    ) > EPSILON
  ) {
    diffs += 1;
  }
  if (Math.abs(globalScenario.longTerm.tamarTNA - rem.longTerm.tamarTNA) > EPSILON) {
    diffs += 1;
  }
  if (
    Math.abs(globalScenario.longTerm.devalMonthlyPct - rem.longTerm.devalMonthlyPct) >
    EPSILON
  ) {
    diffs += 1;
  }

  const remMap = new Map(rem.monthly.map((m) => [m.month, m]));
  for (const pt of globalScenario.monthly) {
    const base = remMap.get(pt.month);
    if (!base) continue;
    if (Math.abs(pt.inflationMonthlyPct - base.inflationMonthlyPct) > EPSILON) {
      diffs += 1;
    }
    if (Math.abs(pt.tamarTNA - base.tamarTNA) > EPSILON) {
      diffs += 1;
    }
    if (Math.abs(pt.devalMonthlyPct - base.devalMonthlyPct) > EPSILON) {
      diffs += 1;
    }
  }
  return diffs;
}

export function isGlobalModified(
  globalScenario: ScenarioAssumptions,
  rem: RemDefaults
): boolean {
  return countGlobalDifferences(globalScenario, rem) > 0;
}

/**
 * Limpia claves vacías/undefined de un TickerOverride.
 */
export function pruneTickerOverride(
  override: TickerOverride | undefined
): TickerOverride | undefined {
  if (!override) return undefined;

  const cleaned: TickerOverride = {};

  if (
    typeof override.discountRateTNA === "number" &&
    Number.isFinite(override.discountRateTNA)
  ) {
    cleaned.discountRateTNA = override.discountRateTNA;
  }
  if (
    typeof override.discountRateUSD === "number" &&
    Number.isFinite(override.discountRateUSD)
  ) {
    cleaned.discountRateUSD = override.discountRateUSD;
  }
  if (
    typeof override.cerCurrent === "number" &&
    Number.isFinite(override.cerCurrent)
  ) {
    cleaned.cerCurrent = override.cerCurrent;
  }
  if (
    typeof override.fxA3500Current === "number" &&
    Number.isFinite(override.fxA3500Current)
  ) {
    cleaned.fxA3500Current = override.fxA3500Current;
  }
  if (
    typeof override.spreadTNA === "number" &&
    Number.isFinite(override.spreadTNA)
  ) {
    cleaned.spreadTNA = override.spreadTNA;
  }

  if (override.longTerm) {
    const lt: NonNullable<TickerOverride["longTerm"]> = {};
    if (
      typeof override.longTerm.inflationMonthlyPct === "number" &&
      Number.isFinite(override.longTerm.inflationMonthlyPct)
    ) {
      lt.inflationMonthlyPct = override.longTerm.inflationMonthlyPct;
    }
    if (
      typeof override.longTerm.tamarTNA === "number" &&
      Number.isFinite(override.longTerm.tamarTNA)
    ) {
      lt.tamarTNA = override.longTerm.tamarTNA;
    }
    if (
      typeof override.longTerm.devalMonthlyPct === "number" &&
      Number.isFinite(override.longTerm.devalMonthlyPct)
    ) {
      lt.devalMonthlyPct = override.longTerm.devalMonthlyPct;
    }
    if (Object.keys(lt).length > 0) {
      cleaned.longTerm = lt;
    }
  }

  if (override.monthlyOverrides) {
    const mo: NonNullable<TickerOverride["monthlyOverrides"]> = {};
    for (const [month, vals] of Object.entries(override.monthlyOverrides)) {
      if (!vals) continue;
      const entry: {
        inflationMonthlyPct?: number;
        tamarTNA?: number;
        devalMonthlyPct?: number;
      } = {};
      if (
        typeof vals.inflationMonthlyPct === "number" &&
        Number.isFinite(vals.inflationMonthlyPct)
      ) {
        entry.inflationMonthlyPct = vals.inflationMonthlyPct;
      }
      if (
        typeof vals.tamarTNA === "number" &&
        Number.isFinite(vals.tamarTNA)
      ) {
        entry.tamarTNA = vals.tamarTNA;
      }
      if (
        typeof vals.devalMonthlyPct === "number" &&
        Number.isFinite(vals.devalMonthlyPct)
      ) {
        entry.devalMonthlyPct = vals.devalMonthlyPct;
      }
      if (Object.keys(entry).length > 0) {
        mo[month] = entry;
      }
    }
    if (Object.keys(mo).length > 0) {
      cleaned.monthlyOverrides = mo;
    }
  }

  return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}

export function hasActiveTickerOverride(
  override: TickerOverride | undefined
): boolean {
  return pruneTickerOverride(override) !== undefined;
}

/**
 * Resuelve la herencia de 3 capas (REM -> Global -> Custom Override) para un bono puntual.
 */
export function resolveEffectiveScenario(
  rem: RemDefaults,
  globalScenario: ScenarioAssumptions,
  tickerOverride?: TickerOverride
): {
  scenario: ScenarioAssumptions;
  source: ScenarioSource;
  cleanOverride: TickerOverride | undefined;
} {
  const cleanOverride = pruneTickerOverride(tickerOverride);
  const globalModified = isGlobalModified(globalScenario, rem);

  const source: ScenarioSource = cleanOverride
    ? "Custom"
    : globalModified
      ? "Global"
      : "REM";

  const monthly: MonthlyMacroPoint[] = globalScenario.monthly.map((pt) => {
    const ov = cleanOverride?.monthlyOverrides?.[pt.month];
    return {
      month: pt.month,
      inflationMonthlyPct: ov?.inflationMonthlyPct ?? pt.inflationMonthlyPct,
      tamarTNA: ov?.tamarTNA ?? pt.tamarTNA,
      devalMonthlyPct: ov?.devalMonthlyPct ?? pt.devalMonthlyPct,
    };
  });

  const scenario: ScenarioAssumptions = {
    cerCurrent: cleanOverride?.cerCurrent ?? globalScenario.cerCurrent,
    fxA3500Current:
      cleanOverride?.fxA3500Current ?? globalScenario.fxA3500Current,
    discountRateTNA:
      cleanOverride?.discountRateTNA ?? globalScenario.discountRateTNA,
    discountRateUSD:
      cleanOverride?.discountRateUSD ?? globalScenario.discountRateUSD,
    monthly,
    longTerm: {
      inflationMonthlyPct:
        cleanOverride?.longTerm?.inflationMonthlyPct ??
        globalScenario.longTerm.inflationMonthlyPct,
      tamarTNA:
        cleanOverride?.longTerm?.tamarTNA ?? globalScenario.longTerm.tamarTNA,
      devalMonthlyPct:
        cleanOverride?.longTerm?.devalMonthlyPct ??
        globalScenario.longTerm.devalMonthlyPct,
    },
  };

  return { scenario, source, cleanOverride };
}

/**
 * Convierte TNA con capitalización mensual (estándar renta fija pesos) a TEA efectiva.
 */
export function tnaToTea(tnaPct: number): number {
  const r = tnaPct / 100;
  return (Math.pow(1 + r / 12, 12) - 1) * 100;
}

function getMacroForMonth(
  month: string,
  scenario: ScenarioAssumptions
): { inflationMonthlyPct: number; tamarTNA: number; devalMonthlyPct: number } {
  const exact = scenario.monthly.find((m) => m.month === month);
  if (exact) {
    return {
      inflationMonthlyPct: exact.inflationMonthlyPct,
      tamarTNA: exact.tamarTNA,
      devalMonthlyPct: exact.devalMonthlyPct,
    };
  }
  if (scenario.monthly.length > 0 && month < scenario.monthly[0].month) {
    return {
      inflationMonthlyPct: scenario.monthly[0].inflationMonthlyPct,
      tamarTNA: scenario.monthly[0].tamarTNA,
      devalMonthlyPct: scenario.monthly[0].devalMonthlyPct,
    };
  }
  return {
    inflationMonthlyPct: scenario.longTerm.inflationMonthlyPct,
    tamarTNA: scenario.longTerm.tamarTNA,
    devalMonthlyPct: scenario.longTerm.devalMonthlyPct,
  };
}

/**
 * Selecciona el precio de mercado según la preferencia del usuario (`ask`, `mid` o `bid`)
 * con fallback seguro si una punta no tiene oferta activa.
 */
export function selectMarketPrice(
  quote: MarketQuote | null,
  priceMode: PriceMode
): { price: number | null; field: "ask" | "mid" | "last" | "bid" | null } {
  if (!quote) return { price: null, field: null };

  const order: Array<"ask" | "mid" | "last" | "bid"> =
    priceMode === "ask"
      ? ["ask", "mid", "last", "bid"]
      : priceMode === "bid"
        ? ["bid", "mid", "last", "ask"]
        : ["mid", "ask", "last", "bid"];

  for (const field of order) {
    const val = quote[field];
    if (typeof val === "number" && Number.isFinite(val) && val > 0) {
      return { price: val, field };
    }
  }

  return { price: null, field: null };
}

/**
 * Calcula la TIR anualizada implícita (TEA %) contra un precio dado
 * mediante bisección robusta sobre los flujos proyectados.
 */
export function computeImpliedTEA(
  flows: Array<{ daysFromSettlement: number; nominalAmount: number }>,
  marketPrice: number
): number | null {
  if (marketPrice <= 0 || flows.length === 0) return null;

  const totalNominal = flows.reduce((acc, f) => acc + f.nominalAmount, 0);
  if (totalNominal <= 0) return null;

  if (flows.length === 1 && flows[0].daysFromSettlement > 0) {
    const ratio = flows[0].nominalAmount / marketPrice;
    if (ratio <= 0) return null;
    const tea = Math.pow(ratio, 365 / flows[0].daysFromSettlement) - 1;
    return Number.isFinite(tea) ? tea * 100 : null;
  }

  const pvAtRate = (r: number) =>
    flows.reduce(
      (sum, f) =>
        sum + f.nominalAmount / Math.pow(1 + r, f.daysFromSettlement / 365),
      0
    );

  let low = -0.9;
  let high = 5.0; // hasta 500% TEA
  const pvLow = pvAtRate(low);
  const pvHigh = pvAtRate(high);

  if (pvLow < marketPrice || pvHigh > marketPrice) {
    return null;
  }

  for (let i = 0; i < 60; i++) {
    const mid = (low + high) / 2;
    const pv = pvAtRate(mid);
    if (Math.abs(pv - marketPrice) < 1e-6) {
      return mid * 100;
    }
    if (pv > marketPrice) {
      low = mid;
    } else {
      high = mid;
    }
  }

  return ((low + high) / 2) * 100;
}

function getAutoFlowLabel(
  bond: BondCatalogItem,
  flow: BaseCashFlow,
  principal: number,
  coupon: number
): string {
  if (flow.label) return flow.label;
  if (bond.type === "DUAL_CER_TAMAR") return "Opción Dual CER / TAMAR al vto.";
  if (bond.type === "DUAL_TAMAR_DL") return "Opción Dual TAMAR / A3500 al vto.";
  if (bond.type === "TAMAR") return "Capital + TAMAR capitalizada";
  if (bond.type === "DOLLAR_LINKED") return "Amortización vinculada a A3500";
  if (principal > 0 && coupon > 0) return "Amortización + Renta";
  if (principal > 0 && bond.cashflows.length === 1) return "Pago único al vencimiento";
  if (principal > 0) return "Amortización de capital";
  return "Cupón de interés";
}

/**
 * Valúa un bono individual en 0 ms usando DCF Nominal (ARS o USD) con herencia de 3 capas.
 */
export function valuateBond(params: {
  bond: BondCatalogItem;
  rem: RemDefaults;
  globalScenario: ScenarioAssumptions;
  tickerOverride?: TickerOverride;
  quote: MarketQuote | null;
  priceMode: PriceMode;
  valuationDateISO?: string;
}): BondValuation {
  const {
    bond,
    rem,
    globalScenario,
    tickerOverride,
    quote,
    priceMode,
    valuationDateISO,
  } = params;

  const baseDateISO = valuationDateISO ?? getTodayBuenosAiresISO();
  const settlementDate = getSettlementDateTPlus1(baseDateISO);

  const isHardDollar = bond.type === "HARD_DOLLAR";
  const displayCurrency: "ARS" | "USD" = isHardDollar ? "USD" : "ARS";
  const quoteTicker = isHardDollar ? (bond.tickerMEP ?? bond.ticker) : bond.ticker;

  const { scenario, source, cleanOverride } = resolveEffectiveScenario(
    rem,
    globalScenario,
    tickerOverride
  );

  // Tasa de descuento: HARD_DOLLAR usa TEA USD; resto usa TNA ARS convertida a TEA
  const effectiveDiscountRateTNA = isHardDollar
    ? scenario.discountRateUSD
    : scenario.discountRateTNA;
  const effectiveDiscountRateTEA = isHardDollar
    ? scenario.discountRateUSD
    : tnaToTea(effectiveDiscountRateTNA);
  const discountRateEffective = effectiveDiscountRateTEA / 100;

  // spreadTNA en bonds_catalog.json está en decimal (ej. 0.06 = 6.00% TNA).
  // El override del usuario está en puntos porcentuales (ej. 6.0 = 6.00% TNA).
  const hasSpread =
    bond.type === "TAMAR" ||
    bond.type === "DUAL_CER_TAMAR" ||
    bond.type === "DUAL_TAMAR_DL";
  const effectiveSpreadTNA = hasSpread
    ? (cleanOverride?.spreadTNA ?? (bond.spreadTNA ?? 0) * 100)
    : undefined;

  const relevantMonthsSet = new Set<string>();
  const macroAnchorDate =
    rem.asOfDate && rem.asOfDate <= baseDateISO ? rem.asOfDate : baseDateISO;

  const projectCerToDate = (
    targetISO: string
  ): { projectedCer: number; lagDays: number; cerFixDate: string } => {
    const lagDays = bond.cerLagBusinessDays ?? 10;
    const cerFixDate = format(
      subBusinessDays(parseISO(targetISO), lagDays),
      "yyyy-MM-dd"
    );
    let cerFactor = 1;
    if (cerFixDate > macroAnchorDate) {
      const segments = iterateMonthlySegments(macroAnchorDate, cerFixDate);
      for (const seg of segments) {
        relevantMonthsSet.add(seg.month);
        const macro = getMacroForMonth(seg.month, scenario);
        cerFactor *= Math.pow(
          1 + macro.inflationMonthlyPct / 100,
          seg.days / seg.daysInMonth
        );
      }
    }
    return { projectedCer: scenario.cerCurrent * cerFactor, lagDays, cerFixDate };
  };

  const projectA3500ToDate = (
    targetISO: string
  ): { projectedFx: number; lagDays: number; fxFixDate: string } => {
    const lagDays = 3;
    const fxFixDate = format(
      subBusinessDays(parseISO(targetISO), lagDays),
      "yyyy-MM-dd"
    );
    let fxFactor = 1;
    if (fxFixDate > macroAnchorDate) {
      const segments = iterateMonthlySegments(macroAnchorDate, fxFixDate);
      for (const seg of segments) {
        relevantMonthsSet.add(seg.month);
        const macro = getMacroForMonth(seg.month, scenario);
        fxFactor *= Math.pow(
          1 + macro.devalMonthlyPct / 100,
          seg.days / seg.daysInMonth
        );
      }
    }
    return { projectedFx: scenario.fxA3500Current * fxFactor, lagDays, fxFixDate };
  };

  const projectTamarAccrual = (
    startISO: string,
    endISO: string,
    spreadPct: number
  ): { factor: number; avgTnaPct: number } => {
    const segments = iterateMonthlySegments(startISO, endISO);
    let accrualFactor = 1;
    let weightedTnaSum = 0;
    let totalSegDays = 0;

    for (const seg of segments) {
      relevantMonthsSet.add(seg.month);
      const macro = getMacroForMonth(seg.month, scenario);
      const totalTnaPct = macro.tamarTNA + spreadPct;
      weightedTnaSum += totalTnaPct * seg.days;
      totalSegDays += seg.days;
      accrualFactor *= Math.pow(
        1 + totalTnaPct / 100 / 12,
        seg.days / seg.daysInMonth
      );
    }

    const avgTnaPct =
      totalSegDays > 0
        ? weightedTnaSum / totalSegDays
        : scenario.longTerm.tamarTNA + spreadPct;

    return { factor: accrualFactor, avgTnaPct };
  };

  const projectOfficialTamarFactor = (
    flowDate: string,
    spreadPct: number
  ): {
    factor: number;
    wholeLifeAvgTna: number;
    histAvgTna: number;
    futureAvgTna: number;
    temPct: number;
    days30_360: number;
    usedOfficialFormula: boolean;
  } => {
    if (
      bond.issueDate &&
      bond.historicalTamarAvgTNA !== undefined &&
      bond.historicalTamarObsDays !== undefined &&
      bond.historicalTamarAsOf
    ) {
      const lagDays = bond.tamarLagBusinessDays ?? 10;
      const tamarFixEnd = format(
        subBusinessDays(parseISO(flowDate), lagDays),
        "yyyy-MM-dd"
      );

      let futureWeightedSum = 0;
      let futureBdays = 0;

      if (tamarFixEnd > bond.historicalTamarAsOf) {
        const segments = iterateMonthlySegments(
          bond.historicalTamarAsOf,
          tamarFixEnd
        );
        for (const seg of segments) {
          relevantMonthsSet.add(seg.month);
          const macro = getMacroForMonth(seg.month, scenario);
          futureWeightedSum += macro.tamarTNA * seg.businessDays;
          futureBdays += seg.businessDays;
        }
      }

      const totalBdays = bond.historicalTamarObsDays + futureBdays;
      const wholeLifeAvgTna =
        totalBdays > 0
          ? (bond.historicalTamarAvgTNA * bond.historicalTamarObsDays +
              futureWeightedSum) /
            totalBdays
          : bond.historicalTamarAvgTNA;
      const futureAvgTna =
        futureBdays > 0 ? futureWeightedSum / futureBdays : scenario.longTerm.tamarTNA;
      const tem = tamarTnaToOfficialTem(wholeLifeAvgTna, spreadPct);
      const days30_360 = diffDays30_360(bond.issueDate, flowDate);
      const factor = Math.pow(1 + tem, days30_360 / 30);

      return {
        factor,
        wholeLifeAvgTna,
        histAvgTna: bond.historicalTamarAvgTNA,
        futureAvgTna,
        temPct: tem * 100,
        days30_360,
        usedOfficialFormula: true,
      };
    }

    const { factor: futFactor, avgTnaPct } = projectTamarAccrual(
      settlementDate,
      flowDate,
      spreadPct
    );
    const accruedFactor = (bond.accruedValueAtAsOf ?? 100) / 100;
    const baseTna = avgTnaPct - spreadPct;
    return {
      factor: accruedFactor * futFactor,
      wholeLifeAvgTna: baseTna,
      histAvgTna: baseTna,
      futureAvgTna: baseTna,
      temPct: tamarTnaToOfficialTem(baseTna, spreadPct) * 100,
      days30_360: Math.max(0, diffCalendarDays(settlementDate, flowDate)),
      usedOfficialFormula: false,
    };
  };

  const projectedFlows: ProjectedCashFlow[] = [];
  let dualPayoff: DualPayoffBreakdown | undefined;

  for (const flow of bond.cashflows) {
    const daysFromSettlement = diffCalendarDays(settlementDate, flow.date);
    if (daysFromSettlement <= 0) continue;

    const discountFactor =
      1 / Math.pow(1 + discountRateEffective, daysFromSettlement / 365);

    let nominalPrincipal = 0;
    let nominalCoupon = 0;
    let nominalAmount = 0;
    let projectionDetail = "";

    if (bond.type === "FIXED") {
      nominalPrincipal = flow.amortization ?? 0;
      nominalCoupon = flow.interest ?? 0;
      nominalAmount = flow.amount ?? nominalPrincipal + nominalCoupon;
      projectionDetail = "Flujo nominal fijo ARS";
    } else if (bond.type === "HARD_DOLLAR") {
      nominalPrincipal = flow.amortization ?? 0;
      nominalCoupon = flow.interest ?? 0;
      nominalAmount = flow.amount ?? nominalPrincipal + nominalCoupon;
      projectionDetail = "Flujo fijo USD";
    } else if (bond.type === "CER") {
      const { projectedCer, lagDays } = projectCerToDate(flow.date);
      const cerBase =
        bond.cerBase && bond.cerBase > 0 ? bond.cerBase : scenario.cerCurrent;
      const indexRatio = projectedCer / cerBase;
      nominalPrincipal = (flow.realAmortization ?? 0) * indexRatio;
      nominalCoupon = (flow.realInterest ?? 0) * indexRatio;
      nominalAmount = nominalPrincipal + nominalCoupon;
      projectionDetail = `CER proy. ${projectedCer.toFixed(2)} (×${indexRatio.toFixed(2)} · lag ${lagDays}d)`;
    } else if (bond.type === "TAMAR") {
      const spreadPct = effectiveSpreadTNA ?? 0;
      const tamarRes = projectOfficialTamarFactor(flow.date, spreadPct);
      const amortBase = flow.amortization ?? 100;
      nominalAmount = amortBase * tamarRes.factor;
      nominalPrincipal = amortBase;
      nominalCoupon = Math.max(0, nominalAmount - nominalPrincipal);
      projectionDetail = tamarRes.usedOfficialFormula
        ? `TAMAR prom. ${tamarRes.wholeLifeAvgTna.toFixed(2)}% + ${spreadPct.toFixed(2)}% · TEM ${tamarRes.temPct.toFixed(2)}% · ${tamarRes.days30_360}d (30/360)`
        : `Cap. TAMAR + ${spreadPct.toFixed(2)}% (prom. ${(tamarRes.wholeLifeAvgTna + spreadPct).toFixed(2)}% TNA)`;
    } else if (bond.type === "DUAL_CER_TAMAR") {
      const spreadPct = effectiveSpreadTNA ?? 0;
      const amortBase = flow.amortization ?? 100;
      const { projectedCer, lagDays } = projectCerToDate(flow.date);
      const cerBase =
        bond.cerBase && bond.cerBase > 0 ? bond.cerBase : scenario.cerCurrent;
      const cerRatio = projectedCer / cerBase;
      const cerLeg = amortBase * cerRatio;

      const tamarRes = projectOfficialTamarFactor(flow.date, spreadPct);
      const tamarLeg = amortBase * tamarRes.factor;

      nominalAmount = Math.max(cerLeg, tamarLeg);
      const winner: "A" | "B" = cerLeg >= tamarLeg ? "A" : "B";
      const winnerShortLabel = winner === "A" ? "CER" : "TAMAR";
      const loserVal = Math.min(cerLeg, tamarLeg);
      const pvA = cerLeg * discountFactor;
      const pvB = tamarLeg * discountFactor;

      dualPayoff = {
        legA: {
          shortLabel: "CER",
          title: "Pata CER",
          nominalAmount: cerLeg,
          presentValue: pvA,
          detail: `CER proy. ${projectedCer.toFixed(2)} / base ${cerBase.toFixed(4)} (×${cerRatio.toFixed(3)} · lag ${lagDays}d)`,
        },
        legB: {
          shortLabel: "TAMAR",
          title: `Pata TAMAR + ${spreadPct.toFixed(2)}%`,
          nominalAmount: tamarLeg,
          presentValue: pvB,
          detail: tamarRes.usedOfficialFormula
            ? `TAMAR prom. ${tamarRes.wholeLifeAvgTna.toFixed(2)}% (hist ${tamarRes.histAvgTna.toFixed(2)}%) · TEM ${tamarRes.temPct.toFixed(2)}% · ${tamarRes.days30_360}d 30/360`
            : `TAMAR + ${spreadPct.toFixed(2)}% · TEM ${tamarRes.temPct.toFixed(2)}%`,
        },
        winner,
        winnerShortLabel,
        advantagePct: loserVal > 0 ? (nominalAmount / loserVal - 1) * 100 : 0,
        advantageNominal: Math.abs(cerLeg - tamarLeg),
        advantagePV: Math.abs(pvA - pvB),
      };

      nominalPrincipal = amortBase;
      nominalCoupon = Math.max(0, nominalAmount - nominalPrincipal);
      projectionDetail = `Dual max(CER $${cerLeg.toFixed(1)}, TAMAR $${tamarLeg.toFixed(1)}) → ${winnerShortLabel}`;
    } else if (bond.type === "DUAL_TAMAR_DL") {
      const spreadPct = effectiveSpreadTNA ?? 0;
      const amortBase = flow.amortization ?? 100;
      const fxBase = bond.fxBase ?? scenario.fxA3500Current;
      const { projectedFx, lagDays } = projectA3500ToDate(flow.date);
      const dlLeg = amortBase * projectedFx;

      const tamarRes = projectOfficialTamarFactor(flow.date, spreadPct);
      const tamarLeg = amortBase * fxBase * tamarRes.factor;

      nominalAmount = Math.max(dlLeg, tamarLeg);
      const winner: "A" | "B" = dlLeg >= tamarLeg ? "A" : "B";
      const winnerShortLabel = winner === "A" ? "DL A3500" : "TAMAR";
      const loserVal = Math.min(dlLeg, tamarLeg);
      const pvA = dlLeg * discountFactor;
      const pvB = tamarLeg * discountFactor;

      dualPayoff = {
        legA: {
          shortLabel: "DL A3500",
          title: "Pata Dólar Linked",
          nominalAmount: dlLeg,
          presentValue: pvA,
          detail: `A3500 proy. $${projectedFx.toFixed(2)} (lag ${lagDays}d · ×${(projectedFx / fxBase).toFixed(3)} vs T-1)`,
        },
        legB: {
          shortLabel: "TAMAR",
          title: spreadPct > 0 ? `Pata TAMAR + ${spreadPct.toFixed(2)}%` : "Pata TAMAR TEM",
          nominalAmount: tamarLeg,
          presentValue: pvB,
          detail: tamarRes.usedOfficialFormula
            ? `Base A3500 $${fxBase.toFixed(2)} · TAMAR prom. ${tamarRes.wholeLifeAvgTna.toFixed(2)}% · TEM ${tamarRes.temPct.toFixed(2)}% · ${tamarRes.days30_360}d 30/360`
            : `Base A3500 $${fxBase.toFixed(2)} · TEM ${tamarRes.temPct.toFixed(2)}%`,
        },
        winner,
        winnerShortLabel,
        advantagePct: loserVal > 0 ? (nominalAmount / loserVal - 1) * 100 : 0,
        advantageNominal: Math.abs(dlLeg - tamarLeg),
        advantagePV: Math.abs(pvA - pvB),
      };

      nominalPrincipal = amortBase * fxBase;
      nominalCoupon = Math.max(0, nominalAmount - nominalPrincipal);
      projectionDetail = `Dual max(DL $${Math.round(dlLeg).toLocaleString("es-AR")}, TAMAR $${Math.round(tamarLeg).toLocaleString("es-AR")}) → ${winnerShortLabel}`;
    } else if (bond.type === "DOLLAR_LINKED") {
      const { projectedFx, lagDays } = projectA3500ToDate(flow.date);
      const usdAmt = flow.usdAmount ?? 0;
      nominalPrincipal = usdAmt * projectedFx;
      nominalCoupon = 0;
      nominalAmount = nominalPrincipal;
      projectionDetail = `A3500 proy. $${projectedFx.toFixed(2)} (USD ${usdAmt} · lag ${lagDays}d)`;
    }

    const presentValue = nominalAmount * discountFactor;

    projectedFlows.push({
      date: flow.date,
      label: getAutoFlowLabel(bond, flow, nominalPrincipal, nominalCoupon),
      daysFromSettlement,
      nominalPrincipal,
      nominalCoupon,
      nominalAmount,
      projectionDetail,
      discountFactor,
      presentValue,
    });
  }

  const presentValue = projectedFlows.reduce((sum, f) => sum + f.presentValue, 0);
  const totalNominalFlow = projectedFlows.reduce(
    (sum, f) => sum + f.nominalAmount,
    0
  );
  const daysToMaturity = Math.max(
    0,
    diffCalendarDays(settlementDate, bond.maturityDate)
  );

  const { price: marketPrice, field: marketPriceField } = selectMarketPrice(
    quote,
    priceMode
  );

  const diffARS = marketPrice !== null ? presentValue - marketPrice : null;
  const upsidePct =
    marketPrice !== null && marketPrice > 0
      ? (presentValue / marketPrice - 1) * 100
      : null;

  const bidAskSpreadPct =
    quote &&
    quote.bid !== null &&
    quote.ask !== null &&
    quote.bid > 0 &&
    quote.ask > 0
      ? ((quote.ask - quote.bid) / quote.ask) * 100
      : null;

  const longEdge =
    quote && quote.ask !== null && quote.ask > 0
      ? presentValue - quote.ask
      : null;
  const longEdgePct =
    quote && quote.ask !== null && quote.ask > 0
      ? (presentValue / quote.ask - 1) * 100
      : null;

  const shortEdge =
    quote && quote.bid !== null && quote.bid > 0
      ? quote.bid - presentValue
      : null;
  const shortEdgePct =
    quote && quote.bid !== null && quote.bid > 0
      ? ((quote.bid - presentValue) / quote.bid) * 100
      : null;

  const netEdgeARS = longEdge;
  const isExecutableArbitrage = longEdge !== null && longEdge > 0;
  const isExecutableShort = shortEdge !== null && shortEdge > 0;

  const impliedTEA =
    marketPrice !== null
      ? computeImpliedTEA(projectedFlows, marketPrice)
      : null;
  const impliedTeaAsk =
    quote && quote.ask !== null && quote.ask > 0
      ? computeImpliedTEA(projectedFlows, quote.ask)
      : null;
  const impliedTeaBid =
    quote && quote.bid !== null && quote.bid > 0
      ? computeImpliedTEA(projectedFlows, quote.bid)
      : null;

  const relevantMonths = Array.from(relevantMonthsSet).sort();

  const usesCer = bond.type === "CER" || bond.type === "DUAL_CER_TAMAR";
  const usesFx = bond.type === "DOLLAR_LINKED" || bond.type === "DUAL_TAMAR_DL";

  return {
    bond,
    quoteTicker,
    displayCurrency,
    settlementDate,
    source,
    effectiveDiscountRateTNA,
    effectiveDiscountRateTEA,
    effectiveCerCurrent: usesCer ? scenario.cerCurrent : undefined,
    effectiveFxA3500Current: usesFx ? scenario.fxA3500Current : undefined,
    effectiveSpreadTNA,
    marketPrice,
    marketPriceField,
    quote,
    presentValue,
    diffARS,
    upsidePct,
    bidAskSpreadPct,
    netEdgeARS,
    longEdge,
    longEdgePct,
    shortEdge,
    shortEdgePct,
    isExecutableArbitrage,
    isExecutableShort,
    totalNominalFlow,
    daysToMaturity,
    impliedTEA,
    impliedTeaAsk,
    impliedTeaBid,
    dualPayoff,
    projectedFlows,
    relevantMonths,
  };
}

/**
 * Valúa todo el catálogo y ordena por Short Edge % (en modo `bid`) o Upside % (`ask`/`mid`).
 */
export function valuateCatalog(params: {
  catalog: BondCatalogItem[];
  rem: RemDefaults;
  globalScenario: ScenarioAssumptions;
  overridesByTicker: OverridesByTicker;
  quotes: Record<string, MarketQuote>;
  priceMode: PriceMode;
  valuationDateISO?: string;
}): BondValuation[] {
  const {
    catalog,
    rem,
    globalScenario,
    overridesByTicker,
    quotes,
    priceMode,
    valuationDateISO,
  } = params;

  const valuations = catalog.map((bond) => {
    const quoteTicker =
      bond.type === "HARD_DOLLAR" ? (bond.tickerMEP ?? bond.ticker) : bond.ticker;
    return valuateBond({
      bond,
      rem,
      globalScenario,
      tickerOverride: overridesByTicker[bond.ticker],
      quote: quotes[quoteTicker] ?? null,
      priceMode,
      valuationDateISO,
    });
  });

  return valuations.sort((a, b) => {
    const av = priceMode === "bid" ? a.shortEdgePct : a.upsidePct;
    const bv = priceMode === "bid" ? b.shortEdgePct : b.upsidePct;
    if (av === null && bv === null) {
      return a.bond.ticker.localeCompare(b.bond.ticker);
    }
    if (av === null) return 1;
    if (bv === null) return -1;
    return bv - av;
  });
}

/**
 * Calcula inflación acumulada proyectada en los 12 meses del sendero (%).
 */
export function computeCumulative12mInflation(monthly: MonthlyMacroPoint[]): number {
  const factor = monthly.reduce(
    (acc, m) => acc * (1 + m.inflationMonthlyPct / 100),
    1
  );
  return (factor - 1) * 100;
}

/**
 * Calcula devaluación acumulada A3500 proyectada en los 12 meses del sendero (%).
 */
export function computeCumulative12mDeval(monthly: MonthlyMacroPoint[]): number {
  const factor = monthly.reduce(
    (acc, m) => acc * (1 + m.devalMonthlyPct / 100),
    1
  );
  return (factor - 1) * 100;
}

/**
 * Calcula promedio simple de TAMAR TNA proyectada en el sendero (%).
 */
export function computeAverageTamar(monthly: MonthlyMacroPoint[]): number {
  if (monthly.length === 0) return 0;
  return monthly.reduce((sum, m) => sum + m.tamarTNA, 0) / monthly.length;
}
