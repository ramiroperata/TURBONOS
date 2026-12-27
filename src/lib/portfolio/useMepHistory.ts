"use client";

import { useEffect, useMemo, useState } from "react";
import type { PortfolioHistoryResponse } from "@/types/portfolio";

/** Desde cuándo hay cierres de AL30 y AL30D para sacar el MEP. */
const FIRST_DATE = "2021-10-01";
/** Un feriado largo no deja más de esta cantidad de días sin rueda. */
const MAX_GAP_DAYS = 7;

type FxPoints = Array<[date: string, fx: number]>;

let cached: { mep: FxPoints; ccl: FxPoints } | null = null;

const pointsOf = ({ dates, fx }: PortfolioHistoryResponse, route: "mep" | "ccl"): FxPoints =>
  dates.flatMap((date, i): FxPoints => {
    const value = fx[route][i];
    return value === null ? [] : [[date, value]];
  });

/** Busca el tipo de cambio de cierre de una fecha, o el de la última rueda anterior. null si no hay ninguno cerca. */
function lookupIn(points: FxPoints): (dateISO: string) => number | null {
  return (dateISO) => {
    const hit = points.findLast(([date]) => date <= dateISO);
    if (!hit) return null;
    return (Date.parse(dateISO) - Date.parse(hit[0])) / 86_400_000 <= MAX_GAP_DAYS ? hit[1] : null;
  };
}

/** El MEP de cada fecha en la historia de precios que ya se bajó. */
export const mepLookup = (history: PortfolioHistoryResponse) => lookupIn(pointsOf(history, "mep"));

/** El CCL de cada fecha en la historia de precios que ya se bajó. */
export const cclLookup = (history: PortfolioHistoryResponse) => lookupIn(pointsOf(history, "ccl"));

/**
 * MEP y CCL de cierre de una fecha (o de la última rueda anterior), para el costo en otra moneda de una operación
 * vieja. Se pide una sola vez y solo cuando hace falta. null si todavía no llegó o no hay dato.
 */
export function useMepHistory(enabled: boolean): {
  mepAt: (dateISO: string) => number | null;
  cclAt: (dateISO: string) => number | null;
  isLoading: boolean;
} {
  const [points, setPoints] = useState(cached);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!enabled || points) return;
    const controller = new AbortController();
    fetch(`/api/portfolio/history?keys=bonds:AL30D&from=${FIRST_DATE}`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const payload = (await res.json()) as PortfolioHistoryResponse;
        cached = { mep: pointsOf(payload, "mep"), ccl: pointsOf(payload, "ccl") };
        setPoints(cached);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [enabled, points]);

  const mepAt = useMemo(() => lookupIn(points?.mep ?? []), [points]);
  const cclAt = useMemo(() => lookupIn(points?.ccl ?? []), [points]);
  return { mepAt, cclAt, isLoading: enabled && !points && !failed };
}
