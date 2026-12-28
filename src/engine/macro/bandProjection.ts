import { shiftMonth } from "@/engine/macro/months";
import { lastOnOrBefore } from "@/engine/macro/points";
import type { MacroPoint } from "@/types/macro";

/**
 * Banda cambiaria hacia adelante. El techo sube y el piso baja cada mes con la inflación de dos
 * meses antes, repartida en partes iguales por día corrido:
 *
 *   techo(d) = techo(fin del mes anterior) × (1 + π)^(d / días del mes)
 *   piso(d)  = piso(fin del mes anterior)  × (1 − π)^(d / días del mes)
 *
 * Partiendo de la banda de enero de 2026 y con el IPC de cada mes, la fórmula repite lo publicado
 * hasta enero de 2027 con un centavo de diferencia. El BCRA publica la banda del mes siguiente
 * apenas sale el IPC; de ahí en más hace falta una inflación esperada, y por eso lo estimado va
 * marcado.
 */
export interface BandInflation {
  /** Mes del IPC, YYYY-MM. */
  month: string;
  pct: number;
  source: "IPC" | "mercado" | "REM";
}

export interface BandPoint {
  date: string;
  floor: number;
  ceiling: number;
  projected: boolean;
}

/** Meses entre el IPC y la banda que fija. */
const LAG_MONTHS = 2;

/** El IPC que fijó la banda del último mes publicado. null si esa serie todavía no lo trae. */
export function inflationBehindBand(published: readonly MacroPoint[], lastPublished: string): MacroPoint | null {
  const month = shiftMonth(lastPublished.slice(0, 7), -LAG_MONTHS);
  return published.find(([date]) => date.slice(0, 7) === month) ?? null;
}

const daysInMonth = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
const dayOf = (dateISO: string) => Number(dateISO.slice(8, 10));

export interface BandProjector {
  /** Última fecha con banda publicada por el BCRA. */
  lastPublished: string;
  /** Banda en una fecha. null si falta la inflación de algún mes del camino. */
  at(dateISO: string): BandPoint | null;
  /** Inflación que se usa para estimar desde lo publicado hasta `untilISO`. */
  assumptions(untilISO: string): BandInflation[];
}

export function createBandProjector(input: {
  floor: readonly MacroPoint[];
  ceiling: readonly MacroPoint[];
  inflationFor: (month: string) => BandInflation | null;
}): BandProjector | null {
  const { floor, ceiling, inflationFor } = input;
  const lastCeiling = ceiling.at(-1);
  const lastFloor = lastCeiling && lastOnOrBefore(floor, lastCeiling[0]);
  if (!lastCeiling || !lastFloor || lastFloor[0] !== lastCeiling[0]) return null;
  const lastPublished = lastCeiling[0];

  const grow = (base: { floor: number; ceiling: number }, pct: number, share: number) => ({
    floor: base.floor * Math.pow(1 - pct / 100, share),
    ceiling: base.ceiling * Math.pow(1 + pct / 100, share),
  });

  return {
    lastPublished,
    at(dateISO) {
      if (dateISO <= lastPublished) {
        const c = lastOnOrBefore(ceiling, dateISO);
        const f = lastOnOrBefore(floor, dateISO);
        return c && f ? { date: dateISO, floor: f[1], ceiling: c[1], projected: false } : null;
      }
      const target = dateISO.slice(0, 7);
      let month = lastPublished.slice(0, 7);
      let fromDay = dayOf(lastPublished);
      let band = { floor: lastFloor[1], ceiling: lastCeiling[1] };
      for (;;) {
        const inflation = inflationFor(shiftMonth(month, -LAG_MONTHS));
        const untilDay = month === target ? dayOf(dateISO) : daysInMonth(month);
        // Lo publicado llega hasta el último día hábil: si no falta ningún día, no hace falta el dato.
        if (untilDay > fromDay) {
          if (!inflation) return null;
          band = grow(band, inflation.pct, (untilDay - fromDay) / daysInMonth(month));
        }
        if (month === target) return { date: dateISO, ...band, projected: true };
        month = shiftMonth(month, 1);
        fromDay = 0;
      }
    },
    assumptions(untilISO) {
      const out: BandInflation[] = [];
      for (let month = shiftMonth(lastPublished.slice(0, 7), 1); month <= untilISO.slice(0, 7); month = shiftMonth(month, 1)) {
        const inflation = inflationFor(shiftMonth(month, -LAG_MONTHS));
        if (!inflation) break;
        out.push(inflation);
      }
      return out;
    },
  };
}

