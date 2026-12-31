/** El estado de Investigación y sus cuentas chicas: qué carteras hay, qué activos piden y cómo se reparten los pesos. */
import { DEFAULT_BENCHMARK, RESEARCH_PORTFOLIOS, presetAsset, type ResearchPortfolioPreset } from "@/data/research/presets";
import { alignSeries } from "@/engine/research/alignSeries";
import type { BookHolding, FeedKey, PortfolioHistoryResponse } from "@/types/portfolio";
import {
  MAX_RESEARCH_ASSETS,
  type AlignedDataset,
  type ResearchAssetId,
  type ResearchContributionFreq,
  type ResearchPortfolioSpec,
  type ResearchRebalance,
  type ResearchSeries,
} from "@/types/research";
import type { BondValuation } from "@/types/turbonos";

export const MAX_PORTFOLIOS = 3;
/** Lo que se muestra de un peso, en puntos porcentuales. */
const WEIGHT_DECIMALS = 2;
const WEIGHT_STEP = 10 ** -WEIGHT_DECIMALS;

export type LabOrigin = "manual" | "cartera" | "optimizer";

export interface LabWeight {
  id: ResearchAssetId;
  /** En puntos porcentuales, como se escribe. */
  pct: number;
}

export interface LabPortfolio {
  /** De 0 a 2. Fija el color: borrar una cartera no repinta las otras. */
  slot: number;
  name: string;
  weights: LabWeight[];
  rebalance: ResearchRebalance;
  origin: LabOrigin;
}

export type LabRange = "all" | "10" | "5" | "3" | "1" | "custom";

export interface LabSettings {
  initialCapital: number;
  periodicContribution: number;
  contributionFreq: ResearchContributionFreq;
  transactionCostBps: number;
  annualFeeBps: number;
  benchmark: ResearchAssetId | null;
  range: LabRange;
  customFrom: string;
  customTo: string;
}

export interface LabState {
  portfolios: LabPortfolio[];
  activeSlot: number;
  settings: LabSettings;
}

export const weightsOfPreset = (preset: ResearchPortfolioPreset): LabWeight[] =>
  Object.entries(preset.weights).map(([id, w]) => ({ id: id as ResearchAssetId, pct: Number((w * 100).toFixed(WEIGHT_DECIMALS)) }));

export function initialLab(): LabState {
  return {
    portfolios: RESEARCH_PORTFOLIOS.slice(0, 2).map((p, slot) => ({
      slot,
      name: p.name,
      weights: weightsOfPreset(p),
      rebalance: "quarterly",
      origin: "manual",
    })),
    activeSlot: 0,
    settings: {
      initialCapital: 10_000,
      periodicContribution: 0,
      contributionFreq: "none",
      transactionCostBps: 10,
      annualFeeBps: 0,
      benchmark: DEFAULT_BENCHMARK,
      range: "all",
      customFrom: "",
      customTo: "",
    },
  };
}

/** Todos los activos que hay que pedir, sin repetir, con el benchmark al final. */
export function assetsOf({ portfolios, settings }: LabState): ResearchAssetId[] {
  const ids = portfolios.flatMap((p) => p.weights.map((w) => w.id));
  return [...new Set(settings.benchmark ? [...ids, settings.benchmark] : ids)];
}

/** Los que la cartera de `slot` puede tener sin pasar el máximo, contando los de las otras y el benchmark. */
export function roomFor(state: LabState, slot: number | null): (id: ResearchAssetId, own: ReadonlySet<string>) => boolean {
  const others = new Set(assetsOf({ ...state, portfolios: state.portfolios.filter((p) => p.slot !== slot) }));
  return (id, own) => others.has(id) || own.has(id) || new Set([...others, ...own]).size < MAX_RESEARCH_ASSETS;
}

export const totalPct = (weights: readonly LabWeight[]): number => weights.reduce((s, w) => s + w.pct, 0);
export const addsUp = (weights: readonly LabWeight[]): boolean => Math.abs(totalPct(weights) - 100) < WEIGHT_STEP / 2;

/** Lleva los pesos a 100% con dos decimales. Lo que sobra del redondeo va al más grande. */
export function toHundred(weights: readonly LabWeight[]): LabWeight[] {
  const total = totalPct(weights);
  if (!(total > 0)) return equalWeights(weights);
  const out = weights.map((w) => ({ ...w, pct: Number(((w.pct / total) * 100).toFixed(WEIGHT_DECIMALS)) }));
  const top = out.reduce((best, w, i) => (w.pct > out[best].pct ? i : best), 0);
  if (out[top]) out[top].pct = Number((out[top].pct + 100 - totalPct(out)).toFixed(WEIGHT_DECIMALS));
  return out;
}

