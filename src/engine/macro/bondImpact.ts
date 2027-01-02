import { createBondShocker, lastIpcMonthOf, NO_SHOCK, type MacroShock, type ShockContext } from "@/engine/bondShocks";
import { tamarTnaToTea } from "@/engine/dcfEngine";
import { shiftMonth } from "@/engine/macro/months";
import { oneYearBefore } from "@/engine/macro/points";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { averageMiss, readSurprises } from "@/engine/macro/surprise";
import { runMacroShock, type HoldingMove, type StressBetas } from "@/engine/portfolio/stress";
import { atPutHorizon } from "@/engine/putHorizon";
import { isArgTradingDay } from "@/lib/calendarAR";
import type { MacroPoint } from "@/types/macro";
import type { HoldingClass, PortfolioBook } from "@/types/portfolio";
import type { BondValuation } from "@/types/turbonos";

/**
 * Del dato a los bonos: cuánto gana o pierde cada uno si la inflación, el dólar, la tasa en pesos o
 * el riesgo país se mueven. Es una cuenta, no un pronóstico ni lo que pasó otras veces: para eso está
 * `releaseReaction.ts`.
 */
export const IMPACT_FACTORS = ["ipc", "dolar", "tasa", "riesgo"] as const;
export type ImpactFactor = (typeof IMPACT_FACTORS)[number];

/** Lo que elige quien mira. */
export interface ShockInputs {
  /** Puntos de más en la inflación del próximo dato. */
  ipcPp: number;
  /** Cuántos meses seguidos da distinto. */
  ipcMonths: number;
  /** % de suba del dólar oficial. */
  fxPct: number;
  /** pb de TEA. */
  arsRateBps: number;
  /** pb de TIR en dólares. */
  countryRiskBps: number;
}

export type ImpactCurrency = "ARS" | "USD";

/** Un mes de ruedas: el plazo con el que se mide el movimiento típico. */
const TYPICAL_SESSIONS = 20;
const MISSES_AVERAGED = 12;

