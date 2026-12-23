"use client";

import { useState } from "react";
import { usePolledJson } from "@/lib/usePolledJson";
import type { RiskSplitResponse } from "@/lib/macro/countryRiskSplit";

const POLL_MS = 15 * 60_000;

/** La separación del riesgo país. Se pide sólo con el tema abierto. */
export function useRiskSplit(): { data: RiskSplitResponse | null; isLoading: boolean } {
  const [data, setData] = useState<RiskSplitResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  usePolledJson<RiskSplitResponse>("/api/macro/country-risk", {
    intervalMs: POLL_MS,
    onData: setData,
    onError: () => setData((previous) => ({ split: previous?.split ?? null, error: "No se pudo traer la separación del riesgo país." })),
    onSettled: () => setIsLoading(false),
  });
  return { data, isLoading };
}
