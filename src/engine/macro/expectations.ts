import { addDaysISO } from "@/engine/curveEngine";
import type { BandInflation } from "@/engine/macro/bandProjection";
import { endOfMonthISO, shiftMonth } from "@/engine/macro/months";
import { averageOf } from "@/engine/macro/points";
import { expectedInflationPct, realRatePct } from "@/engine/macro/realRate";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import type { FuturesCurve } from "@/engine/futures/curve";
import { isoToDayNum } from "@/lib/calendarAR";
import { DAYS_PER_MONTH } from "@/lib/dayCount";

/** Con menos días que esto hasta el vencimiento, llevar la tasa a un mes agranda cualquier centavo. */
const MIN_DAYS = 10;

/** Un valor en % mensual, y si es una estimación en vez de un dato publicado o de mercado. */
export interface Estimate {
  pct: number;
  estimated: boolean;
}

/** Lo que se espera para un mes, todo en % mensual. null donde no hay de dónde sacarlo. */
export interface ExpectationMonth {
  month: string;
  /** Mediana del REM. Donde no releva el mes, el ritmo parejo que completa su pronóstico a 12 meses. */
  remInflation: Estimate | null;
  /** La que iguala a los bonos CER con los de tasa fija. Sin Lecaps que lleguen, con los bonos TAMAR. */
  bondInflation: Estimate | null;
  /** Tasa fija forward de la curva de Lecaps, de vencimiento a vencimiento de los futuros. */
  fixedRate: number | null;
  /** Suba del dólar entre un futuro y el siguiente. */
  dollar: number | null;
  /** Suba del dólar promedio del mes que espera el REM. */
  remDollar: Estimate | null;
  /** Suba del techo de la banda: la inflación de dos meses antes. */
  ceiling: Estimate | null;
  /** Tasa fija descontada la inflación del REM en esos mismos días. */
  realRate: Estimate | null;
  /** Tasa fija descontada la suba del dólar futuro. */
  dollarRate: number | null;
  /** Días en que se mide la tasa fija: desde el vencimiento anterior. null donde no hay tasa. */
  span: { fromISO: string; days: number } | null;
}

/** Lo que queda de una tasa mensual después de otra. */
export const net = (rate: number | null, by: number | null) => (rate === null || by === null ? null : realRatePct(rate, by));

/**
 * Suba del dólar promedio entre un mes y el siguiente según el REM. Para el primer mes se parte del
 * promedio que ya se conoce: la encuesta de ese mes quedó vieja.
 */
function remDollarByMonth(series: MacroSeriesPoints): Map<string, number> {
  const levels = new Map(series["rem-dolar"].map(([date, value]) => [date.slice(0, 7), value]));
  const lastClose = series["dolar-oficial"].at(-1)?.[0] ?? "";
  const changes = new Map<string, number>();
  for (const [month, level] of levels) {
    const previous = shiftMonth(month, -1);
    const known = previous < lastClose.slice(0, 7) ? averageOf(series["dolar-oficial"].filter(([date]) => date.startsWith(previous))) : null;
    const from = known ?? levels.get(previous);
    if (from) changes.set(month, (level / from - 1) * 100);
  }
  return changes;
}

/**
 * Qué descuenta el mercado mes a mes. La tasa fija se mide entre los mismos vencimientos que el dólar
 * futuro y con la misma convención (`buildFuturesCurve`), por mes de 30,4 días. En el primer tramo cada uno
 * arranca de su precio: el dólar de la rueda, y la tasa fija de la liquidación. Para restarle el REM, que
 * es por mes calendario, se lleva a esos días: febrero tiene 28 y de contrato a contrato puede haber 33.
 */
