import { computeImpliedTEA, getSettlementDateTPlus1, teaToSemiannualYield } from "@/engine/dcfEngine";
import { CORPORATE_MAX_BOOK_SPREAD, isPlausibleCorporatePrice } from "@/engine/corporatePrice";
import { buildCorporateFlows } from "@/engine/ecosystemEngine";
import { oneWayCostBps } from "@/engine/executionEngine";
import { computeYieldToWorst } from "@/engine/yieldToWorstEngine";
import type {
  CorporateBondItem,
  CorporatePurchase,
  CorporatePurchaseSide,
  ExecutionCostConfig,
  MarketQuote,
} from "@/types/turbonos";

function purchaseSide(
  item: CorporateBondItem,
  ticker: string | undefined,
  quotes: Record<string, MarketQuote>,
  costBps: number,
  settlementDate: string
): CorporatePurchaseSide {
  const quote = ticker ? quotes[ticker] : undefined;
  const ask = quote?.ask && quote.ask > 0 ? quote.ask : null;
  const empty = { ticker: ticker ?? null, ask, paidPrice: null, teaPct: null, saPct: null, yieldToWorst: null, warning: null };
  if (!ticker) return { ...empty, missing: "NO_SPECIES" };
  if (!quote) return { ...empty, missing: "NO_QUOTE" };
  if (ask === null) return { ...empty, missing: "NO_ASK" };

  const { flows, residual } = buildCorporateFlows(item, settlementDate);
  const paidPrice = ask * (1 + costBps / 10_000);
  const teaPct = isPlausibleCorporatePrice(ask, residual) ? computeImpliedTEA(flows, paidPrice) : null;
  if (teaPct === null) return { ...empty, missing: "NOT_COMPUTABLE" };

  const bid = quote?.bid && quote.bid > 0 ? quote.bid : null;
  const spread = bid === null ? null : (ask - bid) / ((ask + bid) / 2);
  const warning =
    spread === null
      ? "Sin punta compradora"
      : spread <= 0
        ? "Puntas cruzadas: el precio puede estar viejo"
        : spread > CORPORATE_MAX_BOOK_SPREAD
          ? `Puntas abiertas (${(spread * 100).toFixed(1).replace(".", ",")}%)`
          : null;
  return {
    ticker,
    ask,
    paidPrice,
    teaPct,
    saPct: teaToSemiannualYield(teaPct),
    yieldToWorst: computeYieldToWorst(item, settlementDate, paidPrice),
    missing: null,
    warning,
  };
}

/**
 * Lo que rinde comprar hoy: precio de venta más la comisión, en MEP y en cable por separado.
 * Sin punta vendedora no se usa el último, el punto medio ni la otra especie: queda sin dato.
 */
export function computeCorporatePurchase(params: {
  item: CorporateBondItem;
  corpQuotes: Record<string, MarketQuote>;
  costs: ExecutionCostConfig;
  valuationDateISO: string;
}): CorporatePurchase {
  const { item, corpQuotes, costs, valuationDateISO } = params;
  const settlementDate = getSettlementDateTPlus1(valuationDateISO);
  const costBps = oneWayCostBps(costs);
  return {
    mep: purchaseSide(item, item.tickerMEP, corpQuotes, costBps, settlementDate),
    cable: purchaseSide(item, item.tickerCCL, corpQuotes, costBps, settlementDate),
  };
}
