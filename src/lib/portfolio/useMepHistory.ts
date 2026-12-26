"use client";

import { useEffect, useMemo, useState } from "react";
import type { PortfolioHistoryResponse } from "@/types/portfolio";

/** Desde cuándo hay cierres de AL30 y AL30D para sacar el MEP. */
const FIRST_DATE = "2021-10-01";
/** Un feriado largo no deja más de esta cantidad de días sin rueda. */
const MAX_GAP_DAYS = 7;

type MepPoints = Array<[date: string, mep: number]>;

let cached: MepPoints | null = null;

const pointsOf = ({ dates, fx }: PortfolioHistoryResponse): MepPoints =>
  dates.flatMap((date, i): MepPoints => {
    const mep = fx.mep[i];
    return mep === null ? [] : [[date, mep]];
  });

/** Busca el MEP de cierre de una fecha, o el de la última rueda anterior. null si no hay ninguna cerca. */
function lookupIn(points: MepPoints): (dateISO: string) => number | null {
  return (dateISO) => {
    const hit = points.findLast(([date]) => date <= dateISO);
    if (!hit) return null;
    return (Date.parse(dateISO) - Date.parse(hit[0])) / 86_400_000 <= MAX_GAP_DAYS ? hit[1] : null;
  };
}

/** El MEP de cada fecha en la historia de precios que ya se bajó. */
export const mepLookup = (history: PortfolioHistoryResponse) => lookupIn(pointsOf(history));

/**
 * MEP de cierre de una fecha (o de la última rueda anterior), para el costo en dólares de una operación
 * vieja. Se pide una sola vez y solo cuando hace falta. null si todavía no llegó o no hay dato.
 */
export function useMepHistory(enabled: boolean): { mepAt: (dateISO: string) => number | null; isLoading: boolean } {
  const [points, setPoints] = useState(cached);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!enabled || points) return;
    const controller = new AbortController();
    fetch(`/api/portfolio/history?keys=bonds:AL30D&from=${FIRST_DATE}`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        cached = pointsOf((await res.json()) as PortfolioHistoryResponse);
        setPoints(cached);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [enabled, points]);

  const mepAt = useMemo(() => lookupIn(points ?? []), [points]);
  return { mepAt, isLoading: enabled && !points && !failed };
}
