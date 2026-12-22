/**
 * Historia de un bono en dólares rueda por rueda: precio, TIR, duration y cobros acumulados.
 * Es la base de las series de valor relativo y de la prueba histórica de sus señales.
 */
import { getSettlementDateTPlus1 } from "@/engine/dcfEngine";
import { addArgBusinessDays, adjustFollowingBusinessDay } from "@/lib/calendarAR";
import { USD_TERMS_VALID_FROM, fullUsdFlows } from "@/lib/sovereignUsdTerms";
import type { BondCatalogItem } from "@/types/turbonos";

/** BYMA pasó el plazo estándar de 48 a 24 hs con la rueda del 27/05/2024. */
const T1_SETTLEMENT_FROM = "2024-05-27";

/** Liquidación estándar de una rueda, con el plazo que regía ese día. */
export function historicalSettlementDate(tradeDate: string): string {
  return tradeDate >= T1_SETTLEMENT_FROM ? getSettlementDateTPlus1(tradeDate) : addArgBusinessDays(tradeDate, 2);
}

/** Un bono rueda por rueda, listo para medir retornos y armar pesos neutrales. */
export interface BondTrack {
  price: number;
  /** TIR (TEA %) con los flujos posteriores a la liquidación de esa rueda. */
  yieldPct: number;
  /** Duration modificada, en años. */
  duration: number;
  /** Cobros acumulados (c/100 VN) hasta la liquidación de esa rueda. */
  collected: number;
}

const DAY_MS = 86_400_000;
const epochDay = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / DAY_MS;

/**
 * Solo para bonos del canje 2020, con el contrato completo (ver sovereignUsdTerms).
 * TIR y duration de cada rueda en una pasada, por Newton desde la TIR de la rueda anterior.
 * Mismos flujos, plazos y convención (ACT/365, TEA) que `usdYieldAtDate`.
 */
export function buildBondTrack(
  bond: BondCatalogItem,
  closes: Array<{ date: string; close: number }>
): Map<string, BondTrack> {
  const pays = fullUsdFlows(bond).map((f) => ({
    day: epochDay(adjustFollowingBusinessDay(f.date)),
    amount: f.amount ?? (f.interest ?? 0) + (f.amortization ?? 0),
  }));
  const track = new Map<string, BondTrack>();
  let x = Math.log(1.15); // tasa continua: siempre converge porque el precio es convexo en ella
  for (const { date, close } of closes) {
    const settleISO = historicalSettlementDate(date);
    if (!(close > 0) || settleISO < USD_TERMS_VALID_FROM) continue;
    const settle = epochDay(settleISO);
    const pending = pays.filter((p) => p.day > settle);
    let slope = 0;
    let ok = false;
    for (let it = 0; it < 60 && pending.length > 0; it++) {
      let pv = 0;
      slope = 0;
      for (const p of pending) {
        const t = (p.day - settle) / 365;
        const d = p.amount * Math.exp(-x * t);
        pv += d;
        slope += t * d;
      }
      if (Math.abs(pv - close) < 1e-9 * close) {
        ok = true;
        break;
      }
      x += Math.max(-1, Math.min(1, (pv - close) / slope));
    }
    if (!ok) {
      x = Math.log(1.15);
      continue;
    }
    track.set(date, {
      price: close,
      yieldPct: (Math.exp(x) - 1) * 100,
      duration: slope / close / Math.exp(x),
      collected: pays.reduce((sum, p) => (p.day <= settle ? sum + p.amount : sum), 0),
    });
  }
  return track;
}
