/**
 * Bonos, ONs, acciones y CEDEARs de TURBONOS llevados a un índice en dólares MEP. Los retornos son los de
 * Cartera (`returnPanel.ts`): precio más lo que pagó el bono, reinvertido en la misma rueda.
 */
import { assetReturns, buildReturnPanel } from "@/engine/portfolio/returnPanel";
import { formatDateAR } from "@/lib/format";
import { HISTORY_MIN_DATE, buildHistoryPayload } from "@/lib/portfolio/historyPayload";
import { bondOfSpecies, loadHistoryBundle } from "@/lib/portfolio/priceHistory";
import { ResearchFeedError } from "@/lib/research/feedError";
import type { FeedKey, PortfolioHistoryResponse } from "@/types/portfolio";
import type { ResearchSeries } from "@/types/research";

const BASE = 100;

/** Solo las ruedas con precio y con los tipos de cambio que hacen falta: un MEP que falta no se completa. */
function keepPricedInDollars(history: PortfolioHistoryResponse, key: FeedKey): PortfolioHistoryResponse {
  const { fx, prices } = history;
  const needsCcl = history.currency[key] === "USD" && key.endsWith("C");
  const isIn = history.dates.map((_, i) => prices[key][i] !== null && fx.mep[i] !== null && (!needsCcl || fx.ccl[i] !== null));
  const pick = <T,>(values: readonly T[]) => values.filter((_, i) => isIn[i]);
  return {
    ...history,
    dates: pick(history.dates),
    prices: { [key]: pick(prices[key]) },
    fx: { mep: pick(fx.mep), ccl: pick(fx.ccl), official: pick(fx.official) },
    cer: pick(history.cer),
    rates: { plazoFijo: pick(history.rates.plazoFijo), tamar: pick(history.rates.tamar) },
  };
}

export function buildDollarIndex(history: PortfolioHistoryResponse, key: FeedKey): Pick<ResearchSeries, "dates" | "values" | "warnings"> {
  const priced = keepPricedInDollars(history, key);
  const returns = assetReturns(buildReturnPanel(priced), key, "MEP");
  const warnings: string[] = [];
  let dates: string[] = [];
  let values: number[] = [];
  let unknownPayment: string | null = null;
  returns.forEach((r, i) => {
    const date = priced.dates[i];
    if (r !== null) {
      dates.push(date);
      values.push(values[values.length - 1] * (1 + r));
      return;
    }
    // Hubo un pago y no se sabe de cuánto: encadenar por encima mostraría una caída que no existió.
    if (i > 0) unknownPayment = date;
    dates = [date];
    values = [BASE];
  });
  if (unknownPayment !== null) {
    warnings.push(`Hay un pago sin monto conocido: la serie arranca después, el ${formatDateAR(unknownPayment)}.`);
  }
  return { dates, values: values.map((v) => Number(v.toPrecision(9))), warnings };
}

function nameOf(key: FeedKey): string {
  const ticker = key.slice(key.indexOf(":") + 1);
  const bond = bondOfSpecies(ticker)?.bond;
  if (!key.startsWith("bonds:") || !bond) return key.startsWith("cedears:") ? `CEDEAR ${ticker}` : ticker;
  return "issuer" in bond ? `ON ${bond.issuer} ${bond.maturityDate.slice(0, 4)}` : bond.name;
}

/** Una serie o una falla por clave, en el mismo orden. */
export async function loadTurbonosSeries(keys: readonly FeedKey[]): Promise<Array<ResearchSeries | ResearchFeedError>> {
  if (keys.length === 0) return [];
  const { histories, sessions, isPartial, ...rest } = await loadHistoryBundle(keys);
  const updatedAt = new Date().toISOString();
  const history = buildHistoryPayload({ keys, fromISO: HISTORY_MIN_DATE, histories, axis: sessions, ...rest, updatedAt });
  return keys.map((key) => {
    const ticker = key.slice(key.indexOf(":") + 1);
    const index = history.prices[key] ? buildDollarIndex(history, key) : null;
    if (!index || index.dates.length < 2) {
      return isPartial
        ? new ResearchFeedError("SOURCE_UNAVAILABLE", `${ticker}: la fuente de precios locales no respondió. Probá en unos minutos.`)
        : new ResearchFeedError("NO_HISTORY", `${ticker}: no hay historia de precios en dólares MEP.`);
    }
    const isBond = key.startsWith("bonds:");
    return {
      id: `turbonos:${key}`,
      symbol: ticker,
      name: nameOf(key),
      source: "turbonos",
      returnType: isBond ? "total_return" : "price_return",
      currency: "USD",
      dates: index.dates,
      values: index.values,
      fetchedAt: updatedAt,
      warnings: isBond ? index.warnings : [...index.warnings, "En dólares MEP y sin dividendos: rinde menos de lo que ganó quien lo tuvo."],
    };
  });
}
