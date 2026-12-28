import { SCENARIO_DEFAULTS, inScenarioRange, isValidMonthKey } from "@/lib/scenarioLimits";
import {
  addMonths,
  format,
  parseISO,
  subMonths,
} from "date-fns";
import {
  addArgBusinessDays,
  adjustFollowingBusinessDay,
  calendarDayNum,
  countArgBusinessDays,
  dayNumToIso,
  subArgBusinessDays,
} from "@/lib/calendarAR";
import { dualTimeValuePV, valueEmbeddedPut } from "@/engine/optionMath";
import {
  DEFAULT_CER_LAG_BUSINESS_DAYS,
  cerSeriesLastPublishedDate,
  resolveCerForDate,
  type FlowCerResolution,
} from "@/engine/cerProjection";
import { assessQuoteQuality } from "@/lib/quoteMid";
import { getMarketSessionAR, type MarketSessionAR } from "@/lib/calendarAR";
import {
  computeFlowRecordDates,
  firstBusinessDayOnOrAfter,
  getCouponCutoffStatus,
} from "@/engine/couponCutEngine";
import type {
  DailySeriesPoint,
  BaseCashFlow,
  BondCatalogItem,
  BondValuation,
  DiscountCurveMode,
  DualPayoffBreakdown,
  MacroApiResponse,
  MarketQuote,
  MonthlyMacroPoint,
  OverridesByTicker,
  PriceMode,
  ProjectedCashFlow,
  RateShockResult,
  RemDefaults,
  ScenarioAssumptions,
  ScenarioSource,
  TickerOverride,
  UsdPriceBasis,
  QuoteQuality,
} from "@/types/turbonos";

export {
  iterateCerPeriods,
  type CerPeriodSegment,
} from "@/engine/cerProjection";

export const DEFAULT_TARGET_REAL_RATE_PCT = 6.0;
export const DEFAULT_LONG_END_SPREAD_BPS: number = SCENARIO_DEFAULTS.longEndSpreadBps;

/** Índice que ajusta un flujo en pesos: define contra qué curva propia se lo descuenta. */
export type ArsIndexation = { kind: "CER"; lagBusinessDays: number } | { kind: "A3500" };

/** Rezago del A3500 en dólar linked (días hábiles). */
export const A3500_LAG_BUSINESS_DAYS = 3;

export interface DiscountCurveResolver {
  mode: DiscountCurveMode;
  /** Sin `indexation` el flujo es nominal (tasa fija, TAMAR). */
  getArsDiscountFactor: (
    daysFromSettlement: number,
    paymentDateISO: string,
    indexation?: ArsIndexation
  ) => { discountFactor: number; spotTeaPct: number };
  getUsdDiscountFactor: (
    daysFromSettlement: number,
    law?: string,
    isBopreal?: boolean
  ) => { discountFactor: number; spotTeaPct: number };
  /** Factor de descuento desde el horizonte hasta un pago, con las curvas quietas (sólo curva de mercado). */
  getUsdHorizonDiscountFactor?: (
    daysFromSettlement: number,
    horizonDays: number,
    law?: string,
    isBopreal?: boolean
  ) => number;
  /** Bonos cuyo plazo queda más allá del último nodo bien cotizado de su curva. */
  extrapolatedTickers?: readonly string[];
}

const EPSILON = 1e-6;

// Caché acotada para segmentaciones de fechas: dependen solo de (inicio, fin) y
// se repiten miles de veces por recálculo (cada flujo de cada bono, en cada tick
// y en cada iteración de los solvers de breakeven). Los arreglos se congelan
// porque se comparten entre llamadas.
const SEGMENT_CACHE_LIMIT = 20_000;
function getCachedSegments<T>(
  cache: Map<string, readonly T[]>,
  key: string,
  build: () => T[]
): T[] {
  const hit = cache.get(key);
  if (hit) return hit as T[];
  const built = build();
  for (const seg of built) Object.freeze(seg);
  Object.freeze(built);
  if (cache.size >= SEGMENT_CACHE_LIMIT) cache.clear();
  cache.set(key, built);
  return built;
}
const monthlySegmentsCache = new Map<string, readonly MonthlySegment[]>();

function parseNoon(isoDate: string): Date {
  return parseISO(`${isoDate}T12:00:00`);
}

/**
 * Devuelve la fecha actual en horario de Buenos Aires (YYYY-MM-DD).
 */
// Se reusa: TurbonosApp llama a getTodayBuenosAiresISO en cada render
// (getSnapshot de useSyncExternalStore) y construir el formatter es caro.
let todayFormatterBA: Intl.DateTimeFormat | null = null;

export function getTodayBuenosAiresISO(now: Date = new Date()): string {
  todayFormatterBA ??= new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Argentina/Buenos_Aires",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return todayFormatterBA.format(now);
}

/**
 * Calcula la fecha de liquidación T+1 (siguiente día hábil bursátil argentino).
 */
export function getSettlementDateTPlus1(valuationDateISO: string): string {
  return addArgBusinessDays(valuationDateISO, 1);
}

