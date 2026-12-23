"use client";

import { useState } from "react";
import { HttpError } from "@/lib/poller";
import { usePolledJson } from "@/lib/usePolledJson";
import type { MacroBoardResponse } from "@/types/macro";

const POLL_MS = 5 * 60_000;
/** El servidor pide preguntar más seguido cuando está por salir un dato. Menos de un minuto, nunca. */
const MIN_POLL_MS = 60_000;
/** Una falla suele durar segundos: no se esperan los 5 minutos para probar de nuevo. */
const RETRY_MS = [15_000, 30_000, 60_000] as const;

/** Último tablero de esta pestaña: volver a la vista lo muestra al instante mientras se actualiza. */
let lastBoard: MacroBoardResponse | null = null;

export function useMacroBoard() {
  const [board, setBoard] = useState<MacroBoardResponse | null>(() => lastBoard);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const { refresh } = usePolledJson<MacroBoardResponse>("/api/macro/board", {
    intervalMs: board ? Math.max(MIN_POLL_MS, Math.min(POLL_MS, board.refreshSec * 1000)) : POLL_MS,
    retryMs: RETRY_MS,
    onData: (data) => {
      lastBoard = data;
      setBoard(data);
      setError(null);
    },
    onError: (err) =>
      setError(
        err instanceof HttpError && err.status === 503
          ? "Las fuentes no responden y todavía no hay nada guardado."
          : "No se pudieron traer los datos."
      ),
    onSettled: () => setIsLoading(false),
  });

  return {
    board,
    error,
    isLoading,
    refresh: () => {
      setIsLoading(true);
      void refresh();
    },
  };
}
