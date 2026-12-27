/**
 * Qué le pasa a cada tenencia y al total si se mueven el dólar, las tasas o las acciones. Los bonos se
 * revalúan con `bondShocks.ts` y `portfolioRiskEngine.ts`; acá solo se suma lo que no es un bono, con
 * una regla por clase de activo que siempre se informa.
 */
import { createBondShocker, NO_SHOCK, repriceYieldDeltaPct, type MacroShock, type ShockContext } from "@/engine/bondShocks";
import { cerOfficialPeriod, lastKnownCerDate } from "@/engine/cerProjection";
import { shiftMonth } from "@/engine/macro/months";
import { computePortfolioRiskAnalysis } from "@/engine/portfolioRiskEngine";
import { assetReturns, BENCHMARK_PRESETS, benchmarkReturns, type ReturnPanel } from "@/engine/portfolio/returnPanel";
import { dollarReturns, readBeta, type BetaReading } from "@/engine/portfolio/risk";
import type { MarketEpisode } from "@/data/portfolio/episodes";
import type { CleanHistory } from "@/lib/portfolio/priceHistory";
import type { ScenarioMoves } from "@/lib/portfolio/scenariosStorage";
import type { BookHolding, FeedKey, PortfolioBook } from "@/types/portfolio";
import type { BondValuation, LiveFxSnapshot, PortfolioLedgerHolding, RemDefaults, ScenarioAssumptions } from "@/types/turbonos";

// ---------------------------------------------------------------------------
// Betas
// ---------------------------------------------------------------------------

/** Ruedas con las que se miden las betas de los escenarios: hasta tres años. */
export const BETA_SESSIONS = 756;

export interface StressBetas {
  /** Canasta de acciones argentinas en pesos contra el MEP: una sola para todas. */
  basketVsDollar: BetaReading | null;
  /** Por clave de tenencia. Acciones, en dólares MEP, contra los soberanos en dólares. */
  stockVsSovereigns: Record<string, BetaReading>;
  /** Acciones, en dólares MEP, contra la canasta de acciones argentinas. */
  stockVsBasket: Record<string, BetaReading>;
  /** CEDEARs contra el CEDEAR del SPY, los dos en dólares CCL. */
  cedearVsSpx: Record<string, BetaReading>;
}

const preset = (id: string) => BENCHMARK_PRESETS.find((b) => b.id === id)!;

export function buildStressBetas(panel: ReturnPanel | null, holdings: readonly BookHolding[]): StressBetas {
  const betas: StressBetas = { basketVsDollar: null, stockVsSovereigns: {}, stockVsBasket: {}, cedearVsSpx: {} };
  if (!panel) return betas;
  const recent = <T>(series: readonly T[]) => series.slice(-BETA_SESSIONS);
  betas.basketVsDollar = readBeta(
    recent(benchmarkReturns(panel, preset("acciones-ar"), "ARS")),
    recent(dollarReturns(panel, "ARS"))
  );
  const basket = recent(benchmarkReturns(panel, preset("acciones-ar"), "MEP"));
  const sovereigns = recent(benchmarkReturns(panel, preset("soberanos-usd"), "MEP"));
  const spx = recent(benchmarkReturns(panel, preset("spy"), "CCL"));
  for (const h of holdings) {
    if (h.feedKey === null) continue;
    if (h.holdingClass === "stock") {
      const own = recent(assetReturns(panel, h.feedKey, "MEP"));
      betas.stockVsSovereigns[h.key] = readBeta(own, sovereigns);
      betas.stockVsBasket[h.key] = readBeta(own, basket);
    } else if (h.holdingClass === "cedear") {
      betas.cedearVsSpx[h.key] = readBeta(recent(assetReturns(panel, h.feedKey, "CCL")), spx);
    }
  }
  return betas;
}

// ---------------------------------------------------------------------------
// Movimiento de cada tenencia
// ---------------------------------------------------------------------------

/** Con qué regla se movió. */
export type MoveRule =
  /** Bono revaluado flujo por flujo. */
  | "bono"
  /** Acompaña al dólar 1 a 1. */
  | "dolar"
  /** No se mueve en pesos. */
  | "pesos"
  /** Fondo u otro activo en pesos del que no se sabe qué tiene adentro: se lo deja quieto. */
  | "supuesto-pesos"
  /** El movimiento no lo alcanza, o no hay una relación que se pueda medir. */
  | "sin-cambio"
  | "beta-dolar"
  | "beta-soberanos"
  | "beta-acciones"
  | "beta-spx"
  /** No se puede calcular. */
  | "sin-dato";

