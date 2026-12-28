/**
 * Rate limit por IP para las rutas públicas `/api/*` que salen a terceros.
 *
 * Ventana fija por (ruta, IP): el primer pedido abre la ventana de `windowSec` segundos
 * y los siguientes suman sobre el mismo contador hasta que vence.
 *
 * Dos backends detrás de la misma interfaz (`RateLimitStore`):
 * - Upstash Redis REST (si están UPSTASH_REDIS_REST_URL y UPSTASH_REDIS_REST_TOKEN):
 *   contador compartido entre instancias serverless, en una transacción MULTI/EXEC.
 * - Memoria del proceso: respaldo cuando Redis no está configurado o falla (fail-open:
 *   un Redis caído nunca tumba el endpoint).
 *
 * La IP nunca se guarda en claro: la clave usa un hash liviano no reversible.
 */
import { applyProtectedCacheHeaders } from "./appAccess";

export interface RateLimitHit {
  /** Pedidos contados en la ventana vigente, incluido el actual. */
  count: number;
  /** Epoch en ms en que vence la ventana vigente. */
  resetAtMs: number;
}

export interface RateLimitStore {
  hit(key: string, windowSec: number, nowMs: number): Promise<RateLimitHit>;
}

export interface RateLimitOptions {
  routeKey: string;
  limit: number;
  windowSec: number;
}

export type RateLimitResult =
  | { allowed: true; headers: Record<string, string> }
  | { allowed: false; response: Response };

export interface RateLimitDeps {
  store?: RateLimitStore;
  nowMs?: () => number;
}

export const RATE_LIMIT_MESSAGE = "Demasiadas consultas. Reintentá en unos segundos.";
export const UPSTASH_TIMEOUT_MS = 1_500;

// ---------------------------------------------------------------------------
// IP y hash
// ---------------------------------------------------------------------------

/** IP del cliente: primer valor de x-forwarded-for → x-real-ip → "unknown". */
export function getClientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  return "unknown";
}

/**
 * Hash liviano de 53 bits (cyrb53) en hexadecimal. No es criptográfico: alcanza para no
 * guardar la IP en claro en Redis. Con RATE_LIMIT_SALT definida no se puede reconstruir
 * la IP probando el espacio de direcciones.
 */
export function hashIp(ip: string, salt = ""): string {
  const input = `${salt}|${ip}`;
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const value = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return value.toString(16).padStart(14, "0");
}

export function buildRateLimitKey(routeKey: string, ipHash: string): string {
  return `rl:${routeKey}:${ipHash}`;
}

// ---------------------------------------------------------------------------
// Store en memoria
// ---------------------------------------------------------------------------

/** Cada cuántos hits se barren las ventanas vencidas. */
const MEMORY_SWEEP_EVERY = 256;

export class MemoryRateLimitStore implements RateLimitStore {
  private readonly entries = new Map<string, RateLimitHit>();
  private hitsSinceSweep = 0;

  async hit(key: string, windowSec: number, nowMs: number): Promise<RateLimitHit> {
    return this.hitSync(key, windowSec, nowMs);
  }

  hitSync(key: string, windowSec: number, nowMs: number): RateLimitHit {
    this.hitsSinceSweep += 1;
    if (this.hitsSinceSweep >= MEMORY_SWEEP_EVERY) this.sweep(nowMs);

    const current = this.entries.get(key);
    if (!current || current.resetAtMs <= nowMs) {
      const fresh = { count: 1, resetAtMs: nowMs + windowSec * 1000 };
      this.entries.set(key, fresh);
      return { ...fresh };
    }
    current.count += 1;
    return { ...current };
  }

  /** Borra las ventanas vencidas. */
  sweep(nowMs: number): void {
    this.hitsSinceSweep = 0;
    for (const [key, entry] of this.entries) {
      if (entry.resetAtMs <= nowMs) this.entries.delete(key);
    }
  }

  get size(): number {
    return this.entries.size;
  }
}

// ---------------------------------------------------------------------------
// Store Upstash Redis REST
// ---------------------------------------------------------------------------

type FetchFn = (input: string, init: RequestInit) => Promise<Response>;

interface UpstashCommandResult {
  result?: unknown;
  error?: string;
}

export interface UpstashStoreConfig {
  url: string;
  token: string;
  timeoutMs?: number;
  fetchFn?: FetchFn;
}

export class UpstashRateLimitStore implements RateLimitStore {
  private readonly url: string;
  private readonly token: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: FetchFn;

  constructor(config: UpstashStoreConfig) {
    this.url = config.url.replace(/\/+$/, "");
    this.token = config.token;
    this.timeoutMs = config.timeoutMs ?? UPSTASH_TIMEOUT_MS;
    this.fetchFn = config.fetchFn ?? ((input, init) => fetch(input, init));
  }

