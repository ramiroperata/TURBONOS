/** Descarga común de las fuentes macro: vencimiento, mensajes legibles y corte ante una caída. */

const TIMEOUT_MS = 5000;
/**
 * Cuánto se espera a que un archivo empiece a llegar. Bajarlo entero puede llevar más, pero un sitio
 * caído no manda ni la primera respuesta: sin este corte la pantalla espera el plazo completo.
 */
export const FILE_START_TIMEOUT_MS = 5000;

/** Error de una fuente, con un texto que se puede mostrar en pantalla. */
export class SourceError extends Error {
  constructor(
    message: string,
    /** La fuente no contesta: conviene dejar de insistir por un rato. */
    readonly isOutage: boolean,
    /** Código HTTP, si la fuente contestó con un error. */
    readonly status?: number
  ) {
    super(message);
    this.name = "SourceError";
  }
}

/**
 * Después de varias fallas seguidas deja de consultar por un rato. Sin esto, con el BCRA colgado
 * cada una de sus series esperaría su propio vencimiento.
 */
export class SourceBreaker {
  private failures = 0;
  private openUntil = 0;

  constructor(
    private readonly maxFailures = 3,
    private readonly coolOffMs = 45_000,
    private readonly now: () => number = Date.now
  ) {}

  get isOpen(): boolean {
    return this.now() < this.openUntil;
  }

  succeeded(): void {
    this.failures = 0;
  }

  failed(): void {
    this.failures += 1;
    if (this.failures < this.maxFailures) return;
    this.failures = 0;
    this.openUntil = this.now() + this.coolOffMs;
  }
}

type SourceInit = RequestInit & { next?: { revalidate: number } };

/**
 * Pide una dirección y la lee con `read`. Todo lo que falla llega como SourceError, y las caídas
 * cuentan para el corte. Un 304 (no cambió) es una respuesta buena: sólo llega si se pidió.
 */
export async function fetchFromSource<T>(
  url: string,
  source: string,
  breaker: SourceBreaker,
  init: SourceInit,
  read: (res: Response) => Promise<T>,
  timeoutMs = TIMEOUT_MS,
  /** Plazo para que empiece a contestar, si es más corto que el total. */
  startTimeoutMs = timeoutMs
): Promise<T> {
  if (breaker.isOpen) throw new SourceError(`${source} no responde`, true);
  try {
    let res: Response;
    const start = new AbortController();
    const startTimer = setTimeout(() => start.abort(new DOMException("No empezó a contestar", "TimeoutError")), startTimeoutMs);
    try {
      res = await fetch(url, { ...init, signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), start.signal]) });
    } catch (err) {
      const timedOut = (err as Error)?.name === "TimeoutError";
      // Sólo el código: la dirección puede llevar una clave.
      const code = (err as { cause?: { code?: unknown } })?.cause?.code;
      if (!timedOut) console.warn(`[macro] ${source} no responde:`, typeof code === "string" ? code : (err as Error)?.name);
      throw new SourceError(timedOut ? `${source} tardó demasiado en responder` : `${source} no responde`, true);
    } finally {
      clearTimeout(startTimer);
    }
    if (!res.ok && res.status !== 304) {
      throw new SourceError(`${source} respondió con el error ${res.status}`, res.status >= 500 || res.status === 429, res.status);
    }
    let value: T;
    try {
      value = await read(res);
    } catch (err) {
      if (err instanceof SourceError) throw err;
      throw new SourceError(`${source} mandó una respuesta ilegible`, true);
    }
    breaker.succeeded();
    return value;
  } catch (err) {
    if (err instanceof SourceError && err.isOutage) breaker.failed();
    throw err;
  }
}

export function fetchSourceJson(
  url: string,
  source: string,
  breaker: SourceBreaker,
  init: SourceInit
): Promise<unknown> {
  return fetchFromSource<unknown>(url, source, breaker, { ...init, headers: { Accept: "application/json" } }, (res) => res.json());
}