const median = (values: readonly number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

function typicalChange(points: readonly MacroPoint[], change: (from: number, to: number) => number): number | null {
  const last = points.at(-1);
  if (!last) return null;
  // El riesgo país también se publica en feriados argentinos: solo cuentan las ruedas.
  const year = points.filter(([date]) => date >= oneYearBefore(last[0]) && isArgTradingDay(date));
  return median(year.slice(TYPICAL_SESSIONS).map(([, to], i) => Math.abs(change(year[i][1], to))));
}

/**
 * Cuánto se mueve cada factor en un mes común: la mediana de los cambios de 20 ruedas del último año.
 * Para la inflación, cuánto se equivocó el REM en promedio en los últimos 12 datos. null si falta la serie.
 */
export function typicalMoves(series: MacroSeriesPoints): Record<ImpactFactor, number | null> {
  return {
    ipc: averageMiss(readSurprises(series).inflacion.slice(-MISSES_AVERAGED)),
    dolar: typicalChange(series["dolar-oficial"], (a, b) => (b / a - 1) * 100),
    tasa: typicalChange(series.tamar, (a, b) => (tamarTnaToTea(b) - tamarTnaToTea(a)) * 100),
    riesgo: typicalChange(series["riesgo-pais"], (a, b) => b - a),
  };
}

/** Con qué se abre la pantalla si falta la serie para medir el movimiento típico. */
const WITHOUT_HISTORY: Record<ImpactFactor, number> = { ipc: 0.2, dolar: 1, tasa: 100, riesgo: 50 };
const STEP: Record<ImpactFactor, number> = { ipc: 0.1, dolar: 0.5, tasa: 25, riesgo: 25 };

/** El movimiento típico, redondeado a un número que se pueda decir. */
export function defaultInputs(typical: Record<ImpactFactor, number | null>): ShockInputs {
  const rounded = (factor: ImpactFactor) => {
    const value = typical[factor] ?? WITHOUT_HISTORY[factor];
    return Math.round(Math.max(1, Math.round(value / STEP[factor])) * STEP[factor] * 10) / 10;
  };
  return {
    ipcPp: rounded("ipc"),
    ipcMonths: 1,
    fxPct: rounded("dolar"),
    arsRateBps: rounded("tasa"),
    countryRiskBps: rounded("riesgo"),
  };
}

/** Mes del próximo IPC (yyyy-MM): el que sigue al último publicado. Sin la serie, el mes pasado. */
export function nextIpcMonthOf(series: Pick<MacroSeriesPoints, "inflacion-mensual">, todayISO: string): string {
  const last = series["inflacion-mensual"].at(-1)?.[0].slice(0, 7);
  return shiftMonth(last ?? todayISO.slice(0, 7), last ? 1 : -1);
}

/** Los del catálogo, con lo que descuenta el mercado; las ONs, con su valuación de Cartera. */
export function withPortfolioBonds(market: readonly BondValuation[], portfolio: readonly BondValuation[]): BondValuation[] {
  const known = new Set(market.map((v) => v.bond.ticker));
  return [...market, ...portfolio.filter((v) => !known.has(v.bond.ticker))];
}

/** Los movimientos elegidos, con los meses de inflación a partir del próximo que se publica. */
export function toShock(inputs: ShockInputs, nextIpcMonth: string): MacroShock {
  return {
    ipcPp: inputs.ipcPp,
    ipcMonths: Array.from({ length: Math.max(1, inputs.ipcMonths) }, (_, i) => shiftMonth(nextIpcMonth, i)),
    fxPct: inputs.fxPct,
    arsRateBps: inputs.arsRateBps,
    countryRiskBps: inputs.countryRiskBps,
  };
}

const only = (shock: MacroShock, factor: ImpactFactor): MacroShock => {
  switch (factor) {
    case "ipc":
      return { ...NO_SHOCK, ipcPp: shock.ipcPp, ipcMonths: shock.ipcMonths };
    case "dolar":
      return { ...NO_SHOCK, fxPct: shock.fxPct };
    case "tasa":
      return { ...NO_SHOCK, arsRateBps: shock.arsRateBps };
    case "riesgo":
      return { ...NO_SHOCK, countryRiskBps: shock.countryRiskBps };
  }
};

/** % que gana o pierde por cada movimiento por separado, y con todos juntos. */
export interface Impact {
  byFactor: Record<ImpactFactor, number>;
  /** Todos a la vez. No es la suma: los movimientos se multiplican entre sí. */
  total: number;
}

export interface BondImpactRow extends Impact {
  ticker: string;
  maturityDate: string;
  /** Fecha del put, si el tenedor tiene uno por delante: la duration y la suba de tasa se miden hasta ahí. */
  putDate: string | null;
  modifiedDuration: number | null;
  /** Último dato de inflación que entra en su pago final (yyyy-MM). null si no ajusta o ya está fijado. */
  lastIpcMonth: string | null;
}

const FAMILIES = [
  { id: "fija", label: "Tasa fija", has: (v: BondValuation) => v.bond.type === "FIXED" },
  { id: "cer", label: "CER", has: (v: BondValuation) => v.bond.type === "CER" },
  { id: "tamar", label: "TAMAR", has: (v: BondValuation) => v.bond.type === "TAMAR" },
  { id: "dual-cer", label: "Dual CER/TAMAR", has: (v: BondValuation) => v.bond.type === "DUAL_CER_TAMAR" },
  { id: "dual-dl", label: "Dual dólar/TAMAR", has: (v: BondValuation) => v.bond.type === "DUAL_TAMAR_DL" },
  { id: "dl", label: "Dólar linked", has: (v: BondValuation) => v.bond.type === "DOLLAR_LINKED" },
  { id: "globales", label: "Globales", has: (v: BondValuation) => v.bond.type === "HARD_DOLLAR" && v.bond.law === "NY" },
  { id: "bonares", label: "Bonares", has: (v: BondValuation) => v.bond.type === "HARD_DOLLAR" && v.bond.law !== "NY" },
  { id: "bopreal", label: "BOPREAL", has: (v: BondValuation) => v.bond.type === "BOPREAL" },
] as const;
export type ImpactFamilyId = (typeof FAMILIES)[number]["id"];

export interface FamilyImpact extends Impact {
  id: ImpactFamilyId;
  label: string;
  /** Por vencimiento. */
  rows: BondImpactRow[];
}

type Measure = (v: BondValuation) => Impact | null;

function createMeasure(shock: MacroShock, ctx: ShockContext, currency: ImpactCurrency): Measure {
  // En dólares se divide por el MEP nuevo, que sube con el oficial porque la brecha no cambia.
  const reader = (part: MacroShock) => {
    const move = createBondShocker(part, ctx);
    const fx = currency === "USD" ? 1 + part.fxPct / 100 : 1;
    return (v: BondValuation) => {
      const inPesos = move(v);
      return inPesos === null ? null : ((1 + inPesos) / fx - 1) * 100;
    };
  };
  const total = reader(shock);
  const parts = IMPACT_FACTORS.map((factor) => [factor, reader(only(shock, factor))] as const);
  return (v) => {
    const all = total(v);
    if (all === null) return null;
    const byFactor = Object.fromEntries(parts.map(([factor, read]) => [factor, read(v) ?? 0])) as Record<ImpactFactor, number>;
    return { byFactor, total: all };
  };
}

const average = (values: readonly number[]) => values.reduce((sum, x) => sum + x, 0) / values.length;

function averageImpact(rows: readonly Impact[]): Impact {
  return {
    byFactor: Object.fromEntries(IMPACT_FACTORS.map((f) => [f, average(rows.map((r) => r.byFactor[f]))])) as Record<ImpactFactor, number>,
    total: average(rows.map((r) => r.total)),
  };
}

/** Cada bono con precio, agrupado por familia. El número de la familia es el promedio simple de los suyos. */
export function buildBondImpact(input: {
  valuations: readonly BondValuation[];
  shock: MacroShock;
  ctx: ShockContext;
  currency: ImpactCurrency;
}): FamilyImpact[] {
  const measure = createMeasure(input.shock, input.ctx, input.currency);
  return FAMILIES.flatMap(({ id, label, has }) => {
    const rows = input.valuations.filter(has).flatMap((v): BondImpactRow[] => {
      const impact = measure(v);
      const horizon = atPutHorizon(v);
      return impact === null
        ? []
        : [
            {
              ...impact,
              ticker: v.bond.ticker,
              maturityDate: v.bond.maturityDate,
              putDate: horizon.putHorizon?.date ?? null,
              modifiedDuration: horizon.modifiedDuration,
              lastIpcMonth: lastIpcMonthOf(v, input.ctx.rem),
            },
          ];
    });
    const endOf = (r: BondImpactRow) => r.putDate ?? r.maturityDate;
    rows.sort((a, b) => endOf(a).localeCompare(endOf(b)) || a.ticker.localeCompare(b.ticker));
    return rows.length > 0 ? [{ id, label, rows, ...averageImpact(rows) }] : [];
  });
}

export interface HoldingImpact extends Impact {
  key: string;
  symbol: string;
  name: string;
  holdingClass: HoldingClass;
  /** Valor de hoy en la moneda elegida. */
  value: number;
  /** El movimiento supone una beta de 1, porque no hay historia para medirla. */
  assumedBeta: boolean;
}

export interface PortfolioImpact {
  /** De mayor a menor resultado en valor absoluto. Los importes van en la moneda elegida. */
  holdings: HoldingImpact[];
  value: number;
  /** Plata ganada o perdida, no %. */
  byFactor: Record<ImpactFactor, number>;
  total: number;
  /** Tenencias que no se pudieron medir, casi siempre porque no tienen precio. */
  unmeasured: string[];
  /** Caja en negativo, en la moneda elegida: es una deuda, casi siempre por depósitos sin cargar, y no entra en la cuenta. 0 si no hay. */
  negativeCash: number;
  /** Se pidió en dólares y no hay MEP para convertir. */
  missingMep: boolean;
}

/**
 * Lo mismo sobre toda la cartera: cuánta plata se gana o se pierde. Los bonos se mueven como en la tabla de
 * arriba; las acciones, los CEDEARs, los fondos y el efectivo, con las reglas de `portfolio/stress.ts`.
 * null si no hay tenencias.
 */
export function buildPortfolioImpact(input: {
  book: PortfolioBook;
  valuations: readonly BondValuation[];
  betas: StressBetas;
  shock: MacroShock;
  ctx: ShockContext;
  currency: ImpactCurrency;
}): PortfolioImpact | null {
  const { book, valuations, betas, shock, ctx, currency } = input;
  if (book.holdings.length === 0) return null;
  const { mep } = book.fx;
  const missingMep = currency === "USD" && mep === null;
  const run = (part: MacroShock) => runMacroShock(book, valuations, ctx, betas, part).moves;
  const parts = IMPACT_FACTORS.map((factor) => [factor, new Map(run(only(shock, factor)).map((m) => [m.key, m]))] as const);
  const pnl = (m: HoldingMove | undefined) => (currency === "USD" ? m?.pnlUsd : m?.pnlArs) ?? 0;

  const unmeasured = new Set(book.holdings.filter((h) => h.holdingClass !== "cash" && h.quantity > 0 && !(h.valueArs > 0)).map((h) => h.symbol));
  // Un bono comprado en pesos y en dólares son dos tenencias: acá se suman.
  const merged = new Map<string, HoldingImpact>();
  for (const m of missingMep ? [] : run(shock)) {
    if (m.move === null) {
      unmeasured.add(m.symbol);
      continue;
    }
    const key = m.holdingClass === "cash" ? m.key : `${m.holdingClass}:${m.symbol}`;
    const before = merged.get(key);
    merged.set(key, {
      key,
      symbol: m.symbol,
      name: m.name,
      holdingClass: m.holdingClass,
      value: (before?.value ?? 0) + (currency === "USD" ? m.valueArs / mep! : m.valueArs),
      assumedBeta: (before?.assumedBeta ?? false) || m.assumedBeta,
      byFactor: Object.fromEntries(parts.map(([f, moves]) => [f, (before?.byFactor[f] ?? 0) + pnl(moves.get(m.key))])) as Record<ImpactFactor, number>,
      total: (before?.total ?? 0) + pnl(m),
    });
  }
  const negativeCashArs = book.holdings.reduce((s, h) => s + (h.holdingClass === "cash" ? Math.min(h.valueArs, 0) : 0), 0);
  const holdings = [...merged.values()].sort((a, b) => Math.abs(b.total) - Math.abs(a.total) || b.value - a.value);
  const sum = (pick: (h: HoldingImpact) => number) => holdings.reduce((acc, h) => acc + pick(h), 0);
  return {
    holdings,
    value: sum((h) => h.value),
    byFactor: Object.fromEntries(IMPACT_FACTORS.map((f) => [f, sum((h) => h.byFactor[f])])) as Record<ImpactFactor, number>,
    total: sum((h) => h.total),
    unmeasured: [...unmeasured],
    negativeCash: missingMep ? 0 : negativeCashArs / (currency === "USD" ? mep! : 1),
    missingMep,
  };
}

/** Los que más ganan y los que más pierden con todo junto. Los que quedan casi igual no van. */
export function rankBonds(families: readonly FamilyImpact[], count: number): { winners: BondImpactRow[]; losers: BondImpactRow[] } {
  const rows = families.flatMap((f) => f.rows).sort((a, b) => b.total - a.total);
  const visible = (r: BondImpactRow) => Math.abs(r.total) >= 0.005;
  return {
    winners: rows.filter((r) => r.total > 0 && visible(r)).slice(0, count),
    losers: rows.filter((r) => r.total < 0 && visible(r)).reverse().slice(0, count),
  };
}
