/**
 * Poller sin dependencias de React: consulta periódica con garantías de orden.
 *
 * - Nunca superpone pedidos: un tick del intervalo se omite si hay uno en curso.
 * - Un refresco manual aborta el pedido en curso y arranca uno nuevo.
 * - Solo se aplica la respuesta del último pedido lanzado: una respuesta lenta
 *   de un pedido viejo nunca pisa datos más nuevos.
 * - Con la pestaña oculta no consulta; al volver a ser visible refresca si el
 *   último dato quedó más viejo que el intervalo.
 * - Si el servidor responde 429 con Retry-After, no vuelve a consultar (ni por
 *   intervalo, ni por visibilidad, ni por refresco manual) hasta que pase esa pausa.
 *   Los últimos datos buenos quedan en pantalla: onData no se llama con nada.
 * - Con `retryMs`, después de una falla prueba de nuevo a esos plazos en vez de esperar el intervalo.
 *   Al agotarlos vuelve al ritmo normal, y con la primera respuesta buena empieza de cero.
 * - Con `incomplete`, una respuesta incompleta se muestra y se vuelve a pedir a ese plazo.
 */
export interface PollerOptions<T> {
  fetcher: (signal: AbortSignal) => Promise<T>;
  onData: (data: T) => void;
  onError?: (err: unknown) => void;
  onSettled?: () => void;
  /** null = una sola consulta (más los refrescos manuales). */
  intervalMs: number | null;
  /** Esperas entre un pedido que falló y el siguiente. */
  retryMs?: readonly number[];
  /** Qué respuesta llegó incompleta y cuánto esperar para pedirla de nuevo. */
  incomplete?: { is: (data: T) => boolean; retryMs: number };
  /** Inyectables para tests. */
  isVisible?: () => boolean;
  now?: () => number;
  setIntervalFn?: (fn: () => void, ms: number) => unknown;
  clearIntervalFn?: (id: unknown) => void;
}

export interface Poller {
  start: () => void;
  stop: () => void;
  /** Refresco forzado: aborta el pedido en curso. */
  refresh: () => Promise<void>;
  /** Avisar cambios de visibilidad (visibilitychange). */
  onVisibilityChange: () => void;
}

export function createPoller<T>(opts: PollerOptions<T>): Poller {
  const isVisible = opts.isVisible ?? (() => true);
  const now = opts.now ?? (() => Date.now());
  const setIntervalFn =
    opts.setIntervalFn ?? ((fn: () => void, ms: number) => setInterval(fn, ms));
  const clearIntervalFn =
    opts.clearIntervalFn ??
    ((id: unknown) => clearInterval(id as ReturnType<typeof setInterval>));

  let seq = 0;
  let inFlight: AbortController | null = null;
  let lastSuccessAt = 0;
  let timer: unknown = null;
  let stopped = true;
  let pausedUntil = 0;
  let failures = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const scheduleRetry = () => {
    const wait = opts.retryMs?.[failures];
    failures += 1;
    if (wait !== undefined) runIn(wait);
  };
  const runIn = (wait: number) => {
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (isVisible()) void run(false);
    }, Math.max(wait, pausedUntil - now()));
  };

  const run = async (force: boolean): Promise<void> => {
    if (stopped) return;
    if (now() < pausedUntil) return;
    if (inFlight) {
      if (!force) return;
      inFlight.abort();
    }
    const mySeq = ++seq;
    const ctrl = new AbortController();
    inFlight = ctrl;
    try {
      const data = await opts.fetcher(ctrl.signal);
      if (stopped || mySeq !== seq) return;
      failures = 0;
      // Incompleta, no cuenta como al día: al volver a la pestaña también se pide.
      if (opts.incomplete?.is(data)) runIn(opts.incomplete.retryMs);
      else lastSuccessAt = now();
      opts.onData(data);
    } catch (err) {
      if (stopped || mySeq !== seq || ctrl.signal.aborted) return;
      if (err instanceof HttpError && err.status === 429 && err.retryAfterMs !== null) {
        pausedUntil = now() + err.retryAfterMs;
      }
      scheduleRetry();
      opts.onError?.(err);
    } finally {
      if (mySeq === seq) {
        inFlight = null;
        if (!stopped) opts.onSettled?.();
      }
    }
  };

  const tick = () => {
    if (!isVisible()) return;
    void run(false);
  };

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      void run(true);
      if (opts.intervalMs !== null && opts.intervalMs > 0) {
        timer = setIntervalFn(tick, opts.intervalMs);
      }
    },
    stop() {
      stopped = true;
      if (timer !== null) clearIntervalFn(timer);
      timer = null;
      if (retryTimer !== null) clearTimeout(retryTimer);
      retryTimer = null;
      inFlight?.abort();
      inFlight = null;
      seq++;
    },
    refresh() {
      return run(true);
    },
    onVisibilityChange() {
      if (stopped || !isVisible() || opts.intervalMs === null) return;
      if (now() - lastSuccessAt >= opts.intervalMs) void run(false);
    },
  };
}

/** Error HTTP con el status y la pausa pedida por el servidor (Retry-After), si vino. */
export class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterMs: number | null
  ) {
    super(message);
    this.name = "HttpError";
  }
}

/**
 * Retry-After en ms: acepta segundos ("30") o fecha HTTP. null si falta o no se entiende.
 */
export function parseRetryAfterMs(value: string | null, nowMs: number): number | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const dateMs = Date.parse(trimmed);
  if (!Number.isFinite(dateMs)) return null;
  return Math.max(0, dateMs - nowMs);
}

/** fetch JSON que rechaza con HTTP != 2xx (HttpError, con Retry-After si es 429). */
export async function fetchJson<T>(
  url: string,
  signal: AbortSignal,
  init?: RequestInit
): Promise<T> {
  const res = await fetch(url, { ...init, signal });
  if (!res.ok) {
    if (res.status === 429) {
      const retryAfterMs = parseRetryAfterMs(res.headers.get("Retry-After"), Date.now());
      const seconds = retryAfterMs === null ? null : Math.ceil(retryAfterMs / 1000);
      throw new HttpError(
        seconds === null
          ? "Demasiadas consultas. Reintento en el próximo ciclo."
          : `Demasiadas consultas. Reintento en ${seconds} s.`,
        429,
        retryAfterMs
      );
    }
    throw new HttpError(`Error HTTP ${res.status} al consultar ${url}`, res.status, null);
  }
  return (await res.json()) as T;
}
