"use client";

import { useCallback, useMemo } from "react";
import { cedearTotalReturnPanel, stockDividends, stockTotalReturnPanel, type LeftOutDividend } from "@/engine/equity/totalReturn";
import type { ReturnPanel } from "@/engine/portfolio/returnPanel";
import { newYorkSymbol } from "@/lib/equity/cedears";
import type { CompanyData } from "@/lib/equity/companyData";
import { perShareFactor } from "@/lib/equity/splits";
import { useUsHistory, type Loaded } from "@/lib/equity/useCompany";
import type { EquityList } from "@/types/equity";
import type { FeedKey, PriceAdjustment } from "@/types/portfolio";
import type { ResearchSeries } from "@/types/research";

export type PriceBasis = "total" | "price";

export const PRICE_BASES: ReadonlyArray<{ value: PriceBasis; label: string }> = [
  { value: "total", label: "Retorno total" },
  { value: "price", label: "Solo precio" },
];

/** El panel con los dividendos adentro, lo que quedó afuera y lo que se pagó en la última rueda, en pesos por papel. */
export interface TotalPanel {
  panel: ReturnPanel;
  leftOut: LeftOutDividend[];
  paidToday: number;
}

export interface TotalReturn {
  status: "loading" | "ready" | "missing";
  /** Por qué solo se puede mostrar el precio. */
  issue: string | null;
  /** null: con ese panel no se puede. */
  apply: (panel: ReturnPanel, adjustments: readonly PriceAdjustment[]) => TotalPanel | null;
  /** Precio y dividendos en dólares del papel de afuera, si es un CEDEAR. */
  us: ResearchSeries | null;
}

/** Símbolo con que Yahoo conoce a una acción de EE.UU.: la clase va con guion. */
const yahooSymbol = (symbol: string | null) => symbol?.replace(/[./ ]/g, "-") ?? null;

/** Retorno total de un papel: con los avisos de la CNV en una acción, y con el precio en dólares de afuera en un CEDEAR. */
export function useTotalReturn({ list, symbol, company, priceUsd, sessionISO }: { list: EquityList; symbol: string; company: Loaded<CompanyData>; priceUsd: number | null; sessionISO: string }): TotalReturn {
  const key: FeedKey = `${list}:${symbol}`;
  const abroad = list === "cedears" ? yahooSymbol(newYorkSymbol(symbol)) : null;
  const research = useUsHistory(abroad);
  const us = research.data?.series[0] ?? null;
  const hasAdjusted = us?.returnType === "total_return";
  const dividends = list === "stocks" ? (company.data?.dividends ?? null) : null;

  const apply = useCallback<TotalReturn["apply"]>(
    (panel, adjustments) => {
      const session = panel.dates.at(-1) ?? "";
      if (list === "stocks") {
        if (!dividends) return null;
        const { counted, leftOut } = stockDividends(panel, dividends, (date) => perShareFactor(key, date, sessionISO, adjustments));
        const paidToday = counted.filter((d) => d.date === session).reduce((sum, d) => sum + d.amount, 0);
        return { panel: stockTotalReturnPanel(panel, key, counted), leftOut, paidToday };
      }
      const total = us && hasAdjusted ? cedearTotalReturnPanel(panel, key, us, priceUsd) : null;
      return total && { panel: total, leftOut: [], paidToday: 0 };
    },
    [list, key, dividends, us, hasAdjusted, priceUsd, sessionISO]
  );

  return useMemo(() => {
    if (list === "stocks") {
      const issue = !dividends && company.status === "error" ? "No llegaron los dividendos: se muestra solo el precio." : null;
      return { status: dividends ? "ready" : issue ? "missing" : "loading", issue, apply, us: null };
    }
    const issue = !abroad
      ? "Solo precio: no cotiza en Nueva York, y falta su precio en dólares con dividendos."
      : us && !hasAdjusted
        ? "Solo precio: la fuente no trae el precio en dólares ajustado por dividendos."
        : !us && (research.status === "error" || research.data)
          ? "Solo precio: no llegó el precio en dólares con dividendos."
          : null;
    return { status: issue ? "missing" : us ? "ready" : "loading", issue, apply, us };
  }, [list, dividends, company.status, abroad, us, hasAdjusted, research.status, research.data, apply]);
}
