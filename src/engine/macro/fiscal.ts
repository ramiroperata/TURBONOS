import type { MacroSeriesId } from "@/data/macro/catalog";
import type { FiscalMark } from "@/data/macro/fiscalTarget";
import { endOfMonthISO, shiftMonth } from "@/engine/macro/months";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { sumOfTwelveMonths, yearAgo } from "@/engine/macro/trade";
import type { MacroPoint } from "@/types/macro";

/**
 * Resultado fiscal del Sector Público Nacional y su meta con el FMI, en millones de pesos.
 *
 * El FMI cuenta el resultado primario de Hacienda sin los recursos extraordinarios: así dan los $4.426,8 y
 * $6.287,1 miles de millones que publicó para marzo y junio de 2026, y los $11.769,2 de 2025. Desde la tercera
 * revisión, de diciembre de 2026, tampoco cuenta como gasto lo que se le paga a la Ciudad por la cautelar de la
 * Corte. Con eso llega al resultado "según programa" que informa Hacienda, de donde salen esos pagos.
 */
export interface FiscalCheck {
  mark: FiscalMark;
  /** Hasta qué mes llega la cuenta: el de la meta o, si todavía no terminó, el último con dato. */
  until: string;
  primary: number;
  extraordinary: number;
  /** Los pagos a la Ciudad por la cautelar de la Corte. null si esta meta los cuenta como gasto. */
  court: number | null;
  /** El primario como lo cuenta el FMI. */
  counted: number;
  /** Lo que sobra o falta para la meta. */
  gap: number;
}

export interface FiscalYearMonth {
  date: string;
  /** Acumulado en el año. null en los meses sin dato. */
  counted: number | null;
  /** Acumulado en el año anterior, en pesos de ese año. */
  before: number | null;
  mark: number | null;
}

export interface FiscalTargetReading {
  year: string;
  /** Último mes con dato, YYYY-MM. */
  last: string;
  counted: number;
  months: FiscalYearMonth[];
  /** Las metas del año que ya vencieron y la próxima. */
  checks: FiscalCheck[];
  /** La que falta: qué tienen que sumar los meses que quedan. null si no hay otra en el año. */
  next: { check: FiscalCheck; months: string[]; needed: number; sameMonthsBefore: number | null } | null;
  /** Lo que espera el REM para todo el año. null si ya cerró o si la última encuesta es de otro año. */
  rem: { surveyed: string; year: number; rest: number; following: number | null } | null;
  /** La primera meta que ya se fijó para después de este año. */
  later: FiscalMark | null;
  /** El acumulado del año deja afuera los pagos a la Ciudad por la cautelar de la Corte. */
  courtExcluded: boolean;
  /** El del año anterior no: falta el resultado según programa de algún mes. */
  courtInBefore: boolean;
  /** Meses del año en que Hacienda no informó alguna de las partidas que se ajustan. */
  unadjusted: string[];
}

/** Va sólo en el monitoreo general, así que su aviso no aparece en la pantalla de mesa. Las demás de Hacienda fallan junto. */
export const FISCAL_SERIES: readonly MacroSeriesId[] = ["fiscal-primario"];

const monthOf = ([date]: MacroPoint) => date.slice(0, 7);
const total = (values: readonly number[]) => values.reduce((sum, v) => sum + v, 0);

