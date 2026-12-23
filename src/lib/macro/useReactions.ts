"use client";

import { useState } from "react";
import type { MacroReactionsResponse } from "@/app/api/macro/reactions/route";
import { usePolledJson } from "@/lib/usePolledJson";

/** Lo último que se trajo en esta pestaña: son cierres, no cambian durante la rueda. */
let lastReactions: MacroReactionsResponse | null = null;

/** La historia de cada bono en los días con dato. Se pide al abrir el tema. */
export function useReactions(): { data: MacroReactionsResponse | null; failed: boolean } {
  const [data, setData] = useState<MacroReactionsResponse | null>(() => lastReactions);
  const [failed, setFailed] = useState(false);
  usePolledJson<MacroReactionsResponse>("/api/macro/reactions", {
    intervalMs: null,
    onData: (response) => {
      lastReactions = response;
      setData(response);
      setFailed(false);
    },
    onError: () => setFailed(true),
  });
  return { data, failed };
}