export interface HoldingMove {
  key: string;
  symbol: string;
  name: string;
  holdingClass: BookHolding["holdingClass"];
  valueArs: number;
  /** Cambio de valor medido en pesos, en fracción. null: sin dato. */
  move: number | null;
  rule: MoveRule;
  /** La beta que se usó. */
  beta: number | null;
  /** La beta es 1 porque no hay historia para medirla. */
  assumedBeta: boolean;
  pnlArs: number;
  /** Al MEP nuevo. null si falta el MEP en vivo. */
  pnlUsd: number | null;
}

export interface StressResult {
  moves: HoldingMove[];
  pnlArs: number;
  pnlUsd: number | null;
  /** Sobre la parte que se pudo medir, en %. */
  pct: number | null;
  usdPct: number | null;
  /** Qué parte del valor se pudo medir, en %. */
  coveragePct: number;
  unmeasured: string[];
}

interface Rule {
  move: number | null;
  rule: MoveRule;
  beta?: number;
  assumedBeta?: boolean;
}

const still = (rule: MoveRule): Rule => ({ move: 0, rule });
/** Ningún activo comprado pierde más que todo. */
const floor = (move: number) => Math.max(-1, move);

function summarize(book: PortfolioBook, fxPct: number, ruleOf: (h: BookHolding) => Rule): StressResult {
  const { mep } = book.fx;
  const mepAfter = mep !== null ? mep * (1 + fxPct / 100) : null;
  const moves = book.holdings
    .filter((h) => h.valueArs > 0)
    .map((h): HoldingMove => {
      const { move, rule, beta = null, assumedBeta = false } = ruleOf(h);
      const after = h.valueArs * (1 + (move ?? 0));
      return {
        key: h.key,
        symbol: h.symbol,
        name: h.name,
        holdingClass: h.holdingClass,
        valueArs: h.valueArs,
        move,
        rule,
        beta,
        assumedBeta,
        pnlArs: move === null ? 0 : after - h.valueArs,
        pnlUsd:
          mep === null || mepAfter === null
            ? null
            : move === null
              ? 0
              : after / mepAfter - h.valueArs / mep,
      };
    });
  const measured = moves.filter((m) => m.move !== null);
  const base = measured.reduce((s, m) => s + m.valueArs, 0);
  const pnlArs = measured.reduce((s, m) => s + m.pnlArs, 0);
  const pnlUsd = mep === null ? null : measured.reduce((s, m) => s + (m.pnlUsd ?? 0), 0);
  return {
    moves,
    pnlArs,
    pnlUsd,
    pct: base > 0 ? (pnlArs / base) * 100 : null,
    usdPct: base > 0 && mep !== null && pnlUsd !== null ? (pnlUsd / (base / mep)) * 100 : null,
    coveragePct: book.ownedArs > 0 ? (base / book.ownedArs) * 100 : 0,
    unmeasured: moves.filter((m) => m.move === null).map((m) => m.symbol),
  };
}

const withBeta = (reading: BetaReading | null | undefined) => ({
  beta: reading?.beta ?? 1,
  assumedBeta: (reading?.beta ?? null) === null,
});

/** Efectivo, fondos y otros: no tienen tasa ni beta, solo moneda. */
function moneyRule(h: BookHolding, fx: number): Rule {
  if (h.currency === "USD") return { move: fx, rule: "dolar" };
  return still(h.holdingClass === "cash" ? "pesos" : "supuesto-pesos");
}

const isBond = (h: BookHolding) => h.holdingClass === "bond" || h.holdingClass === "on";
const isUsdBond = (v: BondValuation) => v.bond.type === "HARD_DOLLAR" || v.bond.type === "BOPREAL";

/** `ctx` null: sin supuestos macro solo se sabe qué hace un bono en dólares cuando se mueve el dólar. */
function bondMover(valuations: readonly BondValuation[], ctx: ShockContext | null, shock: MacroShock): (h: BookHolding) => Rule {
  const byTicker = new Map(valuations.map((v) => [v.bond.ticker, v]));
  const shocker = ctx && createBondShocker(shock, ctx);
  const onlyFx = shock.countryRiskBps === 0;
  return (h) => {
    const v = byTicker.get(h.symbol);
    if (!v) return { move: null, rule: "sin-dato" };
    // Un bono en dólares acompaña al dólar aunque hoy no tenga precio.
    if (isUsdBond(v) && onlyFx) return { move: shock.fxPct / 100, rule: "dolar" };
    const move = shocker?.(v) ?? null;
    return move === null ? { move, rule: "sin-dato" } : { move, rule: "bono" };
  };
}

