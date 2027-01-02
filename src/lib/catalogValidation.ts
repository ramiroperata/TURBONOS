import { resolveRecordDateLag } from "@/engine/couponCutEngine";
import { corporateToBondCatalogItem } from "@/lib/corporateBonds";
import { accrualFraction } from "@/lib/dayCount";
import { isValidIsoDate } from "@/lib/isoDate";
import type {
  BaseCashFlow,
  BondCatalogItem,
  CorporateBondItem,
  MaturedBondsFile,
  ProvincialBondItem,
  RetiredCorporateBond,
} from "@/types/turbonos";

/**
 * Reglas de integridad de los catálogos de src/data/ (soberanos, provinciales y ONs).
 * Son las mismas que verifica src/engine/__tests__/catalogIntegrity.test.ts, expresadas
 * como funciones puras que devuelven mensajes: las usan el test, el alta de bonos
 * (catalogBuilder) y `npm run catalog:validate`.
 */

export { isValidIsoDate };

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

/** Amortización contractual del flujo en la unidad del bono (VN real en CER, USD en DL). */
export function amortizationOf(bond: Pick<BondCatalogItem, "type">, cf: BaseCashFlow): number {
  if (bond.type === "CER") return cf.realAmortization ?? 0;
  if (bond.type === "DOLLAR_LINKED") return cf.usdAmortization ?? cf.usdAmount ?? 0;
  return cf.amortization ?? 0;
}

/**
 * Techo defensivo de couponTNA (decimal, exclusivo): 1 = 100% TNA. El catálogo más alto hoy
 * es TY30P 0.295. Atrapa el error típico de cargar el cupón en % (5) como issueTem, en vez
 * de en decimal (0.05).
 */
export const COUPON_TNA_MAX = 1;

/** Problema de un cupón anual en decimal (couponTNA / couponRateAnnual), o null si es válido. */
export function couponTnaProblem(v: unknown, field = "couponTNA"): string | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return `${field} no es un número.`;
  if (v < 0) return `${field} = ${v} es negativo.`;
  if (v >= COUPON_TNA_MAX) {
    return `${field} = ${v} va en decimal (0.05 = 5,00% TNA); ${v} parece un porcentaje (como issueTem).`;
  }
  return null;
}