  async hit(key: string, windowSec: number, nowMs: number): Promise<RateLimitHit> {
    // SET NX abre la ventana con su vencimiento solo si no existe; INCR suma; PTTL dice
    // cuánto le queda. MULTI/EXEC lo hace atómico frente a pedidos concurrentes.
    const commands = [
      ["SET", key, "0", "EX", String(windowSec), "NX"],
      ["INCR", key],
      ["PTTL", key],
    ];
    const response = await this.fetchFn(`${this.url}/multi-exec`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(commands),
      cache: "no-store",
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!response.ok) throw new Error(`Upstash respondió HTTP ${response.status}`);

    const payload: unknown = await response.json();
    if (!Array.isArray(payload) || payload.length !== commands.length) {
      throw new Error("Respuesta de Upstash inesperada");
    }
    const results = payload as UpstashCommandResult[];
    const failed = results.find((r) => typeof r?.error === "string");
    if (failed) throw new Error(`Upstash: ${failed.error}`);

    const count = Number(results[1]?.result);
    const pttl = Number(results[2]?.result);
    if (!Number.isFinite(count) || count < 1) throw new Error("Contador de Upstash inválido");
    const ttlMs = Number.isFinite(pttl) && pttl > 0 ? pttl : windowSec * 1000;
    return { count, resetAtMs: nowMs + ttlMs };
  }
}

// ---------------------------------------------------------------------------
// Respaldo fail-open
// ---------------------------------------------------------------------------

export class FailOpenRateLimitStore implements RateLimitStore {
  constructor(
    private readonly primary: RateLimitStore,
    private readonly fallback: RateLimitStore,
    private readonly onFailure?: (err: unknown) => void
  ) {}

  async hit(key: string, windowSec: number, nowMs: number): Promise<RateLimitHit> {
    try {
      return await this.primary.hit(key, windowSec, nowMs);
    } catch (err) {
      this.onFailure?.(err);
      return this.fallback.hit(key, windowSec, nowMs);
    }
  }
}

interface RateLimitEnv {
  UPSTASH_REDIS_REST_URL?: string;
  UPSTASH_REDIS_REST_TOKEN?: string;
}

/** Store según el entorno: Upstash con respaldo en memoria, o solo memoria. */
export function createRateLimitStore(
  env: RateLimitEnv,
  memory: RateLimitStore = new MemoryRateLimitStore(),
  fetchFn?: FetchFn
): RateLimitStore {
  const url = env.UPSTASH_REDIS_REST_URL?.trim();
  const token = env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token) return memory;
  return new FailOpenRateLimitStore(new UpstashRateLimitStore({ url, token, fetchFn }), memory, (err) => {
    console.warn("[rateLimit] Upstash no disponible, uso el contador en memoria:", err);
  });
}

let defaultStore: RateLimitStore | null = null;

function getDefaultStore(): RateLimitStore {
  defaultStore ??= createRateLimitStore({
    UPSTASH_REDIS_REST_URL: process.env.UPSTASH_REDIS_REST_URL,
    UPSTASH_REDIS_REST_TOKEN: process.env.UPSTASH_REDIS_REST_TOKEN,
  });
  return defaultStore;
}

// ---------------------------------------------------------------------------
// Helper para rutas
// ---------------------------------------------------------------------------

function buildHeaders(limit: number, remaining: number, resetAtMs: number): Record<string, string> {
  return {
    "X-RateLimit-Limit": String(limit),
    "X-RateLimit-Remaining": String(Math.max(0, remaining)),
    "X-RateLimit-Reset": String(Math.ceil(resetAtMs / 1000)),
  };
}

/**
 * Cuenta el pedido para (routeKey, IP) y decide si pasa. Si el backend falla del todo,
 * deja pasar (fail-open) sin headers de cupo.
 */
export async function applyRateLimit(
  request: Request,
  { routeKey, limit, windowSec }: RateLimitOptions,
  deps: RateLimitDeps = {}
): Promise<RateLimitResult> {
  const store = deps.store ?? getDefaultStore();
  const nowMs = (deps.nowMs ?? Date.now)();
  const ipHash = hashIp(getClientIp(request.headers), process.env.RATE_LIMIT_SALT ?? "");
  const key = buildRateLimitKey(routeKey, ipHash);

  let hit: RateLimitHit;
  try {
    hit = await store.hit(key, windowSec, nowMs);
  } catch {
    return { allowed: true, headers: {} };
  }

  const headers = buildHeaders(limit, limit - hit.count, hit.resetAtMs);
  if (hit.count <= limit) return { allowed: true, headers };

  const retryAfterSec = Math.max(1, Math.ceil((hit.resetAtMs - nowMs) / 1000));
  const response = Response.json(
    { error: RATE_LIMIT_MESSAGE, retryAfterSec },
    {
      status: 429,
      headers: {
        ...headers,
        "Retry-After": String(retryAfterSec),
        "Cache-Control": "no-store",
      },
    }
  );
  return { allowed: false, response };
}

type RouteHandler = (request: Request) => Promise<Response>;

/** Envuelve un handler GET: corta con 429 o suma los headers X-RateLimit-* a la respuesta. */
export function withRateLimit(
  options: RateLimitOptions,
  handler: RouteHandler,
  deps?: RateLimitDeps
): RouteHandler {
  return async (request) => {
    const result = await applyRateLimit(request, options, deps);
    if (!result.allowed) return result.response;
    const response = await handler(request);
    for (const [name, value] of Object.entries(result.headers)) {
      response.headers.set(name, value);
    }
    applyProtectedCacheHeaders(response.headers);
    return response;
  };
}
