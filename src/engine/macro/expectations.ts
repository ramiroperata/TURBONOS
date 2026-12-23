import type { BandInflation } from "@/engine/macro/bandProjection";
import { shiftMonth } from "@/engine/macro/months";
import { expectedInflationPct, realRatePct } from "@/engine/macro/realRate";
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
  /** Tasa fija descontada la inflación del REM en esos mismos días. */
  realRate: number | null;
  /** Tasa fija descontada la suba del dólar futuro. */
  dollarRate: number | null;
}

/** Lo que queda de una tasa mensual después de otra. */
const net = (rate: number | null, by: number | null) => (rate === null || by === null ? null : realRatePct(rate, by));

/**
 * Qué descuenta el mercado mes a mes. La tasa fija se mide entre los mismos días que el dólar futuro
 * y con la misma convención (`computeRofexCurveMetrics`), por mes de 30,4 días. Para restarle el REM, que
 * es por mes calendario, se lleva a esos días: febrero tiene 28 y de contrato a contrato puede haber 33.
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
  const rem = new Map(series["rem-inflacion"].map(([date, value]) => [date.slice(0, 7), value]));
  const byContract = new Map<string, Pick<ExpectationMonth, "dollar" | "fixedRate" | "realRate">>();
  let previous = { date: settlementISO, days: 0, discount: 1 };
  for (const contract of computeRofexCurveMetrics([...futures], spotA3500, settlementISO)) {
    const days = contract.days - previous.days;
    const inCurve = curve !== null && contract.days <= curve.untilDays;
    const discount = inCurve ? curve.discountAt(contract.days, contract.maturityDate) : NaN;
    const enough = days >= MIN_DAYS;
    const rate = (Math.pow(previous.discount / discount, DAYS_PER_MONTH / days) - 1) * 100;
    const fixedRate = enough && Number.isFinite(rate) ? rate : null;
    byContract.set(contract.maturityDate.slice(0, 7), {
      dollar: enough ? contract.monthlyForwardPassPct : null,
      fixedRate,
      realRate: net(fixedRate, expectedInflationPct(previous.date, days, rem)),
    });
    previous = { date: contract.maturityDate, days: contract.days, discount };
  }

  return Array.from({ length: months }, (_, i) => {
    const month = shiftMonth(fromMonth, i);
    const { dollar, fixedRate, realRate } = byContract.get(month) ?? { dollar: null, fixedRate: null, realRate: null };
    const bond = marketInflation?.find((m) => m.month === month)?.inflationMonthlyPct;
    const behind = inflationFor(shiftMonth(month, -2));
    return {
      month,
      remInflation: rem.get(month) ?? null,
      bondInflation: bond !== undefined && Number.isFinite(bond) ? bond : null,
      fixedRate,
      dollar,
      ceiling: behind && { pct: behind.pct, estimated: behind.source !== "IPC" },
      realRate,
      dollarRate: net(fixedRate, dollar),
    };
  });
}
