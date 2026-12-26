/**
 * Cuánto aportó cada activo al rendimiento. Una sola regla para todas las miradas: el aporte es el
 * resultado del activo sobre el capital medio de la cartera, así que la suma de los aportes es, por
 * construcción, el retorno sobre ese capital. En cada fila, aporte = peso medio × retorno propio.
 */
import type { HoldingClass } from "@/types/portfolio";

/** De dónde salió un resultado. Las partes suman el resultado. */
export interface ResultSplit {
  /** Cambio de valor en la moneda del activo. Incluye el capital que devolvió un bono. */
  price: number;
  /** Cupones y dividendos. null: van dentro de `price`. */
  income: number | null;
  /** Lo que se movió la moneda del activo contra la elegida. null: es la misma, o no se separa. */
  fx: number | null;
}

export interface ContributionLeg {
  key: string;
  symbol: string;
  name: string;
  holdingClass: HoldingClass;
  familyLabel: string;
  isOpen: boolean;
  /** Resultado en plata, en la moneda elegida. */
  pnl: number;
  /** Capital puesto en cada tramo del período. Todos los activos traen la misma cantidad de tramos. */
  capital: readonly number[];
  /** null: no se puede separar. */
  split: ResultSplit | null;
}

export type ContributionGrouping = "asset" | "family";

export interface ContributionRow {
  id: string;
  label: string;
  detail: string;
  isOpen: boolean;
  /** Parte del capital medio mientras estuvo en la cartera, en %. */
  weightPct: number;
  /** Resultado sobre su propio capital medio, en %. null si nunca tuvo capital en el período. */
  ownPct: number | null;
  /** Aporte al retorno de la cartera, en puntos porcentuales. */
  points: number;
  amount: number;
  split: ResultSplit | null;
}

export interface ContributionRead {
  /** Del que más sumó al que más restó. */
  rows: ContributionRow[];
  /** Resultado sobre el capital medio, en %: la suma de los aportes. */
  totalPct: number;
  amount: number;
  capital: number;
}

/** Promedio de los tramos con capital: un tramo afuera del mercado no achica la base. */
function meanWhileHeld(path: readonly number[]): number {
  const held = path.filter((c) => c > 0);
  return held.length === 0 ? 0 : held.reduce((s, c) => s + c, 0) / held.length;
}

const sumPaths = (legs: readonly ContributionLeg[]): number[] =>
  (legs[0]?.capital ?? []).map((_, i) => legs.reduce((s, l) => s + l.capital[i], 0));

const sumOrNull = (values: ReadonlyArray<number | null>): number | null => {
  const known = values.filter((v): v is number => v !== null);
  return known.length === 0 ? null : known.reduce((s, v) => s + v, 0);
};

function sumSplits(legs: readonly ContributionLeg[]): ResultSplit | null {
  const splits = legs.flatMap((l) => (l.split ? [l.split] : []));
  if (splits.length < legs.length) return null;
  return {
    price: splits.reduce((s, p) => s + p.price, 0),
    income: sumOrNull(splits.map((p) => p.income)),
    fx: sumOrNull(splits.map((p) => p.fx)),
  };
}

/** null si no hubo capital puesto: sin base no hay retorno. */
export function contribute(legs: readonly ContributionLeg[], groupBy: ContributionGrouping): ContributionRead | null {
  const capital = meanWhileHeld(sumPaths(legs));
  if (!(capital > 0)) return null;
  const groups = new Map<string, ContributionLeg[]>();
  for (const leg of legs) {
    const id = groupBy === "asset" ? leg.key : leg.familyLabel;
    groups.set(id, [...(groups.get(id) ?? []), leg]);
  }
  const rows = [...groups].map(([id, members]): ContributionRow => {
    const amount = members.reduce((s, l) => s + l.pnl, 0);
    const own = meanWhileHeld(sumPaths(members));
    const [first] = members;
    return {
      id,
      label: groupBy === "asset" ? first.symbol : first.familyLabel,
      detail: groupBy === "asset" ? first.familyLabel : members.length === 1 ? first.symbol : `${members.length} activos`,
      isOpen: members.some((l) => l.isOpen),
      weightPct: (own / capital) * 100,
      ownPct: own > 0 ? (amount / own) * 100 : null,
      points: (amount / capital) * 100,
      amount,
      split: sumSplits(members),
    };
  });
  const amount = legs.reduce((s, l) => s + l.pnl, 0);
  return { rows: rows.sort((a, b) => b.points - a.points), totalPct: (amount / capital) * 100, amount, capital };
}

/**
 * Redondea para que las cifras que se ven sumen el total que se ve. El ajuste, de una unidad del
 * último decimal, va a las que más habían perdido al redondear.
 */
export function closeRounded(values: readonly number[], decimals: number): number[] {
  const unit = 10 ** decimals;
  const scaled = values.map((v) => v * unit);
  const floors = scaled.map(Math.floor);
  const missing = Math.round(scaled.reduce((s, v) => s + v, 0)) - floors.reduce((s, v) => s + v, 0);
  const order = scaled.map((v, i) => [v - floors[i], i] as const).sort((a, b) => b[0] - a[0]);
  const bumped = new Set(order.slice(0, Math.max(0, missing)).map(([, i]) => i));
  return floors.map((v, i) => (v + (bumped.has(i) ? 1 : 0)) / unit);
}
