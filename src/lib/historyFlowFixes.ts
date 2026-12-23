import bondsCatalog from "@/data/bonds_catalog.json";
import { adjustFollowingBusinessDay } from "@/lib/calendarAR";
import { computeImpliedTEA, diffCalendarDays, getSettlementDateTPlus1, teaToTem } from "@/engine/dcfEngine";
import { contractualUsdFlows } from "@/lib/sovereignUsdTerms";
import type { BondCatalogItem, DailyMarketSnapshot } from "@/types/turbonos";

/**
 * Correcciones a TIR ya guardadas cuando un bono tenía mal los flujos en el catálogo.
 *
 * Revisión 2: DICP y DIP0 usaban la capitalización del Discount en dólares (8,28%: 1,40204)
 * en lugar de la del Discount en pesos (5,83%, con 3,04% capitalizado hasta 2008 y 1,77%
 * hasta 2013: 1,26994). Sus flujos estaban 10,4% altos y la TIR real, unos 4 puntos.
 *
 * Revisión 3: AE38 y GD38 tenían las 22 cuotas corridas seis meses (la primera es el 9/7/2027
 * y la última el 9/1/2038, Decreto 701/2020): la TIR salía entre 0,5 y 0,7 puntos baja. GD46
 * tenía los dos cupones de 2028 al 4,25% en lugar de 4,375%.
 *
 * Revisión 4: cambió cómo se mide el spread contra la curva. Los soberanos en dólares se
 * comparan flujo por flujo con la curva de su ley, y los CER con cupón, por duration. Los
 * spreads viejos no son comparables con los nuevos y se dejan de mostrar.
 * Además, ocho bonos tenían mal el CER base (el de 10 días hábiles antes de la emisión): los del
 * canje 2005, TX31, TZXM8 y TZXM9. Su TIR real salía entre 0,1 y 0,5 puntos baja.
 *
 * Revisión 5: TY30P se guardaba con la tasa a su vencimiento de 2030 y ahora va al PUT de mayo de
 * 2027. Se recalcula desde el precio guardado. Su spread, si está, ya se había medido al PUT.
 *
 * Revisión 6: TMF28 y TMG27 tenían la fecha de emisión adelantada (17/4 en lugar del 20/4/2026,
 * Res. Conj. 21/2026, y 30/3 en lugar del 1/4/2026, Res. Conj. 16/2026). Capitalizaban días de
 * más y la TEA salía entre 0,2 y 0,3 puntos alta.
 */
export const FLOWS_REVISION = 6;
const RESPREAD_TICKERS = /^((AL|AE|GD|AO|AN)\d{2}|TX26|TX28|TX31|DICP|DIP0|PARP|PAP0|CUAP)$/;
const OLD_TO_NEW_FLOWS = 1.40203595 / 1.2699367;
const DISCOUNT_ARS_TICKERS = ["DICP", "DIP0"] as const;
const DISCOUNT_ARS_COUPON = 0.0583;

/**
 * Cuotas del Discount en pesos (30/6 y 31/12, 20 iguales entre 2024 y 2033), por unidad de
 * cuota. Van acá y no salen del catálogo porque este pierde cada cuota después de pagarla.
 */
const DISCOUNT_ARS_FLOWS = Array.from({ length: 20 }, (_, i) => ({
  payDate: adjustFollowingBusinessDay(`${2024 + Math.floor(i / 2)}-${i % 2 === 0 ? "06-30" : "12-31"}`),
  amount: 1 + ((20 - i) * DISCOUNT_ARS_COUPON) / 2,
}));

/**
 * TIR con los flujos corregidos a partir de la TIR guardada con los viejos. No hace falta el
 * CER ni el precio: la TIR vieja y los flujos viejos ya dicen cuánto se pagó en términos reales.
 */
export function correctDiscountArsYield(date: string, oldYieldPct: number): number | null {
  const settle = getSettlementDateTPlus1(date);
  const flows = DISCOUNT_ARS_FLOWS.map((f) => ({
    daysFromSettlement: diffCalendarDays(settle, f.payDate),
    nominalAmount: f.amount,
  })).filter((f) => f.daysFromSettlement > 0);
  if (flows.length === 0 || !(oldYieldPct > -100)) return null;
  const realPrice =
    OLD_TO_NEW_FLOWS *
    flows.reduce((acc, f) => acc + f.nominalAmount * Math.pow(1 + oldYieldPct / 100, -f.daysFromSettlement / 365), 0);
  const y = computeImpliedTEA(flows, realPrice);
  return y !== null && Number.isFinite(y) ? Number(y.toFixed(3)) : null;
}

/** Cuotas iguales semestrales con interés sobre saldo, por unidad de cuota. */
const TX31_FLOWS = Array.from({ length: 10 }, (_, i) => ({
  payDate: adjustFollowingBusinessDay(`${2027 + Math.floor(i / 2)}-${i % 2 === 0 ? "05-30" : "11-30"}`),
  amount: 1 + ((10 - i) * 0.025) / 2,
}));

