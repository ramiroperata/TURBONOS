import { buildCerRealFlows } from "@/engine/dcfEngine";
import { FACTOR_META, factorKeyOf } from "@/engine/portfolioRiskEngine";
import { atPutHorizon, horizonFlows, putBondShockReturn } from "@/engine/putHorizon";
import type { BondValuation, PortfolioLedgerHolding } from "@/types/turbonos";

/**
 * Duration por tramos de la curva (key rate duration) y convexity de los bonos de la cartera.
 *
 * Cada pago se reparte entre los dos plazos que lo rodean, en proporción a la distancia, y los plazos suman
 * siempre la duration modificada del bono: es el mismo DV01 de la tabla de al lado, abierto por plazo. Se
 * descuenta a la TIR de cada bono, no a una curva cupón cero, para que las dos cuentas coincidan.
 */

export const KEY_RATE_YEARS = [0.5, 1, 2, 5, 10, 20] as const;

type Flow = { daysFromSettlement: number; nominalAmount: number };

/** Cuánto de un movimiento de cada plazo le toca a un pago a `years` años. Suman 1. */
export function keyRateWeights(years: number): number[] {
  const nodes = KEY_RATE_YEARS;
  const weights = nodes.map(() => 0);
  const after = nodes.findIndex((n) => years <= n);
  if (after <= 0) {
    weights[after === 0 ? 0 : nodes.length - 1] = 1;
    return weights;
  }
  const share = (years - nodes[after - 1]) / (nodes[after] - nodes[after - 1]);
  weights[after - 1] = 1 - share;
  weights[after] = share;
  return weights;
}

/** Los pagos y la tasa con los que se midió la duration: reales en CER, en dólares en dólar linked, al put si lo tiene. */
function riskFlows(v: BondValuation): { flows: readonly Flow[]; teaPct: number } | null {
  if (v.bond.type === "CER" && v.realTIR !== null) {
    // El nivel del CER no cambia el reparto entre plazos.
    return { flows: buildCerRealFlows(v.bond, v.settlementDate, 1), teaPct: v.realTIR };
  }
  if (v.bond.type === "DOLLAR_LINKED" && v.usdOfficialTIR !== null) {
    const byDate = new Map(v.bond.cashflows.map((f) => [f.date, (f.usdAmortization ?? f.usdAmount ?? 0) + (f.usdInterest ?? 0)]));
    return { flows: v.projectedFlows.map((f) => ({ daysFromSettlement: f.daysFromSettlement, nominalAmount: byDate.get(f.date) ?? 0 })), teaPct: v.usdOfficialTIR };
  }
  const rated = atPutHorizon(v);
  return rated.impliedTEA === null ? null : { flows: horizonFlows(rated), teaPct: rated.impliedTEA };
}

/** Qué parte de la duration del bono cae en cada plazo. Suman 1. null: sin precio o sin pagos. */
export function keyRateShares(v: BondValuation): number[] | null {
  const input = riskFlows(v);
  if (!input || !(input.teaPct > -99)) return null;
  const byNode = KEY_RATE_YEARS.map(() => 0);
  for (const f of input.flows) {
    if (f.daysFromSettlement <= 0 || f.nominalAmount <= 0) continue;
    const years = f.daysFromSettlement / 365;
    const weight = (years * f.nominalAmount) / Math.pow(1 + input.teaPct / 100, years);
    keyRateWeights(years).forEach((w, i) => (byNode[i] += w * weight));
  }
  const total = byNode.reduce((s, x) => s + x, 0);
  return total > 0 ? byNode.map((x) => x / total) : null;
}

/** Convexity; en un bono con put, la efectiva: cuánto se curva el valor con la opción incluida. */
export function effectiveConvexity(v: BondValuation): number | null {
  const rated = atPutHorizon(v);
  if (!rated.putHorizon) return v.convexity;
  const bump = 0.5;
  const [up, down] = [putBondShockReturn(v, bump), putBondShockReturn(v, -bump)];
  return up !== null && down !== null ? (up + down) / (bump / 100) ** 2 : rated.convexity;
}

export interface KeyRateRow {
  /** La tasa que se mueve: cada familia tiene su curva, y no se suman entre sí. */
  factor: string;
  isMargin: boolean;
  valueArs: number;
  /** Años por plazo. Suman `duration`. */
  durations: number[];
  duration: number;
  /** Dólares por pb, por plazo. */
  dv01Usd: number[];
  convexity: number;
  /** Cambio de valor, en %, si la tasa de la familia sube y si baja 100 pb. */
  up100Pct: number;
  down100Pct: number;
}

export interface KeyRateReading {
  rows: KeyRateRow[];
  /** Bonos que no entran porque no se pudo medir su duration. */
  missing: string[];
}

export function buildKeyRates(holdings: readonly PortfolioLedgerHolding[], valuations: readonly BondValuation[]): KeyRateReading {
  const byTicker = new Map(valuations.map((v) => [v.bond.ticker, v]));
  const families = new Map<string, KeyRateRow>();
  const missing = new Set<string>();
  for (const h of holdings) {
    const v = byTicker.get(h.position.ticker);
    const shares = v ? keyRateShares(v) : null;
    const convexity = v ? effectiveConvexity(v) : null;
    if (!v || !shares || convexity === null || h.modifiedDuration === null || !(h.marketValueArs > 0)) {
      missing.add(h.position.ticker);
      continue;
    }
    const key = factorKeyOf(v);
    const row = families.get(key) ?? {
      factor: FACTOR_META[key]?.label ?? h.familyLabel,
      isMargin: key === "TAMAR",
      valueArs: 0,
      durations: KEY_RATE_YEARS.map(() => 0),
      duration: 0,
      dv01Usd: KEY_RATE_YEARS.map(() => 0),
      convexity: 0,
      up100Pct: 0,
      down100Pct: 0,
    };
    // Hasta el final van en valor por duration; al cerrar se dividen por el valor de la familia.
    row.valueArs += h.marketValueArs;
    row.duration += h.marketValueArs * h.modifiedDuration;
    row.convexity += h.marketValueArs * convexity;
    shares.forEach((share, i) => {
      row.durations[i] += h.marketValueArs * h.modifiedDuration! * share;
      row.dv01Usd[i] += h.dv01Usd * share;
    });
    families.set(key, row);
  }
  const rows = [...families.values()].map((row): KeyRateRow => {
    const duration = row.duration / row.valueArs;
    const convexity = row.convexity / row.valueArs;
    const curve = 0.5 * convexity * 0.01;
    return { ...row, durations: row.durations.map((d) => d / row.valueArs), duration, convexity, up100Pct: -duration + curve, down100Pct: duration + curve };
  });
  return { rows: rows.sort((a, b) => b.valueArs - a.valueArs), missing: [...missing] };
}
