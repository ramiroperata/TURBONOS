/** Descarga común de las fuentes macro: vencimiento, mensajes legibles y corte ante una caída. */

const TIMEOUT_MS = 5000;

/** Error de una fuente, con un texto que se puede mostrar en pantalla. */
export class SourceError extends Error {
  constructor(
    message: string,
    /** La fuente no contesta: conviene dejar de insistir por un rato. */
    readonly isOutage: boolean
  ) {
    super(message);
    this.name = "SourceError";
  }
}

/**
 * Después de varias fallas seguidas deja de consultar por un rato. Sin esto, con el BCRA colgado
 * cada una de las 24 series esperaría su propio vencimiento.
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

export async function fetchSourceJson(
  url: string,
  source: string,
  breaker: SourceBreaker,
  init: RequestInit & { next?: { revalidate: number } }
): Promise<unknown> {
  if (breaker.isOpen) throw new SourceError(`${source} no responde`, true);
  try {
    let res: Response;
    try {
      res = await fetch(url, {
        ...init,
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const timedOut = (err as Error)?.name === "TimeoutError";
      throw new SourceError(timedOut ? `${source} tardó demasiado en responder` : `${source} no responde`, true);
    }
    if (!res.ok) {
      throw new SourceError(`${source} respondió con el error ${res.status}`, res.status >= 500 || res.status === 429);
    }
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new SourceError(`${source} mandó una respuesta ilegible`, true);
    }
    breaker.succeeded();
    return json;
  } catch (err) {
    if (err instanceof SourceError && err.isOutage) breaker.failed();
    throw err;
  }
}