/** Problemas de un bono soberano (vacío = íntegro). */
export function validateBondCatalogItem(bond: BondCatalogItem): string[] {
  const errors: string[] = [];
  const t = bond.ticker || "(sin ticker)";
  if (!bond.ticker || !/^[A-Z0-9]{2,12}$/.test(bond.ticker)) errors.push(`${t}: ticker inválido.`);
  if (!bond.name || bond.name.trim().length === 0) errors.push(`${t}: falta el nombre.`);
  if (!(bond.priceUnit > 0)) errors.push(`${t}: priceUnit tiene que ser positivo.`);

  // Fechas
  if (!isValidIsoDate(bond.maturityDate)) errors.push(`${t}: vencimiento inválido (${bond.maturityDate}).`);
  if (bond.issueDate !== undefined) {
    if (!isValidIsoDate(bond.issueDate)) errors.push(`${t}: emisión inválida (${bond.issueDate}).`);
    else if (isValidIsoDate(bond.maturityDate) && bond.maturityDate <= bond.issueDate) {
      errors.push(`${t}: el vencimiento (${bond.maturityDate}) tiene que ser posterior a la emisión (${bond.issueDate}).`);
    }
  }
  if (!Array.isArray(bond.cashflows) || bond.cashflows.length === 0) {
    errors.push(`${t}: no tiene flujos.`);
    return errors;
  }
  for (const cf of bond.cashflows) {
    if (!isValidIsoDate(cf.date)) errors.push(`${t}: fecha de flujo inválida (${cf.date}).`);
  }
  for (let i = 1; i < bond.cashflows.length; i++) {
    if (!(bond.cashflows[i].date > bond.cashflows[i - 1].date)) {
      errors.push(`${t}: fechas de flujo no estrictamente crecientes (${bond.cashflows[i - 1].date} → ${bond.cashflows[i].date}).`);
    }
  }
  const last = bond.cashflows[bond.cashflows.length - 1];
  if (last.date !== bond.maturityDate) {
    errors.push(`${t}: el último flujo (${last.date}) no coincide con el vencimiento (${bond.maturityDate}).`);
  }
  if (bond.issueDate !== undefined && bond.cashflows[0].date <= bond.issueDate) {
    errors.push(`${t}: hay flujos en o antes de la emisión (${bond.cashflows[0].date}).`);
  }

  // Montos y amortizaciones
  for (const cf of bond.cashflows) {
    if (amortizationOf(bond, cf) < 0) errors.push(`${t}: amortización negativa el ${cf.date}.`);
    for (const v of [cf.interest, cf.realInterest, cf.usdInterest, cf.amount, cf.realAmount, cf.usdAmount]) {
      if (v !== undefined && !(isNum(v) && v >= 0)) {
        errors.push(`${t}: monto negativo o no numérico el ${cf.date}.`);
        break;
      }
    }
  }
  const sum = bond.cashflows.reduce((a, cf) => a + amortizationOf(bond, cf), 0);
  if (!(sum > 0)) errors.push(`${t}: la suma de amortizaciones tiene que ser positiva.`);
  const cap = bond.capitalizationFactor ?? 1;
  if (bond.residualPct !== undefined) {
    if (Math.abs(sum - bond.residualPct * cap) >= 0.05) {
      errors.push(`${t}: las amortizaciones suman ${sum} y el residual es ${bond.residualPct * cap}.`);
    }
  } else if (sum > 100 + 1e-6) {
    errors.push(`${t}: las amortizaciones suman ${sum} (> 100).`);
  }
  let expected = bond.cashflows[0].residualBefore;
  for (const cf of bond.cashflows) {
    if (cf.residualBefore !== undefined && expected !== undefined && Math.abs(cf.residualBefore - expected) >= 0.005) {
      errors.push(`${t}: residualBefore del ${cf.date} es ${cf.residualBefore} y debería ser ${expected}.`);
    }
    if (expected !== undefined) expected -= amortizationOf(bond, cf);
  }

  // Campos obligatorios por familia
  switch (bond.type) {
    case "CER":
      if (!(isNum(bond.cerBase) && bond.cerBase > 0)) errors.push(`${t}: CER sin cerBase positivo.`);
      if (bond.cashflows.some((cf) => !isNum(cf.realAmortization) && !isNum(cf.realInterest))) {
        errors.push(`${t}: CER con flujos sin realAmortization / realInterest.`);
      }
      break;
    case "DUAL_CER_TAMAR":
      if (!(isNum(bond.cerBase) && bond.cerBase > 0)) errors.push(`${t}: dual CER/TAMAR sin cerBase positivo.`);
      if (!isNum(bond.spreadTNA)) errors.push(`${t}: dual CER/TAMAR sin spreadTNA.`);
      break;
    case "TAMAR":
    case "DUAL_TAMAR_DL":
      if (!isNum(bond.spreadTNA)) errors.push(`${t}: ${bond.type} sin spreadTNA.`);
      break;
    case "DOLLAR_LINKED":
      if (bond.cashflows.some((cf) => !isNum(cf.usdAmount) && !isNum(cf.usdAmortization) && !isNum(cf.usdInterest))) {
        errors.push(`${t}: dólar linked con flujos sin usdAmount / usdAmortization / usdInterest.`);
      }
      break;
    case "HARD_DOLLAR":
    case "BOPREAL":
      if (bond.cashflows.some((cf) => !isNum(cf.interest ?? cf.usdInterest) || !isNum(cf.amortization ?? cf.usdAmortization))) {
        errors.push(`${t}: ${bond.type} con flujos sin interest / amortization.`);
      }
      break;
    case "FIXED":
      if (bond.cashflows.some((cf) => !isNum(cf.amount) && !isNum(cf.amortization) && !isNum(cf.interest))) {
        errors.push(`${t}: tasa fija con flujos sin monto.`);
      }
      break;
  }

  if (bond.couponTNA !== undefined) {
    const p = couponTnaProblem(bond.couponTNA);
    if (p) errors.push(`${t}: ${p}`);
  }

  // Lag de registro
  const { recordDateLagBdays: bd, recordDateLagCalendarDays: calDays } = bond;
  if (bd !== undefined && !(Number.isInteger(bd) && bd > 0)) errors.push(`${t}: recordDateLagBdays tiene que ser entero positivo.`);
  if (calDays !== undefined && !(Number.isInteger(calDays) && calDays > 0)) {
    errors.push(`${t}: recordDateLagCalendarDays tiene que ser entero positivo.`);
  }
  if (calDays !== undefined && resolveRecordDateLag(bond).kind !== "calendar") {
    errors.push(`${t}: con días corridos cargados, deberían prevalecer sobre los hábiles.`);
  }
  return errors;
}

