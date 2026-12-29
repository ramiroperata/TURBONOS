"use client";

import { useCallback, useMemo } from "react";
import { withCorporatePrices } from "@/engine/corporatePrice";
import { computeCorporateBondsRows } from "@/engine/ecosystemEngine";
import type { ComparablesResponse } from "@/engine/equity/comparables";
import type { ScreenerResponse } from "@/engine/equity/screener";
import { fetchJson } from "@/lib/poller";
import { STATIC_UST_CURVE } from "@/lib/ustCurve";
import type { CompanyEventsResponse, EquityList, EquityReferenceResponse } from "@/types/equity";
import type { InsidersApiResponse } from "@/types/insiders";
import type { MacroPoint } from "@/types/macro";
import type { FeedKey } from "@/types/portfolio";
import type { ResearchHistoryResponse } from "@/types/research";
import type { CorporateBondItem, CorporateBondRow, MarketExtraApiResponse } from "@/types/turbonos";
import { stockListing } from "./catalog";
import { hasCompanyData, hasValuationHistory, insiderCodeOf, isCovered } from "./companies";
import type { CompanyData, CompanyStatements } from "./companyData";
import { createSharedResource, type ResourceState } from "./sharedResource";
import { shared, useResource } from "./useSharedResource";
import type { ValuationHistory } from "./valuationHistory";

/** Balances, novedades e insiders de una empresa: se piden al abrir su ficha y se comparten entre las tarjetas. */
export type Loaded<T> = Omit<ResourceState<T>, "status"> & { status: "loading" | "ready" | "error"; refresh: () => void };

const MINUTE_MS = 60_000;
const RETRY_MS = [3_000, 15_000, 60_000] as const;

function useJson<T>(url: string | null, intervalMs: number): Loaded<T> {
  const resource = url ? shared<T>(url, () => createSharedResource<T>({ load: (signal) => fetchJson<T>(url, signal), intervalMs, retryMs: RETRY_MS })) : null;
  const { data, status } = useResource(resource);
  const refresh = useCallback(() => resource?.refresh(), [resource]);
  return { data, status: status === "partial" ? "ready" : status, refresh };
}

/** Balances y datos del BCRA. Solo cambian cuando se publica una versión de la app. */
export const useCompanyData = (list: EquityList, symbol: string) =>
  useJson<CompanyData>(hasCompanyData(list, symbol) ? `/api/equity/company/${symbol}` : null, 6 * 60 * MINUTE_MS);

/** Los estados contables completos. Solo los tienen los papeles que se pueden valuar. */
export const useCompanyStatements = (list: EquityList, symbol: string) =>
  useJson<CompanyStatements>(isCovered(list, symbol) ? `/api/equity/statements/${symbol}` : null, 6 * 60 * MINUTE_MS);

/** Los balances como se fueron presentando, para medir los múltiplos de cada rueda. */
export const useValuationHistory = (list: EquityList, symbol: string) =>
  useJson<ValuationHistory>(hasValuationHistory(list, symbol) ? `/api/equity/valuation/${symbol}` : null, 6 * 60 * MINUTE_MS);

/** Los balances de todas las acciones cubiertas, para compararlas. */
export const useComparables = () => useJson<ComparablesResponse>("/api/equity/comparables", 6 * 60 * MINUTE_MS);

/** Los de todas las acciones y los CEDEARs, con los dividendos de las argentinas, para el buscador. */
export const useScreener = () => useJson<ScreenerResponse>("/api/equity/screener", 6 * 60 * MINUTE_MS);

/** Lo que la empresa presentó en la CNV en el último año. */
export const useCompanyEvents = (list: EquityList, symbol: string) =>
  useJson<CompanyEventsResponse>(list === "stocks" && stockListing(symbol)?.cuit ? `/api/equity/events?symbol=${symbol}` : null, 30 * MINUTE_MS);

/** Compras y ventas de directores y accionistas informadas a la SEC, de todas las empresas argentinas. */
export const useCompanyInsiders = (list: EquityList, symbol: string) =>
  useJson<InsidersApiResponse>(insiderCodeOf(list, symbol) ? "/api/insiders-ar" : null, 30 * MINUTE_MS);

/** Todas las operaciones SEC Form 4 de empresas argentinas (comparte caché con `useCompanyInsiders`). */
export const useInsiders = (enabled = true) =>
  useJson<InsidersApiResponse>(enabled ? "/api/insiders-ar" : null, 30 * MINUTE_MS);

/** Cadena en vivo de opciones BYMA (`/api/equity/options`), solo cuando la solapa Opciones está abierta. */
export const useEquityOptions = (enabled = true) =>
  useJson<import("./optionsFeed").EquityOptionsResponse>(enabled ? "/api/equity/options" : null, 30_000);

/** Puntas en vivo CI vs 24 hs de acciones y CEDEARs (`/api/equity/settlement-spreads`), solo al abrir la vista Plazos. */
export const useEquitySettlementSpreads = (enabled = true) =>
  useJson<import("./settlementFeed").EquitySettlementSpreadsResponse>(
    enabled ? "/api/equity/settlement-spreads" : null,
    30_000
  );

/** Precio ajustado y dividendos en dólares de un papel de Nueva York. null: no se pide. */
export const useUsHistory = (symbol: string | null) =>
  useJson<ResearchHistoryResponse>(symbol ? `/api/research/history?ids=yahoo:${encodeURIComponent(symbol)}` : null, 60 * MINUTE_MS);

/** Otro papel o una canasta, para comparar con el de la ficha. null: no se pide. */
export const useEquityReference = (keys: readonly FeedKey[] | null) =>
  useJson<EquityReferenceResponse>(keys ? `/api/equity/reference?keys=${encodeURIComponent([...keys].sort().join(","))}` : null, 30 * MINUTE_MS);

/** El riesgo país (EMBI) de la vista Macro, con toda su historia. */
export const useCountryRisk = () => useJson<{ points: MacroPoint[] }>("/api/macro/series/riesgo-pais", 60 * MINUTE_MS);

const NO_ROWS: CorporateBondRow[] = [];

/** Las ONs de una empresa con su TIR, fuera de la app: la misma cuenta que la tabla de ONs, en MEP y con TIR efectiva anual. */
export function useIssuerBonds(
  items: CorporateBondItem[],
  { mep, sessionISO }: { mep: number | null; sessionISO: string | null }
): { rows: CorporateBondRow[]; status: "loading" | "ready" | "error" } {
  const { data, status } = useJson<MarketExtraApiResponse>(items.length > 0 ? "/api/market-extra" : null, 2 * MINUTE_MS);
  const rows = useMemo(
    () =>
      items.length === 0 || sessionISO === null
        ? NO_ROWS
        : computeCorporateBondsRows({
            catalog: items,
            corpQuotes: withCorporatePrices(data?.corpQuotes ?? {}),
            ustCurve: (data?.ust ?? STATIC_UST_CURVE).points,
            usdPriceBasis: "mep",
            usdYieldConvention: "tea",
            valuationDateISO: sessionISO,
            fxMep: mep,
          }),
    [items, data, mep, sessionISO]
  );
  return { rows, status };
}
