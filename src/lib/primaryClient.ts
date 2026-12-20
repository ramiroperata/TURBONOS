import type { RawPrimaryBookResponse } from "@/lib/primaryConnector";

/**
 * Cliente REST de Primary (Matba Rofex) compartido por las rutas públicas.
 *
 * El token de /auth/getToken dura ~24 h: se cachea por instancia y se reutiliza.
 * Antes cada request a /api/primary/book o /api/settlement-spreads pedía un token
 * nuevo, así que cualquiera que golpeara esos endpoints generaba logins contra la
 * cuenta del usuario (riesgo de bloqueo por rate limit del broker).
 */

/** Margen conservador frente a la expiración real (~24 h). */
const TOKEN_TTL_MS = 6 * 60 * 60 * 1000;
/** Tras un login fallido no se reintenta enseguida (evita martillar /auth). */
const AUTH_FAILURE_BACKOFF_MS = 60 * 1000;

interface PrimaryEnv {
  baseUrl: string;
  username: string;
  password: string;
}

interface TokenState {
  token: string;
  obtainedAt: number;
  baseUrl: string;
}

let tokenState: TokenState | null = null;
let tokenInFlight: Promise<string | null> | null = null;
let lastAuthFailureAt = 0;

export function readPrimaryEnv(): PrimaryEnv | null {
  const baseUrl = process.env.PRIMARY_API_URL?.replace(/\/+$/, "");
  const username = process.env.PRIMARY_USERNAME;
  const password = process.env.PRIMARY_PASSWORD;
  if (!baseUrl || !username || !password) return null;
  return { baseUrl, username, password };
}

async function login(env: PrimaryEnv, timeoutMs: number): Promise<string | null> {
  try {
    const res = await fetch(`${env.baseUrl}/auth/getToken`, {
      method: "POST",
      headers: { "X-Username": env.username, "X-Password": env.password },
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const token = res.ok ? res.headers.get("X-Auth-Token") : null;
    if (!token) {
      lastAuthFailureAt = Date.now();
      return null;
    }
    tokenState = { token, obtainedAt: Date.now(), baseUrl: env.baseUrl };
    return token;
  } catch {
    lastAuthFailureAt = Date.now();
    return null;
  }
}

/** Token vigente; los pedidos concurrentes comparten un único login. */
async function getToken(
  env: PrimaryEnv,
  timeoutMs: number,
  forceRenew = false
): Promise<string | null> {
  const now = Date.now();
  if (
    !forceRenew &&
    tokenState &&
    tokenState.baseUrl === env.baseUrl &&
    now - tokenState.obtainedAt < TOKEN_TTL_MS
  ) {
    return tokenState.token;
  }
  if (now - lastAuthFailureAt < AUTH_FAILURE_BACKOFF_MS) return null;
  if (!tokenInFlight) {
    tokenInFlight = login(env, timeoutMs).finally(() => {
      tokenInFlight = null;
    });
  }
  return tokenInFlight;
}

/**
 * Market data REST de un símbolo. Si el token cacheado fue revocado (401/403),
 * renueva una vez y reintenta. null = Primary no configurado o no disponible.
 */
export async function fetchPrimaryMarketData(
  symbol: string,
  depth: number,
  timeoutMs = 5000
): Promise<RawPrimaryBookResponse | null> {
  const env = readPrimaryEnv();
  if (!env) return null;
  const url = `${env.baseUrl}/rest/marketdata/get?marketId=ROFX&symbol=${encodeURIComponent(
    symbol
  )}&entries=BI,OF,LA&depth=${depth}`;

  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await getToken(env, timeoutMs, attempt > 0);
    if (!token) return null;
    const res = await fetch(url, {
      headers: { "X-Auth-Token": token },
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 401 || res.status === 403) {
      if (tokenState?.token === token) tokenState = null;
      continue;
    }
    if (!res.ok) return null;
    const json = (await res.json()) as RawPrimaryBookResponse & { status?: string };
    if (json?.status && json.status !== "OK") return null;
    return json;
  }
  return null;
}

/** Reset del estado del módulo (tests). */
export function __resetPrimaryTokenCache(): void {
  tokenState = null;
  tokenInFlight = null;
  lastAuthFailureAt = 0;
}
