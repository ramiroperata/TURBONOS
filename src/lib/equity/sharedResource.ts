import { createPoller, type Poller } from "@/lib/poller";

export interface ResourceState<T> {
  data: T | null;
  /** `partial`: llegó una parte y sigue pidiendo. `error`: el último pedido falló, y `data` es lo de antes. */
  status: "loading" | "partial" | "ready" | "error";
}

export interface SharedResource<T> {
  subscribe: (onChange: () => void) => () => void;
  read: () => ResourceState<T>;
  refresh: () => void;
}

export interface ResourceOptions<T> {
  /** `onPart` muestra lo que ya llegó de un pedido que viene en partes. */
  load: (signal: AbortSignal, onPart: (data: T) => void) => Promise<T>;
  intervalMs: number;
  retryMs: readonly number[];
  /** La respuesta está incompleta: se vuelve a pedir a este plazo. */
  incomplete?: { is: (data: T) => boolean; retryMs: number };
}

/**
 * Un dato que se pide cada tanto y comparten todos los componentes que lo miran: un solo pedido para todos, nada
 * si no lo mira nadie, y al volver se ve lo último que llegó mientras se actualiza.
 */
export function createSharedResource<T>({ load, intervalMs, retryMs, incomplete }: ResourceOptions<T>): SharedResource<T> {
  let state: ResourceState<T> = { data: null, status: "loading" };
  const listeners = new Set<() => void>();
  let poller: Poller | null = null;
  let again: ReturnType<typeof setTimeout> | null = null;

  const set = (next: ResourceState<T>) => {
    state = next;
    for (const notify of listeners) notify();
  };
  const cancelAgain = () => {
    if (again !== null) clearTimeout(again);
    again = null;
  };
  const onVisibility = () => poller?.onVisibilityChange();

  const start = () => {
    poller = createPoller<T>({
      // Con un dato completo en pantalla, las partes sueltas del que viene no lo reemplazan.
      fetcher: (signal) =>
        load(signal, (data) => {
          if (!signal.aborted && (state.data === null || state.status === "partial")) set({ data, status: "partial" });
        }),
      onData: (data) => {
        cancelAgain();
        const isIncomplete = incomplete?.is(data) ?? false;
        if (isIncomplete) again = setTimeout(() => void poller?.refresh(), incomplete!.retryMs);
        set({ data, status: isIncomplete ? "partial" : "ready" });
      },
      onError: () => set({ data: state.data, status: "error" }),
      intervalMs,
      retryMs,
      isVisible: () => document.visibilityState !== "hidden",
    });
    poller.start();
    document.addEventListener("visibilitychange", onVisibility);
  };
  const stop = () => {
    document.removeEventListener("visibilitychange", onVisibility);
    cancelAgain();
    poller?.stop();
    poller = null;
  };

  return {
    subscribe(onChange) {
      listeners.add(onChange);
      if (listeners.size === 1) start();
      return () => {
        listeners.delete(onChange);
        if (listeners.size === 0) stop();
      };
    },
    read: () => state,
    refresh: () => void poller?.refresh(),
  };
}