export function diffCalendarDays(startISO: string, endISO: string): number {
  return calendarDayNum(endISO) - calendarDayNum(startISO);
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

/**
 * TAMAR TNA a TEA con la capitalización oficial de la TAMAR (365/32 períodos por año):
 * TEA = (1 + TNA / (365/32))^(365/32) − 1. Entra y sale en %.
 */
export function tamarTnaToTea(tnaPct: number): number {
  const k = 365 / 32;
  const r = Math.max(-0.99 * k, tnaPct / 100);
  return (Math.pow(1 + r / k, k) - 1) * 100;
}

export interface MonthlySegment {
  month: string; // YYYY-MM
  days: number;
  businessDays: number;
  daysInMonth: number;
}

/**
 * Divide un intervalo (startISO, endISO] en segmentos exactos por mes calendario
 * usando días hábiles bursátiles argentinos.
 */
export function iterateMonthlySegments(
  startISO: string,
  endISO: string
): MonthlySegment[] {
  return getCachedSegments(monthlySegmentsCache, `${startISO}|${endISO}`, () =>
    buildMonthlySegments(startISO, endISO)
  );
}

function buildMonthlySegments(startISO: string, endISO: string): MonthlySegment[] {
  let cursor = calendarDayNum(startISO);
  const end = calendarDayNum(endISO);
  const segments: MonthlySegment[] = [];

  while (cursor < end) {
    const cursorISO = dayNumToIso(cursor);
    const [year, month, day] = cursorISO.split("-").map(Number);
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const nextMonthStart = cursor - day + 1 + daysInMonth;
    const segmentEnd = Math.min(nextMonthStart, end);
    segments.push({
      month: cursorISO.slice(0, 7),
      days: segmentEnd - cursor,
      businessDays: countArgBusinessDays(cursorISO, dayNumToIso(segmentEnd)),
      daysInMonth,
    });
    cursor = segmentEnd;
  }

  return segments;
}

/**
 * Construye una ventana móvil de 12 meses desde `valuationDateISO` y ancla Capa 1 (REM)
 * con CER, TAMAR TNA, A3500 e históricos reales publicados por el BCRA (/api/macro).
 */
export function applyLiveMacroAnchor(
  rem: RemDefaults,
  macro: MacroApiResponse | null,
  valuationDateISO: string
): RemDefaults {
  const currentMonth = valuationDateISO.slice(0, 7);
  const existingMap = new Map(rem.monthly.map((m) => [m.month, m]));
  const startMonthDate = parseISO(`${currentMonth}-01T12:00:00`);

  const monthly: MonthlyMacroPoint[] = [];
  for (let i = 0; i < 12; i++) {
    const month = format(addMonths(startMonthDate, i), "yyyy-MM");
    const base = existingMap.get(month);
    monthly.push(
      base
        ? { ...base }
        : {
            month,
            inflationMonthlyPct: rem.longTerm.inflationMonthlyPct,
            tamarTNA: rem.longTerm.tamarTNA,
            devalMonthlyPct: rem.longTerm.devalMonthlyPct,
          }
    );
  }

  const remSurveyDate = rem.remSurveyDate ?? rem.asOfDate;
  // Los meses que salen de la ventana siguen haciendo falta: el CER va uno o dos meses atrás.
  const ipcByMonth = {
    ...Object.fromEntries(
      rem.monthly.filter((m) => m.month < currentMonth).map((m) => [m.month, m.inflationMonthlyPct])
    ),
    ...rem.ipcByMonth,
  };
  if (!macro) {
    return { ...rem, remSurveyDate, ipcByMonth, monthly };
  }

  if (monthly.length > 0) {
    monthly[0] = { ...monthly[0], tamarTNA: macro.tamarTNA.value };
  }

  return {
    ...rem,
    ipcByMonth,
    cerCurrent: macro.cer.value,
    tamarCurrent: macro.tamarTNA.value,
    fxA3500Current: macro.fxA3500?.value ?? rem.fxA3500Current,
    cerAsOfDate: macro.cer.date,
    tamarAsOfDate: macro.tamarTNA.date,
    fxA3500AsOfDate: macro.fxA3500?.date ?? rem.fxA3500AsOfDate ?? rem.asOfDate,
    asOfDate: macro.cer.date,
    remSurveyDate,
    cerByDate: macro.cerByDate ?? rem.cerByDate,
    cerLastPublishedDate: macro.cerLastPublishedDate ?? rem.cerLastPublishedDate,
    tamarHistory: macro.tamarHistory ?? rem.tamarHistory,
    fxA3500ByDate: macro.fxA3500ByDate ?? rem.fxA3500ByDate,
    monthly,
  };
}

/** El REM se publica en los primeros días hábiles de cada mes. */
export const REM_STALE_AFTER_DAYS = 45;

export interface RemStaleness {
  surveyDate: string;
  ageDays: number;
  isStale: boolean;
  /** Meses de la ventana de 12 que no cubre el relevamiento (se completan con el largo plazo). */
  monthsFilledWithLongTerm: number;
}

/**
 * Antigüedad de las expectativas REM respecto de la fecha de valuación. Un REM
 * viejo deja meses cercanos proyectados con el supuesto de largo plazo y
 * expectativas de inflación/TAMAR/devaluación que el mercado ya revisó.
 */
export function assessRemStaleness(
  rem: RemDefaults,
  valuationDateISO: string
): RemStaleness {
  const surveyDate = rem.remSurveyDate ?? rem.asOfDate;
  const ageDays = Math.max(
    0,
    Math.round(
      (parseISO(`${valuationDateISO}T12:00:00`).getTime() -
        parseISO(`${surveyDate}T12:00:00`).getTime()) /
        86_400_000
    )
  );
  const currentMonth = valuationDateISO.slice(0, 7);
  const startMonthDate = parseISO(`${currentMonth}-01T12:00:00`);
  const covered = new Set(rem.monthly.map((m) => m.month));
  let monthsFilledWithLongTerm = 0;
  for (let i = 0; i < 12; i++) {
    if (!covered.has(format(addMonths(startMonthDate, i), "yyyy-MM"))) {
      monthsFilledWithLongTerm++;
    }
  }
  return {
    surveyDate,
    ageDays,
    isStale: ageDays > REM_STALE_AFTER_DAYS,
    monthsFilledWithLongTerm,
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
    discountCurveMode: "flat",
    targetRealRatePct: DEFAULT_TARGET_REAL_RATE_PCT,
    longEndSpreadBps: DEFAULT_LONG_END_SPREAD_BPS,
    mepBrechaTarget12mPct: undefined,
    monthly: rem.monthly.map((m) => ({ ...m })),
    longTerm: { ...rem.longTerm },
  };
}

/**
 * Cuenta cuántos campos del Escenario Global difieren de la referencia base.
 */
export function countGlobalDifferences(
  globalScenario: ScenarioAssumptions,
  rem: RemDefaults,
  defaultMode: DiscountCurveMode = "flat"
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
  if ((globalScenario.discountCurveMode ?? defaultMode) !== defaultMode) {
    diffs += 1;
  }
  if (
    globalScenario.targetRealRatePct !== undefined &&
    Math.abs(globalScenario.targetRealRatePct - DEFAULT_TARGET_REAL_RATE_PCT) > EPSILON
  ) {
    diffs += 1;
  }
  if (
    globalScenario.longEndSpreadBps !== undefined &&
    Math.abs(
      globalScenario.longEndSpreadBps - DEFAULT_LONG_END_SPREAD_BPS
    ) > EPSILON
  ) {
    diffs += 1;
  }
  if (
    globalScenario.mepBrechaTarget12mPct !== undefined &&
    Number.isFinite(globalScenario.mepBrechaTarget12mPct)
  ) {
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
  rem: RemDefaults,
  defaultMode: DiscountCurveMode = "flat"
): boolean {
  return countGlobalDifferences(globalScenario, rem, defaultMode) > 0;
}

/**
 * Limpia claves vacías/undefined de un TickerOverride.
 */
export function pruneTickerOverride(
  override: TickerOverride | undefined
): TickerOverride | undefined {
  if (!override || typeof override !== "object") return undefined;

  const cleaned: TickerOverride = {};

  if (
    inScenarioRange("discountRateTNA", override.discountRateTNA)
  ) {
    cleaned.discountRateTNA = override.discountRateTNA;
  }
  if (
    inScenarioRange("discountRateUSD", override.discountRateUSD)
  ) {
    cleaned.discountRateUSD = override.discountRateUSD;
  }
  if (
    inScenarioRange("cerCurrent", override.cerCurrent)
  ) {
    cleaned.cerCurrent = override.cerCurrent;
  }
  if (
    inScenarioRange("fxA3500Current", override.fxA3500Current)
  ) {
    cleaned.fxA3500Current = override.fxA3500Current;
  }
  if (
    inScenarioRange("spreadTNA", override.spreadTNA)
  ) {
    cleaned.spreadTNA = override.spreadTNA;
  }

  if (override.longTerm && typeof override.longTerm === "object") {
    const lt: NonNullable<TickerOverride["longTerm"]> = {};
    if (
      inScenarioRange("inflationMonthlyPct", override.longTerm.inflationMonthlyPct)
    ) {
      lt.inflationMonthlyPct = override.longTerm.inflationMonthlyPct;
    }
    if (
      inScenarioRange("tamarTNA", override.longTerm.tamarTNA)
    ) {
      lt.tamarTNA = override.longTerm.tamarTNA;
    }
    if (
      inScenarioRange("devalMonthlyPct", override.longTerm.devalMonthlyPct)
    ) {
      lt.devalMonthlyPct = override.longTerm.devalMonthlyPct;
    }
    if (Object.keys(lt).length > 0) {
      cleaned.longTerm = lt;
    }
  }

  if (override.monthlyOverrides && typeof override.monthlyOverrides === "object") {
    const mo: NonNullable<TickerOverride["monthlyOverrides"]> = {};
    for (const [month, vals] of Object.entries(override.monthlyOverrides)) {
      if (!vals || typeof vals !== "object" || !isValidMonthKey(month)) continue;
      const entry: {
        inflationMonthlyPct?: number;
        tamarTNA?: number;
        devalMonthlyPct?: number;
      } = {};
      if (
        inScenarioRange("inflationMonthlyPct", vals.inflationMonthlyPct)
      ) {
        entry.inflationMonthlyPct = vals.inflationMonthlyPct;
      }
      if (
        inScenarioRange("tamarTNA", vals.tamarTNA)
      ) {
        entry.tamarTNA = vals.tamarTNA;
      }
      if (
        inScenarioRange("devalMonthlyPct", vals.devalMonthlyPct)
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
    discountCurveMode: globalScenario.discountCurveMode,
    targetRealRatePct: globalScenario.targetRealRatePct,
    longEndSpreadBps: globalScenario.longEndSpreadBps,
    mepBrechaTarget12mPct: globalScenario.mepBrechaTarget12mPct,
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

export function getMacroForMonth(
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

/**
 * Promedio TAMAR ya observado para un bono, hasta `fixEnd` (fecha de pago − rezago).
 * Con serie BCRA que cubre toda la ventana usa solo la serie; si no, extiende el promedio
 * estático del catálogo con las observaciones en vivo posteriores a su fecha de corte,
 * para que el ancla no envejezca con el archivo.
 */
export function resolveTamarHistoricalAverage(
  bond: BondCatalogItem,
  tamarHistory: DailySeriesPoint[] | undefined,
  fixEnd: string
): { avgTna: number; obsDays: number; asOf: string } | null {
  const lagDays = bond.tamarLagBusinessDays ?? 10;
  const series = tamarHistory ?? [];
  if (bond.issueDate && series.length > 0) {
    const tamarStart = subArgBusinessDays(bond.issueDate, lagDays);
    if (series[0].date <= tamarStart) {
      const obs = series.filter((pt) => pt.date >= tamarStart && pt.date <= fixEnd);
      if (obs.length > 0) {
        return {
          avgTna: obs.reduce((acc, p) => acc + p.value, 0) / obs.length,
          obsDays: obs.length,
          asOf: obs[obs.length - 1].date,
        };
      }
    }
  }
  const staticAvg = bond.historicalTamarAvgTNA;
  const staticDays = bond.historicalTamarObsDays;
  const staticAsOf = bond.historicalTamarAsOf;
  if (staticAvg === undefined || staticDays === undefined || !staticAsOf) return null;
  const extra = series.filter((pt) => pt.date > staticAsOf && pt.date <= fixEnd);
  if (extra.length === 0) return { avgTna: staticAvg, obsDays: staticDays, asOf: staticAsOf };
  const obsDays = staticDays + extra.length;
  return {
    avgTna: (staticAvg * staticDays + extra.reduce((acc, p) => acc + p.value, 0)) / obsDays,
    obsDays,
    asOf: extra[extra.length - 1].date,
  };
}

/** Convierte TEA (%) a TEM (%), con la convención oficial TEM = (1 + TEA)^(1/12) − 1. */
export function teaToTem(teaPct: number): number {
  const r = teaPct / 100;
  if (r <= -0.99) return -99;
  return (Math.pow(1 + r, 1 / 12) - 1) * 100;
}

/**
 * Convierte TEA (%) a TIR semestral estilo Bloomberg/NY (bond equivalent yield, %).
 */
export function teaToSemiannualYield(teaPct: number): number {
  const r = teaPct / 100;
  if (r <= -0.99) return -99;
  return 2 * (Math.sqrt(1 + r) - 1) * 100;
}

/**
 * Convierte TIR semestral estilo Bloomberg/NY (bond equivalent yield, %) a TEA (%).
 */
export function semiannualYieldToTea(saPct: number): number {
  const y = Math.max(-1.98, saPct / 100);
  return (Math.pow(1 + y / 2, 2) - 1) * 100;
}

/**
 * Ancla del CER cuando el REM no trae serie diaria: el CER spot del escenario a su
 * fecha de publicación (o la del REM, o la de valuación).
 */
function cerFallbackAnchor(
  rem: RemDefaults,
  scenario: ScenarioAssumptions,
  baseDateISO: string
): { date: string; value: number } {
  const date =
    rem.cerAsOfDate && rem.cerAsOfDate <= baseDateISO
      ? rem.cerAsOfDate
      : rem.asOfDate && rem.asOfDate <= baseDateISO
        ? rem.asOfDate
        : baseDateISO;
  return { date, value: scenario.cerCurrent };
}

/** IPC de un mes: el conocido si es anterior al sendero del escenario; si no, el del escenario. */
export function ipcForMonth(month: string, rem: RemDefaults, scenario: ScenarioAssumptions): number {
  const first = scenario.monthly[0]?.month;
  const known = first !== undefined && month < first ? rem.ipcByMonth?.[month] : undefined;
  return known ?? getMacroForMonth(month, scenario).inflationMonthlyPct;
}

/**
 * CER aplicable a una fecha de pago o liquidación (fecha − lag hábil del bono) con
 * la regla oficial: dato BCRA publicado si existe, escalón 16→15 si es futuro.
 * El CER spot del escenario solo ancla cuando no hay serie diaria publicada.
 */
export function resolveBondCer(
  bond: Pick<BondCatalogItem, "cerLagBusinessDays">,
  rem: RemDefaults,
  scenario: ScenarioAssumptions,
  paymentDateAdjusted: string,
  baseDateISO: string = paymentDateAdjusted
): FlowCerResolution {
  return resolveCerForDate(
    paymentDateAdjusted,
    rem,
    (ipcMonth) => ipcForMonth(ipcMonth, rem, scenario),
    {
      lagBusinessDays: bond.cerLagBusinessDays ?? DEFAULT_CER_LAG_BUSINESS_DAYS,
      fallbackAnchor: {
        ...cerFallbackAnchor(rem, scenario, baseDateISO),
        ipcByMonth: rem.ipcByMonth,
      },
    }
  );
}

/**
 * CER de referencia a la liquidación (liquidación − lag hábil del bono).
 */
export function computeCerRefAtSettlement(
  bond: BondCatalogItem,
  rem: RemDefaults,
  scenario: ScenarioAssumptions,
  settlementDate: string
): number {
  return resolveBondCer(bond, rem, scenario, settlementDate).cerValue;
}

/**
 * Flujos reales de un bono CER que cobra quien liquida en `settlementDate` (excluye los
 * ex-cupón), por 100 VNO y llevados a pesos con `cerRatio` = CER de liquidación / CER base.
 */
export function buildCerRealFlows(
  bond: BondCatalogItem,
  settlementDate: string,
  cerRatio: number
): Array<{ daysFromSettlement: number; nominalAmount: number }> {
  const flows: Array<{ daysFromSettlement: number; nominalAmount: number }> = [];
  for (const f of bond.cashflows) {
    const { adjustedPaymentDate, recordDate } = computeFlowRecordDates(f.date, bond);
    const daysFromSettlement = diffCalendarDays(settlementDate, adjustedPaymentDate);
    if (daysFromSettlement <= 0 || settlementDate > recordDate) continue;
    const realAmount = f.realAmount ?? (f.realAmortization ?? 0) + (f.realInterest ?? 0);
    flows.push({ daysFromSettlement, nominalAmount: realAmount * cerRatio });
  }
  return flows;
}

/** Último A3500 observado: desde esa fecha corre el sendero de devaluación. */
export function a3500AnchorDate(rem: RemDefaults, baseDateISO: string): string {
  if (rem.fxA3500AsOfDate && rem.fxA3500AsOfDate <= baseDateISO) return rem.fxA3500AsOfDate;
  return rem.asOfDate && rem.asOfDate <= baseDateISO ? rem.asOfDate : baseDateISO;
}

/** Día en que se fija el A3500 de un dólar linked: tres hábiles antes del pago, que corre al hábil siguiente. */
export const dollarLinkedFixingISO = (maturityISO: string) =>
  subArgBusinessDays(adjustFollowingBusinessDay(maturityISO), A3500_LAG_BUSINESS_DAYS);

/** A3500 proyectado al fixing de una fecha de pago (pago − 3 hábiles) con el sendero del escenario. */
export function projectA3500Fixing(
  rem: RemDefaults,
  scenario: ScenarioAssumptions,
  paymentDateISO: string,
  baseDateISO: string
): { projectedFx: number; lagDays: number; fxFixDate: string; months: string[] } {
  const anchorDate = a3500AnchorDate(rem, baseDateISO);
  const fxFixDate = subArgBusinessDays(paymentDateISO, A3500_LAG_BUSINESS_DAYS);
  const months: string[] = [];
  let factor = 1;
  if (fxFixDate > anchorDate) {
    for (const seg of iterateMonthlySegments(anchorDate, fxFixDate)) {
      months.push(seg.month);
      const { devalMonthlyPct } = getMacroForMonth(seg.month, scenario);
      factor *= Math.pow(1 + devalMonthlyPct / 100, seg.days / seg.daysInMonth);
    }
  }
  return {
    projectedFx: scenario.fxA3500Current * factor,
    lagDays: A3500_LAG_BUSINESS_DAYS,
    fxFixDate,
    months,
  };
}

export interface BondRiskMetrics {
  macaulayDuration: number | null;
  modifiedDuration: number | null;
  convexity: number | null;
  dv01: number | null;
}

/**
 * Calcula Macaulay Duration, Modified Duration, Convexidad y DV01 sobre base ACT/365.
 */
export function computeBondRiskMetrics(
  flows: Array<{ daysFromSettlement: number; nominalAmount: number }>,
  price: number,
  irrTeaPct: number
): BondRiskMetrics {
  const r = irrTeaPct / 100;
  if (
    price <= 0 ||
    flows.length === 0 ||
    !Number.isFinite(r) ||
    r <= -0.99
  ) {
    return {
      macaulayDuration: null,
      modifiedDuration: null,
      convexity: null,
      dv01: null,
    };
  }

  let pvSum = 0;
  let weightedSum = 0;
  let convSum = 0;
  const onePlusR = 1 + r;

  for (const f of flows) {
    if (f.daysFromSettlement <= 0 || f.nominalAmount <= 0) continue;
    const t = f.daysFromSettlement / 365;
    const pv = f.nominalAmount / Math.pow(onePlusR, t);
    pvSum += pv;
    weightedSum += t * pv;
    convSum += t * (t + 1) * pv;
  }

  if (pvSum <= 0) {
    return {
      macaulayDuration: null,
      modifiedDuration: null,
      convexity: null,
      dv01: null,
    };
  }

  const macaulayDuration = weightedSum / pvSum;
  const modifiedDuration = macaulayDuration / onePlusR;
  const convexity = convSum / (pvSum * Math.pow(onePlusR, 2));
  const dv01 = price * modifiedDuration * 0.0001;

  return {
    macaulayDuration,
    modifiedDuration,
    convexity,
    dv01,
  };
}

/**
 * Variación porcentual exacta de precio (DCF, incluye convexidad) si la TIR TEA pasa de
 * `baseRateTeaPct` a `targetTeaPct`. Útil para escenarios de compresión a TIR objetivo (10%, 8%).
 */
export function priceChangeAtYield(
  flows: Array<{ daysFromSettlement: number; nominalAmount: number }>,
  basePrice: number,
  targetTeaPct: number
): number | null {
  if (basePrice <= 0 || flows.length === 0 || !Number.isFinite(targetTeaPct)) {
    return null;
  }
  const r = Math.max(-0.95, targetTeaPct / 100);
  let pv = 0;
  for (const f of flows) {
    if (f.daysFromSettlement <= 0) continue;
    pv += f.nominalAmount / Math.pow(1 + r, f.daysFromSettlement / 365);
  }
  if (pv <= 0) return null;
  return (pv / basePrice - 1) * 100;
}

/**
 * Calcula variación porcentual exacta de precio ante shocks paralelos de tasa (±50, ±100, ±200 pb).
 */
export function computeRateShocks(
  flows: Array<{ daysFromSettlement: number; nominalAmount: number }>,
  basePrice: number,
  baseRateTeaPct: number
): RateShockResult | undefined {
  if (basePrice <= 0 || flows.length === 0 || !Number.isFinite(baseRateTeaPct)) {
    return undefined;
  }

  const pvAt = (ratePct: number): number => {
    const r = Math.max(-0.95, ratePct / 100);
    let sum = 0;
    for (const f of flows) {
      if (f.daysFromSettlement <= 0) continue;
      sum += f.nominalAmount / Math.pow(1 + r, f.daysFromSettlement / 365);
    }
    return sum;
  };

  const shockPct = (deltaPctPts: number) =>
    (pvAt(baseRateTeaPct + deltaPctPts) / basePrice - 1) * 100;

  return {
    minus200: shockPct(-2),
    minus100: shockPct(-1),
    minus50: shockPct(-0.5),
    plus50: shockPct(0.5),
    plus100: shockPct(1),
    plus200: shockPct(2),
  };
}

function inferCouponPeriodMonths(cashflows: BaseCashFlow[]): number {
  if (cashflows.length < 2) return 6;
  const gapDays = diffCalendarDays(cashflows[0].date, cashflows[1].date);
  if (gapDays <= 45) return 1;
  if (gapDays <= 120) return 3;
  return 6;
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
  /**
   * Fecha de liquidación a valuar (default T+1 hábil de valuationDateISO). Se excluye
   * del VP todo flujo con settlementDate > fecha de registro (ex-cupón).
   */
  settlementDateISO?: string;
  usdPriceBasis?: UsdPriceBasis;
  discountCurve?: DiscountCurveResolver;
  /** Diagnóstico ya calculado de la cotización (pipeline); si falta se calcula acá. */
  quoteQuality?: QuoteQuality;
  /** Estado de la rueda para calcular la calidad (default: ahora en Buenos Aires). */
  marketSession?: MarketSessionAR;
}): BondValuation {
  const {
    bond,
    rem,
    globalScenario,
    tickerOverride,
    quote,
    priceMode,
    valuationDateISO,
    settlementDateISO,
    usdPriceBasis = "mep",
    discountCurve,
  } = params;
  const quoteQuality =
    params.quoteQuality ??
    assessQuoteQuality(quote, bond.type, params.marketSession ?? getMarketSessionAR(new Date()));

  const baseDateISO = valuationDateISO ?? getTodayBuenosAiresISO();
  const settlementDate = settlementDateISO ?? getSettlementDateTPlus1(baseDateISO);
  // Rueda de concertación (CI liquida en el día): un flujo pagado hasta esta fecha ya no existe.
  const ciDate = firstBusinessDayOnOrAfter(baseDateISO);

  const isUsdBond = bond.type === "HARD_DOLLAR" || bond.type === "BOPREAL";
  const displayCurrency: "ARS" | "USD" = isUsdBond ? "USD" : "ARS";
  const quoteTicker = isUsdBond
    ? usdPriceBasis === "ccl"
      ? (bond.tickerCCL ?? bond.tickerMEP ?? bond.ticker)
      : (bond.tickerMEP ?? bond.ticker)
    : bond.ticker;

  const { scenario, source, cleanOverride } = resolveEffectiveScenario(
    rem,
    globalScenario,
    tickerOverride
  );

  // Tasa de descuento: HARD_DOLLAR / BOPREAL usan TEA USD; resto usa TNA ARS convertida a TEA
  let effectiveDiscountRateTNA = isUsdBond
    ? scenario.discountRateUSD
    : scenario.discountRateTNA;
  let effectiveDiscountRateTEA = isUsdBond
    ? scenario.discountRateUSD
    : tnaToTea(effectiveDiscountRateTNA);
  const discountRateEffective = effectiveDiscountRateTEA / 100;
  const hasExplicitTickerDiscount = isUsdBond
    ? cleanOverride?.discountRateUSD !== undefined
    : cleanOverride?.discountRateTNA !== undefined;
  const useNonFlatCurve =
    discountCurve !== undefined &&
    discountCurve.mode !== "flat" &&
    !hasExplicitTickerDiscount;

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

  const projectCerToDate = (
    paymentDateISO: string
  ): { projectedCer: number; lagDays: number; cerFixDate: string; cer: FlowCerResolution } => {
    const lagDays = bond.cerLagBusinessDays ?? DEFAULT_CER_LAG_BUSINESS_DAYS;
    const cer = resolveBondCer(bond, rem, scenario, paymentDateISO, baseDateISO);
    for (const m of cer.ipcMonths) relevantMonthsSet.add(m);
    return { projectedCer: cer.cerValue, lagDays, cerFixDate: cer.cerRefDate, cer };
  };

  const projectA3500ToDate = (paymentDateISO: string) => {
    const fx = projectA3500Fixing(rem, scenario, paymentDateISO, baseDateISO);
    for (const m of fx.months) relevantMonthsSet.add(m);
    return fx;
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
    contractualDate: string,
    paymentDate: string,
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
    const lagDays = bond.tamarLagBusinessDays ?? 10;
    const tamarFixEnd = subArgBusinessDays(paymentDate, lagDays);

    const hist = resolveTamarHistoricalAverage(bond, rem.tamarHistory, tamarFixEnd);
    const histAvgTna = hist?.avgTna;
    const histObsDays = hist?.obsDays;
    const histAsOf = hist?.asOf;

    if (
      bond.issueDate &&
      histAvgTna !== undefined &&
      histObsDays !== undefined &&
      histAsOf
    ) {
      let futureWeightedSum = 0;
      let futureBdays = 0;

      if (tamarFixEnd > histAsOf) {
        const segments = iterateMonthlySegments(histAsOf, tamarFixEnd);
        for (const seg of segments) {
          relevantMonthsSet.add(seg.month);
          const macro = getMacroForMonth(seg.month, scenario);
          futureWeightedSum += macro.tamarTNA * seg.businessDays;
          futureBdays += seg.businessDays;
        }
      }

      const totalBdays = histObsDays + futureBdays;
      const wholeLifeAvgTna =
        totalBdays > 0
          ? (histAvgTna * histObsDays + futureWeightedSum) / totalBdays
          : histAvgTna;
      const futureAvgTna =
        futureBdays > 0 ? futureWeightedSum / futureBdays : scenario.longTerm.tamarTNA;
      const tem = tamarTnaToOfficialTem(wholeLifeAvgTna, spreadPct);
      // La Secretaría de Finanzas calcula días 30E/360 entre fechas contractuales.
      const days30_360 = diffDays30_360(bond.issueDate, contractualDate);
      const factor = Math.pow(1 + tem, days30_360 / 30);

      return {
        factor,
        wholeLifeAvgTna,
        histAvgTna,
        futureAvgTna,
        temPct: tem * 100,
        days30_360,
        usedOfficialFormula: true,
      };
    }

    const { factor: futFactor, avgTnaPct } = projectTamarAccrual(
      settlementDate,
      paymentDate,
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
      days30_360: Math.max(0, diffCalendarDays(settlementDate, paymentDate)),
      usedOfficialFormula: false,
    };
  };

  const projectedFlows: ProjectedCashFlow[] = [];
  const exCouponFlows: ProjectedCashFlow[] = [];
  const pendingPaymentFlows: ProjectedCashFlow[] = [];
  const paidTodayFlows: ProjectedCashFlow[] = [];
  let dualPayoff: DualPayoffBreakdown | undefined;

  for (const flow of bond.cashflows) {
    const { adjustedPaymentDate: paymentDate, recordDate } = computeFlowRecordDates(
      flow.date,
      bond
    );
    const daysFromSettlement = diffCalendarDays(settlementDate, paymentDate);
    // Cobra el flujo quien liquida a más tardar en la fecha de registro.
    const payable = settlementDate <= recordDate && daysFromSettlement > 0;
    // Ex-cupón: la liquidación ya no lo cobra pero el pago todavía no se hizo.
    // Pago ya hecho a la próxima rueda: no lo cobra ninguna liquidación. Si el pago todavía
    // no ocurrió (hoy es fin de semana/feriado y paga la próxima rueda) se proyecta igual,
    // fuera del VP y de exCouponFlows, solo para el calendario de cobros de cartera.
    const pendingOnly = !payable && paymentDate <= ciDate;
    if (pendingOnly && paymentDate < baseDateISO) continue;
    const dualPayoffBefore = dualPayoff;

    const discountFactorFor = (indexation?: ArsIndexation): number => {
      if (!payable) return 0;
      if (!useNonFlatCurve) return 1 / Math.pow(1 + discountRateEffective, daysFromSettlement / 365);
      return isUsdBond
        ? discountCurve.getUsdDiscountFactor(daysFromSettlement, bond.law, bond.type === "BOPREAL")
            .discountFactor
        : discountCurve.getArsDiscountFactor(daysFromSettlement, paymentDate, indexation)
            .discountFactor;
    };
    const indexation: ArsIndexation | undefined =
      bond.type === "CER" || bond.type === "DUAL_CER_TAMAR"
        ? { kind: "CER", lagBusinessDays: bond.cerLagBusinessDays ?? DEFAULT_CER_LAG_BUSINESS_DAYS }
        : bond.type === "DOLLAR_LINKED" || bond.type === "DUAL_TAMAR_DL"
          ? { kind: "A3500" }
          : undefined;
    const isDual = bond.type === "DUAL_CER_TAMAR" || bond.type === "DUAL_TAMAR_DL";
    // En los duales cada pata se descuenta con su curva; el flujo lleva la de la pata que gana.
    const indexedDiscountFactor = discountFactorFor(indexation);
    const nominalDiscountFactor = isDual ? discountFactorFor() : indexedDiscountFactor;
    let discountFactor = indexedDiscountFactor;

    let nominalPrincipal = 0;
    let nominalCoupon = 0;
    let nominalAmount = 0;
    let projectionDetail = "";
    let flowCer: FlowCerResolution | undefined;

    if (bond.type === "FIXED") {
      nominalPrincipal = flow.amortization ?? 0;
      nominalCoupon = flow.interest ?? 0;
      nominalAmount = flow.amount ?? nominalPrincipal + nominalCoupon;
      projectionDetail = "Flujo nominal fijo ARS";
    } else if (bond.type === "HARD_DOLLAR" || bond.type === "BOPREAL") {
      nominalPrincipal = flow.amortization ?? 0;
      nominalCoupon = flow.interest ?? 0;
      nominalAmount = flow.amount ?? nominalPrincipal + nominalCoupon;
      projectionDetail =
        bond.type === "BOPREAL" ? "Flujo fijo USD (BOPREAL)" : "Flujo fijo USD";
    } else if (bond.type === "CER") {
      const { projectedCer, lagDays, cer } = projectCerToDate(paymentDate);
      flowCer = cer;
      const cerBase =
        bond.cerBase && bond.cerBase > 0 ? bond.cerBase : scenario.cerCurrent;
      const indexRatio = projectedCer / cerBase;
      const realInterest = flow.realInterest ?? 0;
      nominalPrincipal =
        (flow.realAmortization ?? Math.max(0, (flow.realAmount ?? 0) - realInterest)) * indexRatio;
      nominalCoupon = realInterest * indexRatio;
      nominalAmount = nominalPrincipal + nominalCoupon;
      projectionDetail = `CER ${cer.cerSource === "BCRA_PUBLISHED" ? "BCRA" : "proy. 16→15"} ${projectedCer.toFixed(2)} (×${indexRatio.toFixed(2)} · lag ${lagDays}d)`;
    } else if (bond.type === "TAMAR") {
      const spreadPct = effectiveSpreadTNA ?? 0;
      const tamarRes = projectOfficialTamarFactor(flow.date, paymentDate, spreadPct);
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
      const { projectedCer, lagDays, cer } = projectCerToDate(paymentDate);
      flowCer = cer;
      const cerBase =
        bond.cerBase && bond.cerBase > 0 ? bond.cerBase : scenario.cerCurrent;
      const cerRatio = projectedCer / cerBase;
      const cerLeg = amortBase * cerRatio;

      const tamarRes = projectOfficialTamarFactor(flow.date, paymentDate, spreadPct);
      const tamarLeg = amortBase * tamarRes.factor;

      const pvA = cerLeg * indexedDiscountFactor;
      const pvB = tamarLeg * nominalDiscountFactor;
      // Se compara valor presente (igual a comparar montos si las dos curvas coinciden).
      // Fuera del VP (ex-cupón) los factores son 0 y decide el monto.
      const indexedWins = payable ? pvA >= pvB : cerLeg >= tamarLeg;
      const winner: "A" | "B" = indexedWins ? "A" : "B";
      nominalAmount = indexedWins ? cerLeg : tamarLeg;
      discountFactor = indexedWins ? indexedDiscountFactor : nominalDiscountFactor;
      const winnerShortLabel = winner === "A" ? "CER" : "TAMAR";
      const [winnerVal, loserVal] = [pvA, pvB].every((pv) => pv > 0)
        ? [Math.max(pvA, pvB), Math.min(pvA, pvB)]
        : [nominalAmount, indexedWins ? tamarLeg : cerLeg];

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
        advantagePct: loserVal > 0 ? (winnerVal / loserVal - 1) * 100 : 0,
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
      const { projectedFx, lagDays } = projectA3500ToDate(paymentDate);
      const dlLeg = amortBase * projectedFx;

      const tamarRes = projectOfficialTamarFactor(flow.date, paymentDate, spreadPct);
      const tamarLeg = amortBase * fxBase * tamarRes.factor;

      const pvA = dlLeg * indexedDiscountFactor;
      const pvB = tamarLeg * nominalDiscountFactor;
      // Se compara valor presente (igual a comparar montos si las dos curvas coinciden).
      // Fuera del VP (ex-cupón) los factores son 0 y decide el monto.
      const indexedWins = payable ? pvA >= pvB : dlLeg >= tamarLeg;
      const winner: "A" | "B" = indexedWins ? "A" : "B";
      nominalAmount = indexedWins ? dlLeg : tamarLeg;
      discountFactor = indexedWins ? indexedDiscountFactor : nominalDiscountFactor;
      const winnerShortLabel = winner === "A" ? "DL A3500" : "TAMAR";
      const [winnerVal, loserVal] = [pvA, pvB].every((pv) => pv > 0)
        ? [Math.max(pvA, pvB), Math.min(pvA, pvB)]
        : [nominalAmount, indexedWins ? tamarLeg : dlLeg];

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
        advantagePct: loserVal > 0 ? (winnerVal / loserVal - 1) * 100 : 0,
        advantageNominal: Math.abs(dlLeg - tamarLeg),
        advantagePV: Math.abs(pvA - pvB),
      };

      nominalPrincipal = amortBase * fxBase;
      nominalCoupon = Math.max(0, nominalAmount - nominalPrincipal);
      projectionDetail = `Dual max(DL $${Math.round(dlLeg).toLocaleString("es-AR")}, TAMAR $${Math.round(tamarLeg).toLocaleString("es-AR")}) → ${winnerShortLabel}`;
    } else if (bond.type === "DOLLAR_LINKED") {
      const { projectedFx, lagDays } = projectA3500ToDate(paymentDate);
      const usdPrincipal = flow.usdAmortization ?? flow.usdAmount ?? 0;
      const usdCoupon = flow.usdInterest ?? 0;
      nominalPrincipal = usdPrincipal * projectedFx;
      nominalCoupon = usdCoupon * projectedFx;
      nominalAmount = nominalPrincipal + nominalCoupon;
      projectionDetail = `A3500 proy. $${projectedFx.toFixed(2)} (USD ${(usdPrincipal + usdCoupon).toFixed(2).replace(/\.00$/, "")} · lag ${lagDays}d)`;
    }

    const presentValue = nominalAmount * discountFactor;

    const projected: ProjectedCashFlow = {
      date: flow.date,
      paymentDate,
      recordDate,
      label: getAutoFlowLabel(bond, flow, nominalPrincipal, nominalCoupon),
      daysFromSettlement,
      nominalPrincipal,
      nominalCoupon,
      nominalAmount,
      projectionDetail,
      discountFactor,
      presentValue,
      ...(flowCer
        ? {
            cerRefDate: flowCer.cerRefDate,
            cerValue: flowCer.cerValue,
            cerSource: flowCer.cerSource,
          }
        : {}),
    };
    if (payable) {
      projectedFlows.push(projected);
    } else if (pendingOnly) {
      dualPayoff = dualPayoffBefore;
      (paymentDate === baseDateISO ? paidTodayFlows : pendingPaymentFlows).push({ ...projected, exCoupon: true });
    } else {
      // Fuera del VP: no debe pisar el desglose dual del flujo valuado.
      dualPayoff = dualPayoffBefore;
      exCouponFlows.push({ ...projected, exCoupon: true });
    }
  }
  const couponCutoff = getCouponCutoffStatus(bond, ciDate, ciDate, settlementDate, {
    projectedFlows: exCouponFlows,
  });

  // VP de los flujos sin opcionalidad (bono "straight")
  const straightPresentValue = projectedFlows.reduce((sum, f) => sum + f.presentValue, 0);

  // Opciones embebidas: el VP debe incluirlas o el bono parece caro por construcción.
  // - Duales: valor temporal de max(pata A, pata B) (Margrabe; el intrínseco ya está en los flujos).
  // - PUT del tenedor (TY30P): Black sobre el valor forward de continuación con strike al par.
  let embeddedOptionValuePV = 0;
  let embeddedOptionKind: "dual_time_value" | "holder_put" | null = null;
  if (
    dualPayoff &&
    (bond.type === "DUAL_CER_TAMAR" || bond.type === "DUAL_TAMAR_DL") &&
    projectedFlows.length > 0
  ) {
    const lastFlow = projectedFlows[projectedFlows.length - 1];
    embeddedOptionValuePV = dualTimeValuePV(
      bond.type,
      dualPayoff.legA.presentValue,
      dualPayoff.legB.presentValue,
      lastFlow.daysFromSettlement / 365
    );
    embeddedOptionKind = "dual_time_value";
  } else if (bond.embeddedPut) {
    const putVal = valueEmbeddedPut({
      flows: projectedFlows,
      putDate: bond.embeddedPut.date,
      daysToPut: diffCalendarDays(settlementDate, adjustFollowingBusinessDay(bond.embeddedPut.date)),
      strike: bond.embeddedPut.strikePrice,
    });
    if (putVal) {
      embeddedOptionValuePV = putVal.optionPV;
      embeddedOptionKind = "holder_put";
    }
  }
  const presentValue = straightPresentValue + embeddedOptionValuePV;

  if (useNonFlatCurve && straightPresentValue > 0 && projectedFlows.length > 0) {
    const impliedEffTea = computeImpliedTEA(projectedFlows, straightPresentValue);
    if (impliedEffTea !== null && Number.isFinite(impliedEffTea)) {
      effectiveDiscountRateTEA = impliedEffTea;
      effectiveDiscountRateTNA = isUsdBond
        ? impliedEffTea
        : (Math.pow(1 + Math.max(-0.99, impliedEffTea / 100), 1 / 12) - 1) *
          12 *
          100;
    }
  }
  const totalNominalFlow = projectedFlows.reduce(
    (sum, f) => sum + f.nominalAmount,
    0
  );
  const effectiveMaturityDate = adjustFollowingBusinessDay(bond.maturityDate);
  const daysToMaturity = Math.max(
    0,
    diffCalendarDays(settlementDate, effectiveMaturityDate)
  );

  const { price: marketPrice, field: marketPriceField } = selectMarketPrice(
    quote,
    priceMode
  );

  const isAnomalousQuote =
    marketPrice !== null &&
    presentValue > 0 &&
    (marketPrice / presentValue < 0.05 || marketPrice / presentValue > 20);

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
  // Un desvío contra una curva extrapolada se muestra, pero no como operación.
  const isExtrapolatedValue = discountCurve?.extrapolatedTickers?.includes(bond.ticker) ?? false;
  const isExecutableArbitrage =
    !isAnomalousQuote && !isExtrapolatedValue && longEdge !== null && longEdge > 0;
  const isExecutableShort =
    !isAnomalousQuote && !isExtrapolatedValue && shortEdge !== null && shortEdge > 0;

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

  const impliedTEM = impliedTEA !== null ? teaToTem(impliedTEA) : null;
  // Convención de mercado de LECAP/BONCAP (Secretaría de Finanzas): TEM = (1+TEA)^(1/12) − 1 y TNA = 12 × TEM.
  const impliedTNA = impliedTEM !== null ? impliedTEM * 12 : null;
  const impliedTirSA =
    impliedTEA !== null ? teaToSemiannualYield(impliedTEA) : null;

  // Flujos contractuales futuros (para interés corrido, valor técnico, TIR real y TIR A3500)
  const futureContractualIndices: number[] = [];
  for (let i = 0; i < bond.cashflows.length; i++) {
    const { adjustedPaymentDate: payDate, recordDate } = computeFlowRecordDates(
      bond.cashflows[i].date,
      bond
    );
    if (diffCalendarDays(settlementDate, payDate) > 0 && settlementDate <= recordDate) {
      futureContractualIndices.push(i);
    }
  }
  const firstFutureIdx = futureContractualIndices[0];
  const nextContractualFlow =
    firstFutureIdx !== undefined ? bond.cashflows[firstFutureIdx] : undefined;
  const periodMonths = inferCouponPeriodMonths(bond.cashflows);

  let couponFrac = 0;
  /** Cupones por año al ritmo del que corre; en un cupón largo o corto no es el regular. */
  let couponsPerYear = 12 / periodMonths;
  if (bond.cashflows.length > 1 && nextContractualFlow) {
    const prevCouponDate = nextContractualFlow.accrualStart
      ? nextContractualFlow.accrualStart
      : firstFutureIdx !== undefined && firstFutureIdx > 0
        ? bond.cashflows[firstFutureIdx - 1].date
        : format(
            subMonths(parseNoon(nextContractualFlow.date), periodMonths),
            "yyyy-MM-dd"
          );
    // Corrido según la convención del bono: 30/360 en Globales, Bonares, BOPREAL, CER
    // y TAMAR del catálogo; ACT/365 (días corridos) en el resto.
    const is30360 = bond.dayCount === "30/360";
    const totalCouponDays = is30360
      ? diffDays30_360(prevCouponDate, nextContractualFlow.date)
      : diffCalendarDays(prevCouponDate, nextContractualFlow.date);
    const elapsedDays = is30360
      ? diffDays30_360(prevCouponDate, settlementDate)
      : diffCalendarDays(prevCouponDate, settlementDate);
    if (totalCouponDays > 0 && Math.abs(totalCouponDays - periodMonths * 30.4) > 20) {
      couponsPerYear = (is30360 ? 360 : 365) / totalCouponDays;
    }
    if (totalCouponDays > 0) {
      couponFrac = Math.min(1, Math.max(0, elapsedDays / totalCouponDays));
    }
  }

  let accruedInterest: number | null = 0;
  let technicalValue: number | null = null;
  let currentYieldPct: number | null = null;
  let realTIR: number | null = null;
  let usdOfficialTIR: number | null = null;
  let realFlowsForRisk: Array<{ daysFromSettlement: number; nominalAmount: number }> | null =
    null;
  let usdFlowsForRisk: Array<{ daysFromSettlement: number; nominalAmount: number }> | null =
    null;

  if (isUsdBond || (bond.type === "FIXED" && bond.cashflows.length > 1)) {
    const remPrincipal = futureContractualIndices.reduce(
      (sum, idx) => sum + (bond.cashflows[idx].amortization ?? 0),
      0
    );
    const nextCoupon = nextContractualFlow?.interest ?? 0;
    const accrued =
      bond.cashflows.length > 1 && nextCoupon > 0 ? nextCoupon * couponFrac : 0;
    accruedInterest = accrued;
    technicalValue = remPrincipal + accrued;
    if (
      bond.cashflows.length > 1 &&
      nextCoupon > 0 &&
      marketPrice !== null &&
      marketPrice > 0
    ) {
      currentYieldPct = ((nextCoupon * couponsPerYear) / marketPrice) * 100;
    }
  } else if (bond.type === "CER") {
    const cerRefAtSettlement = computeCerRefAtSettlement(
      bond,
      rem,
      scenario,
      settlementDate
    );
    const cerBase =
      bond.cerBase && bond.cerBase > 0 ? bond.cerBase : scenario.cerCurrent;
    const cerRatioRef = cerRefAtSettlement / cerBase;

    const remRealPrincipal = futureContractualIndices.reduce(
      (sum, idx) => sum + (bond.cashflows[idx].realAmortization ?? 0),
      0
    );
    const nextRealCoupon = nextContractualFlow?.realInterest ?? 0;
    const accruedReal =
      bond.cashflows.length > 1 && nextRealCoupon > 0
        ? nextRealCoupon * couponFrac
        : 0;
    accruedInterest = accruedReal * cerRatioRef;
    technicalValue = (remRealPrincipal + accruedReal) * cerRatioRef;

    realFlowsForRisk = buildCerRealFlows(bond, settlementDate, cerRatioRef);

    if (marketPrice !== null && marketPrice > 0) {
      realTIR = computeImpliedTEA(realFlowsForRisk, marketPrice);
      if (bond.cashflows.length > 1 && nextRealCoupon > 0) {
        currentYieldPct =
          ((nextRealCoupon * cerRatioRef * (12 / periodMonths)) / marketPrice) * 100;
      }
    }
  } else if (bond.type === "DOLLAR_LINKED") {
    usdFlowsForRisk = futureContractualIndices.map((idx) => {
      const f = bond.cashflows[idx];
      const payDate = adjustFollowingBusinessDay(f.date);
      const usdAmt =
        (f.usdAmortization ?? f.usdAmount ?? 0) + (f.usdInterest ?? 0);
      return {
        daysFromSettlement: diffCalendarDays(settlementDate, payDate),
        nominalAmount: usdAmt,
      };
    });
    const remUsd = futureContractualIndices.reduce(
      (sum, idx) =>
        sum + (bond.cashflows[idx].usdAmortization ?? bond.cashflows[idx].usdAmount ?? 0),
      0
    );
    accruedInterest = 0;
    technicalValue = remUsd * scenario.fxA3500Current;
    if (marketPrice !== null && marketPrice > 0 && scenario.fxA3500Current > 0) {
      usdOfficialTIR = computeImpliedTEA(
        usdFlowsForRisk,
        marketPrice / scenario.fxA3500Current
      );
    }
  } else {
    accruedInterest = 0;
    technicalValue = null;
  }

  const cleanPrice =
    marketPrice !== null && accruedInterest !== null
      ? Math.max(0, marketPrice - accruedInterest)
      : marketPrice;
  const parityPct =
    technicalValue !== null && technicalValue > 0 && marketPrice !== null
      ? (marketPrice / technicalValue) * 100
      : null;

  let riskMetrics: BondRiskMetrics = {
    macaulayDuration: null,
    modifiedDuration: null,
    convexity: null,
    dv01: null,
  };
  let rateShocks: RateShockResult | undefined;

  if (
    bond.type === "CER" &&
    realFlowsForRisk &&
    realTIR !== null &&
    marketPrice !== null &&
    marketPrice > 0
  ) {
    riskMetrics = computeBondRiskMetrics(realFlowsForRisk, marketPrice, realTIR);
    rateShocks = computeRateShocks(realFlowsForRisk, marketPrice, realTIR);
  } else if (
    bond.type === "DOLLAR_LINKED" &&
    usdFlowsForRisk &&
    usdOfficialTIR !== null &&
    marketPrice !== null &&
    marketPrice > 0 &&
    scenario.fxA3500Current > 0
  ) {
    const usdPx = marketPrice / scenario.fxA3500Current;
    const rawUsdRisk = computeBondRiskMetrics(
      usdFlowsForRisk,
      usdPx,
      usdOfficialTIR
    );
    riskMetrics = {
      ...rawUsdRisk,
      dv01:
        rawUsdRisk.dv01 !== null
          ? rawUsdRisk.dv01 * scenario.fxA3500Current
          : null,
    };
    rateShocks = computeRateShocks(usdFlowsForRisk, usdPx, usdOfficialTIR);
  } else if (marketPrice !== null && marketPrice > 0 && impliedTEA !== null) {
    riskMetrics = computeBondRiskMetrics(projectedFlows, marketPrice, impliedTEA);
    rateShocks = computeRateShocks(projectedFlows, marketPrice, impliedTEA);
  } else if (marketPrice === null && straightPresentValue > 0) {
    riskMetrics = computeBondRiskMetrics(
      projectedFlows,
      straightPresentValue,
      effectiveDiscountRateTEA
    );
    rateShocks = computeRateShocks(
      projectedFlows,
      straightPresentValue,
      effectiveDiscountRateTEA
    );
  }

  const modelFairTea =
    embeddedOptionValuePV > 0 && presentValue > 0 && projectedFlows.length > 0
      ? (computeImpliedTEA(projectedFlows, presentValue) ?? effectiveDiscountRateTEA)
      : effectiveDiscountRateTEA;
  const edgeBps =
    impliedTeaAsk !== null
      ? (impliedTeaAsk - modelFairTea) * 100
      : impliedTEA !== null
        ? (impliedTEA - modelFairTea) * 100
        : null;
  const edgePerDuration =
    longEdgePct !== null &&
    riskMetrics.modifiedDuration !== null &&
    riskMetrics.modifiedDuration > 0.05
      ? longEdgePct / riskMetrics.modifiedDuration
      : null;

  const bidDepthMoney =
    quote?.bidSize && quote?.bid ? (quote.bidSize * quote.bid) / 100 : null;
  const askDepthMoney =
    quote?.askSize && quote?.ask ? (quote.askSize * quote.ask) / 100 : null;
  const refPxForVol = quote?.last ?? quote?.mid ?? null;
  const tradedVolumeMoney =
    quote?.volume && refPxForVol ? (quote.volume * refPxForVol) / 100 : null;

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
    discountCurveModeUsed: useNonFlatCurve ? discountCurve.mode : "flat",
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
    isAnomalousQuote,
    isExtrapolatedValue,
    totalNominalFlow,
    daysToMaturity,
    impliedTEA,
    impliedTeaAsk,
    impliedTeaBid,
    macaulayDuration: riskMetrics.macaulayDuration,
    modifiedDuration: riskMetrics.modifiedDuration,
    convexity: riskMetrics.convexity,
    dv01: riskMetrics.dv01,
    impliedTEM,
    impliedTNA,
    impliedTirSA,
    realTIR,
    usdOfficialTIR,
    accruedInterest,
    technicalValue,
    cleanPrice,
    parityPct,
    currentYieldPct,
    couponsPerYear,
    edgeBps,
    edgePerDuration,
    bidDepthMoney,
    askDepthMoney,
    tradedVolumeMoney,
    rateShocks,
    dualPayoff,
    straightPresentValue,
    embeddedOptionValuePV,
    embeddedOptionKind,
    projectedFlows,
    exCouponFlows,
    pendingPaymentFlows,
    paidTodayFlows,
    couponCutoff,
    quoteQuality,
    ...(bond.type === "CER" || bond.type === "DUAL_CER_TAMAR"
      ? { cerAnchoredUntil: cerSeriesLastPublishedDate(rem) }
      : {}),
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
  usdPriceBasis?: UsdPriceBasis;
  discountCurve?: DiscountCurveResolver;
  /** Calidad por ticker de cotización (ver buildQuoteQualityMap). */
  quoteQualityByTicker?: Record<string, QuoteQuality>;
  marketSession?: MarketSessionAR;
}): BondValuation[] {
  const {
    catalog,
    rem,
    globalScenario,
    overridesByTicker,
    quotes,
    priceMode,
    valuationDateISO,
    usdPriceBasis = "mep",
    discountCurve,
  } = params;

  const valuations = catalog.map((bond) => {
    const isUsd = bond.type === "HARD_DOLLAR" || bond.type === "BOPREAL";
    const quoteTicker = isUsd
      ? usdPriceBasis === "ccl"
        ? (bond.tickerCCL ?? bond.tickerMEP ?? bond.ticker)
        : (bond.tickerMEP ?? bond.ticker)
      : bond.ticker;
    return valuateBond({
      bond,
      rem,
      globalScenario,
      tickerOverride: overridesByTicker[bond.ticker],
      quote: quotes[quoteTicker] ?? null,
      priceMode,
      valuationDateISO,
      usdPriceBasis,
      discountCurve,
      quoteQuality: params.quoteQualityByTicker?.[quoteTicker],
      marketSession: params.marketSession,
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