// ---------------------------------------------------------------------------
// Dólar
// ---------------------------------------------------------------------------

/** El dólar se mueve `fxPct` y todo lo demás queda quieto. */
export function dollarSensitivity(
  book: PortfolioBook,
  valuations: readonly BondValuation[],
  ctx: ShockContext | null,
  betas: StressBetas,
  fxPct: number
): StressResult {
  const fx = fxPct / 100;
  const bond = bondMover(valuations, ctx, { ...NO_SHOCK, fxPct });
  return summarize(book, fxPct, (h) => {
    if (isBond(h)) return bond(h);
    if (h.holdingClass === "cedear") return { move: fx, rule: "dolar" };
    if (h.holdingClass === "stock") {
      const { beta, assumedBeta } = withBeta(betas.basketVsDollar);
      return { move: floor(beta * fx), rule: "beta-dolar", beta, assumedBeta };
    }
    return moneyRule(h, fx);
  });
}

// ---------------------------------------------------------------------------
// Escenarios del motor de bonos, para toda la cartera
// ---------------------------------------------------------------------------

/** Los soberanos de la canasta contra la que se mide la beta de las acciones. */
const SOVEREIGN_TICKERS = ["AL30", "GD30", "AL35", "GD35"];
/** Cuánto sube el dólar y la TIR en dólares en cada escenario de `portfolioRiskEngine.ts`. */
const PRESET_SHOCKS: Record<string, { fxPct: number; countryRiskBps: number }> = {
  embi_plus_300: { fxPct: 0, countryRiskBps: 300 },
  embi_minus_200: { fxPct: 0, countryRiskBps: -200 },
  fx_jump_30: { fxPct: 30, countryRiskBps: 0 },
  infl_plus_2pp: { fxPct: 0, countryRiskBps: 0 },
  ars_rates_plus_500: { fxPct: 0, countryRiskBps: 0 },
};

/** Cambio de precio promedio de la canasta de soberanos, en fracción. null si ninguno tiene precio. */
export function sovereignBasketMove(valuations: readonly BondValuation[], bps: number): number | null {
  const basket = valuations.filter((v) => SOVEREIGN_TICKERS.includes(v.bond.ticker) && v.marketPrice !== null);
  if (basket.length === 0) return null;
  return basket.reduce((s, v) => s + repriceYieldDeltaPct(v, bps), 0) / basket.length;
}

/** Una acción argentina: su beta contra el dólar y, en dólares, contra los soberanos. */
function stockRule(h: BookHolding, betas: StressBetas, fxPct: number, countryRiskBps: number, sovereigns: number | null): Rule {
  if (fxPct === 0 && countryRiskBps === 0) return still("sin-cambio");
  const dollar = withBeta(betas.basketVsDollar);
  const byDollar = floor((dollar.beta * fxPct) / 100);
  if (countryRiskBps === 0) return { move: byDollar, rule: "beta-dolar", ...dollar };
  if (sovereigns === null) return { move: null, rule: "sin-dato" };
  const risk = withBeta(betas.stockVsSovereigns[h.key]);
  return {
    move: (1 + byDollar) * (1 + floor(risk.beta * sovereigns)) - 1,
    rule: "beta-soberanos",
    beta: risk.beta,
    assumedBeta: risk.assumedBeta || (fxPct !== 0 && dollar.assumedBeta),
  };
}

export interface PresetScenario {
  id: string;
  label: string;
  description: string;
  fxPct: number;
  result: StressResult;
}

