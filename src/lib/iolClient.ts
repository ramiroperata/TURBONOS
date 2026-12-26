import { getEquitySessionAR, getMarketSessionAR } from "@/lib/calendarAR";

/**
 * Cliente de la API de IOL (https://api.iolinversiones.com) limitado a precios.
 *
 * Las credenciales son las de la cuenta comitente y la misma API permite operar. Por eso
 * este módulo solo hace dos cosas: el login y consultas GET a las rutas de `ALLOWED_PATH`.
 * Cualquier otra ruta (órdenes, colocar o tomar cauciones, saldos) se rechaza antes de salir a la red.
 *
 * La app puede estar abierta a todos: las visitas comparten la caché (en memoria y en la CDN)
 * y `MAX_REQUESTS_PER_MIN` pone un techo a lo que cada instancia le pide a IOL.
 */
const IOL_API_URL = "https://api.iolinversiones.com";

const ALLOWED_PATH =
  /^\/broker\/(?:assets\/(?:types|panels)|market-data\/(?:screener|repos\/(?:terms|quotes)|[A-Z0-9]{2,12}\/depth))$/;

/** El access_token dura 15 min: se renueva antes. */
const TOKEN_TTL_MS = 12 * 60_000;
/** Usuario o clave rechazados: pausa larga para no bloquear la cuenta con reintentos. */
const REJECTED_LOGIN_PAUSE_MS = 15 * 60_000;
const FAILED_LOGIN_PAUSE_MS = 60_000;
const DEFAULT_RATE_LIMIT_PAUSE_MS = 60_000;
const REQUEST_TIMEOUT_MS = 4_000;
/** Uso normal: unas 25 por minuto, más unas 10 de acciones y CEDEARs. Pasado el techo, la app usa Data912 y BYMA. */
const MAX_REQUESTS_PER_MIN = 60;

interface IolEnv {
  username: string;
  password: string;
}

interface TokenState {
  access: string;
  refresh: string | null;
  obtainedAt: number;
}

let tokenState: TokenState | null = null;
let loginInFlight: Promise<string> | null = null;
let loginPausedUntil = 0;
let requestsPausedUntil = 0;
let budget = { windowStart: 0, used: 0 };
const cache = new Map<string, { expiresAt: number; value: Promise<unknown> }>();

export function readIolEnv(): IolEnv | null {
  const username = process.env.IOL_USERNAME?.trim();
  const password = process.env.IOL_PASSWORD;
  if (!username || !password) return null;
  return { username, password };
}

/** La renta fija cierra a las 17:00; acciones y CEDEARs, a las 18:00. */
export type IolMarket = "fixed_income" | "equity";

/**
 * IOL configurado y con la rueda abierta. Fuera de rueda IOL devuelve las órdenes que
 * quedaron en el libro, con puntas muy abiertas; Data912 conserva las del cierre.
 */
export function isIolLive(now: Date = new Date(), market: IolMarket = "fixed_income"): boolean {
  const session = market === "equity" ? getEquitySessionAR(now) : getMarketSessionAR(now);
  return readIolEnv() !== null && session === "OPEN";
}

async function postToken(body: Record<string, string>): Promise<Response> {
  return fetch(`${IOL_API_URL}/auth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

async function readToken(res: Response): Promise<string | null> {
  const json = (await res.json()) as {
    data?: { access_token?: unknown; refresh_token?: unknown } | null;
  };
  const access = json?.data?.access_token;
  if (typeof access !== "string" || !access) return null;
  const refresh = json.data?.refresh_token;
  tokenState = {
    access,
    refresh: typeof refresh === "string" && refresh ? refresh : null,
    obtainedAt: Date.now(),
  };
  return access;
}

async function login(env: IolEnv): Promise<string> {
  const refresh = tokenState?.refresh;
  tokenState = null;
  if (refresh) {
    try {
      const res = await postToken({ grant_type: "refresh_token", refresh_token: refresh });
      const token = res.ok ? await readToken(res) : null;
      if (token) return token;
    } catch {
      // Sin renovación: se entra de nuevo con usuario y clave.
    }
  }
  let pauseMs = FAILED_LOGIN_PAUSE_MS;
  try {
    const res = await postToken({
      grant_type: "password",
      username: env.username,
      password: env.password,
    });
    if (res.ok) {
      const token = await readToken(res);
      if (token) return token;
      throw new Error("login sin token");
    }
    if (res.status >= 400 && res.status < 500 && res.status !== 429) {
      pauseMs = REJECTED_LOGIN_PAUSE_MS;
      throw new Error(`usuario o clave rechazados (HTTP ${res.status})`);
    }
    throw new Error(`login HTTP ${res.status}`);
  } catch (err) {
    loginPausedUntil = Date.now() + pauseMs;
    throw err;
  }
}

/** Token vigente; los pedidos concurrentes comparten un único login. */
async function getToken(env: IolEnv): Promise<string> {
  if (tokenState && Date.now() - tokenState.obtainedAt < TOKEN_TTL_MS) return tokenState.access;
  if (loginInFlight) return loginInFlight;
  if (Date.now() < loginPausedUntil) throw new Error("login en pausa por un rechazo anterior");
  loginInFlight = login(env).finally(() => {
    loginInFlight = null;
  });
  return loginInFlight;
}

function spendBudget(): void {
  const now = Date.now();
  if (now - budget.windowStart >= 60_000) budget = { windowStart: now, used: 0 };
  if (budget.used >= MAX_REQUESTS_PER_MIN) throw new Error("tope propio de consultas por minuto");
  budget.used += 1;
}

async function request(env: IolEnv, url: string): Promise<unknown> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await getToken(env);
    if (Date.now() < requestsPausedUntil) throw new Error("en pausa por límite de consultas");
    spendBudget();
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (res.status === 401 && attempt === 0) {
      // Token vencido antes de tiempo: se renueva una sola vez.
      if (tokenState?.access === token) tokenState.obtainedAt = 0;
      continue;
    }
    if (res.status === 429) {
      const retryAfter = Number(res.headers.get("Retry-After"));
      requestsPausedUntil =
        Date.now() + (retryAfter > 0 ? retryAfter * 1000 : DEFAULT_RATE_LIMIT_PAUSE_MS);
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return ((await res.json()) as { data?: unknown }).data ?? null;
  }
  throw new Error("HTTP 401");
}

/**
 * GET de precios. Devuelve `data` de la respuesta y la guarda `ttlMs` en memoria, así las
 * rutas y pestañas comparten una sola consulta. Lanza si IOL no está configurado o falla.
 */
export async function fetchIol(
  path: string,
  params: Record<string, string>,
  ttlMs: number
): Promise<unknown> {
  if (!ALLOWED_PATH.test(path)) throw new Error(`Ruta de IOL no permitida: ${path}`);
  const env = readIolEnv();
  if (!env) throw new Error("IOL no configurado");
  const url = `${IOL_API_URL}${path}?${new URLSearchParams(params)}`;

  const now = Date.now();
  const hit = cache.get(url);
  if (hit && hit.expiresAt > now) return hit.value;
  for (const [key, entry] of cache) if (entry.expiresAt <= now) cache.delete(key);

  const value = request(env, url);
  const entry = { expiresAt: now + ttlMs, value };
  cache.set(url, entry);
  value.catch(() => {
    if (cache.get(url) === entry) cache.delete(url);
  });
  return value;
}

/** Reset del estado del módulo (tests). */
export function __resetIolClient(): void {
  tokenState = null;
  loginInFlight = null;
  loginPausedUntil = 0;
  requestsPausedUntil = 0;
  budget = { windowStart: 0, used: 0 };
  cache.clear();
}