/** Tickers (incluidas especies MEP / CCL) repetidos dentro de una lista de bonos o entre listas. */
export function findDuplicateTickers(
  groups: Array<Array<{ ticker: string; tickerMEP?: string; tickerCCL?: string }>>
): string[] {
  const counts = new Map<string, number>();
  for (const group of groups) {
    for (const b of group) {
      for (const tk of new Set([b.ticker, b.tickerMEP, b.tickerCCL])) {
        if (typeof tk !== "string" || tk.length === 0) continue;
        counts.set(tk, (counts.get(tk) ?? 0) + 1);
      }
    }
  }
  return [...counts].filter(([, n]) => n > 1).map(([tk]) => tk).sort();
}

export function validateProvincialEntry(p: ProvincialBondItem): string[] {
  const errors: string[] = [];
  const t = p.ticker || "(sin ticker)";
  if (!p.ticker || !/^[A-Z0-9]{2,12}$/.test(p.ticker)) errors.push(`${t}: ticker inválido.`);
  if (!p.name) errors.push(`${t}: falta el nombre.`);
  if (!p.province) errors.push(`${t}: falta la provincia.`);
  if (p.currency !== "ARS" && p.currency !== "USD") errors.push(`${t}: moneda inválida.`);
  // PR17 (Consolidación Río Negro) no trae vencimiento en el catálogo: no se inventa.
  if (p.maturityDate !== undefined && !isValidIsoDate(p.maturityDate)) errors.push(`${t}: vencimiento inválido.`);
  if (p.termsSource && (!p.termsSource.label || !isHttpsUrl(p.termsSource.url))) errors.push(`${t}: fuente de las condiciones inválida.`);
  if (p.cashflows) errors.push(...provincialScheduleErrors(p, p.cashflows));
  return errors;
}

/** Con flujos hacen falta la fuente, la tasa de cada período y que las cuotas cierren en cero al vencimiento. */
function provincialScheduleErrors(p: ProvincialBondItem, flows: BaseCashFlow[]): string[] {
  const t = p.ticker;
  const steps = p.couponSteps ?? [];
  if (!p.termsSource || !p.maturityDate || steps.length === 0) return [`${t}: con flujos faltan la fuente, el vencimiento o la tasa.`];
  const errors: string[] = [];
  if (flows.at(-1)?.date !== p.maturityDate) errors.push(`${t}: el último flujo no es el del vencimiento.`);
  let residual = flows[0]?.residualBefore ?? 0;
  flows.forEach((f, i) => {
    const previous = flows[i - 1]?.date;
    if (!isValidIsoDate(f.date) || (previous !== undefined && f.date <= previous)) errors.push(`${t}: fecha de flujo inválida o desordenada (${f.date}).`);
    if (f.residualBefore === undefined || Math.abs(f.residualBefore - residual) > 0.001) errors.push(`${t}: residualBefore del ${f.date} no coincide con las cuotas.`);
    const step = previous === undefined ? undefined : steps.findLast((s) => s.from <= previous);
    if (step && previous !== undefined) {
      const expected = residual * (step.tnaPct / 100) * accrualFraction(p.dayCount ?? "30/360", previous, f.date);
      if (Math.abs((f.interest ?? 0) - expected) > 0.001) errors.push(`${t}: el interés del ${f.date} no sale de la tasa cargada.`);
    }
    if (f.amount === undefined || Math.abs((f.interest ?? 0) + (f.amortization ?? 0) - f.amount) > 1e-6) errors.push(`${t}: el total del ${f.date} no es interés más capital.`);
    residual -= f.amortization ?? 0;
  });
  if (Math.abs(residual) > 0.001) errors.push(`${t}: al vencimiento queda capital sin pagar.`);
  return errors;
}

