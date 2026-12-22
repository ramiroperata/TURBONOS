import { adjustFollowingBusinessDay } from "@/lib/calendarAR";
import { computeImpliedTEA, diffCalendarDays, getSettlementDateTPlus1 } from "@/engine/dcfEngine";
import { contractualUsdFlows } from "@/lib/sovereignUsdTerms";
import type { DailyMarketSnapshot } from "@/types/turbonos";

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
 * spreads viejos no son comparables con los nuevos y se dejan de mostrar. La TIR no cambia.
 */
export const FLOWS_REVISION = 4;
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
  for (const tk of Object.keys(bonds)) {
    if (RESPREAD_TICKERS.test(tk) && bonds[tk]) bonds[tk] = { ...bonds[tk], spreadVsCurveBps: null };
  }
  return { ...snap, bonds };
}

/** Marca el día como calculado con los flujos vigentes, para no corregirlo dos veces. */
export const serializableSnapshot = (snap: DailyMarketSnapshot) => ({ ...snap, flowsRevision: FLOWS_REVISION });
