/**
 * De dónde salió el resultado de cada bono. Rueda por rueda, el retorno se abre en lo que pagaba su TIR
 * por el paso de los días (devengamiento), lo que ajustó su índice, lo que cambió la TIR y lo que se movió
 * su moneda. Lo que no entra en ninguna queda a la vista como residuo: las partes suman el resultado.
 */
import { historicalSettlementDate } from "@/engine/bondTrack";
import { cerReferenceDate } from "@/engine/cerProjection";
import { computeImpliedTEA, diffCalendarDays } from "@/engine/dcfEngine";
import type { ContributionLeg } from "@/engine/portfolio/contribution";
import { bondOf, dollarOf, feedKeyOf, type HeldPath } from "@/engine/portfolio/performance";
import { carryForward, pesosPer, type ReturnPanel } from "@/engine/portfolio/returnPanel";
import { bondFlowsSince, exSessionOf, flowAmount } from "@/lib/pastBondFlows";
import type { ReturnCurrency } from "@/types/portfolio";
import type { BondCatalogItem } from "@/types/turbonos";

const DAY_MS = 86_400_000;

/** Retorno de un bono entre su precio anterior y el de esta rueda, abierto. Fracciones del valor de partida. */
interface OpenedStep {
  /** Rueda del precio anterior. */
  from: number;
  carry: number;
  indexation: number;
  yieldMove: number;
}

export interface BondEffects {
  carry: number;
  /** CER o dólar oficial. null: el bono no ajusta. */
  indexation: number | null;
  yieldMove: number;
  /** null: el bono ya está en la moneda elegida. */
  fx: number | null;
  /** Precio de cada operación contra el cierre, gastos, efectos cruzados y ruedas que no se pudieron abrir. */
  residual: number;
}

export interface BondAttributionRow extends BondEffects {
  key: string;
  symbol: string;
  familyLabel: string;
  isOpen: boolean;
  pnl: number;
  /** Ruedas con tenencia en el período, y en cuántas se pudo abrir el retorno. */
  sessions: number;
  openedSessions: number;
}

/**
 * variable: sus pagos dependen de la TAMAR o de una opción, y sin saberlos no hay TIR. noHistory: no hay
 * cierres. noYield: ninguna rueda dio una TIR.
 */
export type UnopenedReason = "variable" | "noHistory" | "noYield";

export interface BondAttribution {
  /** Del que más sumó al que más restó. */
  rows: BondAttributionRow[];
  /** Suma de las filas. */
  total: BondEffects & { pnl: number };
  unopened: Array<{ key: string; symbol: string; reason: UnopenedReason }>;
}

interface TimedFlow {
  exSession: string;
  paidOn: string;
  amount: number | null;
}

const ratio = (a: number | null | undefined, b: number | null | undefined): number | null =>
  a === null || a === undefined || !b || !(b > 0) ? null : a / b;

const isVariable = (bond: BondCatalogItem) => bond.cashflows.some((f) => f.isVariableCoupon || f.isDualOption);

/** Pagos en la unidad propia del bono: dólares, pesos o, si ajusta, su valor antes de ajustar. */
function timedFlows(bond: BondCatalogItem, fromISO: string): TimedFlow[] {
  return bondFlowsSince(bond, fromISO).map((f) => ({
    ...exSessionOf(bond, f.date),
    amount: bond.type === "DOLLAR_LINKED" ? (f.usdAmount ?? null) : flowAmount(f),
  }));
}

/** Los pagos si se ejerce el put, y hasta qué rueda vale mirarlo así. Mismo criterio que `putHorizon.ts`. */
function flowsToPut(bond: BondCatalogItem, fromISO: string): { flows: TimedFlow[]; until: string } | null {
  const put = bond.embeddedPut;
  if (!put || bond.type !== "FIXED") return null;
  const { exSession, paidOn } = exSessionOf(bond, put.date);
  const onPut = bondFlowsSince(bond, fromISO).find((f) => f.date === put.date);
  const atPut = onPut ? flowAmount(onPut) : 0;
  const strike = atPut === null ? null : atPut + Math.max(0, put.strikePrice - (onPut?.amortization ?? 0));
  return { flows: [...timedFlows(bond, fromISO).filter((f) => f.paidOn < paidOn), { exSession, paidOn, amount: strike }], until: exSession };
}

