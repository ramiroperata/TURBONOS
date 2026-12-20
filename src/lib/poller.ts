/**
 * Poller sin dependencias de React: consulta periódica con garantías de orden.
 *
 * - Nunca superpone pedidos: un tick del intervalo se omite si hay uno en curso.
 * - Un refresco manual aborta el pedido en curso y arranca uno nuevo.
 * - Solo se aplica la respuesta del último pedido lanzado: una respuesta lenta
 *   de un pedido viejo nunca pisa datos más nuevos.
 * - Con la pestaña oculta no consulta; al volver a ser visible refresca si el
 *   último dato quedó más viejo que el intervalo.
 */
export interface PollerOptions<T> {
  fetcher: (signal: AbortSignal) => Promise<T>;
  onData: (data: T) => void;
  onError?: (err: unknown) => void;
  onSettled?: () => void;
  /** null = una sola consulta (más los refrescos manuales). */
  intervalMs: number | null;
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

  const run = async (force: boolean): Promise<void> => {
    if (stopped) return;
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
      lastSuccessAt = now();
      opts.onData(data);
    } catch (err) {
      if (stopped || mySeq !== seq || ctrl.signal.aborted) return;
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

/** fetch JSON que rechaza con HTTP != 2xx. */
export async function fetchJson<T>(
  url: string,
  signal: AbortSignal,
  init?: RequestInit
): Promise<T> {
  const res = await fetch(url, { ...init, signal });
  if (!res.ok) throw new Error(`Error HTTP ${res.status} al consultar ${url}`);
  return (await res.json()) as T;
}
