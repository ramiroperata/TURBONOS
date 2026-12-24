import type { FUND_FLOWS, RESERVES_TARGET, ReservesMark } from "@/data/macro/reservesTarget";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";

/**
 * Las reservas netas como las mide el FMI para el acuerdo, contra sus metas.
 *
 * El FMI publica su cuenta con meses de atraso. Desde su última medición se estima con datos diarios del BCRA:
 *
 *   cambio = cambio de (brutas − encajes) − lo que entró o se le pagó al FMI de capital
 *
 * El resto de lo que resta el FMI (swaps, préstamos de hasta un año) no sale por día y queda como estaba. La
 * estimación llega hasta la fecha de la próxima meta: después hace falta una medición nueva.
 */
export interface ReservesTargetPoint {
  date: string;
  /** Cambio desde el 31/12/2024, en millones de dólares. */
  changeM: number;
}

export interface ReservesEstimate {
  date: string;
  /** Si los préstamos que no se sabe cuándo entraron fueron posteriores a la última medición. */
  lowM: number;
  highM: number;
}

export interface ReservesTargetReading {
  measured: ReservesTargetPoint[];
  last: ReservesTargetPoint;
  estimate: ReservesEstimate | null;
  /** La primera meta sin medir y la que sigue. null cuando no hay. */
  next: ReservesMark | null;
  following: ReservesMark | null;
  /** Lo que espera el FMI para la próxima. null si es de otra fecha. */
  projectionM: number | null;
  /** De dónde sale el año de la próxima meta: el cambio al 31/12 anterior. null si no está medido. */
  yearStartM: number | null;
}

/** Brutas menos encajes ese día. null si falta alguno. */
function ownReserves(series: MacroSeriesPoints, date: string): number | null {
  const at = (id: "reservas" | "encajes-dolares") => series[id].find(([d]) => d === date)?.[1];
  const [gross, bank] = [at("reservas"), at("encajes-dolares")];
  return gross === undefined || bank === undefined ? null : gross - bank;
}

/** Cambio de las reservas netas entre dos fechas con la cuenta del FMI, sin lo que no sale por día. null si falta un dato. */
export function changeOnFundBasis(series: MacroSeriesPoints, from: string, to: string, fund: typeof FUND_FLOWS): number | null {
  const [before, after] = [ownReserves(series, from), ownReserves(series, to)];
  if (before === null || after === null) return null;
  const principal = fund.flows.filter(([date]) => date > from && date <= to).reduce((sum, [, sdrM]) => sum + sdrM * fund.usdPerSdr, 0);
  return after - before - principal;
}

export function readReservesTarget(series: MacroSeriesPoints, target: typeof RESERVES_TARGET, fund: typeof FUND_FLOWS): ReservesTargetReading {
  const measured = [
    ...target.marks.flatMap((m) => (m.actualM === null ? [] : [{ date: m.date, changeM: m.actualM }])),
    ...target.measured.map(([date, changeM]) => ({ date, changeM })),
  ].sort((a, b) => a.date.localeCompare(b.date));
  const last = measured[measured.length - 1];
  const [next = null, following = null] = target.marks.filter((m) => m.actualM === null);

  const bank = new Set(series["encajes-dolares"].map(([date]) => date));
  const until = series.reservas.findLast(([date]) => bank.has(date) && (!next || date <= next.date))?.[0];
  const change = until && until > last.date ? changeOnFundBasis(series, last.date, until, fund) : null;
  const highM = change === null ? null : last.changeM + change;
  return {
    measured,
    last,
    estimate: highM === null ? null : { date: until!, lowM: highM - target.loansM, highM },
    next,
    following,
    projectionM: next && target.projection.date === next.date ? target.projection.changeM : null,
    yearStartM: (next && measured.find((p) => p.date === `${Number(next.date.slice(0, 4)) - 1}-12-31`)?.changeM) ?? null,
  };
}