/** CER de una fecha. Entre dos ruedas crece a tasa pareja, como lo publica el BCRA. null fuera de la historia. */
function cerAt(dates: readonly string[], cer: ReadonlyArray<number | null>, iso: string): number | null {
  const next = dates.findIndex((d, i) => d >= iso && cer[i] !== null);
  if (next < 0) return null;
  if (dates[next] === iso) return cer[next];
  const previous = cer.findLastIndex((v, i) => v !== null && i < next);
  if (previous < 0) return null;
  const share = (Date.parse(iso) - Date.parse(dates[previous])) / (Date.parse(dates[next]) - Date.parse(dates[previous]));
  return cer[previous]! * (cer[next]! / cer[previous]!) ** share;
}

/** Cuánto lleva ajustado el bono al liquidar cada rueda. null si no se conoce el índice. */
function indexPath(bond: BondCatalogItem, panel: ReturnPanel, settlements: readonly string[]): Array<number | null> | null {
  const { cer, fx } = panel.history;
  if (bond.type === "DOLLAR_LINKED") return carryForward(fx.official);
  if (bond.type !== "CER") return null;
  return settlements.map((s) => ratio(cerAt(panel.dates, cer, cerReferenceDate(s, bond.cerLagBusinessDays)), bond.cerBase));
}

const presentValue = (flows: readonly TimedFlow[], settlement: string, teaPct: number) =>
  flows.reduce((s, f) => s + f.amount! / (1 + teaPct / 100) ** (Math.max(0, diffCalendarDays(settlement, f.paidOn)) / 365), 0);

/** Los retornos de un bono, abiertos. No dependen de la moneda en la que se mire la cartera ni de la tenencia. */
function openReturns(key: string, bond: BondCatalogItem, panel: ReturnPanel, catalog: readonly BondCatalogItem[]): Array<OpenedStep | null> {
  const { dates, history } = panel;
  const steps: Array<OpenedStep | null> = dates.map(() => null);
  const feed = feedKeyOf(key, catalog);
  const closes = feed ? history.prices[feed] : undefined;
  if (!feed || !closes) return steps;
  const settlements = dates.map(historicalSettlementDate);
  const index = indexPath(bond, panel, settlements);
  const route = dollarOf(key, catalog);
  // La especie en pesos de un bono en dólares se lleva a dólares: su TIR es la de los dólares que paga.
  const perUnit = route && history.currency[feed] !== "USD" ? carryForward(history.fx[route]) : null;
  const own = closes.map((close, i) => {
    const inOwnMoney = perUnit ? ratio(close, perUnit[i]) : close;
    return index ? ratio(inOwnMoney, index[i]) : inOwnMoney;
  });

  const since = new Date(Date.parse(dates[0]) - 10 * DAY_MS).toISOString().slice(0, 10);
  const flows = timedFlows(bond, since);
  const toPut = flowsToPut(bond, since);
  let from = -1;
  for (let i = 0; i < dates.length; i++) {
    const start = from >= 0 ? own[from] : null;
    const isPaidOff = flows.every((f) => f.exSession <= dates[i]);
    if (own[i] !== null || isPaidOff) {
      if (start !== null && start > 0) {
        const all = toPut && dates[i] < toPut.until ? toPut.flows : flows;
        const pending = all.filter((f) => f.exSession > dates[from]);
        const daysTo = (f: TimedFlow) => diffCalendarDays(settlements[from], f.paidOn);
        const tea = pending.some((f) => f.amount === null)
          ? null
          : computeImpliedTEA(pending.map((f) => ({ daysFromSettlement: daysTo(f), nominalAmount: f.amount! })), start);
        const adjusted = index ? ratio(index[i], index[from]) : 1;
        if (tea !== null && adjusted !== null) {
          const left = pending.filter((f) => f.exSession > dates[i]);
          steps[i] = {
            from,
            carry: (1 + tea / 100) ** (diffCalendarDays(settlements[from], settlements[i]) / 365) - 1,
            indexation: adjusted - 1,
            // Ya cobrado del todo, no queda precio que pueda moverse.
            yieldMove: left.length === 0 ? 0 : (own[i]! - presentValue(left, settlements[i], tea)) / start,
          };
        }
      }
      from = i;
    }
    if (isPaidOff) break;
  }
  return steps;
}

const cache = new WeakMap<ReturnPanel, { catalog: readonly BondCatalogItem[]; steps: Map<string, Array<OpenedStep | null>> }>();

