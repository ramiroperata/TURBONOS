import type { BandInflation } from "@/engine/macro/bandProjection";
import { shiftMonth } from "@/engine/macro/months";
import { realRatePct } from "@/engine/macro/realRate";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { computeRofexCurveMetrics } from "@/engine/syntheticsEngine";
import { DAYS_PER_MONTH } from "@/lib/dayCount";
import type { RofexFutureQuote } from "@/types/turbonos";

/** Con menos días que esto hasta el vencimiento, llevar la tasa a un mes agranda cualquier centavo. */
const MIN_DAYS = 10;

/** Lo que se espera para un mes, todo en % mensual. null donde no hay de dónde sacarlo. */
export interface ExpectationMonth {
  month: string;
  /** Mediana del REM. */
  remInflation: number | null;
  /** La que iguala a los bonos CER con los de tasa fija. */
  bondInflation: number | null;
  /** Tasa fija forward de la curva de Lecaps, de vencimiento a vencimiento de los futuros. */
  fixedRate: number | null;
  /** Suba del dólar entre un futuro y el siguiente. */
  dollar: number | null;
  /** Suba del techo de la banda: la inflación de dos meses antes. */
  ceiling: { pct: number; estimated: boolean } | null;
  /** Tasa fija descontada la inflación del REM. */
  realRate: number | null;
  /** Tasa fija descontada la suba del dólar futuro. */
  dollarRate: number | null;
}

/** Lo que queda de una tasa mensual después de otra. */
const net = (rate: number | null, by: number | null) => (rate === null || by === null ? null : realRatePct(rate, by));

/**
 * Qué descuenta el mercado mes a mes. La tasa fija se mide entre los mismos días que el dólar futuro
 * y con la misma convención (`computeRofexCurveMetrics`), para que se puedan restar.
 */
export function buildExpectations(input: {
  fromMonth: string;
  months: number;
  series: MacroSeriesPoints;
  marketInflation: ReadonlyArray<{ month: string; inflationMonthlyPct: number }> | null;
  futures: readonly RofexFutureQuote[];
  /** Liquidación de los bonos: desde ahí se cuentan los días. */
  settlementISO: string;
  /** Curva de Lecaps: factor de descuento, y hasta cuántos días llega el último bono. null sin curva. */
  curve: { discountAt: (days: number, dateISO: string) => number; untilDays: number } | null;
  inflationFor: (month: string) => BandInflation | null;
}): ExpectationMonth[] {
  const { fromMonth, months, series, marketInflation, futures, settlementISO, curve, inflationFor } = input;
  const spotA3500 = series["dolar-oficial"].at(-1)?.[1] ?? 0;
  const byContract = new Map<string, { dollar: number | null; fixedRate: number | null }>();
  let previous = { days: 0, discount: 1 };
  for (const contract of computeRofexCurveMetrics([...futures], spotA3500, settlementISO)) {
    const days = contract.days - previous.days;
    const inCurve = curve !== null && contract.days <= curve.untilDays;
    const discount = inCurve ? curve.discountAt(contract.days, contract.maturityDate) : NaN;
    const enough = days >= MIN_DAYS;
    const rate = (Math.pow(previous.discount / discount, DAYS_PER_MONTH / days) - 1) * 100;
    byContract.set(contract.maturityDate.slice(0, 7), {
      dollar: enough ? contract.monthlyForwardPassPct : null,
      fixedRate: enough && Number.isFinite(rate) ? rate : null,
    });
    previous = { days: contract.days, discount };
  }

  return Array.from({ length: months }, (_, i) => {
    const month = shiftMonth(fromMonth, i);
    const { dollar, fixedRate } = byContract.get(month) ?? { dollar: null, fixedRate: null };
    const remInflation = series["rem-inflacion"].find(([date]) => date.slice(0, 7) === month)?.[1] ?? null;
    const bond = marketInflation?.find((m) => m.month === month)?.inflationMonthlyPct;
    const behind = inflationFor(shiftMonth(month, -2));
    return {
      month,
      remInflation,
      bondInflation: bond !== undefined && Number.isFinite(bond) ? bond : null,
      fixedRate,
      dollar,
      ceiling: behind && { pct: behind.pct, estimated: behind.source !== "IPC" },
      realRate: net(fixedRate, remInflation),
      dollarRate: net(fixedRate, dollar),
    };
  });
}
