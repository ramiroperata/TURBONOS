import { adjustFollowingBusinessDay, subArgBusinessDays } from "@/lib/calendarAR";
import { diffDays30_360, tamarTnaToOfficialTem } from "@/engine/dcfEngine";
import type { BaseCashFlow, BondCatalogItem, DailySeriesPoint } from "@/types/turbonos";

/**
 * Series históricas publicadas (BCRA) necesarias para liquidar flujos ya pagados.
 * Vienen de /api/macro vía RemDefaults efectivo.
 */
export interface IndexHistory {
  cerByDate?: Record<string, number>;
  tamarHistory?: DailySeriesPoint[];
  fxA3500ByDate?: Record<string, number>;
}

export interface RealizedCashflow {
  currency: "ARS" | "USD";
  /** Cupón/interés efectivamente pagado cada 100 VNO, en `currency` */
  couponPer100: number;
  /** Amortización efectivamente pagada cada 100 VNO, en `currency` */
  amortPer100: number;
  totalPer100: number;
  /** Detalle legible del índice usado */
  detail: string;
}

export type RealizedCashflowResult =
  | { ok: true; flow: RealizedCashflow }
  | { ok: false; reason: string };

/** Amortización contractual en la unidad propia del bono (real CER, USD o ARS), para seguir el residual. */
export function contractualAmortUnits(bond: BondCatalogItem, cf: BaseCashFlow): number {
  switch (bond.type) {
    case "CER":
      return cf.realAmortization ?? 0;
    case "DOLLAR_LINKED":
      return cf.usdAmortization ?? cf.usdAmount ?? 0;
    case "HARD_DOLLAR":
    case "BOPREAL":
      return cf.usdAmortization ?? cf.amortization ?? 0;
    default:
      return cf.amortization ?? 0;
  }
}

/** Valor publicado en la fecha exacta o el último anterior (dentro de `maxStaleDays` corridos). */
function lookupAtOrBefore(
  byDate: Record<string, number> | undefined,
  isoDate: string,
  maxStaleDays: number
): { value: number; date: string } | null {
  if (!byDate) return null;
  const exact = byDate[isoDate];
  if (exact !== undefined && exact > 0) return { value: exact, date: isoDate };
  const target = Date.parse(`${isoDate}T12:00:00Z`);
  let best: { value: number; date: string } | null = null;
  for (const [d, v] of Object.entries(byDate)) {
    if (d > isoDate || !(v > 0)) continue;
    if (!best || d > best.date) best = { value: v, date: d };
  }
  if (!best) return null;
  const staleDays = (target - Date.parse(`${best.date}T12:00:00Z`)) / 86_400_000;
  return staleDays <= maxStaleDays ? best : null;
}

/**
 * Factor de capitalización TAMAR oficial con TAMAR observada (promedio aritmético
 * de [emisión - lag, pago - lag]), combinando el promedio histórico del catálogo
 * con la serie BCRA cuando la serie no cubre toda la vida del bono.
 */
function realizedTamarFactor(
  bond: BondCatalogItem,
  cf: BaseCashFlow,
  paymentDate: string,
  history: IndexHistory
): { factor: number; avgTna: number } | null {
  if (!bond.issueDate) return null;
  const lag = bond.tamarLagBusinessDays ?? 10;
  const start = subArgBusinessDays(bond.issueDate, lag);
  const end = subArgBusinessDays(paymentDate, lag);
  const series = history.tamarHistory ?? [];
  const lastObs = series.length > 0 ? series[series.length - 1].date : null;
  // Debe haber observaciones publicadas hasta (casi) el fin del período
  if (!lastObs || lastObs < subArgBusinessDays(end, 3)) return null;

  let sum = 0;
  let n = 0;
  if (series[0].date <= start) {
    for (const p of series) {
      if (p.date >= start && p.date <= end) {
        sum += p.value;
        n++;
      }
    }
  } else if (
    bond.historicalTamarAvgTNA !== undefined &&
    bond.historicalTamarObsDays !== undefined &&
    bond.historicalTamarAsOf
  ) {
    sum = bond.historicalTamarAvgTNA * bond.historicalTamarObsDays;
    n = bond.historicalTamarObsDays;
    const asOf = bond.historicalTamarAsOf;
    if (series[0].date > asOf) return null; // hueco sin datos entre catálogo y serie
    for (const p of series) {
      if (p.date > asOf && p.date <= end) {
        sum += p.value;
        n++;
      }
    }
  } else {
    return null;
  }
  if (n === 0) return null;
  const avgTna = sum / n;
  const spreadPct = (bond.spreadTNA ?? 0) * 100;
  const tem = tamarTnaToOfficialTem(avgTna, spreadPct);
  const days = diffDays30_360(bond.issueDate, cf.date);
  return { factor: Math.pow(1 + tem, days / 30), avgTna };
}

/**
 * Liquida un flujo ya vencido con los índices efectivamente publicados
 * (CER con lag, TAMAR promedio observado, A3500 con lag de 3 días hábiles).
 * Si el índice requerido no está disponible devuelve `ok: false` con el motivo:
 * nunca inventa el monto con el sendero proyectado.
 */