function callTermsErrors(c: CorporateBondItem): string[] {
  const terms = c.callTerms;
  if (!terms) return [];
  const t = c.ticker;
  const errors: string[] = [];
  const notices = [terms.minNoticeBdays, terms.minNoticeDays].filter((n) => n !== undefined);
  if (!terms.source) errors.push(`${t}: el rescate no tiene fuente.`);
  if (terms.sourceUrl !== undefined && !isHttpsUrl(terms.sourceUrl)) errors.push(`${t}: enlace del rescate inválido.`);
  // Sin escalones = verificado que no hay rescate a opción: no puede traer condiciones de uno.
  if (terms.steps.length === 0 && (terms.makeWholeBeforeFirst || notices.length > 0)) {
    errors.push(`${t}: rescate sin escalones pero con condiciones.`);
  }
  if (notices.length > 1 || notices.some((n) => !(Number.isInteger(n) && n >= 0))) {
    errors.push(`${t}: preaviso de rescate inválido.`);
  }
  terms.steps.forEach((s, i) => {
    const prev = terms.steps[i - 1];
    if (!isValidIsoDate(s.from) || s.from >= c.maturityDate) errors.push(`${t}: rescate con fecha inválida (${s.from}).`);
    if (!(isNum(s.pricePct) && s.pricePct >= 100 && s.pricePct <= 115)) {
      errors.push(`${t}: precio de rescate fuera de [100, 115] (${s.pricePct}).`);
    }
    if (prev && !(s.from > prev.from && s.pricePct <= prev.pricePct)) {
      errors.push(`${t}: los escalones de rescate van en orden y con precio que no sube.`);
    }
  });
  return errors;
}

const isHttpsUrl = (url: string) => /^https:\/\/\S+$/.test(url);

/** Un plazo de registro cargado lleva su documento, y un documento que se contradice no lleva plazo. */
function recordDateErrors(c: CorporateBondItem): string[] {
  const hasLag = c.recordDateLagBdays !== undefined || c.recordDateLagCalendarDays !== undefined;
  const src = c.recordDateSource;
  if (!src) return hasLag ? [`${c.ticker}: la fecha de registro no tiene fuente.`] : [];
  const errors: string[] = [];
  if (!src.label || !isHttpsUrl(src.url)) errors.push(`${c.ticker}: fuente de la fecha de registro inválida.`);
  if (hasLag === Boolean(src.conflict)) errors.push(`${c.ticker}: la fecha de registro va con plazo o con la contradicción, no con los dos.`);
  return errors;
}

/** El lugar de pago lleva su documento; si no queda claro, dice por qué. */
function paymentPlaceErrors(c: CorporateBondItem): string[] {
  const place = c.paymentPlace;
  if (!place) return [];
  const errors: string[] = [];
  if (!place.label || !isHttpsUrl(place.url)) errors.push(`${c.ticker}: fuente del lugar de pago inválida.`);
  if (place.where !== null && place.where !== "AR" && place.where !== "ABROAD") errors.push(`${c.ticker}: lugar de pago inválido.`);
  if ((place.where === null) !== Boolean(place.conflict)) errors.push(`${c.ticker}: el lugar de pago va cargado o con el motivo por el que falta, no con los dos.`);
  return errors;
}