export function equalWeights(weights: readonly LabWeight[]): LabWeight[] {
  return weights.length === 0 ? [] : toHundred(weights.map((w) => ({ ...w, pct: 100 / weights.length })));
}

export const freeSlot = (portfolios: readonly LabPortfolio[]): number | null =>
  Array.from({ length: MAX_PORTFOLIOS }, (_, i) => i).find((slot) => !portfolios.some((p) => p.slot === slot)) ?? null;

/** Dónde va una cartera traída o calculada: pisa a la anterior del mismo origen y nunca a una armada a mano. */
export const slotFor = (portfolios: readonly LabPortfolio[], origin: LabOrigin): number | null =>
  portfolios.find((p) => p.origin === origin)?.slot ?? freeSlot(portfolios);

export const putPortfolio = (portfolios: readonly LabPortfolio[], next: LabPortfolio): LabPortfolio[] =>
  [...portfolios.filter((p) => p.slot !== next.slot), next].sort((a, b) => a.slot - b.slot);

export function specOf(portfolio: LabPortfolio, settings: LabSettings): ResearchPortfolioSpec {
  return {
    id: `cartera-${portfolio.slot}`,
    name: portfolio.name,
    weights: Object.fromEntries(portfolio.weights.map((w) => [w.id, w.pct / 100])),
    rebalance: portfolio.rebalance,
    initialCapital: settings.initialCapital,
    periodicContribution: settings.contributionFreq === "none" ? 0 : settings.periodicContribution,
    contributionFreq: settings.contributionFreq,
    transactionCostBps: settings.transactionCostBps,
    annualFeeBps: settings.annualFeeBps,
  };
}

/**
 * Primera rueda del período, contado desde la última rueda común. Si ese día no hubo rueda va la anterior,
 * para que un año sea un año entero. `undefined`: toda la historia común.
 */
export function rangeStart(range: LabRange, dates: readonly string[]): string | undefined {
  const last = dates.at(-1);
  if (range === "all" || range === "custom" || !last) return undefined;
  const year = Number(last.slice(0, 4)) - Number(range);
  // El 29 de febrero no existe todos los años.
  const target = `${year}${last.slice(4) === "-02-29" ? "-02-28" : last.slice(4)}`;
  return dates.findLast((d) => d <= target);
}

/** Límites `[from, to]` efectivos para `alignSeries`. */
export function resolveRangeBounds(
  settings: Pick<LabSettings, "range" | "customFrom" | "customTo">,
  dates: readonly string[]
): { from?: string; to?: string } {
  if (settings.range === "custom") {
    const from = settings.customFrom || undefined;
    const to = settings.customTo || undefined;
    return { from, to };
  }
  const from = rangeStart(settings.range, dates);
  return from === undefined ? {} : { from };
}

/** Las mismas ruedas, con una parte de los activos. null si falta alguno. */
export function pickAssets(dataset: AlignedDataset, ids: readonly ResearchAssetId[]): AlignedDataset | null {
  const at = ids.map((id) => dataset.assetIds.indexOf(id));
  if (at.includes(-1)) return null;
  return { ...dataset, assetIds: [...ids], returns: at.map((i) => dataset.returns[i]) };
}

export interface ActivePortfolioAlignment {
  activeDataset: AlignedDataset;
  benchmarkDataset: AlignedDataset | null;
}

/**
 * Alinea las series de la cartera activa sin que otras carteras del laboratorio le recorten el período.
 * Incluye candidatos en 0% que ya tienen historia (para Optimización y Estrategias) y, si está cargado,
 * el benchmark configurado para mantener exactamente las mismas fechas en Radiografía y Estrategias.
 */
export function alignActivePortfolio(
  portfolio: LabPortfolio,
  settings: Pick<LabSettings, "benchmark" | "range" | "customFrom" | "customTo">,
  seriesById: Readonly<Record<string, Pick<ResearchSeries, "id" | "dates" | "values">>>
): ActivePortfolioAlignment | null {
  const candidates = portfolio.weights.filter((w) => w.pct > 0 || Boolean(seriesById[w.id])).map((w) => w.id);
  if (candidates.length === 0 || !candidates.every((id) => Boolean(seriesById[id]))) return null;
  const benchmarkId = settings.benchmark && seriesById[settings.benchmark] ? settings.benchmark : null;
  const uniqueIds = benchmarkId && !candidates.includes(benchmarkId) ? [...candidates, benchmarkId] : candidates;
  const series = uniqueIds.map((id) => seriesById[id]);
  const whole = alignSeries(series);
  const bounds = resolveRangeBounds(settings, whole.dates);
  const aligned = bounds.from === undefined && bounds.to === undefined ? whole : alignSeries(series, bounds);
  if (aligned.dates.length <= 2) return null;
  const activeDataset = pickAssets(aligned, candidates);
  if (!activeDataset) return null;
  const benchmarkDataset = benchmarkId ? pickAssets(aligned, [benchmarkId]) : null;
  return { activeDataset, benchmarkDataset };
}

