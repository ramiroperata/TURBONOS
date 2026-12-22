import { computeStaleness, type FeedTag } from "@/lib/priceProviders";
import { hasTwoSidedBook } from "@/lib/quoteMid";
import type {
  MarketQuote,
  PriceFeedMeta,
  PriceSourceId,
  ProviderCircuitState,
  ProviderHealth,
} from "@/types/turbonos";

/**
 * Resiliencia del feed de precios: circuit breaker por proveedor, fusión
 * priorizada por ticker y caída controlada al último snapshot válido.
 * Módulo puro (sin React ni fetch propio): los proveedores llegan inyectados.
 */

export const CIRCUIT_FAILURE_THRESHOLD = 3;
export const CIRCUIT_COOLDOWN_MS = 60_000;
export const PROVIDER_TIMEOUT_MS = 4_500;

export type LiveSourceId = Exclude<PriceSourceId, "STALE_CACHE">;

/** Orden de prioridad de las fuentes en vivo. */
export const SOURCE_PRIORITY: readonly LiveSourceId[] = ["PRIMARY", "IOL", "DATA912", "BYMA"];

export const SOURCE_LABEL: Record<PriceSourceId, string> = {
  PRIMARY: "Primary",
  IOL: "IOL",
  DATA912: "Data912",
  BYMA: "BYMA",
  STALE_CACHE: "Caché",
};

export const STALE_CACHE_REASON =
  "Sin conexión con fuentes en vivo: mostrando último cierre/caché disponible";

export interface CircuitBreakerOptions {
  failureThreshold?: number;
  cooldownMs?: number;
  nowMs?: () => number;
}

/**
 * Circuit breaker liviano y determinístico.
 * - CLOSED: deja pasar; N fallos consecutivos lo abren.
 * - OPEN: rechaza durante el cooldown.
 * - HALF_OPEN: pasado el cooldown deja pasar un único intento de prueba;
 *   si sale bien vuelve a CLOSED, si falla vuelve a OPEN.
 */
export class CircuitBreaker {
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly nowMs: () => number;
  private state: ProviderCircuitState = "CLOSED";
  private consecutiveFailures = 0;
  private openedAt = 0;
  private trialInFlight = false;

  constructor(opts: CircuitBreakerOptions = {}) {
    this.failureThreshold = opts.failureThreshold ?? CIRCUIT_FAILURE_THRESHOLD;
    this.cooldownMs = opts.cooldownMs ?? CIRCUIT_COOLDOWN_MS;
    this.nowMs = opts.nowMs ?? (() => Date.now());
  }

  /** Estado actual (pasa de OPEN a HALF_OPEN si venció el cooldown). */
  getState(): ProviderCircuitState {
    if (this.state === "OPEN" && this.nowMs() - this.openedAt >= this.cooldownMs) {
      this.state = "HALF_OPEN";
      this.trialInFlight = false;
    }
    return this.state;
  }

  getConsecutiveFailures(): number {
    return this.consecutiveFailures;
  }

  /** true si se puede llamar al proveedor. En HALF_OPEN reserva el único intento. */
  canRequest(): boolean {
    const state = this.getState();
    if (state === "CLOSED") return true;
    if (state === "OPEN") return false;
    if (this.trialInFlight) return false;
    this.trialInFlight = true;
    return true;
  }

  recordSuccess(): void {
    this.state = "CLOSED";
    this.consecutiveFailures = 0;
    this.trialInFlight = false;
  }

  recordFailure(): void {
    this.trialInFlight = false;
    if (this.getState() === "HALF_OPEN") {
      this.state = "OPEN";
      this.openedAt = this.nowMs();
      this.consecutiveFailures = Math.max(this.consecutiveFailures, this.failureThreshold);
      return;
    }
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.failureThreshold) {
      this.state = "OPEN";
      this.openedAt = this.nowMs();
    }
  }
}

/** Precio utilizable: alguna punta, último o mid positivo y finito. */
export function hasUsableQuote(q: MarketQuote | null | undefined): q is MarketQuote {
  if (!q) return false;
  return [q.bid, q.ask, q.last, q.mid].some(
    (v) => typeof v === "number" && Number.isFinite(v) && v > 0
  );
}

export interface ProviderQuotes {
  source: LiveSourceId;
  quotes: Record<string, MarketQuote>;
  feedByTicker?: Record<string, FeedTag>;
}

export interface MergedQuotes {
  quotes: Record<string, MarketQuote>;
  feedByTicker: Record<string, FeedTag>;
  sourceByTicker: Record<string, LiveSourceId>;
  /** Tickers aportados por cada fuente (precio). */
  contribution: Record<LiveSourceId, number>;
}

