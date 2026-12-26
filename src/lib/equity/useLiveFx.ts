"use client";

import { useMemo, useState } from "react";
import { computeLiveFxSnapshot } from "@/engine/analyticsEngine";
import { withCableFallbackQuotes } from "@/engine/marketSignalsEngine";
import { usePolledJson } from "@/lib/usePolledJson";
import type { BondCatalogItem, MarketQuote, PricesApiResponse } from "@/types/turbonos";

const POLL_INTERVAL_MS = 15_000;
/** Solo cambia las brechas contra el oficial, que acá no se usan. */
const NO_OFFICIAL_FX = 0;

export interface LiveFx {
  mep: number | null;
  ccl: number | null;
  /** `error`: el último pedido falló. Si antes hubo precios, siguen los de antes. */
  status: "loading" | "ready" | "error";
}

/**
 * MEP y CCL de los bonos, con la misma cuenta que la cinta de la app. `bonds` son los del catálogo que dan el
 * dólar (AL30 y GD30): alcanzan para completar una especie C sin precio igual que lo hace la app.
 */
export function useLiveFx(bonds: BondCatalogItem[]): LiveFx {
  const [quotes, setQuotes] = useState<Record<string, MarketQuote> | null>(null);
  const [status, setStatus] = useState<LiveFx["status"]>("loading");
  usePolledJson<PricesApiResponse>("/api/prices", {
    intervalMs: POLL_INTERVAL_MS,
    init: { cache: "no-store" },
    onData: (data) => {
      setQuotes(data.quotes ?? {});
      setStatus("ready");
    },
    onError: () => setStatus("error"),
  });
  return useMemo(() => {
    const { mep, ccl } = computeLiveFxSnapshot(withCableFallbackQuotes(quotes ?? {}, bonds), NO_OFFICIAL_FX);
    return { mep, ccl, status };
  }, [quotes, bonds, status]);
}