export function buildExpectations(input: {
  fromMonth: string;
  months: number;
  series: MacroSeriesPoints;
  marketInflation: ReadonlyArray<{ month: string; inflationMonthlyPct: number }> | null;
  /** El REM cargado para valuar: completa los meses que la encuesta no releva. */
  remPath: ReadonlyArray<{ month: string; inflationMonthlyPct: number; devalMonthlyPct: number }>;
  futures: FuturesCurve | null;
  /** Liquidación de los bonos: desde ahí se cuentan los días. */
  settlementISO: string;
  /** Curva de Lecaps: factor de descuento, y hasta cuántos días llega el último bono. null sin curva. */
  curve: { discountAt: (days: number, dateISO: string) => number; untilDays: number } | null;
  inflationFor: (month: string) => BandInflation | null;
}): ExpectationMonth[] {
  const { fromMonth, months, series, marketInflation, remPath, futures, settlementISO, curve, inflationFor } = input;
  const surveyed = new Map(series["rem-inflacion"].map(([date, value]) => [date.slice(0, 7), value]));
  const lastSurveyed = [...surveyed.keys()].at(-1) ?? "";
  const surveyedDollar = remDollarByMonth(series);
  // Sólo hacia adelante de lo que releva la encuesta: un hueco en el medio es un dato que falta.
  const filled = new Map(remPath.filter((m) => lastSurveyed !== "" && m.month > lastSurveyed).map((m) => [m.month, m]));
  const rem = new Map([...surveyed, ...[...filled].map(([month, m]) => [month, m.inflationMonthlyPct] as const)]);
  const byContract = new Map<string, Pick<ExpectationMonth, "dollar" | "fixedRate" | "realRate" | "span">>();
  // Hasta donde llegan las Lecaps, la inflación de los bonos se mide; después depende de la curva que completan los TAMAR.
  const lastFixedISO = curve ? addDaysISO(settlementISO, curve.untilDays) : "";
  let previous = { date: settlementISO, days: 0, discount: 1 };
  for (const contract of futures?.points ?? []) {
    const month = contract.maturityDate.slice(0, 7);
    const dollar = contract.monthlyForwardPassPct;
    const daysToMaturity = isoToDayNum(contract.maturityDate) - isoToDayNum(settlementISO);
    if (daysToMaturity <= 0) {
      byContract.set(month, { dollar, fixedRate: null, realRate: null, span: null });
      continue;
    }
    const days = daysToMaturity - previous.days;
    const inCurve = curve !== null && daysToMaturity <= curve.untilDays;
    const discount = inCurve ? curve.discountAt(daysToMaturity, contract.maturityDate) : NaN;
    const enough = days >= MIN_DAYS;
    const rate = (Math.pow(previous.discount / discount, DAYS_PER_MONTH / days) - 1) * 100;
    const fixedRate = enough && Number.isFinite(rate) ? rate : null;
    const real = net(fixedRate, expectedInflationPct(previous.date, days, rem));
    byContract.set(month, {
      dollar,
      fixedRate,
      realRate: real === null ? null : { pct: real, estimated: !surveyed.has(month) },
      span: fixedRate === null ? null : { fromISO: previous.date, days },
    });
    previous = { date: contract.maturityDate, days: daysToMaturity, discount };
  }

  return Array.from({ length: months }, (_, i) => {
    const month = shiftMonth(fromMonth, i);
    const { dollar, fixedRate, realRate, span } = byContract.get(month) ?? { dollar: null, fixedRate: null, realRate: null, span: null };
    const bond = marketInflation?.find((m) => m.month === month)?.inflationMonthlyPct;
    const behind = inflationFor(shiftMonth(month, -2));
    const inflation = rem.get(month);
    const survey = surveyedDollar.get(month);
    const pace = filled.get(month)?.devalMonthlyPct;
    return {
      month,
      remInflation: inflation === undefined ? null : { pct: inflation, estimated: !surveyed.has(month) },
      bondInflation: bond !== undefined && Number.isFinite(bond) ? { pct: bond, estimated: endOfMonthISO(month) > lastFixedISO } : null,
      fixedRate,
      dollar,
      remDollar: survey !== undefined ? { pct: survey, estimated: false } : pace !== undefined ? { pct: pace, estimated: true } : null,
      ceiling: behind && { pct: behind.pct, estimated: behind.source !== "IPC" },
      realRate,
      dollarRate: net(fixedRate, dollar),
      span,
    };
  });
}