export function resolveRealizedCashflow(
  bond: BondCatalogItem,
  cf: BaseCashFlow,
  history: IndexHistory
): RealizedCashflowResult {
  const paymentDate = adjustFollowingBusinessDay(cf.date);

  const cerAt = () => {
    const fix = subArgBusinessDays(paymentDate, bond.cerLagBusinessDays ?? 10);
    const hit = lookupAtOrBefore(history.cerByDate, fix, 0);
    return hit ? { ...hit, fix } : null;
  };
  const a3500At = () => {
    const fix = subArgBusinessDays(paymentDate, 3);
    // A3500 solo se publica en días hábiles: tolerar fin de semana/feriado largo
    const hit = lookupAtOrBefore(history.fxA3500ByDate, fix, 5);
    return hit ? { ...hit, fix } : null;
  };
  const ok = (currency: "ARS" | "USD", coupon: number, amort: number, detail: string, total?: number) =>
    ({
      ok: true,
      flow: {
        currency,
        couponPer100: coupon,
        amortPer100: amort,
        totalPer100: total ?? coupon + amort,
        detail,
      },
    }) as const;

  switch (bond.type) {
    case "FIXED": {
      const c = cf.interest ?? 0;
      const a = cf.amortization ?? 0;
      return ok("ARS", c, a, "Flujo nominal fijo ARS", cf.amount ?? c + a);
    }
    case "HARD_DOLLAR":
    case "BOPREAL": {
      const c = cf.usdInterest ?? cf.interest ?? 0;
      const a = cf.usdAmortization ?? cf.amortization ?? 0;
      return ok("USD", c, a, "Flujo fijo USD", cf.usdAmount ?? cf.amount ?? c + a);
    }
    case "CER": {
      const cer = cerAt();
      const base = bond.cerBase;
      if (!cer || !base || !(base > 0)) {
        return { ok: false, reason: "CER sin publicar para la fecha de fijación" };
      }
      const ratio = cer.value / base;
      return ok(
        "ARS",
        (cf.realInterest ?? 0) * ratio,
        (cf.realAmortization ?? 0) * ratio,
        `CER ${cer.value.toFixed(4)} (${cer.fix}) ×${ratio.toFixed(4)}`
      );
    }
    case "DOLLAR_LINKED": {
      const fx = a3500At();
      if (!fx) return { ok: false, reason: "A3500 sin dato para la fecha de fijación" };
      const usdA = cf.usdAmortization ?? cf.usdAmount ?? 0;
      const usdC = cf.usdInterest ?? 0;
      return ok("ARS", usdC * fx.value, usdA * fx.value, `A3500 $${fx.value.toFixed(2)} (${fx.date})`);
    }
    case "TAMAR": {
      const t = realizedTamarFactor(bond, cf, paymentDate, history);
      if (!t) return { ok: false, reason: "TAMAR histórica incompleta para el período" };
      const amortBase = cf.amortization ?? 100;
      const total = amortBase * t.factor;
      return ok(
        "ARS",
        Math.max(0, total - amortBase),
        amortBase,
        `TAMAR prom. ${t.avgTna.toFixed(2)}% · ×${t.factor.toFixed(4)}`,
        total
      );
    }
    case "DUAL_CER_TAMAR": {
      const cer = cerAt();
      const t = realizedTamarFactor(bond, cf, paymentDate, history);
      if (!cer || !bond.cerBase || !t) {
        return { ok: false, reason: "CER o TAMAR histórica incompleta para liquidar el dual" };
      }
      const amortBase = cf.amortization ?? 100;
      const cerLeg = (amortBase * cer.value) / bond.cerBase;
      const tamarLeg = amortBase * t.factor;
      const total = Math.max(cerLeg, tamarLeg);
      return ok(
        "ARS",
        Math.max(0, total - amortBase),
        amortBase,
        `Dual max(CER ${cerLeg.toFixed(2)}, TAMAR ${tamarLeg.toFixed(2)})`,
        total
      );
    }
    case "DUAL_TAMAR_DL": {
      const fx = a3500At();
      const t = realizedTamarFactor(bond, cf, paymentDate, history);
      if (!fx || !t || !bond.fxBase) {
        return { ok: false, reason: "A3500 o TAMAR histórica incompleta para liquidar el dual" };
      }
      const amortBase = cf.amortization ?? 100;
      const dlLeg = amortBase * fx.value;
      const tamarLeg = amortBase * bond.fxBase * t.factor;
      const total = Math.max(dlLeg, tamarLeg);
      const principal = amortBase * bond.fxBase;
      return ok(
        "ARS",
        Math.max(0, total - principal),
        principal,
        `Dual max(DL ${dlLeg.toFixed(0)}, TAMAR ${tamarLeg.toFixed(0)})`,
        total
      );
    }
    default:
      return { ok: false, reason: `Tipo ${bond.type as string} sin liquidación histórica` };
  }
}
