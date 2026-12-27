/**
 * Proyección sobre los pesos permitidos: cada uno entre su mínimo y su máximo, que sumen 1 y que ningún
 * grupo pase su tope. Es el paso que mantiene al optimizador dentro de las restricciones.
 */

export interface FeasibleSet {
  lower: readonly number[];
  upper: readonly number[];
  /** Posiciones de cada grupo y cuánto puede sumar. */
  groups: ReadonlyArray<{ members: readonly number[]; cap: number }>;
}

const SUM_EPS = 1e-9;
const MAX_BISECTIONS = 200;
const DYKSTRA_MAX_CYCLES = 5000;
const DYKSTRA_TOL = 1e-13;
/** Cuánto puede pasarse una restricción al terminar las proyecciones alternadas. */
export const FEASIBILITY_TOL = 1e-7;

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const sumAt = (w: readonly number[], members: readonly number[]) => members.reduce((s, i) => s + w[i], 0);

/**
 * λ tal que Σ clamp(vᵢ − max(λ, pisoᵢ)) = objetivo. La suma baja con λ y es lineal por tramos: se acota por
 * bisección y, ya dentro del tramo, se resuelve exacta.
 */
function solveShift(
  v: readonly number[],
  lower: readonly number[],
  upper: readonly number[],
  target: number,
  floor?: readonly number[]
): number {
  const at = (lambda: number) => {
    let sum = 0;
    let free = 0;
    for (let i = 0; i < v.length; i++) {
      const isFloored = floor !== undefined && floor[i] > lambda;
      const x = v[i] - (isFloored ? floor[i] : lambda);
      if (x <= lower[i]) sum += lower[i];
      else if (x >= upper[i]) sum += upper[i];
      else {
        sum += x;
        if (!isFloored) free += 1;
      }
    }
    return { sum, free };
  };
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < v.length; i++) {
    lo = Math.min(lo, v[i] - upper[i]);
    hi = Math.max(hi, v[i] - lower[i]);
  }
  lo -= 1;
  hi += 1;
  let lambda = (lo + hi) / 2;
  for (let k = 0; k < MAX_BISECTIONS && hi - lo > 0; k++) {
    const { sum, free } = at(lambda);
    const gap = sum - target;
    if (Math.abs(gap) < 1e-15) break;
    if (gap > 0) lo = lambda;
    else hi = lambda;
    // Dentro del tramo lineal este paso cae justo en la solución.
    const exact = free > 0 ? lambda + gap / free : NaN;
    const next = exact > lo && exact < hi ? exact : (lo + hi) / 2;
    if (next === lambda) break;
    lambda = next;
  }
  return lambda;
}

const isDisjoint = (groups: FeasibleSet["groups"]) => {
  const all = groups.flatMap((g) => g.members);
  return new Set(all).size === all.length;
};

/** Por qué no hay ningún peso posible. null si lo hay. */
export function infeasibility(set: FeasibleSet): string | null {
  const { lower, upper, groups } = set;
  const total = (a: readonly number[]) => a.reduce((s, x) => s + x, 0);
  if (lower.some((l, i) => l > upper[i] + SUM_EPS)) return "Hay un activo con el mínimo por encima de su máximo.";
  if (total(lower) > 1 + SUM_EPS) return "Los mínimos por activo suman más de 100%.";
  if (total(upper) < 1 - SUM_EPS) return "Los máximos por activo no alcanzan a sumar 100%.";
  if (groups.some((g) => sumAt(lower, g.members) > g.cap + SUM_EPS)) return "Los mínimos de un grupo superan su tope.";
  if (isDisjoint(groups)) {
    const grouped = new Set(groups.flatMap((g) => g.members));
    const room =
      groups.reduce((s, g) => s + Math.min(g.cap, sumAt(upper, g.members)), 0) + upper.reduce((s, u, i) => (grouped.has(i) ? s : s + u), 0);
    return room < 1 - SUM_EPS ? "Con los topes por grupo no se llega a 100%." : null;
  }
  const w = projectWeights(upper.map(() => 1 / upper.length), set);
  return isWithin(w, set) ? null : "Los topes por grupo no son compatibles entre sí.";
}

export function isWithin(w: readonly number[], { lower, upper, groups }: FeasibleSet, tol = FEASIBILITY_TOL): boolean {
  return (
    Math.abs(w.reduce((s, x) => s + x, 0) - 1) <= tol &&
    w.every((x, i) => x >= lower[i] - tol && x <= upper[i] + tol) &&
    groups.every((g) => sumAt(w, g.members) <= g.cap + tol)
  );
}

/** El punto permitido más cercano a `v`. Supone que hay alguno: ver `infeasibility`. */
export function projectWeights(v: readonly number[], set: FeasibleSet): number[] {
  const { lower, upper, groups } = set;
  const onBox = (x: readonly number[], floor?: readonly number[]) => {
    const lambda = solveShift(x, lower, upper, 1, floor);
    return x.map((xi, i) => clamp(xi - (floor ? Math.max(lambda, floor[i]) : lambda), lower[i], upper[i]));
  };
  const w = onBox(v);
  if (groups.every((g) => sumAt(w, g.members) <= g.cap)) return w;
  if (isDisjoint(groups)) {
    // Un grupo que llega a su tope se corre por su cuenta: ese corrimiento es el piso de λ para sus activos.
    const floor = v.map(() => -Infinity);
    for (const { members, cap } of groups) {
      const pick = (a: readonly number[]) => members.map((i) => a[i]);
      if (sumAt(upper, members) <= cap) continue;
      const shift = solveShift(pick(v), pick(lower), pick(upper), cap);
      for (const i of members) floor[i] = shift;
    }
    return onBox(v, floor);
  }
  return alternateProjections(v, set, onBox);
}

/** Dykstra: con grupos que comparten activos no hay fórmula, y alternar proyecciones llega al mismo punto. */
function alternateProjections(v: readonly number[], { groups }: FeasibleSet, onBox: (x: readonly number[]) => number[]): number[] {
  let w = [...v];
  let boxStep = v.map(() => 0);
  const groupStep = groups.map(() => 0);
  for (let cycle = 0; cycle < DYKSTRA_MAX_CYCLES; cycle++) {
    const before = w;
    const x = [...w];
    groups.forEach(({ members, cap }, g) => {
      for (const i of members) x[i] += groupStep[g];
      groupStep[g] = Math.max(0, (sumAt(x, members) - cap) / members.length);
      for (const i of members) x[i] -= groupStep[g];
    });
    const shifted = x.map((xi, i) => xi + boxStep[i]);
    w = onBox(shifted);
    boxStep = shifted.map((s, i) => s - w[i]);
    if (w.every((wi, i) => Math.abs(wi - before[i]) < DYKSTRA_TOL) && groups.every((g) => sumAt(w, g.members) <= g.cap + FEASIBILITY_TOL / 10)) break;
  }
  return w;
}