/** `yahoo:SPY` es SPY; `turbonos:cedears:AAPL`, AAPL. */
export const symbolOf = (id: string): string => id.slice(id.lastIndexOf(":") + 1);

const KIND_SUFFIX: Record<string, string> = { stocks: " (BYMA)", cedears: " (CEDEAR)" };

/** Con su mercado cuando el mismo símbolo cotiza afuera y acá. */
export const labelOf = (id: string): string => {
  if (id === "cash:USD") return "Efectivo US$ (0%)";
  const [source, kind] = id.split(":");
  return symbolOf(id) + (source === "turbonos" ? (KIND_SUFFIX[kind] ?? "") : "");
};

export type GroupId = "equity" | "bonds" | "commodity" | "argentina";
export const GROUPS: ReadonlyArray<{ id: GroupId; label: string }> = [
  { id: "equity", label: "Acciones" },
  { id: "bonds", label: "Bonos y caja" },
  { id: "commodity", label: "Materias primas" },
  { id: "argentina", label: "Argentina" },
];

/** null: un símbolo cargado a mano, que no se sabe qué es. */
export function groupOf(id: ResearchAssetId): GroupId | null {
  if (id.startsWith("turbonos:")) return id.startsWith("turbonos:cedears:") ? "equity" : "argentina";
  const category = presetAsset(id)?.category;
  if (!category) return null;
  if (category === "ar_adr" || category === "ar_bond") return "argentina";
  if (category === "fixed_income") return "bonds";
  return category === "commodity" ? "commodity" : "equity";
}

/** TIR en dólares de los bonos y ONs que pagan en dólares, en fracción y por el id de cada especie. */
export function dollarYields(valuations: readonly BondValuation[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const { bond, displayCurrency, impliedTEA } of valuations) {
    if (displayCurrency !== "USD" || impliedTEA === null || !Number.isFinite(impliedTEA)) continue;
    for (const ticker of [bond.ticker, bond.tickerMEP, bond.tickerCCL]) if (ticker) out[`turbonos:bonds:${ticker}`] = impliedTEA / 100;
  }
  return out;
}

export interface LeftOut {
  symbol: string;
  reason: string;
}

export interface BridgeResult {
  weights: LabWeight[];
  leftOut: LeftOut[];
  /** Qué parte del valor de los títulos entró, en %. */
  coveragePct: number;
  /** Notas de unificación de especies y mapeos a EE.UU. (Yahoo). */
  mappedNotes: string[];
}

export interface MapHoldingsOptions {
  /** Si es true, CEDEARs de EE.UU. y acciones con ADR se traen vía Yahoo en USD. */
  preferForeignUsd?: boolean;
  /** Devuelve la especie en dólares preferida para un bono/ON (p. ej. AL30 → bonds:AL30D). */
  resolveBondUsdKey?: (symbol: string, feedKey: FeedKey) => FeedKey;
  /** Devuelve el símbolo de Yahoo en USD para un CEDEAR o ADR, o null si no aplica. */
  resolveYahooSymbol?: (holdingClass: BookHolding["holdingClass"], symbol: string) => string | null;
}

/** Con menos ruedas no hay Sharpe, y un solo activo así le recorta el período a toda la cartera. */
export const MIN_BRIDGE_SESSIONS = 60;

/** Ruedas de cada activo con precio y con el dólar para llevarlo a MEP. Es lo que puede usar Investigación. */
export function dollarSessions({ prices, currency, fx }: Pick<PortfolioHistoryResponse, "prices" | "currency" | "fx">): Partial<Record<FeedKey, number>> {
  return Object.fromEntries(
    Object.entries(prices).map(([key, closes]) => {
      const needsCcl = currency[key] === "USD" && key.endsWith("C");
      return [key, closes.filter((c, i) => c !== null && fx.mep[i] != null && (!needsCcl || fx.ccl[i] != null)).length];
    })
  );
}

/**
 * De la Cartera a Investigación. El efectivo no cuenta: los pesos son sobre los títulos. `hasRoom` corta
 * en el máximo de activos; entran primero los que más pesan. `sessionsOf` da las ruedas de historia de
 * cada uno: null si no se pudo averiguar, y entonces entra igual.
 */