const CATALOG = (bondsCatalog as unknown as { bonds: BondCatalogItem[] }).bonds;

/** CER base que tenía el catálogo y el oficial del BCRA (serie 30) en la fecha que fija la norma. */
const CER_BASE_FIXES: Record<string, { old: number; right: number }> = {
  // Emisión 31/12/2003 → CER del 16/12/2003.
  DICP: { old: 1.4666, right: 1.45506394 },
  DIP0: { old: 1.4666, right: 1.45506394 },
  PARP: { old: 1.4666, right: 1.45506394 },
  PAP0: { old: 1.4666, right: 1.45506394 },
  CUAP: { old: 1.4666, right: 1.45506394 },
  // Emisión 31/5/2022 (Res. Conj. 40/2022) → CER del 13/5/2022: el 18/5 fue feriado por el Censo.
  TX31: { old: 47.3827, right: 46.913 },
  // Emisión 1/4/2026 (Res. Conj. 16/2026, arts. 7 y 8) → CER del 16/3/2026, no del 13/3.
  TZXM8: { old: 723.06, right: 725.2064 },
  TZXM9: { old: 723.06, right: 725.2064 },
};

/**
 * TY30P: cupones de 29,5% TNA (30/360, emisión 4/6/2025) hasta el PUT, donde se suma la par.
 * Van acá porque el catálogo pierde cada cupón después de pagarlo.
 */
const TY30P_PUT_FLOWS = [
  { date: "2025-11-30", amount: (29.5 * 176) / 360 },
  { date: "2026-05-30", amount: 14.75 },
  { date: "2026-11-30", amount: 14.75 },
  { date: "2027-05-30", amount: 114.75 },
].map((f) => ({ payDate: adjustFollowingBusinessDay(f.date), amount: f.amount }));

/** TEM al PUT de TY30P con el precio de cierre guardado. */
export function ty30pPutTem(date: string, price: number | null): number | null {
  if (price === null || !(price > 0)) return null;
  const settle = getSettlementDateTPlus1(date);
  const flows = TY30P_PUT_FLOWS.map((f) => ({
    daysFromSettlement: diffCalendarDays(settle, f.payDate),
    nominalAmount: f.amount,
  })).filter((f) => f.daysFromSettlement > 0);
  const tea = flows.length > 0 ? computeImpliedTEA(flows, price) : null;
  return tea !== null && Number.isFinite(tea) ? Number(teaToTem(tea).toFixed(4)) : null;
}

/** TIR real con el CER base correcto, a partir de la guardada: el precio real escala con la base. */
export function correctCerBaseYield(ticker: string, date: string, oldYieldPct: number): number | null {
  const base = CER_BASE_FIXES[ticker];
  if (!base || !(oldYieldPct > -100)) return null;
  const settle = getSettlementDateTPlus1(date);
  const schedule =
    ticker === "DICP" || ticker === "DIP0"
      ? DISCOUNT_ARS_FLOWS
      : ticker === "TX31"
        ? TX31_FLOWS
        : (CATALOG.find((b) => b.ticker === ticker)?.cashflows ?? []).map((c) => ({
            payDate: adjustFollowingBusinessDay(c.date),
            amount: c.realAmount ?? 0,
          }));
  const flows = schedule
    .map((f) => ({ daysFromSettlement: diffCalendarDays(settle, f.payDate), nominalAmount: f.amount }))
    .filter((f) => f.daysFromSettlement > 0);
  const oldPrice = flows.reduce(
    (acc, f) => acc + f.nominalAmount * Math.pow(1 + oldYieldPct / 100, -f.daysFromSettlement / 365),
    0
  );
  const y = oldPrice > 0 ? computeImpliedTEA(flows, (oldPrice * base.right) / base.old) : null;
  return y !== null && Number.isFinite(y) ? Number(y.toFixed(3)) : null;
}

/**
 * Pago al vencimiento con la emisión correcta sobre el que daba la vieja. Es estable: cambia
 * menos de 0,00001 entre agosto y diciembre de 2026, porque casi todo son los días de más.
 */
const TAMAR_ISSUE_FIXES: Record<string, { maturityDate: string; payoffRatio: number }> = {
  TMF28: { maturityDate: "2028-02-25", payoffRatio: 0.997435 },
  TMG27: { maturityDate: "2027-08-31", payoffRatio: 0.998596 },
};

/** TEA con la fecha de emisión correcta, a partir de la guardada: mismo precio, pago menor. */
export function correctTamarIssueYield(ticker: string, date: string, oldYieldPct: number): number | null {
  const bond = TAMAR_ISSUE_FIXES[ticker];
  if (!bond || !(oldYieldPct > -100)) return null;
  const days = diffCalendarDays(getSettlementDateTPlus1(date), adjustFollowingBusinessDay(bond.maturityDate));
  if (days <= 0) return null;
  return Number((((1 + oldYieldPct / 100) * Math.pow(bond.payoffRatio, 365 / days) - 1) * 100).toFixed(3));
}

