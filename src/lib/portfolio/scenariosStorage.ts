import { PORTFOLIO_EXTRA_PREFIX, readRawKey, writeKey } from "@/lib/storage";

/** Escenarios que arma el usuario para su cartera. Viven en el navegador, como la cartera. */
const SCENARIOS_KEY = `${PORTFOLIO_EXTRA_PREFIX}scenarios`;

/** Los movimientos de un escenario, todos a la vez. */
export interface ScenarioMoves {
  /** Suba del dólar, en %. Mueve igual el oficial, el MEP y el CCL. */
  fxPct: number;
  /** pb que suben las TIR de los bonos en dólares. */
  countryRiskBps: number;
  /** pb de TEA que suben las tasas en pesos. */
  arsRateBps: number;
  /** Puntos de más por mes en la inflación, y cuántos meses. */
  ipcPp: number;
  ipcMonths: number;
  /** Acciones argentinas, en dólares. */
  argStocksPct: number;
  /** S&P 500, en dólares. */
  spxPct: number;
}

export interface CustomScenario extends ScenarioMoves {
  id: string;
  name: string;
}

export const NO_MOVES: ScenarioMoves = {
  fxPct: 0,
  countryRiskBps: 0,
  arsRateBps: 0,
  ipcPp: 0,
  ipcMonths: 1,
  argStocksPct: 0,
  spxPct: 0,
};

/** Más allá de esto la cuenta deja de decir algo. */
export const SCENARIO_MOVE_LIMITS: Record<keyof ScenarioMoves, readonly [number, number]> = {
  fxPct: [-50, 300],
  countryRiskBps: [-2000, 5000],
  arsRateBps: [-5000, 10_000],
  ipcPp: [-10, 30],
  ipcMonths: [1, 12],
  argStocksPct: [-95, 300],
  spxPct: [-95, 100],
};

export const SCENARIO_NAME_MAX = 40;
export const MAX_SCENARIOS = 20;

const MOVE_KEYS = Object.keys(SCENARIO_MOVE_LIMITS) as Array<keyof ScenarioMoves>;

function readScenario(raw: unknown): CustomScenario | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  if (typeof row.id !== "string" || typeof row.name !== "string") return null;
  const id = row.id.trim().slice(0, 64);
  const name = row.name.trim().slice(0, SCENARIO_NAME_MAX);
  if (id === "" || name === "") return null;
  const moves = { ...NO_MOVES };
  for (const key of MOVE_KEYS) {
    const value = row[key];
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    const [min, max] = SCENARIO_MOVE_LIMITS[key];
    moves[key] = Math.min(max, Math.max(min, key === "ipcMonths" ? Math.round(value) : value));
  }
  return { id, name, ...moves };
}

/** Descarta los escenarios que no se pueden leer y acota cada movimiento a su rango. */
export function sanitizeScenarios(raw: unknown): CustomScenario[] {
  if (!Array.isArray(raw)) return [];
  const byId = new Map<string, CustomScenario>();
  for (const item of raw) {
    const scenario = readScenario(item);
    if (scenario && !byId.has(scenario.id)) byId.set(scenario.id, scenario);
  }
  return [...byId.values()].slice(0, MAX_SCENARIOS);
}

export const readRawScenarios = (): string | null => readRawKey(SCENARIOS_KEY);

export function parseScenarios(raw: string | null): CustomScenario[] {
  if (!raw) return [];
  try {
    return sanitizeScenarios(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function saveScenarios(scenarios: readonly CustomScenario[]): boolean {
  const clean = sanitizeScenarios(scenarios);
  return writeKey(SCENARIOS_KEY, clean.length === 0 ? null : JSON.stringify(clean));
}