export function readFiscalTarget(series: MacroSeriesPoints, marks: readonly FiscalMark[]): FiscalTargetReading | null {
  const lastPoint = series["fiscal-primario"].at(-1);
  if (!lastPoint) return null;
  const last = monthOf(lastPoint);
  const year = last.slice(0, 4);
  const [primary, extraordinary, program] = (["fiscal-primario", "fiscal-extraordinarios", "fiscal-programa"] as const).map(
    (id) => new Map(series[id].map((p) => [monthOf(p), p[1]]))
  );
  /** Los meses de enero a `month`. */
  const upTo = (month: string) => Array.from({ length: Number(month.slice(5)) }, (_, i) => `${month.slice(0, 4)}-${String(i + 1).padStart(2, "0")}`);
  const sumOf = (points: ReadonlyMap<string, number>, months: readonly string[]) =>
    months.every((m) => points.has(m)) ? total(months.map((m) => points.get(m)!)) : null;
  const own = marks.filter((m) => m.month.startsWith(year)).sort((a, b) => a.month.localeCompare(b.month));
  const upcoming = own.find((m) => m.month > last) ?? null;
  /** La definición con la que se mide el año: la de su próxima meta o, sin ninguna, la última que rigió. */
  const courtExcluded = (upcoming ?? own.at(-1) ?? marks.filter((m) => m.month < last).at(-1))?.courtExcluded ?? false;

  const extraordinaryIn = (months: readonly string[]) => total(months.map((m) => extraordinary.get(m) ?? 0));
  /** Hacienda no los publica sueltos: son lo que separa su resultado según programa del primario sin extraordinarios. */
  const courtIn = (months: readonly string[]) =>
    total(months.map((m) => (program.has(m) && primary.has(m) ? program.get(m)! - primary.get(m)! + (extraordinary.get(m) ?? 0) : 0)));
  const countedIn = (months: readonly string[], excludesCourt = courtExcluded) => {
    const sum = sumOf(primary, months);
    return sum === null ? null : sum - extraordinaryIn(months) + (excludesCourt ? courtIn(months) : 0);
  };
  const counted = countedIn(upTo(last));
  if (counted === null) return null;

  const checks = own
    .filter((m) => m.month <= last || m === upcoming)
    .map((mark): FiscalCheck => {
      const until = mark.month < last ? mark.month : last;
      const months = upTo(until);
      const value = countedIn(months, mark.courtExcluded)!;
      return {
        mark,
        until,
        primary: sumOf(primary, months)!,
        extraordinary: extraordinaryIn(months),
        court: mark.courtExcluded ? courtIn(months) : null,
        counted: value,
        gap: value - mark.amountM,
      };
    });

  const nextCheck = checks.find((c) => c.mark === upcoming) ?? null;
  const pending = upcoming ? upTo(upcoming.month).filter((m) => m > last) : [];
  const survey = series["rem-primario"].at(-1);
  const yearPrimary = sumOf(primary, upTo(last))!;
  return {
    year,
    last,
    counted,
    months: upTo(`${year}-12`).map((month) => ({
      date: endOfMonthISO(month),
      counted: month <= last ? countedIn(upTo(month)) : null,
      before: countedIn(upTo(shiftMonth(month, -12))),
      mark: own.find((m) => m.month === month)?.amountM ?? null,
    })),
    checks,
    next: nextCheck && { check: nextCheck, months: pending, needed: -nextCheck.gap, sameMonthsBefore: countedIn(pending.map((m) => shiftMonth(m, -12))) },
    rem:
      survey && survey[0].startsWith(year) && !last.endsWith("-12")
        ? {
            surveyed: survey[0],
            year: survey[1],
            rest: survey[1] - yearPrimary,
            following: series["rem-primario-siguiente"].find(([date]) => date === survey[0])?.[1] ?? null,
          }
        : null,
    later: marks.find((m) => m.month > `${year}-12`) ?? null,
    courtExcluded,
    courtInBefore: courtExcluded && upTo(`${Number(year) - 1}-12`).some((m) => !program.has(m)),
    unadjusted: upTo(last).filter((m) => !extraordinary.has(m) || (courtExcluded && !program.has(m))),
  };
}

export interface FiscalMonthRow {
  date: string;
  primary: number;
  interest: number | null;
  financial: number | null;
}

export interface FiscalFigure {
  value: number;
  yearAgo: number | null;
  twelve: number | null;
}

export interface FiscalMonthsReading {
  date: string;
  primary: FiscalFigure;
  interest: FiscalFigure | null;
  financial: FiscalFigure | null;
  rows: FiscalMonthRow[];
}

const MONTHS_SHOWN = 24;

/** El resultado de cada mes, y los últimos 12 sumados: en un mes solo pesan el aguinaldo y los cupones. */
export function readFiscalMonths(series: MacroSeriesPoints): FiscalMonthsReading | null {
  const date = series["fiscal-primario"].at(-1)?.[0];
  if (!date) return null;
  const figure = (points: readonly MacroPoint[]): FiscalFigure | null => {
    const value = points.find(([d]) => d === date)?.[1];
    return value === undefined ? null : { value, yearAgo: yearAgo(points, date), twelve: sumOfTwelveMonths(points, date) };
  };
  const [interest, financial] = [new Map(series["fiscal-intereses"]), new Map(series["fiscal-financiero"])];
  return {
    date,
    primary: figure(series["fiscal-primario"])!,
    interest: figure(series["fiscal-intereses"]),
    financial: figure(series["fiscal-financiero"]),
    rows: series["fiscal-primario"].slice(-MONTHS_SHOWN).map(([d, primary]) => ({ date: d, primary, interest: interest.get(d) ?? null, financial: financial.get(d) ?? null })),
  };
}

export interface RealGrowth {
  /** Contra el mismo mes de un año antes, descontada la inflación, en %. */
  points: MacroPoint[];
  /** De enero al último mes contra los mismos meses del año anterior. null si falta alguno. */
  yearToDate: number | null;
}

/** Cuánto creció una suma de pesos por encima de los precios. Cada mes se lleva a precios con su propio IPC. */
export function readRealGrowth(points: readonly MacroPoint[], ipc: readonly MacroPoint[]): RealGrowth {
  const index = new Map(ipc);
  const real = new Map(points.flatMap(([date, value]) => (index.has(date) ? [[date, value / index.get(date)!] as const] : [])));
  const before = (date: string) => real.get(endOfMonthISO(shiftMonth(date.slice(0, 7), -12)));
  const growth = [...real].flatMap(([date, value]): MacroPoint[] => {
    const base = before(date);
    return base ? [[date, (value / base - 1) * 100]] : [];
  });
  const last = [...real.keys()].at(-1);
  const months = last ? [...real.keys()].filter((d) => d.startsWith(last.slice(0, 4))) : [];
  const bases = months.map(before);
  const isWhole = last !== undefined && months.length === Number(last.slice(5, 7)) && bases.every((v) => v !== undefined);
  return {
    points: growth,
    yearToDate: isWhole ? (total(months.map((d) => real.get(d)!)) / total(bases as number[]) - 1) * 100 : null,
  };
}
