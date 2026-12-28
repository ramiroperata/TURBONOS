import { addArgBusinessDays, adjustFollowingBusinessDay } from "@/lib/calendarAR";
import { accrualFraction } from "@/lib/dayCount";
import { isValidTickerKey } from "@/lib/scenarioLimits";
import {
  couponTnaProblem,
  findDuplicateTickers,
  isValidIsoDate,
  validateBondCatalogItem,
  validateCorporateEntry,
  validateProvincialEntry,
} from "@/lib/catalogValidation";
import type {
  BaseCashFlow,
  BondCatalogItem,
  BondType,
  BondsCatalogFile,
  CorporateBondItem,
  MaturedBondsFile,
  CorporateBondsFile,
  DailySeriesPoint,
  EmbeddedPutOption,
  PrimaryAuctionCall,
  ProvincialBondItem,
} from "@/types/turbonos";

/**
 * Alta y mantenimiento del catálogo soberano (src/data/bonds_catalog.json).
 *
 * Funciones puras y determinísticas: no leen ni escriben archivos (eso lo hacen los
 * wrappers de scripts/). Convenciones del catálogo que se respetan:
 * - Flujos c/100 VNO; tasas y márgenes en decimal (couponTNA 0.295, spreadTNA 0.04).
 * - Las fechas de los flujos son las contractuales: los motores aplican Following al
 *   valuar (dcfEngine, maturityEngine, couponCutEngine). El builder calcula y devuelve
 *   las fechas de pago Following para mostrarlas.
 */

export const CATALOG_FAMILIES: readonly BondType[] = [
  "FIXED",
  "CER",
  "TAMAR",
  "DUAL_CER_TAMAR",
  "DUAL_TAMAR_DL",
  "DOLLAR_LINKED",
  "HARD_DOLLAR",
  "BOPREAL",
];

/** Lag oficial del CER y la TAMAR en días hábiles. */
export const CATALOG_INDEX_LAG_BDAYS = 10;

export type CatalogDayCount = "ACT/365" | "30/360";
export type CatalogFrequency = 1 | 2 | 4 | 12;

export interface CatalogAmortizationStep {
  date: string;
  /** Amortización c/100 VN (la suma del cronograma tiene que dar exactamente 100). */
  amount: number;
}

interface CatalogBondSpecBase {
  ticker: string;
  name: string;
  family: BondType;
  law?: "ARG" | "NY";
  currency?: BondCatalogItem["currency"];
  /** Especie en dólares MEP (ej. GD30D). */
  speciesD?: string;
  /** Especie en dólares cable (ej. GD30C). */
  speciesC?: string;
  subType?: string;
  indenture?: "2005" | "2016";
  issueDate: string;
  maturityDate: string;
  recordDateLagBdays?: number;
  recordDateLagCalendarDays?: number;
  /** CER base (CER, DUAL_CER_TAMAR). Si falta, se resuelve con options.cerSeries. */
  cerBase?: number;
  /** Margen sobre TAMAR en decimal, como el catálogo (0.04 = 4,00% TNA). */
  spreadTNA?: number;
  /** A3500 inicial (DUAL_TAMAR_DL). */
  fxBase?: number;
  embeddedPut?: EmbeddedPutOption;
  notes?: string;
}

export interface ZeroCouponSpec extends CatalogBondSpecBase {
  structure: "ZERO_COUPON";
  /** Pago final c/100 VN (en CER, en términos reales; en DL, en USD). Tiene prioridad sobre issueTem. */
  finalPaymentPer100VN?: number;
  /** TEM de emisión en % (2,35 = 2,35%): F = 100 · (1 + TEM)^(días / 30), con días 30/360 de emisión a vencimiento. */
  issueTem?: number;
}

export interface CouponScheduleSpec extends CatalogBondSpecBase {
  structure: "COUPON_SCHEDULE";
  /** Cupón anual en decimal, como couponTNA del catálogo (0.295 = 29,50%). */
  couponRateAnnual: number;
  frequencyPerYear: CatalogFrequency;
  dayCount: CatalogDayCount;
  /** Por defecto bullet: 100 al vencimiento. Cada fecha tiene que ser una fecha de cupón. */
  amortizationSchedule?: CatalogAmortizationStep[];
}

export interface ExplicitFlowsSpec extends CatalogBondSpecBase {
  structure: "EXPLICIT_FLOWS";
  dayCount?: CatalogDayCount;
  couponTNA?: number;
  residualPct?: number;
  /** Flujos tal como figuran en el prospecto, con los campos del catálogo. */
  flows: BaseCashFlow[];
}

export type CatalogBondSpec = ZeroCouponSpec | CouponScheduleSpec | ExplicitFlowsSpec;

export interface BuildBondOptions {
  /** Serie diaria CER (BCRA serie 30) para resolver cerBase cuando falta. */
  cerSeries?: DailySeriesPoint[] | Record<string, number>;
}

export interface BuiltBond {
  bond: BondCatalogItem;
  /** Fecha contractual → fecha de pago Following, por flujo. */
  paymentDates: Array<{ contractual: string; payment: string }>;
  /** Fecha usada para el CER base, cuando se resolvió con la serie. */
  cerBaseDate?: string;
  warnings: string[];
}

export type BuildBondResult = ({ ok: true } & BuiltBond) | { ok: false; errors: string[] };

const round = (v: number, d = 10) => Number(v.toFixed(d));

function isFamily(v: unknown): v is BondType {
  return typeof v === "string" && (CATALOG_FAMILIES as readonly string[]).includes(v);
}

function defaultCurrency(family: BondType): BondCatalogItem["currency"] {
  if (family === "DOLLAR_LINKED") return "USD_LINKED_ARS";
  if (family === "HARD_DOLLAR" || family === "BOPREAL") return "USD";
  return "ARS";
}

