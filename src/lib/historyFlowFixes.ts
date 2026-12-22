import { adjustFollowingBusinessDay } from "@/lib/calendarAR";
import { computeImpliedTEA, diffCalendarDays, getSettlementDateTPlus1 } from "@/engine/dcfEngine";
import type { DailyMarketSnapshot } from "@/types/turbonos";

/**
 * Correcciones a TIR ya guardadas cuando un bono tenía mal los flujos en el catálogo.
 *
 * Revisión 2: DICP y DIP0 usaban la capitalización del Discount en dólares (8,28%: 1,40204)
 * en lugar de la del Discount en pesos (5,83%, con 3,04% capitalizado hasta 2008 y 1,77%
 * hasta 2013: 1,26994). Sus flujos estaban 10,4% altos y la TIR real, unos 4 puntos.
 */
export const FLOWS_REVISION = 2;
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

/** Aplica las correcciones pendientes a un día leído del almacenamiento. */
export function upgradeStoredSnapshot(raw: unknown): unknown {
  if (!raw || typeof raw !== "object") return raw;
  const snap = raw as Partial<DailyMarketSnapshot> & { flowsRevision?: number };
  if ((snap.flowsRevision ?? 1) >= FLOWS_REVISION) return raw;
  if (typeof snap.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(snap.date)) return raw;
  if (!snap.bonds || typeof snap.bonds !== "object") return raw;
  const bonds = { ...snap.bonds };
  for (const tk of DISCOUNT_ARS_TICKERS) {
    const entry = bonds[tk];
    if (!entry || typeof entry.yieldPct !== "number") continue;
    // El spread contra la curva salía de la TIR equivocada y no se puede rehacer.
    bonds[tk] = { ...entry, yieldPct: correctDiscountArsYield(snap.date, entry.yieldPct), spreadVsCurveBps: null };
  }
  return { ...snap, bonds };
}

/** Marca el día como calculado con los flujos vigentes, para no corregirlo dos veces. */
export const serializableSnapshot = (snap: DailyMarketSnapshot) => ({ ...snap, flowsRevision: FLOWS_REVISION });
