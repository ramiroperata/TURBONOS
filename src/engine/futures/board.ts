import { buildFuturesCurve, type FuturesCurve } from "@/engine/futures/curve";
import { buildPass, type FuturesPass } from "@/engine/futures/passes";
import { ratesFromRatio, type TermRates } from "@/engine/futures/rateConversion";
import { isoToDayNum } from "@/lib/calendarAR";
import type { ContractActivity, RofexApiResponse, RofexCurvePoint } from "@/types/turbonos";

/** Lo que muestra la vista Futuros. La tabla, los gráficos y los pases salen de acá. */

export type RateMetric = keyof TermRates;

/** Curva de Lecaps: factor de descuento, y hasta cuántos días llega el último bono. */
export interface FixedCurve {
  discountAt: (days: number, dateISO: string) => number;
  untilDays: number;
}

export interface ContractRow {
  point: RofexCurvePoint;
  /** null a menos de 10 días del vencimiento. */
  rates: TermRates | null;
  previousRates: TermRates | null;
  /** Ajuste contra el de la rueda anterior. */
  changePct: number | null;
  activity: ContractActivity | null;
  /** Operado contra el promedio de las ruedas previas. */
  volumeRatio: number | null;
  /** Lo que rinde la curva de Lecaps hasta ese mismo día, con las mismas tasas. */
  fixed: TermRates | null;
}

export interface PassRow {
  pass: FuturesPass;
  previous: FuturesPass | null;
}

export interface FuturesBoard {
  curve: FuturesCurve;
  previousDate: string | null;
  rows: ContractRow[];
}

const pointRates = (p: RofexCurvePoint | undefined): TermRates | null =>
  !p || p.impliedTnaPct === null || p.impliedTeaPct === null || p.impliedTemPct === null
    ? null
    : { tnaPct: p.impliedTnaPct, teaPct: p.impliedTeaPct, temPct: p.impliedTemPct };

/** La curva de la rueda anterior, con su A3500. null si falta alguno de los dos. */
export function buildPreviousCurve({ futures, session }: Pick<RofexApiResponse, "futures" | "session">): FuturesCurve | null {
  if (!session?.previousDate || !session.previousSpot) return null;
  const settled = new Map(session.contracts.map((c) => [c.symbol, c.previousSettlement]));
  return buildFuturesCurve({
    futures: futures.flatMap((f) => {
      const settlement = settled.get(f.symbol);
      return settlement ? [{ ...f, bid: null, ask: null, last: settlement, settlement }] : [];
    }),
    spot: session.previousSpot.value,
    priceDateISO: session.previousDate,
  });
}

/** Los pases entre cada contrato y el siguiente, con el mismo pase de la rueda anterior. */
export function listConsecutivePasses(curve: FuturesCurve, previous: FuturesCurve | null): PassRow[] {
  const before = new Map(previous?.points.map((p) => [p.symbol, p]));
  return curve.points.slice(1).flatMap((long, i) => {
    const short = curve.points[i];
    const pass = buildPass(short, long);
    if (!pass) return [];
    const [near, far] = [before.get(short.symbol), before.get(long.symbol)];
    return [{ pass, previous: near && far ? buildPass(near, far) : null }];
  });
}

export function buildFuturesBoard(input: {
  curve: FuturesCurve;
  previous: FuturesCurve | null;
  session: RofexApiResponse["session"];
  fixedCurve: FixedCurve | null;
  /** Liquidación de los bonos: desde ahí corre la tasa fija. */
  settlementISO: string;
}): FuturesBoard {
  const { curve, previous, session, fixedCurve, settlementISO } = input;
  const activity = new Map(session?.contracts.map((c) => [c.symbol, c]));
  const before = new Map(previous?.points.map((p) => [p.symbol, p]));
  return {
    curve,
    previousDate: session?.previousDate ?? null,
    rows: curve.points.map((point): ContractRow => {
      const traded = activity.get(point.symbol) ?? null;
      const bondDays = isoToDayNum(point.maturityDate) - isoToDayNum(settlementISO);
      const inFixedCurve = fixedCurve !== null && bondDays > 0 && bondDays <= fixedCurve.untilDays;
      return {
        point,
        rates: pointRates(point),
        previousRates: pointRates(before.get(point.symbol)),
        changePct: traded?.previousSettlement ? (point.midPrice / traded.previousSettlement - 1) * 100 : null,
        activity: traded,
        volumeRatio: traded?.volume != null && traded.normalVolume ? traded.volume / traded.normalVolume : null,
        fixed: inFixedCurve ? ratesFromRatio(1 / fixedCurve.discountAt(bondDays, point.maturityDate), bondDays) : null,
      };
    }),
  };
}
