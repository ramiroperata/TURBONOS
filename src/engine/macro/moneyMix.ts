import { endOfMonthISO, sameCutISO, shiftMonth } from "@/engine/macro/months";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";

/**
 * Composición del dinero privado en pesos. El total es el M3 privado: billetes en la calle más todos
 * los depósitos en pesos de personas y empresas. El índice es la parte que se usa para gastar, el
 * M2 transaccional, sobre ese total. Baja cuando los pesos pasan a colocarse a interés.
 */
export interface MoneyMix {
  /** Último día del mes. */
  date: string;
  /** Hasta qué día hay datos. */
  until: string;
  /** Promedios del mes, en millones de pesos. */
  total: number;
  transactional: number;
  /** Porcentajes del total. Suman 100. */
  index: number;
  term: number;
  /** Cuentas remuneradas de empresas y otros depósitos. */
  other: number;
}

/** Un punto por mes, con el promedio de los días en que están todas las series, hasta `untilISO`. */
export function buildMoneyMix(series: MacroSeriesPoints, untilISO?: string): MoneyMix[] {
  const [deposits, transactional, term, indexed] = (["depositos-privados-pesos", "m2-transaccional", "plazo-fijo-privado", "plazo-fijo-uva"] as const).map(
    (id) => new Map(series[id])
  );
  const months = new Map<string, { days: number; until: string; total: number; transactional: number; term: number }>();
  for (const [date, cash] of series["billetes-publico"]) {
    const day = [deposits.get(date), transactional.get(date), term.get(date), indexed.get(date)];
    if (day.some((v) => v === undefined) || (untilISO !== undefined && date > untilISO)) continue;
    const [all, liquid, fixed, uva] = day as number[];
    const sum = months.get(date.slice(0, 7)) ?? { days: 0, until: date, total: 0, transactional: 0, term: 0 };
    months.set(date.slice(0, 7), {
      days: sum.days + 1,
      until: date,
      total: sum.total + cash + all,
      transactional: sum.transactional + liquid,
      term: sum.term + fixed + uva,
    });
  }
  return [...months].map(([month, sum]) => {
    const index = (sum.transactional / sum.total) * 100;
    const fixed = (sum.term / sum.total) * 100;
    return {
      date: endOfMonthISO(month),
      until: sum.until,
      total: sum.total / sum.days,
      transactional: sum.transactional / sum.days,
      index,
      term: fixed,
      other: 100 - index - fixed,
    };
  });
}

export interface MoneyMixReading {
  last: MoneyMix;
  /**
   * El mismo mes del año anterior, y si el de ahora está en curso, hasta el mismo día: en diciembre los
   * pesos para gastar suben con el aguinaldo.
   */
  yearAgo: MoneyMix | null;
  /** Cambio en 12 meses descontada la inflación, en el último mes con IPC. */
  real: { date: string; transactional: number; total: number } | null;
}

export function readMoneyMix(rows: readonly MoneyMix[], series: MacroSeriesPoints): MoneyMixReading | null {
  const last = rows.at(-1);
  if (!last) return null;
  const byDate = new Map(rows.map((r) => [r.date, r]));
  const prices = new Map(series["ipc-indice"]);
  const before = (date: string) => endOfMonthISO(shiftMonth(date.slice(0, 7), -12));
  const real = [...rows].reverse().flatMap((now) => {
    const then = byDate.get(before(now.date));
    const [to, from] = [prices.get(now.date), prices.get(before(now.date))];
    if (!then || !to || !from) return [];
    const change = (key: "transactional" | "total") => (now[key] / then[key] / (to / from) - 1) * 100;
    return [{ date: now.date, transactional: change("transactional"), total: change("total") }];
  })[0];
  const cut = sameCutISO(last.until, before(last.date).slice(0, 7));
  const yearAgo = buildMoneyMix(series, cut).find((r) => r.date === before(last.date));
  return { last, yearAgo: yearAgo ?? null, real: real ?? null };
}