const FIXED_USD_BONDS = [
  { ticker: "AE38", subType: "BONAR_2020", maturityDate: "2038-01-09" },
  { ticker: "GD38", subType: "GLOBAL_2020", maturityDate: "2038-01-09" },
  { ticker: "GD46", subType: "GLOBAL_2020", maturityDate: "2046-07-09" },
] as const;

/** Flujos correctos y los que tenía el catálogo hasta la revisión 2, de enero de 2022 en adelante. */
function usdFlowsBeforeAndAfter(bond: (typeof FIXED_USD_BONDS)[number]) {
  const right = (contractualUsdFlows(bond) ?? []).map((f) => ({ date: f.date, amount: f.amount ?? 0 }));
  if (bond.ticker === "GD46") {
    const old = right.map((f) =>
      f.date === "2028-01-09" ? { ...f, amount: 4.108 } : f.date === "2028-07-09" ? { ...f, amount: 4.0597 } : f
    );
    return { old, right };
  }
  const old = right.filter((f) => f.date < "2028-01-09").map((f) => (f.date === "2027-07-09" ? { ...f, amount: 2.5 } : f));
  for (let i = 0; i < 22; i++) {
    const residual = 100 - (100 / 22) * i;
    old.push({
      date: `${2028 + Math.floor(i / 2)}-${i % 2 === 0 ? "01" : "07"}-09`,
      amount: 100 / 22 + residual * 0.025,
    });
  }
  return { old, right };
}

/** Igual que correctDiscountArsYield, para los soberanos en dólares corregidos en la revisión 3. */
export function correctUsdYield(ticker: string, date: string, oldYieldPct: number): number | null {
  const bond = FIXED_USD_BONDS.find((b) => b.ticker === ticker);
  if (!bond || !(oldYieldPct > -100)) return null;
  const settle = getSettlementDateTPlus1(date);
  const pending = (flows: Array<{ date: string; amount: number }>) =>
    flows
      .map((f) => ({
        daysFromSettlement: diffCalendarDays(settle, adjustFollowingBusinessDay(f.date)),
        nominalAmount: f.amount,
      }))
      .filter((f) => f.daysFromSettlement > 0);
  const { old, right } = usdFlowsBeforeAndAfter(bond);
  const price = pending(old).reduce(
    (acc, f) => acc + f.nominalAmount * Math.pow(1 + oldYieldPct / 100, -f.daysFromSettlement / 365),
    0
  );
  const y = price > 0 ? computeImpliedTEA(pending(right), price) : null;
  return y !== null && Number.isFinite(y) ? Number(y.toFixed(3)) : null;
}

/** Aplica las correcciones pendientes a un día leído del almacenamiento. */
export function upgradeStoredSnapshot(raw: unknown): unknown {
  if (!raw || typeof raw !== "object") return raw;
  const snap = raw as Partial<DailyMarketSnapshot> & { flowsRevision?: number };
  const revision = snap.flowsRevision ?? 1;
  if (revision >= FLOWS_REVISION) return raw;
  if (typeof snap.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(snap.date)) return raw;
  if (!snap.bonds || typeof snap.bonds !== "object") return raw;
  const bonds = { ...snap.bonds };
  const fix = (tickers: readonly string[], correct: (tk: string, date: string, y: number) => number | null) => {
    for (const tk of tickers) {
      const entry = bonds[tk];
      if (!entry || typeof entry.yieldPct !== "number") continue;
      // El spread contra la curva salía de la TIR equivocada y no se puede rehacer.
      bonds[tk] = { ...entry, yieldPct: correct(tk, snap.date!, entry.yieldPct), spreadVsCurveBps: null };
    }
  };
  if (revision < 2) fix(DISCOUNT_ARS_TICKERS, (_, date, y) => correctDiscountArsYield(date, y));
  if (revision < 3) fix(FIXED_USD_BONDS.map((b) => b.ticker), correctUsdYield);
  if (revision < 4) {
    fix(Object.keys(CER_BASE_FIXES), correctCerBaseYield);
    for (const tk of Object.keys(bonds)) {
      if (RESPREAD_TICKERS.test(tk) && bonds[tk]) bonds[tk] = { ...bonds[tk], spreadVsCurveBps: null };
    }
  }
  if (revision < 6) fix(Object.keys(TAMAR_ISSUE_FIXES), correctTamarIssueYield);
  const ty30p = revision < 5 ? bonds.TY30P : undefined;
  if (ty30p) bonds.TY30P = { ...ty30p, yieldPct: ty30pPutTem(snap.date, ty30p.price) };
  return { ...snap, bonds };
}

/** Marca el día como calculado con los flujos vigentes, para no corregirlo dos veces. */
export const serializableSnapshot = (snap: DailyMarketSnapshot) => ({ ...snap, flowsRevision: FLOWS_REVISION });