/** IPC publicado; donde todavía no salió, lo que descuentan los bonos; y si falta, el REM. */
export function buildInflationPath(input: {
  published: readonly MacroPoint[];
  market: ReadonlyArray<{ month: string; inflationMonthlyPct: number }> | null;
  rem: ReadonlyArray<{ month: string; inflationMonthlyPct: number }>;
}): (month: string) => BandInflation | null {
  const pick = (rows: ReadonlyArray<{ month: string; inflationMonthlyPct: number }> | null, month: string) => {
    const pct = rows?.find((r) => r.month === month)?.inflationMonthlyPct;
    return pct !== undefined && Number.isFinite(pct) ? pct : null;
  };
  const published = new Map(input.published.map(([date, pct]) => [date.slice(0, 7), pct]));
  return (month) => {
    const ipc = published.get(month);
    if (ipc !== undefined) return { month, pct: ipc, source: "IPC" };
    const market = pick(input.market, month);
    if (market !== null) return { month, pct: market, source: "mercado" };
    const rem = pick(input.rem, month);
    return rem !== null ? { month, pct: rem, source: "REM" } : null;
  };
}

export interface FutureVsBandRow {
  symbol: string;
  maturityDate: string;
  price: number;
  ceiling: number;
  floor: number;
  /** Cuánto falta para el techo, en % del futuro. Negativo si el futuro ya está por encima. */
  roomPct: number;
  projected: boolean;
}

/** Cada futuro contra la banda del día en que vence. */
export function compareFuturesWithBand(
  futures: ReadonlyArray<{ symbol: string; maturityDate: string; settlement: number }>,
  band: BandProjector
): FutureVsBandRow[] {
  return futures.flatMap((f) => {
    const at = band.at(f.maturityDate);
    if (!at || !(f.settlement > 0)) return [];
    return [
      {
        symbol: f.symbol,
        maturityDate: f.maturityDate,
        price: f.settlement,
        ceiling: at.ceiling,
        floor: at.floor,
        roomPct: (at.ceiling / f.settlement - 1) * 100,
        projected: at.projected,
      },
    ];
  });
}

type MonthlyInflation = ReadonlyArray<{ month: string; inflationMonthlyPct: number }>;

export interface FuturesBand {
  band: BandProjector;
  rows: FutureVsBandRow[];
  /** Inflación con la que se estima el techo hasta el último contrato. */
  assumptions: BandInflation[];
  /** El último margen si la inflación fuera la del REM. null si el supuesto ya es ese. */
  alternative: { ceiling: number; roomPct: number } | null;
}

/** La banda hasta el último contrato, estimada con lo que descuentan los bonos. La usan Macro y Futuros. */
export function buildFuturesBand(input: {
  floor: readonly MacroPoint[];
  ceiling: readonly MacroPoint[];
  published: readonly MacroPoint[];
  market: MonthlyInflation | null;
  rem: MonthlyInflation;
  futures: ReadonlyArray<{ symbol: string; maturityDate: string; settlement: number }>;
}): FuturesBand | null {
  const { floor, ceiling, published, market, rem, futures } = input;
  const band = createBandProjector({ floor, ceiling, inflationFor: buildInflationPath({ published, market, rem }) });
  if (!band) return null;
  const rows = compareFuturesWithBand(futures, band);
  const last = rows.at(-1);
  const assumptions = last ? band.assumptions(last.maturityDate) : [];
  // La misma cuenta con el REM, para ver cuánto pesa el supuesto.
  const remBand = createBandProjector({ floor, ceiling, inflationFor: buildInflationPath({ published, market: null, rem }) });
  const withRem = last && assumptions.some((a) => a.source === "mercado") ? remBand?.at(last.maturityDate) : null;
  return {
    band,
    rows,
    assumptions,
    alternative: last && withRem ? { ceiling: withRem.ceiling, roomPct: (withRem.ceiling / last.price - 1) * 100 } : null,
  };
}