export function validateCorporateEntry(c: CorporateBondItem): string[] {
  const errors: string[] = [];
  const t = c.ticker || "(sin ticker)";
  if (!c.ticker || !/^[A-Z0-9]{2,12}$/.test(c.ticker)) errors.push(`${t}: ticker inválido.`);
  if (!c.issuer) errors.push(`${t}: falta el emisor.`);
  if (!isValidIsoDate(c.maturityDate)) errors.push(`${t}: vencimiento inválido.`);
  if (!(isNum(c.couponTnaPct) && c.couponTnaPct >= 0)) errors.push(`${t}: cupón negativo o no numérico.`);
  if (!(Number.isInteger(c.paymentsPerYear) && c.paymentsPerYear > 0)) errors.push(`${t}: pagos por año inválidos.`);
  if (c.residualPct !== undefined && !(c.residualPct > 0 && c.residualPct <= 100)) {
    errors.push(`${t}: residual fuera de (0, 100].`);
  }
  if (c.law !== "NY" && c.law !== "ARG") errors.push(`${t}: ley inválida.`);
  if (errors.length === 0) errors.push(...callTermsErrors(c), ...recordDateErrors(c), ...paymentPlaceErrors(c));
  if (!c.cashflows || errors.length > 0) return errors;

  // Con cronograma: las mismas reglas que un soberano hard dollar, más la renta contra el cupón.
  if (c.residualPct === undefined) errors.push(`${t}: con flujos cargados falta residualPct.`);
  errors.push(...validateBondCatalogItem(corporateToBondCatalogItem(c)));
  if (c.issueDate && c.cashflows[0]?.date <= c.issueDate) {
    errors.push(`${t}: el primer cupón (${c.cashflows[0].date}) no es posterior a la emisión.`);
  }
  for (const [i, cf] of c.cashflows.entries()) {
    if (cf.residualBefore === undefined) {
      errors.push(`${t}: falta residualBefore el ${cf.date}.`);
      continue;
    }
    // El período real cubre los cupones irregulares; sin inicio conocido se supone el regular.
    const periodStart = cf.accrualStart ?? c.cashflows[i - 1]?.date;
    const years = periodStart ? accrualFraction(c.dayCount ?? "30/360", periodStart, cf.date) : 1 / c.paymentsPerYear;
    const expected = ((cf.residualBefore * c.couponTnaPct) / 100) * years;
    // El margen cubre ACT/365; atrapa renta cargada sobre el nominal original.
    const isFirstCoupon = i === 0 && c.issueDate !== undefined && cf.accrualStart === undefined;
    if (!isFirstCoupon && Math.abs((cf.interest ?? 0) - expected) > expected * 0.03 + 1e-6) {
      errors.push(`${t}: la renta del ${cf.date} es ${cf.interest} y el cupón da ${expected.toFixed(4)}.`);
    }
  }
  return errors;
}

export interface CatalogValidationReport {
  sovereignCount: number;
  provincialCount: number;
  corporateCount: number;
  errors: string[];
}

/** Valida los tres catálogos juntos (incluye tickers repetidos entre catálogos). */
export function validateAllCatalogs(params: {
  sovereign: BondCatalogItem[];
  provincial: ProvincialBondItem[];
  corporate: CorporateBondItem[];
  /** ONs vencidas o rescatadas: no pueden seguir en `corporate`. */
  retiredCorporate?: RetiredCorporateBond[];
  /** Vencidos que salieron de los catálogos, con sus flujos. */
  matured?: Pick<MaturedBondsFile, "bonds" | "corporate">;
}): CatalogValidationReport {
  const { sovereign, provincial, corporate, retiredCorporate = [], matured = { bonds: [], corporate: [] } } = params;
  const errors: string[] = [];
  for (const b of sovereign) errors.push(...validateBondCatalogItem(b));
  for (const p of provincial) errors.push(...validateProvincialEntry(p));
  for (const c of corporate) errors.push(...validateCorporateEntry(c));
  for (const r of retiredCorporate) {
    if (!isValidIsoDate(r.endedOn) && !/^\d{4}-(0[1-9]|1[0-2])$/.test(r.endedOn)) errors.push(`${r.ticker}: fecha de baja inválida.`);
    if (!r.source) errors.push(`${r.ticker}: falta la fuente de la baja.`);
  }
  for (const b of matured.bonds) errors.push(...validateBondCatalogItem(b));
  for (const c of matured.corporate) {
    errors.push(...validateCorporateEntry(c));
    if (!c.cashflows?.length) errors.push(`${c.ticker}: una ON vencida se guarda con todos sus flujos.`);
  }
  // Una ON vencida puede estar también en `retired`, que es la lista que se muestra en el monitor.
  for (const tk of findDuplicateTickers([sovereign, provincial, corporate, matured.bonds, matured.corporate])) {
    errors.push(`Ticker repetido entre los catálogos y los vencidos: ${tk}.`);
  }
  for (const tk of findDuplicateTickers([sovereign, provincial, corporate, retiredCorporate])) {
    errors.push(`Ticker repetido entre o dentro de los catálogos: ${tk}.`);
  }
  return {
    sovereignCount: sovereign.length,
    provincialCount: provincial.length,
    corporateCount: corporate.length,
    errors,
  };
}