function defaultSubType(spec: CatalogBondSpec): string {
  const zero = spec.structure === "ZERO_COUPON";
  switch (spec.family) {
    case "FIXED":
      return zero ? "LECAP" : "BONTE";
    case "CER":
      return zero ? "LECER" : "BONCER_COUPON";
    case "TAMAR":
      return "LETAMAR";
    case "DOLLAR_LINKED":
      return zero ? "LELINK" : "BONO_DL";
    case "HARD_DOLLAR":
      return spec.law === "NY" ? "GLOBAL" : "BONAR";
    case "BOPREAL":
      return "BOPREAL";
    default:
      return spec.family;
  }
}

function addMonthsContractual(iso: string, months: number, anchorDay: number): string {
  const [y, m] = iso.split("-").map(Number);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const lastDay = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  const day = Math.min(anchorDay, lastDay);
  return `${ny}-${String(nm).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
}

/** Fechas de cupón contractuales (hacia atrás desde el vencimiento), posteriores a la emisión. */
export function couponDates(issueDate: string, maturityDate: string, frequencyPerYear: CatalogFrequency): string[] {
  const step = 12 / frequencyPerYear;
  const anchorDay = Number(maturityDate.slice(8, 10));
  const out: string[] = [];
  for (let k = 0; k < 2000; k++) {
    const d = addMonthsContractual(maturityDate, -k * step, anchorDay);
    if (d <= issueDate) break;
    out.push(d);
  }
  return out.reverse();
}

/** ON con cronograma: la entrada de catalog:add --target corporate cuando trae amortizationSchedule. */
export interface CorporateBondSpec extends Omit<CorporateBondItem, "residualPct" | "cashflows" | "dayCount"> {
  residualPct: number;
  dayCount: CatalogDayCount;
  /** Cuotas de capital pendientes; tienen que sumar exactamente residualPct. */
  amortizationSchedule: CatalogAmortizationStep[];
  /** Se listan los cupones con fecha contractual posterior a esta fecha. */
  cashflowsAfter: string;
  /**
   * Fechas de cupón del aviso de resultados, cuando no salen de contar hacia atrás desde el
   * vencimiento (primer cupón a 9 meses, último a 3). Pueden incluir las ya pagadas.
   */
  couponSchedule?: string[];
}

export function isCorporateBondSpec(raw: unknown): raw is CorporateBondSpec {
  return isRecord(raw) && Array.isArray(raw.amortizationSchedule);
}

/** Genera los flujos de la ON desde cupón, frecuencia y cuotas de capital, y la valida. */
export function buildCorporateBondItem(
  spec: CorporateBondSpec
): { ok: true; item: CorporateBondItem } | { ok: false; errors: string[] } {
  const { amortizationSchedule: schedule, cashflowsAfter, couponSchedule, ...header } = spec;
  const t = spec.ticker || "(sin ticker)";
  const errors = validateCorporateEntry(header);
  if (couponSchedule) {
    const ascending = couponSchedule.every((d, i) => isValidIsoDate(d) && (i === 0 || d > couponSchedule[i - 1]));
    if (!ascending || couponSchedule[couponSchedule.length - 1] !== spec.maturityDate) {
      errors.push(`${t}: couponSchedule tiene que ir en orden y terminar en el vencimiento.`);
    }
  }
  const freq = ([1, 2, 4, 12] as const).find((f) => f === spec.paymentsPerYear);
  if (freq === undefined) errors.push(`${t}: frecuencia inválida (1, 2, 4 o 12).`);
  if (spec.dayCount !== "30/360" && spec.dayCount !== "ACT/365") errors.push(`${t}: base inválida (ACT/365 o 30/360).`);
  if (spec.couponTnaPct > 0 && spec.couponTnaPct < 0.5) {
    errors.push(`${t}: couponTnaPct va en % (8.25 = 8,25%); ${spec.couponTnaPct} parece una fracción.`);
  }
  if (!isValidIsoDate(cashflowsAfter)) errors.push(`${t}: cashflowsAfter inválida (${String(cashflowsAfter)}).`);
  if (spec.issueDate !== undefined && !isValidIsoDate(spec.issueDate)) errors.push(`${t}: emisión inválida.`);
  if (errors.length > 0 || freq === undefined) return { ok: false, errors };

  const start = spec.issueDate !== undefined && spec.issueDate > cashflowsAfter ? spec.issueDate : cashflowsAfter;
  const allDates = couponSchedule ?? couponDates(spec.issueDate ?? start, spec.maturityDate, freq);
  const dates = couponSchedule ? couponSchedule.filter((d) => d > start) : couponDates(start, spec.maturityDate, freq);
  const amortByDate = new Map<string, number>();
  for (const step of schedule) {
    if (!dates.includes(step.date)) errors.push(`${t}: la amortización del ${step.date} no cae en una fecha de cupón pendiente.`);
    if (!(Number.isFinite(step.amount) && step.amount > 0)) errors.push(`${t}: amortización inválida el ${step.date}.`);
    if (amortByDate.has(step.date)) errors.push(`${t}: amortización repetida el ${step.date}.`);
    amortByDate.set(step.date, step.amount);
  }
  const sum = round(schedule.reduce((a, s) => a + s.amount, 0), 6);
  if (Math.abs(sum - spec.residualPct) > 1e-6) {
    errors.push(`${t}: las amortizaciones suman ${sum} y el residual es ${spec.residualPct}.`);
  }
  if (errors.length > 0) return { ok: false, errors };

  const anchorDay = Number(spec.maturityDate.slice(8, 10));
  let residual = spec.residualPct;
  const cashflows = dates.map((d, i): BaseCashFlow => {
    const regularStart = addMonthsContractual(d, -12 / freq, anchorDay);
    const accrualStart = allDates[allDates.indexOf(d) - 1] ?? spec.issueDate ?? regularStart;
    const interest = (spec.couponTnaPct / 100) * accrualFraction(spec.dayCount, accrualStart, d) * residual;
    const flow = familyFlow("HARD_DOLLAR", d, round(interest, 6), amortByDate.get(d) ?? 0, residual);
    residual = round(residual - (amortByDate.get(d) ?? 0), 6);
    // Solo el primer flujo listado necesita la marca: los demás devengan desde el anterior.
    return i === 0 && accrualStart !== regularStart ? { ...flow, accrualStart } : flow;
  });
  const item: CorporateBondItem = { ...header, cashflows };
  const integrity = validateCorporateEntry(item);
  return integrity.length > 0 ? { ok: false, errors: integrity } : { ok: true, item };
}

function cerLookup(series: BuildBondOptions["cerSeries"], date: string): number | null {
  if (!series) return null;
  if (Array.isArray(series)) {
    const p = series.find((x) => x.date === date);
    return p && p.value > 0 ? p.value : null;
  }
  const v = series[date];
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
}

/** Fecha del CER base: emisión − 10 días hábiles AR. */
export function cerBaseDateFor(issueDate: string): string {
  return addArgBusinessDays(issueDate, -CATALOG_INDEX_LAG_BDAYS);
}

function validateSpec(spec: CatalogBondSpec): string[] {
  const errors: string[] = [];
  const t = spec.ticker?.trim() || "(sin ticker)";
  if (!spec.ticker || !isValidTickerKey(spec.ticker)) {
    errors.push(`${t}: ticker inválido o pendiente (mayúsculas y números, ej. S30J7). Completalo con el ticker asignado.`);
  }
  for (const sp of [spec.speciesD, spec.speciesC]) {
    if (sp !== undefined && !isValidTickerKey(sp)) errors.push(`${t}: especie inválida (${sp}).`);
  }
  if (!spec.name || spec.name.trim().length === 0) errors.push(`${t}: falta el nombre.`);
  if (!isFamily(spec.family)) errors.push(`${t}: familia inválida (${String(spec.family)}).`);
  if (!isValidIsoDate(spec.issueDate)) errors.push(`${t}: fecha de emisión inválida (${spec.issueDate}).`);
  if (!isValidIsoDate(spec.maturityDate)) errors.push(`${t}: fecha de vencimiento inválida (${spec.maturityDate}).`);
  if (isValidIsoDate(spec.issueDate) && isValidIsoDate(spec.maturityDate) && spec.maturityDate <= spec.issueDate) {
    errors.push(`${t}: el vencimiento (${spec.maturityDate}) tiene que ser posterior a la emisión (${spec.issueDate}).`);
  }
  if (spec.spreadTNA !== undefined && !(Number.isFinite(spec.spreadTNA) && Math.abs(spec.spreadTNA) < 1)) {
    errors.push(`${t}: spreadTNA va en decimal como en el catálogo (0.04 = 4,00% TNA).`);
  }
  if (spec.cerBase !== undefined && !(Number.isFinite(spec.cerBase) && spec.cerBase > 0)) {
    errors.push(`${t}: cerBase tiene que ser positivo.`);
  }
  if (spec.structure === "ZERO_COUPON") {
    const f = spec.finalPaymentPer100VN;
    if (f !== undefined && !(Number.isFinite(f) && f > 0)) errors.push(`${t}: pago final c/100 VN inválido.`);
    if (f === undefined && spec.issueTem !== undefined) {
      if (!(Number.isFinite(spec.issueTem) && spec.issueTem > 0)) errors.push(`${t}: TEM de emisión inválida.`);
      else if (spec.issueTem < 0.2) {
        errors.push(`${t}: la TEM va en % (2,35 = 2,35%); ${spec.issueTem} parece una fracción.`);
      } else if (spec.issueTem > 20) errors.push(`${t}: TEM de emisión fuera de rango (${spec.issueTem}%).`);
    }
    if (f === undefined && spec.issueTem === undefined && spec.family === "FIXED") {
      errors.push(`${t}: una LECAP necesita finalPaymentPer100VN o issueTem (TEM de corte de la licitación).`);
    }
  } else if (spec.structure === "COUPON_SCHEDULE") {
    const p = couponTnaProblem(spec.couponRateAnnual, "couponRateAnnual");
    if (p) errors.push(`${t}: ${p}`);
    if (![1, 2, 4, 12].includes(spec.frequencyPerYear)) errors.push(`${t}: frecuencia inválida (1, 2, 4 o 12).`);
    if (spec.dayCount !== "ACT/365" && spec.dayCount !== "30/360") errors.push(`${t}: base inválida (ACT/365 o 30/360).`);
    if (spec.family === "TAMAR" || spec.family === "DUAL_CER_TAMAR" || spec.family === "DUAL_TAMAR_DL") {
      errors.push(`${t}: ${spec.family} paga cupón variable u opción: usá ZERO_COUPON o EXPLICIT_FLOWS.`);
    }
  } else if (spec.structure === "EXPLICIT_FLOWS") {
    if (!Array.isArray(spec.flows) || spec.flows.length === 0) errors.push(`${t}: faltan los flujos.`);
    if (spec.couponTNA !== undefined) {
      const p = couponTnaProblem(spec.couponTNA);
      if (p) errors.push(`${t}: ${p}`);
    }
  } else {
    errors.push(`${t}: estructura inválida (ZERO_COUPON, COUPON_SCHEDULE o EXPLICIT_FLOWS).`);
  }
  return errors;
}

/** Flujo c/100 VN en los campos que usa cada familia. */
function familyFlow(
  family: BondType,
  date: string,
  interest: number,
  amortization: number,
  residualBefore?: number
): BaseCashFlow {
  const i = round(interest);
  const a = round(amortization);
  const total = round(i + a);
  switch (family) {
    case "CER":
      return { date, realInterest: i, realAmortization: a, realAmount: total };
    case "DOLLAR_LINKED":
      return i === 0 ? { date, usdAmount: a } : { date, usdInterest: i, usdAmortization: a, usdAmount: total };
    case "TAMAR":
      return { date, amortization: a, isVariableCoupon: true };
    case "DUAL_CER_TAMAR":
    case "DUAL_TAMAR_DL":
      return { date, amortization: a, isDualOption: true };
    case "HARD_DOLLAR":
    case "BOPREAL":
      return residualBefore !== undefined
        ? { date, interest: i, amortization: a, amount: total, residualBefore: round(residualBefore) }
        : { date, interest: i, amortization: a, amount: total };
    default:
      return { date, interest: i, amortization: a, amount: total };
  }
}

function buildFlows(spec: CatalogBondSpec): { flows: BaseCashFlow[]; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const t = spec.ticker;
  if (spec.structure === "EXPLICIT_FLOWS") {
    return { flows: spec.flows.map((f) => ({ ...f })), errors, warnings };
  }
  if (spec.structure === "ZERO_COUPON") {
    let finalPayment: number;
    if (spec.finalPaymentPer100VN !== undefined) {
      finalPayment = spec.finalPaymentPer100VN;
      if (spec.issueTem !== undefined) warnings.push(`${t}: se usa el pago final cargado; issueTem se ignora.`);
    } else if (spec.issueTem !== undefined) {
      const days = Math.round(accrualFraction("30/360", spec.issueDate, spec.maturityDate) * 360);
      finalPayment = round(100 * Math.pow(1 + spec.issueTem / 100, days / 30), 4);
      warnings.push(`${t}: pago final ${finalPayment} calculado con TEM ${spec.issueTem}% y ${days} días (30/360).`);
    } else {
      finalPayment = 100;
    }
    const interest = spec.family === "FIXED" ? finalPayment - 100 : 0;
    const amort = spec.family === "FIXED" ? 100 : finalPayment;
    const residual = spec.family === "HARD_DOLLAR" || spec.family === "BOPREAL" ? 100 : undefined;
    return { flows: [familyFlow(spec.family, spec.maturityDate, interest, amort, residual)], errors, warnings };
  }

  // COUPON_SCHEDULE
  const dates = couponDates(spec.issueDate, spec.maturityDate, spec.frequencyPerYear);
  const schedule = spec.amortizationSchedule ?? [{ date: spec.maturityDate, amount: 100 }];
  const amortByDate = new Map<string, number>();
  for (const step of schedule) {
    if (!isValidIsoDate(step.date)) errors.push(`${t}: fecha de amortización inválida (${step.date}).`);
    else if (!dates.includes(step.date)) {
      errors.push(`${t}: la amortización del ${step.date} no cae en una fecha de cupón.`);
    }
    if (!(Number.isFinite(step.amount) && step.amount >= 0)) errors.push(`${t}: amortización negativa el ${step.date}.`);
    if (amortByDate.has(step.date)) errors.push(`${t}: amortización repetida el ${step.date}.`);
    amortByDate.set(step.date, step.amount);
  }
  const sum = schedule.reduce((a, s) => a + s.amount, 0);
  if (Math.abs(sum - 100) > 1e-9) errors.push(`${t}: las amortizaciones suman ${round(sum, 6)} y tienen que sumar exactamente 100.`);
  if (errors.length > 0) return { flows: [], errors, warnings };

  const withResidual = spec.family === "HARD_DOLLAR" || spec.family === "BOPREAL";
  let residual = 100;
  let prev = spec.issueDate;
  const flows: BaseCashFlow[] = [];
  for (const d of dates) {
    const interest = spec.couponRateAnnual * accrualFraction(spec.dayCount, prev, d) * residual;
    const amort = amortByDate.get(d) ?? 0;
    flows.push(familyFlow(spec.family, d, interest, amort, withResidual ? residual : undefined));
    residual -= amort;
    prev = d;
  }
  const first = dates[0];
  const regular = addMonthsContractual(first, -12 / spec.frequencyPerYear, Number(spec.maturityDate.slice(8, 10)));
  if (regular !== spec.issueDate) warnings.push(`${t}: primer cupón irregular (devenga desde la emisión ${spec.issueDate}).`);
  return { flows, errors, warnings };
}

/**
 * Genera el BondCatalogItem con la misma forma y orden de campos que bonds_catalog.json
 * y lo valida con las reglas de integridad del catálogo.
 */
export function buildBondCatalogItem(spec: CatalogBondSpec, options: BuildBondOptions = {}): BuildBondResult {
  const specErrors = validateSpec(spec);
  if (specErrors.length > 0) return { ok: false, errors: specErrors };
  const t = spec.ticker;
  const warnings: string[] = [];

  let cerBase = spec.cerBase;
  let cerBaseDate: string | undefined;
  const needsCer = spec.family === "CER" || spec.family === "DUAL_CER_TAMAR";
  if (needsCer && cerBase === undefined) {
    cerBaseDate = cerBaseDateFor(spec.issueDate);
    const v = cerLookup(options.cerSeries, cerBaseDate);
    if (v === null) {
      return {
        ok: false,
        errors: [
          options.cerSeries
            ? `${t}: la serie CER no trae el dato del ${cerBaseDate} (emisión − 10 hábiles). Cargá cerBase del prospecto.`
            : `${t}: falta cerBase. Cargalo del prospecto o pasá la serie CER (--fetch-cer) para usar CER(${cerBaseDate}).`,
        ],
      };
    }
    cerBase = v;
    warnings.push(`${t}: cerBase ${v} = CER BCRA del ${cerBaseDate} (emisión − 10 hábiles).`);
  }
  if ((spec.family === "TAMAR" || spec.family === "DUAL_CER_TAMAR" || spec.family === "DUAL_TAMAR_DL") && spec.spreadTNA === undefined) {
    return { ok: false, errors: [`${t}: falta spreadTNA (margen sobre TAMAR en decimal; 0 si no tiene).`] };
  }
  if (spec.family === "DUAL_TAMAR_DL" && !(spec.fxBase !== undefined && spec.fxBase > 0)) {
    return { ok: false, errors: [`${t}: falta fxBase (A3500 inicial del prospecto).`] };
  }

  const { flows, errors, warnings: flowWarnings } = buildFlows(spec);
  if (errors.length > 0) return { ok: false, errors };
  warnings.push(...flowWarnings);

  const isUsd = spec.family === "HARD_DOLLAR" || spec.family === "BOPREAL";
  const dayCount =
    spec.structure === "COUPON_SCHEDULE"
      ? spec.dayCount
      : spec.structure === "EXPLICIT_FLOWS" && spec.dayCount
        ? spec.dayCount
        : spec.family === "TAMAR" || spec.family.startsWith("DUAL") || isUsd
          ? "30/360"
          : "ACT/365";
  const couponTNA =
    spec.structure === "COUPON_SCHEDULE" ? spec.couponRateAnnual : spec.structure === "EXPLICIT_FLOWS" ? spec.couponTNA : undefined;
  const residualPct = isUsd ? (spec.structure === "EXPLICIT_FLOWS" ? (spec.residualPct ?? 100) : 100) : undefined;

  // Orden de campos igual al del catálogo existente.
  const bond: BondCatalogItem = {
    ticker: t,
    ...(spec.speciesD ? { tickerMEP: spec.speciesD } : {}),
    ...(spec.speciesC ? { tickerCCL: spec.speciesC } : {}),
    name: spec.name.trim(),
    type: spec.family,
    subType: spec.subType ?? defaultSubType(spec),
    currency: spec.currency ?? defaultCurrency(spec.family),
    law: spec.law ?? "ARG",
    ...(spec.indenture ? { indenture: spec.indenture } : {}),
    issueDate: spec.issueDate,
    maturityDate: spec.maturityDate,
    ...(spec.spreadTNA !== undefined ? { spreadTNA: spec.spreadTNA } : {}),
    ...(spec.family === "TAMAR" ? { compounding: "MONTHLY_TEM_CAPITALIZED" } : {}),
    ...(cerBase !== undefined && needsCer ? { cerBase, cerLagBusinessDays: CATALOG_INDEX_LAG_BDAYS } : {}),
    ...(couponTNA !== undefined && couponTNA > 0 ? { couponTNA } : {}),
    ...(residualPct !== undefined ? { residualPct } : {}),
    ...(spec.family === "DOLLAR_LINKED" ? { fxReference: "BCRA_A3500" } : {}),
    ...(spec.family === "DUAL_TAMAR_DL" && spec.fxBase !== undefined ? { fxBase: spec.fxBase } : {}),
    dayCount,
    priceUnit: 100,
    ...(spec.notes ? { notes: spec.notes } : {}),
    ...(spec.family === "TAMAR" || spec.family.startsWith("DUAL")
      ? { tamarLagBusinessDays: CATALOG_INDEX_LAG_BDAYS }
      : {}),
    ...(spec.recordDateLagBdays !== undefined ? { recordDateLagBdays: spec.recordDateLagBdays } : {}),
    ...(spec.recordDateLagCalendarDays !== undefined ? { recordDateLagCalendarDays: spec.recordDateLagCalendarDays } : {}),
    cashflows: flows,
    ...(spec.embeddedPut ? { embeddedPut: spec.embeddedPut } : {}),
  };

  const integrity = validateBondCatalogItem(bond);
  if (integrity.length > 0) return { ok: false, errors: integrity };

  return {
    ok: true,
    bond,
    paymentDates: bond.cashflows.map((cf) => ({ contractual: cf.date, payment: adjustFollowingBusinessDay(cf.date) })),
    ...(cerBaseDate ? { cerBaseDate } : {}),
    warnings,
  };
}

// ─── Puente con "Próxima licitación" (PR #15) ────────────────────────────────

/**
 * Emisiones nuevas de un llamado de licitación → specs para dar de alta tras el
 * resultado. Las reaperturas se ignoran (ya están en el catálogo). El ticker sale del
 * nombre del ítem si ya es un ticker (ej. "S30J7"); si no, queda vacío y el alta lo
 * rechaza hasta que se complete con el ticker asignado. En una LECAP sin pago final
 * hay que cargar el pago final o la TEM de corte (issueTem): nunca se inventa.
 */
export function specsFromPrimaryAuctionCall(call: PrimaryAuctionCall): CatalogBondSpec[] {
  const out: CatalogBondSpec[] = [];
  for (const item of call.items) {
    if (item.mode !== "NEW_ISSUE") continue;
    const label = item.label.trim();
    const maybeTicker = label.toUpperCase();
    const ticker = isValidTickerKey(maybeTicker) && /\d/.test(maybeTicker) ? maybeTicker : "";
    const spec: ZeroCouponSpec = {
      ticker,
      name: label,
      family: item.family,
      law: "ARG",
      issueDate: call.settlementDate,
      maturityDate: item.maturityDate ?? "",
      structure: "ZERO_COUPON",
      ...(item.finalPaymentPer100VN !== undefined
        ? { finalPaymentPer100VN: item.finalPaymentPer100VN }
        : item.family === "FIXED"
          ? {}
          : { finalPaymentPer100VN: 100 }),
      ...(item.family === "CER" && item.cerBase !== undefined ? { cerBase: item.cerBase } : {}),
      ...(item.family === "TAMAR" ? { spreadTNA: round((item.tamarSpreadTNA ?? 0) / 100, 8) } : {}),
      notes: `Alta desde la licitación "${call.title}" del ${call.auctionDate} (liquidación ${call.settlementDate}).`,
    };
    out.push(spec);
  }
  return out;
}

// ─── Upsert, depuración y plantilla ──────────────────────────────────────────

export interface UpsertResult {
  catalog: BondsCatalogFile;
  added: string[];
  updated: string[];
  skipped: string[];
  /** Motivo de cada ticker salteado. */
  messages: string[];
}

function tickersOf(b: { ticker: string; tickerMEP?: string; tickerCCL?: string }): string[] {
  return [b.ticker, b.tickerMEP, b.tickerCCL].filter((x): x is string => typeof x === "string" && x.length > 0);
}

function withMetadata(catalog: BondsCatalogFile, bonds: BondCatalogItem[], cutDate?: string): BondsCatalogFile {
  if (!catalog._metadata) return { bonds };
  const meta: Record<string, unknown> = { ...catalog._metadata };
  if (cutDate !== undefined && "asOfDate" in meta) meta.asOfDate = cutDate;
  if ("totalBonds" in meta) meta.totalBonds = bonds.length;
  return { _metadata: meta, bonds };
}

/** Posición de inserción: dentro del bloque de su familia, después del último con vencimiento ≤. */
function insertionIndex(bonds: BondCatalogItem[], nb: BondCatalogItem): number {
  const famRank = (t: BondType) => CATALOG_FAMILIES.indexOf(t);
  const myRank = famRank(nb.type);
  let lastSameFamily = -1;
  let lastSameFamilyBefore = -1;
  let lastLowerFamily = -1;
  bonds.forEach((b, i) => {
    if (b.type === nb.type) {
      lastSameFamily = i;
      if (b.maturityDate <= nb.maturityDate) lastSameFamilyBefore = i;
    } else if (famRank(b.type) < myRank) lastLowerFamily = i;
  });
  if (lastSameFamilyBefore >= 0) return lastSameFamilyBefore + 1;
  if (lastSameFamily >= 0) return bonds.findIndex((b) => b.type === nb.type);
  return lastLowerFamily + 1;
}

/**
 * Suma bonos al catálogo sin reordenar los existentes (diffs limpios): cada alta va en
 * el bloque de su familia según vencimiento. Un ticker (o especie D/C) que ya existe se
 * saltea salvo `force`, que reemplaza el bono en su lugar.
 */
export function upsertBondsIntoCatalog(
  catalog: BondsCatalogFile,
  newBonds: BondCatalogItem[],
  options: { force?: boolean; cutDate?: string } = {}
): UpsertResult {
  const bonds = catalog.bonds.map((b) => b);
  const added: string[] = [];
  const updated: string[] = [];
  const skipped: string[] = [];
  const messages: string[] = [];
  for (const nb of newBonds) {
    const sameIdx = bonds.findIndex((b) => b.ticker === nb.ticker);
    const clash = bonds.find((b, i) => i !== sameIdx && tickersOf(b).some((tk) => tickersOf(nb).includes(tk)));
    if (clash) {
      skipped.push(nb.ticker);
      messages.push(`${nb.ticker}: choca con ${clash.ticker} (ticker o especie D/C repetida).`);
      continue;
    }
    if (sameIdx >= 0) {
      if (!options.force) {
        skipped.push(nb.ticker);
        messages.push(`${nb.ticker}: ya está en el catálogo (usá --force para reemplazarlo).`);
        continue;
      }
      bonds[sameIdx] = nb;
      updated.push(nb.ticker);
      continue;
    }
    bonds.splice(insertionIndex(bonds, nb), 0, nb);
    added.push(nb.ticker);
  }
  return { catalog: withMetadata(catalog, bonds, options.cutDate), added, updated, skipped, messages };
}

/** Upsert para provinciales y ONs (lista simple): las altas van al final, en orden de llegada. */
export function upsertSimpleEntries<T extends ProvincialBondItem | CorporateBondItem>(
  entries: T[],
  newEntries: T[],
  options: { force?: boolean; otherCatalogs?: Array<Array<{ ticker: string; tickerMEP?: string; tickerCCL?: string }>> } = {}
): { entries: T[]; added: string[]; updated: string[]; skipped: string[]; messages: string[] } {
  const out = entries.map((e) => e);
  const added: string[] = [];
  const updated: string[] = [];
  const skipped: string[] = [];
  const messages: string[] = [];
  for (const ne of newEntries) {
    const errs = "province" in ne ? validateProvincialEntry(ne) : validateCorporateEntry(ne as CorporateBondItem);
    if (errs.length > 0) {
      skipped.push(ne.ticker);
      messages.push(...errs);
      continue;
    }
    const idx = out.findIndex((e) => e.ticker === ne.ticker);
    const external = findDuplicateTickers([[ne], ...(options.otherCatalogs ?? [])]);
    if (external.length > 0) {
      skipped.push(ne.ticker);
      messages.push(`${ne.ticker}: choca con otro catálogo (${external.join(", ")}).`);
      continue;
    }
    if (idx >= 0) {
      if (!options.force) {
        skipped.push(ne.ticker);
        messages.push(`${ne.ticker}: ya está en el catálogo (usá --force para reemplazarlo).`);
        continue;
      }
      out[idx] = ne;
      updated.push(ne.ticker);
      continue;
    }
    out.push(ne);
    added.push(ne.ticker);
  }
  return { entries: out, added, updated, skipped, messages };
}

/** Último pago (Following) del bono. */
function lastPaymentDate(b: BondCatalogItem): string {
  const last = b.cashflows[b.cashflows.length - 1]?.date ?? b.maturityDate;
  return adjustFollowingBusinessDay(last);
}

/**
 * Saca los bonos cuyo último pago (Following) fue hace más de `graceDays` días corridos
 * respecto de `referenceDate`. Justo en el borde (= graceDays) se conservan.
 * Los devuelve enteros: van a matured_bonds.json, de donde Cartera saca lo que pagaron.
 */
export function pruneExpiredBonds(
  catalog: BondsCatalogFile,
  referenceDate: string,
  graceDays = 30
): { catalog: BondsCatalogFile; pruned: BondCatalogItem[] } {
  const pruned: BondCatalogItem[] = [];
  const keep = catalog.bonds.filter((b) => {
    const age = daysBetween(lastPaymentDate(b), referenceDate);
    if (age > graceDays) {
      pruned.push(b);
      return false;
    }
    return true;
  });
  return { catalog: withMetadata(catalog, keep), pruned };
}

export const MISSING_TICKERS_TEMPLATE_VERSION = 1;

export interface MissingTickersTemplate {
  templateVersion: number;
  instrucciones: string[];
  target: "sovereign";
  bonds: Array<{
    ticker: string;
    name: string;
    family: string;
    law: "ARG";
    issueDate: string;
    maturityDate: string;
    structure: "ZERO_COUPON";
    finalPaymentPer100VN: null;
  }>;
}

/**
 * Plantilla para dar de alta los tickers sin catalogar que detecta catalogAuditEngine.
 * Solo trae el ticker: el resto queda vacío para completarlo con el prospecto
 * (el alta rechaza campos vacíos, así nada se carga con datos inventados).
 */
export function buildMissingTickersTemplate(missingTickers: Array<string | { ticker: string }>): MissingTickersTemplate {
  const tickers = [
    ...new Set(
      missingTickers
        .map((x) => (typeof x === "string" ? x : x.ticker).trim().toUpperCase())
        .filter((x) => isValidTickerKey(x))
    ),
  ].sort();
  return {
    templateVersion: MISSING_TICKERS_TEMPLATE_VERSION,
    instrucciones: [
      "Completá cada bono con el prospecto: nombre, familia (FIXED, CER, TAMAR, DUAL_CER_TAMAR, DUAL_TAMAR_DL, DOLLAR_LINKED, HARD_DOLLAR o BOPREAL), emisión y vencimiento (YYYY-MM-DD).",
      "Cero cupón: finalPaymentPer100VN (o issueTem en %, ej. 2.35). Con cupones: structure COUPON_SCHEDULE con couponRateAnnual (decimal), frequencyPerYear, dayCount y amortizationSchedule (suma 100).",
      "Después: npm run catalog:add -- --file <este-archivo.json> --dry-run",
    ],
    target: "sovereign",
    bonds: tickers.map((ticker) => ({
      ticker,
      name: "",
      family: "",
      law: "ARG",
      issueDate: "",
      maturityDate: "",
      structure: "ZERO_COUPON",
      finalPaymentPer100VN: null,
    })),
  };
}

// ─── Lectura de archivos de alta (spec, lista de specs, plantilla o llamado) ──

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const optNum = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const optStr = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

function parseFlows(v: unknown): BaseCashFlow[] {
  if (!Array.isArray(v)) return [];
  const numKeys = [
    "interest",
    "amortization",
    "amount",
    "realInterest",
    "realAmortization",
    "realAmount",
    "usdAmount",
    "usdInterest",
    "usdAmortization",
    "residualBefore",
  ] as const;
  return v.filter(isRecord).map((r) => {
    const f: BaseCashFlow = { date: str(r.date) };
    for (const k of numKeys) {
      const n = optNum(r[k]);
      if (n !== undefined) f[k] = n;
    }
    if (r.isVariableCoupon === true) f.isVariableCoupon = true;
    if (r.isDualOption === true) f.isDualOption = true;
    return f;
  });
}

/** Objeto JSON → CatalogBondSpec (sin validar montos: eso lo hace buildBondCatalogItem). */
export function parseCatalogBondSpec(raw: unknown): { ok: true; spec: CatalogBondSpec } | { ok: false; error: string } {
  if (!isRecord(raw)) return { ok: false, error: "Cada bono tiene que ser un objeto JSON." };
  const family = str(raw.family) as BondType;
  const lawRaw = str(raw.law);
  const currencyRaw = str(raw.currency);
  const base: CatalogBondSpecBase = {
    ticker: str(raw.ticker).toUpperCase(),
    name: str(raw.name),
    family,
    issueDate: str(raw.issueDate),
    maturityDate: str(raw.maturityDate),
    ...(lawRaw === "NY" || lawRaw === "ARG" ? { law: lawRaw } : {}),
    ...(currencyRaw === "ARS" || currencyRaw === "USD" || currencyRaw === "USD_LINKED_ARS" ? { currency: currencyRaw } : {}),
    ...(optStr(raw.speciesD) ? { speciesD: optStr(raw.speciesD)?.toUpperCase() } : {}),
    ...(optStr(raw.speciesC) ? { speciesC: optStr(raw.speciesC)?.toUpperCase() } : {}),
    ...(optStr(raw.subType) ? { subType: optStr(raw.subType) } : {}),
    ...(raw.indenture === "2005" || raw.indenture === "2016" ? { indenture: raw.indenture } : {}),
    ...(optNum(raw.recordDateLagBdays) !== undefined ? { recordDateLagBdays: optNum(raw.recordDateLagBdays) } : {}),
    ...(optNum(raw.recordDateLagCalendarDays) !== undefined
      ? { recordDateLagCalendarDays: optNum(raw.recordDateLagCalendarDays) }
      : {}),
    ...(optNum(raw.cerBase) !== undefined ? { cerBase: optNum(raw.cerBase) } : {}),
    ...(optNum(raw.spreadTNA) !== undefined ? { spreadTNA: optNum(raw.spreadTNA) } : {}),
    ...(optNum(raw.fxBase) !== undefined ? { fxBase: optNum(raw.fxBase) } : {}),
    ...(optStr(raw.notes) ? { notes: optStr(raw.notes) } : {}),
  };
  if (isRecord(raw.embeddedPut) && isValidIsoDate(raw.embeddedPut.date) && optNum(raw.embeddedPut.strikePrice) !== undefined) {
    base.embeddedPut = {
      date: raw.embeddedPut.date,
      strikePrice: optNum(raw.embeddedPut.strikePrice) ?? 100,
      ...(optStr(raw.embeddedPut.description) ? { description: optStr(raw.embeddedPut.description) } : {}),
    };
  }
  const structure = str(raw.structure) || "ZERO_COUPON";
  if (structure === "ZERO_COUPON") {
    return {
      ok: true,
      spec: {
        ...base,
        structure,
        ...(optNum(raw.finalPaymentPer100VN) !== undefined ? { finalPaymentPer100VN: optNum(raw.finalPaymentPer100VN) } : {}),
        ...(optNum(raw.issueTem) !== undefined ? { issueTem: optNum(raw.issueTem) } : {}),
      },
    };
  }
  if (structure === "COUPON_SCHEDULE") {
    const freq = optNum(raw.frequencyPerYear);
    const dc = str(raw.dayCount);
    const schedule = Array.isArray(raw.amortizationSchedule)
      ? raw.amortizationSchedule.filter(isRecord).map((s) => ({ date: str(s.date), amount: optNum(s.amount) ?? Number.NaN }))
      : undefined;
    return {
      ok: true,
      spec: {
        ...base,
        structure,
        couponRateAnnual: optNum(raw.couponRateAnnual) ?? Number.NaN,
        frequencyPerYear: (freq === 1 || freq === 2 || freq === 4 || freq === 12 ? freq : 0) as CatalogFrequency,
        dayCount: (dc === "ACT/365" || dc === "30/360" ? dc : "") as CatalogDayCount,
        ...(schedule ? { amortizationSchedule: schedule } : {}),
      },
    };
  }
  if (structure === "EXPLICIT_FLOWS") {
    const dc = str(raw.dayCount);
    return {
      ok: true,
      spec: {
        ...base,
        structure,
        flows: parseFlows(raw.flows),
        ...(dc === "ACT/365" || dc === "30/360" ? { dayCount: dc } : {}),
        ...(optNum(raw.couponTNA) !== undefined ? { couponTNA: optNum(raw.couponTNA) } : {}),
        ...(optNum(raw.residualPct) !== undefined ? { residualPct: optNum(raw.residualPct) } : {}),
      },
    };
  }
  return { ok: false, error: `${base.ticker || "(sin ticker)"}: estructura inválida (${structure}).` };
}

export function isPrimaryAuctionCallLike(raw: unknown): boolean {
  return isRecord(raw) && raw.schemaVersion === 1 && Array.isArray(raw.items) && typeof raw.auctionDate === "string";
}

// ─── Serialización con el mismo formato que los archivos de src/data/ ────────

/** Suma al archivo de vencidos los que salieron del catálogo, sin repetir. */
export function archiveMatured(file: MaturedBondsFile, removed: readonly BondCatalogItem[]): MaturedBondsFile {
  const known = new Set(file.bonds.map((b) => b.ticker));
  return { ...file, bonds: [...file.bonds, ...removed.filter((b) => !known.has(b.ticker))] };
}

/** bonds_catalog.json y provinciales_catalog.json: JSON con 2 espacios y salto final. */
export function serializeCatalogJson(value: BondsCatalogFile | MaturedBondsFile | ProvincialBondItem[]): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function inlineObject(o: object): string {
  // couponTnaPct se escribe siempre con decimal (9.0), como en el archivo.
  const lit = (k: string, v: unknown) =>
    k === "couponTnaPct" && typeof v === "number" && Number.isInteger(v) ? `${v}.0` : JSON.stringify(v);
  // El cronograma va un flujo por línea para que los diffs se lean.
  const flows = (v: unknown[]) => `[\n${v.map((f) => `        ${JSON.stringify(f)}`).join(",\n")}\n      ]`;
  const parts = Object.entries(o).map(
    ([k, v]) => `${JSON.stringify(k)}: ${k === "cashflows" && Array.isArray(v) ? flows(v) : lit(k, v)}`
  );
  return `{ ${parts.join(", ")} }`;
}

/** corporate_bonds_catalog.json: metadata expandida, una ON por línea y su cronograma debajo. */
export function serializeCorporateCatalog(file: CorporateBondsFile): string {
  const meta = file._metadata
    ? `  "_metadata": ${JSON.stringify(file._metadata, null, 2).replace(/\n/g, "\n  ")},\n`
    : "";
  const bonds = file.bonds.map((b) => `    ${inlineObject(b)}`).join(",\n");
  const retired = file.retired
    ? `,\n  "retired": [\n${file.retired.map((r) => `    ${inlineObject(r)}`).join(",\n")}\n  ]`
    : "";
  return `{\n${meta}  "bonds": [\n${bonds}\n  ]${retired}\n}\n`;
}