export function mapHoldings(
  holdings: ReadonlyArray<Pick<BookHolding, "holdingClass" | "symbol" | "priceSource" | "valueUsd" | "feedKey">>,
  hasRoom: (id: ResearchAssetId, own: ReadonlySet<string>) => boolean,
  sessionsOf: (key: FeedKey) => number | null,
  options: MapHoldingsOptions = {}
): BridgeResult {
  const { preferForeignUsd = true, resolveBondUsdKey, resolveYahooSymbol } = options;
  const leftOut: LeftOut[] = [];
  const values = new Map<ResearchAssetId, number>();
  const mergedFrom = new Map<ResearchAssetId, string[]>();
  const foreignMapped: string[] = [];
  let total = 0;
  const titles = holdings.filter((h) => h.holdingClass !== "cash").sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0));
  for (const h of titles) {
    if (h.priceSource === "missing" || h.valueUsd === null || !(h.valueUsd > 0)) {
      leftOut.push({ symbol: h.symbol, reason: "sin precio en dólares" });
      continue;
    }
    total += h.valueUsd;
    if (h.holdingClass === "fci") {
      leftOut.push({ symbol: h.symbol, reason: "los fondos no tienen historia acá" });
      continue;
    }
    const yahooSym = preferForeignUsd && resolveYahooSymbol ? resolveYahooSymbol(h.holdingClass, h.symbol) : null;
    let id: ResearchAssetId | null = null;
    if (yahooSym) {
      id = `yahoo:${yahooSym}`;
    } else {
      if (h.feedKey === null) {
        leftOut.push({ symbol: h.symbol, reason: "sin historia de precios" });
        continue;
      }
      let targetKey = h.feedKey;
      if ((h.holdingClass === "bond" || h.holdingClass === "on") && resolveBondUsdKey) {
        const usdKey = resolveBondUsdKey(h.symbol, h.feedKey);
        const usdSessions = usdKey !== h.feedKey ? sessionsOf(usdKey) : null;
        if (usdKey !== h.feedKey && (usdSessions === null || usdSessions >= MIN_BRIDGE_SESSIONS)) {
          targetKey = usdKey;
        }
      }
      const sessions = sessionsOf(targetKey);
      if (sessions !== null && sessions < MIN_BRIDGE_SESSIONS) {
        leftOut.push({ symbol: h.symbol, reason: sessions === 0 ? "sin historia de precios" : `solo ${sessions} ${sessions === 1 ? "rueda" : "ruedas"} de historia` });
        continue;
      }
      id = `turbonos:${targetKey}`;
    }
    if (!hasRoom(id, new Set(values.keys()))) {
      leftOut.push({ symbol: h.symbol, reason: `se llegó a ${MAX_RESEARCH_ASSETS} activos` });
      continue;
    }
    values.set(id, (values.get(id) ?? 0) + h.valueUsd);
    const seen = mergedFrom.get(id) ?? [];
    if (!seen.includes(h.symbol)) {
      seen.push(h.symbol);
      mergedFrom.set(id, seen);
    }
    if (yahooSym) {
      const tag = yahooSym === h.symbol ? h.symbol : `${h.symbol} → ${yahooSym}`;
      if (!foreignMapped.includes(tag)) foreignMapped.push(tag);
    }
  }
  const joinSpanish = (items: readonly string[]) =>
    items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} y ${items.at(-1)}`;
  const mappedNotes: string[] = [];
  if (foreignMapped.length > 0) {
    const list = joinSpanish(foreignMapped);
    mappedNotes.push(`${list} ${foreignMapped.length === 1 ? "se trajo" : "se trajeron"} desde EE.UU. (Yahoo, con dividendos) para tener historia más larga.`);
  }
  for (const [id, symbols] of mergedFrom) {
    if (symbols.length > 1) {
      mappedNotes.push(`${joinSpanish(symbols)} se unificaron en ${labelOf(id)}.`);
    } else if (id.startsWith("turbonos:bonds:") && symbols[0] !== symbolOf(id)) {
      mappedNotes.push(`${symbols[0]} se mapeó a su especie en dólares ${symbolOf(id)}.`);
    }
  }
  const covered = [...values.values()].reduce((s, v) => s + v, 0);
  return {
    weights: covered > 0 ? toHundred([...values].map(([id, v]) => ({ id, pct: (v / covered) * 100 }))) : [],
    leftOut,
    coveragePct: total > 0 ? (covered / total) * 100 : 0,
    mappedNotes,
  };
}

/** Un punto cada tantos, con el último siempre: un gráfico no muestra 6.000. */
export function sampleIndexes(length: number, max = 500): number[] {
  if (length <= max) return Array.from({ length }, (_, i) => i);
  const step = Math.ceil(length / max);
  const out: number[] = [];
  for (let i = (length - 1) % step; i < length; i += step) out.push(i);
  if (out[0] !== 0) out.unshift(0);
  return out;
}