export function runPresetScenarios(p: {
  book: PortfolioBook;
  valuations: BondValuation[];
  liveFx: LiveFxSnapshot;
  rem?: RemDefaults;
  globalScenario?: ScenarioAssumptions;
  betas: StressBetas;
}): PresetScenario[] {
  const { book, valuations, liveFx, rem, globalScenario, betas } = p;
  const analyze = (holdings: PortfolioLedgerHolding[]) =>
    computePortfolioRiskAnalysis({ holdings, valuations, liveFx, rem, globalScenario, valuationDateISO: book.dateISO }).stressScenarios;
  // Un bono por vez, para tener el resultado de cada uno: el motor solo devuelve el total.
  const priced = new Set(valuations.map((v) => v.bond.ticker));
  const bondPct = new Map<string, Map<string, number>>();
  for (const h of book.ledger.holdings) {
    if (!priced.has(h.position.ticker)) continue;
    const key = `${h.position.ticker}:${h.position.species}`;
    bondPct.set(key, new Map(analyze([h]).map((s) => [s.id, s.pnlPct])));
  }
  return analyze([]).map(({ id, label, description }) => {
    const { fxPct, countryRiskBps } = PRESET_SHOCKS[id] ?? { fxPct: 0, countryRiskBps: 0 };
    const sovereigns = countryRiskBps === 0 ? 0 : sovereignBasketMove(valuations, countryRiskBps);
    const result = summarize(book, fxPct, (h) => {
      if (isBond(h)) {
        const pct = bondPct.get(`${h.symbol}:${h.species}`)?.get(id);
        return pct === undefined ? { move: null, rule: "sin-dato" } : { move: pct / 100, rule: "bono" };
      }
      if (h.holdingClass === "cedear") return fxPct === 0 ? still("sin-cambio") : { move: fxPct / 100, rule: "dolar" };
      if (h.holdingClass === "stock") return stockRule(h, betas, fxPct, countryRiskBps, sovereigns);
      return moneyRule(h, fxPct / 100);
    });
    return { id, label, description, fxPct, result };
  });
}

// ---------------------------------------------------------------------------
// Un dato macro distinto del esperado
// ---------------------------------------------------------------------------

/**
 * Lo mismo que `bondShocks.ts` mide en cada bono, para toda la cartera. La inflación y la tasa en pesos no
 * mueven lo que no es un bono: no hay una relación medida.
 */
export function runMacroShock(
  book: PortfolioBook,
  valuations: readonly BondValuation[],
  ctx: ShockContext,
  betas: StressBetas,
  shock: MacroShock
): StressResult {
  const fx = shock.fxPct / 100;
  const bond = bondMover(valuations, ctx, shock);
  const sovereigns = shock.countryRiskBps === 0 ? 0 : sovereignBasketMove(valuations, shock.countryRiskBps);
  return summarize(book, shock.fxPct, (h) => {
    if (isBond(h)) return bond(h);
    if (h.holdingClass === "cedear") return fx === 0 ? still("sin-cambio") : { move: fx, rule: "dolar" };
    if (h.holdingClass === "stock") return stockRule(h, betas, shock.fxPct, shock.countryRiskBps, sovereigns);
    return moneyRule(h, fx);
  });
}

// ---------------------------------------------------------------------------
// Escenarios del usuario
// ---------------------------------------------------------------------------

/** Primer mes de inflación que todavía no está en el CER conocido (yyyy-MM). */
export const nextIpcMonth = (rem: RemDefaults): string => shiftMonth(cerOfficialPeriod(lastKnownCerDate(rem)).ipcMonth, 1);

/**
 * - Bonos: `createBondShocker` con el dólar, el riesgo país, la tasa y la inflación.
 * - CEDEARs: dólar × (1 + beta contra el S&P × lo que se mueve el S&P).
 * - Acciones argentinas: dólar × (1 + beta contra la canasta × lo que se mueve la canasta, en dólares).
 */
export function runCustomScenario(
  book: PortfolioBook,
  valuations: readonly BondValuation[],
  ctx: ShockContext | null,
  betas: StressBetas,
  moves: ScenarioMoves
): StressResult {
  const fx = moves.fxPct / 100;
  const bond = bondMover(valuations, ctx, {
    fxPct: moves.fxPct,
    countryRiskBps: moves.countryRiskBps,
    arsRateBps: moves.arsRateBps,
    ipcPp: moves.ipcPp,
    ipcMonths: ctx ? Array.from({ length: moves.ipcMonths }, (_, i) => shiftMonth(nextIpcMonth(ctx.rem), i)) : [],
  });
  const scaled = (reading: BetaReading | undefined, pct: number, rule: MoveRule): Rule => {
    if (pct === 0) return fx === 0 ? still("sin-cambio") : { move: fx, rule: "dolar" };
    const use = withBeta(reading);
    return { move: floor((1 + fx) * (1 + floor((use.beta * pct) / 100)) - 1), rule, ...use };
  };
  return summarize(book, moves.fxPct, (h) => {
    if (isBond(h)) return bond(h);
    if (h.holdingClass === "cedear") return scaled(betas.cedearVsSpx[h.key], moves.spxPct, "beta-spx");
    if (h.holdingClass === "stock") return scaled(betas.stockVsBasket[h.key], moves.argStocksPct, "beta-acciones");
    return moneyRule(h, fx);
  });
}

// ---------------------------------------------------------------------------
// Episodios pasados
// ---------------------------------------------------------------------------