/** La TIR de cada rueda se busca una sola vez: cambiar de moneda o de período no la recalcula. */
function stepsOf(key: string, bond: BondCatalogItem, panel: ReturnPanel, catalog: readonly BondCatalogItem[]) {
  let hit = cache.get(panel);
  if (hit?.catalog !== catalog) {
    hit = { catalog, steps: new Map() };
    cache.set(panel, hit);
  }
  const steps = hit!.steps.get(key) ?? openReturns(key, bond, panel, catalog);
  hit!.steps.set(key, steps);
  return steps;
}

const sumOrNull = (values: ReadonlyArray<number | null>): number | null => {
  const known = values.filter((v): v is number => v !== null);
  return known.length === 0 ? null : known.reduce((s, v) => s + v, 0);
};

/** null si no hay bonos. `legs` son los resultados que se muestran; `held`, lo que valía cada activo en esas ruedas. */
export function attributeBonds(
  legs: readonly ContributionLeg[],
  held: ReadonlyMap<string, HeldPath>,
  panel: ReturnPanel,
  catalog: readonly BondCatalogItem[],
  currency: ReturnCurrency
): BondAttribution | null {
  const rows: BondAttributionRow[] = [];
  const unopened: BondAttribution["unopened"] = [];
  for (const { key, symbol, familyLabel, isOpen, pnl } of legs) {
    const found = bondOf(key, catalog);
    if (!found) continue;
    const { bond } = found;
    const path = held.get(key);
    if (isVariable(bond) || !path) {
      unopened.push({ key, symbol, reason: isVariable(bond) ? "variable" : "noHistory" });
      continue;
    }
    const steps = stepsOf(key, bond, panel, catalog);
    const { opening } = path;
    const opened = new Set<number>();
    let [carry, indexation, yieldMove] = [0, 0, 0];
    steps.forEach((step, i) => {
      if (!step || !(opening[i] > 0)) return;
      carry += opening[i] * step.carry;
      indexation += opening[i] * step.indexation;
      yieldMove += opening[i] * step.yieldMove;
      // Una rueda sin precio queda medida en la siguiente que lo tiene.
      for (let day = step.from + 1; day <= i; day++) if (opening[day] > 0) opened.add(day);
    });
    if (opened.size === 0) {
      unopened.push({ key, symbol, reason: "noYield" });
      continue;
    }
    // En pesos reales, lo que mueve a la moneda es la inflación: el resto de la Cartera no la separa.
    const fx = path.fxPnl ?? (currency === "REAL" ? realMoves(key, opening, panel, catalog) : null);
    const indexed = bond.type === "CER" || bond.type === "DOLLAR_LINKED" ? indexation : null;
    rows.push({
      key,
      symbol,
      familyLabel,
      isOpen,
      pnl,
      carry,
      indexation: indexed,
      yieldMove,
      fx,
      residual: pnl - carry - (indexed ?? 0) - yieldMove - (fx ?? 0),
      sessions: opening.filter((v) => v > 0).length,
      openedSessions: opened.size,
    });
  }
  if (rows.length === 0 && unopened.length === 0) return null;
  rows.sort((a, b) => b.pnl - a.pnl);
  const sum = (pick: (r: BondAttributionRow) => number) => rows.reduce((s, r) => s + pick(r), 0);
  return {
    rows,
    total: {
      pnl: sum((r) => r.pnl),
      carry: sum((r) => r.carry),
      indexation: sumOrNull(rows.map((r) => r.indexation)),
      yieldMove: sum((r) => r.yieldMove),
      fx: sumOrNull(rows.map((r) => r.fx)),
      residual: sum((r) => r.residual),
    },
    unopened,
  };
}

/** Lo que cambió el poder de compra de la moneda del bono, sobre lo que valía al empezar cada rueda. */
function realMoves(key: string, opening: readonly number[], panel: ReturnPanel, catalog: readonly BondCatalogItem[]): number {
  const route = dollarOf(key, catalog);
  const from = route ? carryForward(panel.history.fx[route]) : panel.dates.map(() => 1);
  const to = pesosPer(panel, "REAL");
  const level = from.map((f, i) => ratio(f, to[i]));
  return opening.reduce((s, v, i) => s + (v > 0 ? v * ((ratio(level[i], level[i - 1]) ?? 1) - 1) : 0), 0);
}