function defaultFeedTag(source: LiveSourceId): FeedTag {
  return source === "BYMA" ? "bymadata" : "arg_bonds";
}

/**
 * Completa volumen, operaciones, variación y tamaños que la fuente ganadora no
 * informa (Primary e IOL no traen volumen) sin tocar precios. Recalcula la marca de
 * iliquidez con los datos completados.
 */
function enrichMissingFields(base: MarketQuote, lower: MarketQuote): MarketQuote {
  const volume = base.volume ?? lower.volume ?? null;
  const operationsCount = base.operationsCount ?? lower.operationsCount ?? null;
  const filled: MarketQuote = {
    ...base,
    volume,
    operationsCount,
    pctChange: base.pctChange ?? lower.pctChange ?? null,
    bidSize: base.bidSize ?? (base.bid !== null ? (lower.bidSize ?? null) : null),
    askSize: base.askSize ?? (base.ask !== null ? (lower.askSize ?? null) : null),
  };
  if (volume !== base.volume || operationsCount !== base.operationsCount) {
    const st = computeStaleness(base.bid, base.ask, volume, operationsCount);
    filled.isStaleOrIlliquid = st.isStaleOrIlliquid;
    filled.stalenessReason = st.stalenessReason;
  }
  return filled;
}

/**
 * true si `current` (fuente superior) tiene el libro incompleto o cruzado y `lower` trae las
 * dos puntas. No reemplaza si la única punta de `current` contradice a `lower` (p. ej. un
 * bid por encima del ask ajeno): el mercado se movió y el libro completo es el viejo.
 */
function shouldReplaceIncomplete(current: MarketQuote, lower: MarketQuote): boolean {
  if (hasTwoSidedBook(current) || !hasTwoSidedBook(lower)) return false;
  if (current.bid !== null && current.ask === null) return current.bid <= lower.ask!;
  if (current.ask !== null && current.bid === null) return current.ask >= lower.bid!;
  return true;
}

/**
 * Fusión priorizada por ticker (PRIMARY > IOL > DATA912 > BYMA): una fuente de menor
 * prioridad rellena tickers ausentes o sin precio utilizable y reemplaza libros
 * incompletos o cruzados; nunca pisa un libro sano de una fuente superior.
 */
export function mergeProviderQuotes(
  results: ProviderQuotes[],
  priority: readonly LiveSourceId[] = SOURCE_PRIORITY
): MergedQuotes {
  const rank = (s: LiveSourceId) => {
    const i = priority.indexOf(s);
    return i < 0 ? priority.length : i;
  };
  const ordered = [...results].sort((a, b) => rank(a.source) - rank(b.source));
  const quotes: Record<string, MarketQuote> = {};
  const feedByTicker: Record<string, FeedTag> = {};
  const sourceByTicker: Record<string, LiveSourceId> = {};
  const contribution: Record<LiveSourceId, number> = { PRIMARY: 0, IOL: 0, DATA912: 0, BYMA: 0 };

  for (const res of ordered) {
    for (const [ticker, q] of Object.entries(res.quotes)) {
      const current = quotes[ticker];
      if (hasUsableQuote(current) && !shouldReplaceIncomplete(current, q)) {
        quotes[ticker] = enrichMissingFields(current, q);
        continue;
      }
      if (!hasUsableQuote(q) && current) continue;
      quotes[ticker] = q;
      feedByTicker[ticker] = res.feedByTicker?.[ticker] ?? defaultFeedTag(res.source);
      sourceByTicker[ticker] = res.source;
    }
  }
  for (const [ticker, source] of Object.entries(sourceByTicker)) {
    if (hasUsableQuote(quotes[ticker])) contribution[source] += 1;
  }
  return { quotes, feedByTicker, sourceByTicker, contribution };
}

/** % del catálogo con precio utilizable, con un decimal. */
export function computeCoveragePct(
  quotes: Record<string, MarketQuote>,
  catalogTickers: readonly string[]
): number {
  if (catalogTickers.length === 0) return 0;
  let covered = 0;
  for (const tk of catalogTickers) if (hasUsableQuote(quotes[tk])) covered += 1;
  return Math.round((covered / catalogTickers.length) * 1000) / 10;
}

export interface ProviderFetchResult {
  quotes: Record<string, MarketQuote>;
  feedByTicker?: Record<string, FeedTag>;
  /** Errores de sub-feeds cuando el proveedor respondió solo en parte. */
  partialErrors?: string[];
}

export interface PriceProvider {
  source: LiveSourceId;
  /** false = no configurado (p. ej. Primary sin credenciales): no se consulta ni se lista. */
  enabled: boolean;
  /** Solo se consulta si una fuente previa falló, respondió en parte o vino vacía. */
  fallbackOnly?: boolean;
  fetchQuotes: (signal: AbortSignal) => Promise<ProviderFetchResult>;
}

