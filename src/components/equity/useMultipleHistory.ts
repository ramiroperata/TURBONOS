"use client";

import { useMemo } from "react";
import { priceWithoutDividends } from "@/engine/equity/totalReturn";
import { cepoRanges, multipleHistory, type DateRange, type MultiplePoint } from "@/engine/equity/valuationBands";
import type { ReturnPanel } from "@/engine/portfolio/returnPanel";
import { sharesFactor } from "@/lib/equity/cedears";
import { useValuationHistory, type Loaded } from "@/lib/equity/useCompany";
import type { ValuationHistory } from "@/lib/equity/valuationHistory";
import type { EquityList, EquityRow } from "@/types/equity";
import type { FeedKey } from "@/types/portfolio";
import type { ResearchSeries } from "@/types/research";
import type { CompanyView } from "./company/useCompanyView";

/** Los múltiplos de cada rueda y lo que hace falta para leerlos. */
export interface MultipleHistory {
  filed: Loaded<ValuationHistory>;
  /** Vacío: todavía no llegó algo, o no hay precios. */
  points: MultiplePoint[];
  /** Tramos con el CCL a más de 20% del oficial. Solo de las que se miden en dólares con precio en pesos. */
  cepo: DateRange[];
  /** Ruedas con precio y sin CCL: no se les puede calcular ningún múltiplo. */
  withoutCcl: string[];
}

const NOTHING = { points: [], cepo: [], withoutCcl: [] };

/** Si hoy el EV/EBITDA no se usa porque casi todo son participaciones, el de antes tampoco: los balances viejos no las traen leídas. */
const withoutEv = (points: MultiplePoint[]) => points.map((p) => ({ ...p, evEbitda: null }));

export function useMultipleHistory({
  list,
  symbol,
  view,
  row,
  panel,
  us,
  priceUsd,
  ccl,
  sessionISO,
}: {
  list: EquityList;
  symbol: string;
  view: CompanyView;
  row: EquityRow | null;
  /** La historia larga, en pesos, con el dólar de cada rueda. */
  panel: ReturnPanel | null;
  /** Precio y dividendos en Nueva York, si es un CEDEAR. */
  us: ResearchSeries | null;
  priceUsd: number | null;
  ccl: number | null;
  sessionISO: string;
}): MultipleHistory {
  const filed = useValuationHistory(list, symbol);
  const { data } = filed;
  const { model } = view;
  const skipsEv = view.structure?.multiples.evEbitda.gap === "participaciones";
  const sharesAsOfISO = view.company.data?.us?.sharesAsOfISO ?? null;
  const [last, priceDate] = [row?.last ?? null, row?.priceDate ?? null];
  return useMemo(() => {
    if (!data) return { filed, ...NOTHING };
    if (list === "cedears") {
      if (!us) return { filed, ...NOTHING };
      const dates = [...us.dates];
      const prices: Array<number | null> = us.returnType === "total_return" ? priceWithoutDividends(us, us.dividends ?? []) : [...us.values];
      if (priceUsd !== null) {
        // El último precio de afuera es el de la tarjeta: con él, el último punto da el mismo múltiplo.
        if (sessionISO > dates[dates.length - 1]) {
          dates.push(sessionISO);
          prices.push(priceUsd);
        } else prices[prices.length - 1] = priceUsd;
      }
      // Un split posterior al último balance: el precio ya viene corregido y las acciones no.
      const split = sharesAsOfISO ? sharesFactor(symbol, sharesAsOfISO, sessionISO) : 1;
      const reports = split === 1 ? data.reports : data.reports.map((r) => ({ ...r, sharesM: r.sharesM === null ? null : r.sharesM * split }));
      return { filed, points: multipleHistory({ model, base: data.base, reports, ipc: data.ipc, dates, prices }), cepo: [], withoutCcl: [] };
    }
    const key: FeedKey = `${list}:${symbol}`;
    const closes = panel?.history.prices[key];
    if (!panel || !closes) return { filed, ...NOTHING };
    const { dates, history } = panel;
    const at = dates.length - 1;
    const isNow = last !== null && priceDate === dates[at];
    const prices = isNow ? closes.map((p, i) => (i === at ? last : p)) : closes;
    const usable = (all: MultiplePoint[]) => (skipsEv ? withoutEv(all) : all);
    if (data.base === "ARS") return { filed, points: usable(multipleHistory({ model, base: "ARS", reports: data.reports, ipc: data.ipc, dates, prices })), cepo: [], withoutCcl: [] };
    const rates = isNow && ccl !== null ? history.fx.ccl.map((v, i) => (i === at ? ccl : v)) : history.fx.ccl;
    const since = data.reports[0]?.filedISO ?? "";
    return {
      filed,
      points: usable(multipleHistory({ model, base: "USD", reports: data.reports, ipc: data.ipc, dates, prices, ccl: rates })),
      cepo: cepoRanges(dates, rates, history.fx.official),
      withoutCcl: dates.filter((d, i) => d >= since && prices[i] != null && rates[i] == null),
    };
  }, [filed, data, list, symbol, model, skipsEv, us, priceUsd, sessionISO, sharesAsOfISO, panel, last, priceDate, ccl]);
}