export interface EpisodeReturn {
  /** `no-existia`: empezó a cotizar después. `sin-dato`: no operó en la ventana o pagó algo que no se sabe. */
  status: "ok" | "no-existia" | "sin-dato";
  /** Retorno total entre la rueda previa y la última de la ventana, en fracción. */
  ars: number | null;
  usdCcl: number | null;
}

/** `GET /api/portfolio/episodes?keys=stocks:GGAL,bonds:AL30D` */
export interface PortfolioEpisodesResponse {
  updatedAt: string;
  /** Por id de episodio y clave. Falta la clave que no tiene historia. */
  episodes: Record<string, Partial<Record<FeedKey, EpisodeReturn>>>;
  /** Claves pedidas sin historia de precios. */
  missing: FeedKey[];
}

/** Un precio más viejo que esto no sirve de punto de partida. */
const MAX_STALE_DAYS = 10;
const daysBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;

export function episodeReturn(
  key: FeedKey,
  history: CleanHistory,
  episode: Pick<MarketEpisode, "prev" | "from" | "to" | "mep" | "ccl">
): EpisodeReturn {
  const { closes, payments, currency } = history;
  if (closes.length === 0 || closes[0].date > episode.prev) return { status: "no-existia", ars: null, usdCcl: null };
  const none: EpisodeReturn = { status: "sin-dato", ars: null, usdCcl: null };
  const before = closes.findLast((c) => c.date <= episode.prev)!;
  const after = closes.findLast((c) => c.date <= episode.to)!;
  if (after.date < episode.from || daysBetween(before.date, episode.prev) > MAX_STALE_DAYS) return none;
  let paid = 0;
  for (const p of payments) {
    if (p.date <= before.date || p.date > after.date) continue;
    if (p.amount === null) return none;
    paid += p.amount;
  }
  const native = (after.close + paid) / before.close;
  const ratio = ([from, to]: readonly [number, number]) => to / from;
  const isCcl = key.startsWith("bonds:") && key.endsWith("C");
  const ars = currency === "USD" ? native * ratio(isCcl ? episode.ccl : episode.mep) : native;
  return { status: "ok", ars: ars - 1, usdCcl: ars / ratio(episode.ccl) - 1 };
}

export interface EpisodeHolding {
  key: string;
  symbol: string;
  valueArs: number;
  status: EpisodeReturn["status"] | "sin-historia";
  ars: number | null;
  usdCcl: number | null;
}

export interface EpisodeImpact {
  holdings: EpisodeHolding[];
  /** Sobre la parte que existía y tiene precio, en %. null si no hay ninguna. */
  arsPct: number | null;
  usdPct: number | null;
  /** Aplicado al valor de hoy de esa parte. null si falta el CCL en vivo. */
  pnlArs: number;
  pnlUsd: number | null;
  coveragePct: number;
}

/** Lo que le habría pasado a la cartera de hoy. El efectivo en dólares se valúa al MEP. */
export function episodeImpact(
  book: PortfolioBook,
  episode: MarketEpisode,
  returns: Partial<Record<FeedKey, EpisodeReturn>>
): EpisodeImpact {
  const mep = episode.mep[1] / episode.mep[0];
  const ccl = episode.ccl[1] / episode.ccl[0];
  const holdings = book.holdings
    .filter((h) => h.valueArs > 0)
    .map((h): EpisodeHolding => {
      const base = { key: h.key, symbol: h.symbol, valueArs: h.valueArs };
      if (h.holdingClass === "cash") {
        const ars = h.currency === "USD" ? mep : 1;
        return { ...base, status: "ok", ars: ars - 1, usdCcl: ars / ccl - 1 };
      }
      const r = h.feedKey ? returns[h.feedKey] : undefined;
      return r ? { ...base, ...r } : { ...base, status: "sin-historia", ars: null, usdCcl: null };
    });
  const known = holdings.filter((h) => h.ars !== null && h.usdCcl !== null);
  const base = known.reduce((s, h) => s + h.valueArs, 0);
  const pnlArs = known.reduce((s, h) => s + h.valueArs * h.ars!, 0);
  const usd = known.reduce((s, h) => s + h.valueArs * h.usdCcl!, 0);
  return {
    holdings,
    arsPct: base > 0 ? (pnlArs / base) * 100 : null,
    usdPct: base > 0 ? (usd / base) * 100 : null,
    pnlArs,
    pnlUsd: book.fx.ccl !== null ? usd / book.fx.ccl : null,
    coveragePct: book.ownedArs > 0 ? (base / book.ownedArs) * 100 : 0,
  };
}