export interface PriceSnapshot {
  quotes: Record<string, MarketQuote>;
  feedByTicker: Record<string, FeedTag>;
  sourceByTicker: Record<string, LiveSourceId>;
  fetchedAtMs: number;
}

export interface ResolvePriceFeedParams {
  providers: PriceProvider[];
  breakers: Partial<Record<LiveSourceId, CircuitBreaker>>;
  catalogTickers: readonly string[];
  lastKnownGood: PriceSnapshot | null;
  nowMs?: () => number;
  timeoutMs?: number;
}

export interface ResolvedPriceFeed {
  ok: boolean;
  quotes: Record<string, MarketQuote>;
  feedByTicker: Record<string, FeedTag>;
  sourceByTicker: Record<string, LiveSourceId>;
  meta: PriceFeedMeta;
  /** Snapshot a guardar como lastKnownGood (null si no hubo datos en vivo). */
  snapshot: PriceSnapshot | null;
  servedFromCache: boolean;
  errors: string[];
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === "TimeoutError" || err.name === "AbortError") return "timeout";
    return err.message;
  }
  return String(err);
}

/** Corre un proveedor con timeout acotado aunque ignore la señal de aborto. */
async function runWithTimeout(
  provider: PriceProvider,
  timeoutMs: number
): Promise<ProviderFetchResult> {
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ctrl.abort();
      const err = new Error(`sin respuesta en ${timeoutMs} ms`);
      err.name = "TimeoutError";
      reject(err);
    }, timeoutMs);
  });
  try {
    return await Promise.race([provider.fetchQuotes(ctrl.signal), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

interface ProviderOutcome {
  provider: PriceProvider;
  health: ProviderHealth;
  result: ProviderFetchResult | null;
  /** true si falló, quedó salteado por circuito abierto o respondió en parte. */
  impaired: boolean;
}

async function runProvider(
  provider: PriceProvider,
  breaker: CircuitBreaker | undefined,
  nowMs: () => number,
  timeoutMs: number
): Promise<ProviderOutcome> {
  if (breaker && !breaker.canRequest()) {
    return {
      provider,
      result: null,
      impaired: true,
      health: {
        source: provider.source,
        state: breaker.getState(),
        ok: false,
        tickerCount: 0,
        error: "Circuito abierto por fallas repetidas: en pausa",
      },
    };
  }
  const t0 = nowMs();
  try {
    const result = await runWithTimeout(provider, timeoutMs);
    const count = Object.values(result.quotes).filter(hasUsableQuote).length;
    if (count === 0) throw new Error("respuesta vacía");
    breaker?.recordSuccess();
    const partial = (result.partialErrors?.length ?? 0) > 0;
    return {
      provider,
      result,
      impaired: partial,
      health: {
        source: provider.source,
        state: breaker?.getState() ?? "CLOSED",
        ok: true,
        tickerCount: count,
        latencyMs: Math.max(0, nowMs() - t0),
        ...(partial ? { error: `Respuesta parcial: ${result.partialErrors?.join(" · ")}` } : {}),
      },
    };
  } catch (err) {
    breaker?.recordFailure();
    return {
      provider,
      result: null,
      impaired: true,
      health: {
        source: provider.source,
        state: breaker?.getState() ?? "CLOSED",
        ok: false,
        tickerCount: 0,
        latencyMs: Math.max(0, nowMs() - t0),
        error: errorMessage(err),
      },
    };
  }
}

function describeImpairment(h: ProviderHealth): string {
  const name = SOURCE_LABEL[h.source];
  if (!h.ok && h.state === "OPEN") return `${name} en pausa por fallas repetidas`;
  if (!h.ok && h.error === "timeout") return `${name} no respondió a tiempo`;
  if (!h.ok) return `${name} no respondió (${h.error ?? "error"})`;
  return `${name} respondió en parte`;
}

/**
 * Orquesta los proveedores: los principales en paralelo, los de respaldo solo si
 * hizo falta; fusiona por prioridad y, si nada respondió, devuelve el último
 * snapshot válido rotulado como STALE_CACHE. Nunca lanza.
 */
export async function resolvePriceFeed(
  params: ResolvePriceFeedParams
): Promise<ResolvedPriceFeed> {
  const nowMs = params.nowMs ?? (() => Date.now());
  const timeoutMs = params.timeoutMs ?? PROVIDER_TIMEOUT_MS;
  const enabled = params.providers
    .filter((p) => p.enabled)
    .sort((a, b) => SOURCE_PRIORITY.indexOf(a.source) - SOURCE_PRIORITY.indexOf(b.source));

  const firstWave = enabled.filter((p) => !p.fallbackOnly);
  const outcomes = await Promise.all(
    firstWave.map((p) => runProvider(p, params.breakers[p.source], nowMs, timeoutMs))
  );
  const needFallback =
    outcomes.length === 0 || outcomes.some((o) => o.impaired) || outcomes.every((o) => !o.result);
  if (needFallback) {
    for (const p of enabled.filter((x) => x.fallbackOnly)) {
      outcomes.push(await runProvider(p, params.breakers[p.source], nowMs, timeoutMs));
    }
  }

  const providers = outcomes.map((o) => o.health);
  const errors = providers
    .filter((h) => h.error)
    .map((h) => `${SOURCE_LABEL[h.source]}: ${h.error}`);
  const merged = mergeProviderQuotes(
    outcomes
      .filter((o) => o.result)
      .map((o) => ({
        source: o.provider.source,
        quotes: o.result?.quotes ?? {},
        feedByTicker: o.result?.feedByTicker,
      }))
  );
  const liveCount = Object.values(merged.quotes).filter(hasUsableQuote).length;

  if (liveCount > 0) {
    const activeSources = SOURCE_PRIORITY.filter((s) => merged.contribution[s] > 0);
    const primarySource = activeSources[0] ?? "DATA912";
    const impaired = providers.filter((h) => !h.ok || h.error);
    const degraded = impaired.length > 0;
    let degradedReason: string | undefined;
    if (degraded) {
      const parts = impaired.map(describeImpairment);
      const tail =
        activeSources.length > 1
          ? `: cotizaciones completadas con ${activeSources.map((s) => SOURCE_LABEL[s]).join(" y ")}`
          : `: usando ${SOURCE_LABEL[primarySource]}`;
      degradedReason = `${parts.join("; ")}${tail}`;
    }
    const fetchedAtMs = nowMs();
    const snapshot: PriceSnapshot = {
      quotes: merged.quotes,
      feedByTicker: merged.feedByTicker,
      sourceByTicker: merged.sourceByTicker,
      fetchedAtMs,
    };
    return {
      ok: true,
      quotes: merged.quotes,
      feedByTicker: merged.feedByTicker,
      sourceByTicker: merged.sourceByTicker,
      snapshot,
      servedFromCache: false,
      errors,
      meta: {
        primarySource,
        activeSources,
        degraded,
        ...(degradedReason ? { degradedReason } : {}),
        fetchedAt: new Date(fetchedAtMs).toISOString(),
        coveragePct: computeCoveragePct(merged.quotes, params.catalogTickers),
        providers,
      },
    };
  }

  const cache = params.lastKnownGood;
  if (cache) {
    const quotes: Record<string, MarketQuote> = {};
    for (const [tk, q] of Object.entries(cache.quotes)) {
      // La hora del snapshot permite que la calidad de puntas lo marque como viejo.
      quotes[tk] = { ...q, quoteTimestamp: q.quoteTimestamp ?? cache.fetchedAtMs };
    }
    return {
      ok: true,
      quotes,
      feedByTicker: cache.feedByTicker,
      sourceByTicker: cache.sourceByTicker,
      snapshot: null,
      servedFromCache: true,
      errors,
      meta: {
        primarySource: "STALE_CACHE",
        activeSources: ["STALE_CACHE"],
        degraded: true,
        degradedReason: STALE_CACHE_REASON,
        fetchedAt: new Date(cache.fetchedAtMs).toISOString(),
        coveragePct: computeCoveragePct(quotes, params.catalogTickers),
        providers,
      },
    };
  }

  return {
    ok: false,
    quotes: {},
    feedByTicker: {},
    sourceByTicker: {},
    snapshot: null,
    servedFromCache: false,
    errors,
    meta: {
      primarySource: "STALE_CACHE",
      activeSources: [],
      degraded: true,
      degradedReason: "Sin conexión con fuentes en vivo y sin caché disponible",
      fetchedAt: new Date(nowMs()).toISOString(),
      coveragePct: 0,
      providers,
    },
  };
}

/** Rótulo de `source` en /api/prices según las fuentes que aportaron precio. */
export function legacySourceLabel(activeSources: readonly PriceSourceId[]): string {
  const names: Record<LiveSourceId, string> = {
    PRIMARY: "primary",
    IOL: "iol",
    DATA912: "data912",
    BYMA: "bymadata",
  };
  return (
    SOURCE_PRIORITY.filter((s) => activeSources.includes(s))
      .map((s) => names[s])
      .join("+") || "data912"
  );
}
