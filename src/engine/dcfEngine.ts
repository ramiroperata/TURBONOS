import {
  addBusinessDays,
  addMonths,
  differenceInCalendarDays,
  format,
  getDaysInMonth,
  isBefore,
  min as minDate,
  parseISO,
  startOfMonth,
} from "date-fns";
import type {
  BondCatalogItem,
  BondValuation,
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

interface MonthlySegment {
  month: string; // YYYY-MM
  days: number;
  daysInMonth: number;
}

/**
 * Divide un intervalo (startISO, endISO] en segmentos exactos por mes calendario usando date-fns.
 * Permite acumular inflación mensual o capitalizar TAMAR pro-rata día por día.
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
        daysInMonth: getDaysInMonth(cursor),
      });
    }

    cursor = segmentEnd;
  }

  return segments;
}

/**
 * Ancla Capa 1 (REM) con el último CER y TAMAR TNA reales publicados por el BCRA (/api/macro).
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
    discountRateTNA: rem.defaultDiscountRateTNA,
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
  if (Math.abs(globalScenario.cerCurrent - rem.cerCurrent) > EPSILON) {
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
 * Devuelve undefined si el ticker ya no tiene ningún override activo.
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
    typeof override.cerCurrent === "number" &&
    Number.isFinite(override.cerCurrent)
  ) {
    cleaned.cerCurrent = override.cerCurrent;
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
    if (Object.keys(lt).length > 0) {
      cleaned.longTerm = lt;
    }
  }

  if (override.monthlyOverrides) {
    const mo: NonNullable<TickerOverride["monthlyOverrides"]> = {};
    for (const [month, vals] of Object.entries(override.monthlyOverrides)) {
      if (!vals) continue;
      const entry: { inflationMonthlyPct?: number; tamarTNA?: number } = {};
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
    };
  });

  const scenario: ScenarioAssumptions = {
    cerCurrent: cleanOverride?.cerCurrent ?? globalScenario.cerCurrent,
    discountRateTNA: cleanOverride?.discountRateTNA ?? globalScenario.discountRateTNA,
    monthly,
    longTerm: {
      inflationMonthlyPct:
        cleanOverride?.longTerm?.inflationMonthlyPct ??
        globalScenario.longTerm.inflationMonthlyPct,
      tamarTNA:
        cleanOverride?.longTerm?.tamarTNA ?? globalScenario.longTerm.tamarTNA,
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
): { inflationMonthlyPct: number; tamarTNA: number } {
  const exact = scenario.monthly.find((m) => m.month === month);
  if (exact) {
    return {
      inflationMonthlyPct: exact.inflationMonthlyPct,
      tamarTNA: exact.tamarTNA,
    };
  }
  if (scenario.monthly.length > 0 && month < scenario.monthly[0].month) {
    return {
      inflationMonthlyPct: scenario.monthly[0].inflationMonthlyPct,
      tamarTNA: scenario.monthly[0].tamarTNA,
    };
  }
  return {
    inflationMonthlyPct: scenario.longTerm.inflationMonthlyPct,
    tamarTNA: scenario.longTerm.tamarTNA,
  };
}

/**
 * Selecciona el precio de mercado según la preferencia del usuario (`ask` o `mid`)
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
 * Calcula la TIR nominal anualizada implícita (TEA %) contra el precio de mercado
 * mediante bisección robusta sobre los flujos nominales proyectados.
 */
export function computeImpliedTEA(
  flows: Array<{ daysFromSettlement: number; nominalAmount: number }>,
  marketPrice: number
): number | null {
  if (marketPrice <= 0 || flows.length === 0) return null;

  const totalNominal = flows.reduce((acc, f) => acc + f.nominalAmount, 0);
  if (totalNominal <= 0) return null;

  // Caso analítico exacto para bono cero cupón / bullet (1 flujo)
  if (flows.length === 1 && flows[0].daysFromSettlement > 0) {
    const ratio = flows[0].nominalAmount / marketPrice;
    if (ratio <= 0) return null;
    const tea = Math.pow(ratio, 365 / flows[0].daysFromSettlement) - 1;
    return Number.isFinite(tea) ? tea * 100 : null;
  }

  // Bisección general para múltiples flujos: f(r) = PV(r) - marketPrice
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

/**
 * Valúa un bono individual en 0 ms usando DCF Nominal con herencia de 3 capas.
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

  const { scenario, source, cleanOverride } = resolveEffectiveScenario(
    rem,
    globalScenario,
    tickerOverride
  );

  const effectiveDiscountRateTNA = scenario.discountRateTNA;
  const effectiveDiscountRateTEA = tnaToTea(effectiveDiscountRateTNA);
  const discountRateEffective = effectiveDiscountRateTEA / 100;

  const effectiveSpreadTNA =
    bond.type === "TAMAR"
      ? (cleanOverride?.spreadTNA ?? bond.spreadTNA ?? 0)
      : undefined;

  const relevantMonthsSet = new Set<string>();
  const projectedFlows: ProjectedCashFlow[] = [];

  for (const flow of bond.cashFlows) {
    const daysFromSettlement = diffCalendarDays(settlementDate, flow.date);
    if (daysFromSettlement <= 0) continue;

    let nominalPrincipal = 0;
    let nominalCoupon = 0;
    let nominalAmount = 0;
    let projectionDetail = "";

    if (bond.type === "FIXED") {
      nominalPrincipal = flow.principal;
      nominalCoupon = flow.coupon;
      nominalAmount = nominalPrincipal + nominalCoupon;
      projectionDetail = "Flujo nominal fijo";
    } else if (bond.type === "CER") {
      const segments = iterateMonthlySegments(settlementDate, flow.date);
      let cerFactor = 1;
      for (const seg of segments) {
        relevantMonthsSet.add(seg.month);
        const macro = getMacroForMonth(seg.month, scenario);
        cerFactor *= Math.pow(
          1 + macro.inflationMonthlyPct / 100,
          seg.days / seg.daysInMonth
        );
      }

      const projectedCer = scenario.cerCurrent * cerFactor;
      const cerBase = bond.cerBase && bond.cerBase > 0 ? bond.cerBase : scenario.cerCurrent;
      const indexRatio = projectedCer / cerBase;
      nominalPrincipal = flow.principal * indexRatio;
      nominalCoupon = flow.coupon * indexRatio;
      nominalAmount = nominalPrincipal + nominalCoupon;
      projectionDetail = `CER proy. ${projectedCer.toFixed(2)} (×${indexRatio.toFixed(4)})`;
    } else if (bond.type === "TAMAR") {
      const spread = effectiveSpreadTNA ?? 0;
      const accrualStart =
        bond.capitalizes || !flow.accrualStartDate
          ? settlementDate
          : flow.accrualStartDate > settlementDate
            ? flow.accrualStartDate
            : settlementDate;

      const segments = iterateMonthlySegments(accrualStart, flow.date);
      let accrualFactor = 1;
      let weightedTnaSum = 0;
      let totalSegDays = 0;

      for (const seg of segments) {
        relevantMonthsSet.add(seg.month);
        const macro = getMacroForMonth(seg.month, scenario);
        const totalTnaPct = macro.tamarTNA + spread;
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
          : scenario.longTerm.tamarTNA + spread;

      if (bond.capitalizes) {
        const baseAtSettlement =
          (bond.accruedValueAtAsOf ?? 100) * (flow.principal / 100);
        nominalAmount = baseAtSettlement * accrualFactor + flow.coupon;
        nominalPrincipal = flow.principal;
        nominalCoupon = Math.max(0, nominalAmount - flow.principal);
        projectionDetail = `Cap. TAMAR + ${spread.toFixed(2)}% (prom. ${avgTnaPct.toFixed(2)}% TNA)`;
      } else {
        const floatingInterest = flow.paysFloatingInterest
          ? flow.principal * (accrualFactor - 1)
          : 0;
        nominalPrincipal = flow.principal;
        nominalCoupon = floatingInterest + flow.coupon;
        nominalAmount = nominalPrincipal + nominalCoupon;
        projectionDetail = `Cupón TAMAR + ${spread.toFixed(2)}% (${avgTnaPct.toFixed(2)}% TNA)`;
      }
    }

    const discountFactor =
      1 / Math.pow(1 + discountRateEffective, daysFromSettlement / 365);
    const presentValue = nominalAmount * discountFactor;

    projectedFlows.push({
      date: flow.date,
      label: flow.label,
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

  const netEdgeARS =
    quote && quote.ask !== null && quote.ask > 0
      ? presentValue - quote.ask
      : null;

  const isExecutableArbitrage = netEdgeARS !== null && netEdgeARS > 0;

  const impliedTEA =
    marketPrice !== null
      ? computeImpliedTEA(projectedFlows, marketPrice)
      : null;

  const relevantMonths = Array.from(relevantMonthsSet).sort();

  return {
    bond,
    settlementDate,
    source,
    effectiveDiscountRateTNA,
    effectiveDiscountRateTEA,
    effectiveCerCurrent: bond.type === "CER" ? scenario.cerCurrent : undefined,
    effectiveSpreadTNA,
    marketPrice,
    marketPriceField,
    quote,
    presentValue,
    diffARS,
    upsidePct,
    bidAskSpreadPct,
    netEdgeARS,
    isExecutableArbitrage,
    totalNominalFlow,
    daysToMaturity,
    impliedTEA,
    projectedFlows,
    relevantMonths,
  };
}

/**
 * Valúa todo el catálogo y ordena por Upside % descendente (sin precio al final).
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

  const valuations = catalog.map((bond) =>
    valuateBond({
      bond,
      rem,
      globalScenario,
      tickerOverride: overridesByTicker[bond.ticker],
      quote: quotes[bond.ticker] ?? null,
      priceMode,
      valuationDateISO,
    })
  );

  return valuations.sort((a, b) => {
    if (a.upsidePct === null && b.upsidePct === null) {
      return a.bond.ticker.localeCompare(b.bond.ticker);
    }
    if (a.upsidePct === null) return 1;
    if (b.upsidePct === null) return -1;
    return b.upsidePct - a.upsidePct;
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
 * Calcula promedio simple de TAMAR TNA proyectada en el sendero (%).
 */
export function computeAverageTamar(monthly: MonthlyMacroPoint[]): number {
  if (monthly.length === 0) return 0;
  return monthly.reduce((sum, m) => sum + m.tamarTNA, 0) / monthly.length;
}
