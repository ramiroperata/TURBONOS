/**
 * Lectura de los archivos comunes de renta variable: qué acciones cotizan, quién integra cada índice y qué
 * splits hubo. Módulo puro, sin red: lo pueden importar el servidor, los motores y las pantallas.
 */
import corporateActionsData from "@/data/equity/corporate_actions.json";
import indexMembersData from "@/data/equity/index_members.json";
import universeData from "@/data/equity/universe.json";
import type { CorporateAction, EquityIndex, IndexPeriod, StockListing } from "@/types/equityData";
import type { FeedKey } from "@/types/portfolio";

/** Acciones locales, por orden alfabético de especie en pesos. */
export const STOCK_LISTINGS = universeData.stocks as readonly StockListing[];
export const EQUITY_INDICES = indexMembersData.indices as readonly EquityIndex[];
export const CORPORATE_ACTIONS = corporateActionsData.actions as readonly CorporateAction[];

const LISTING_BY_TICKER = new Map(STOCK_LISTINGS.map((s) => [s.ticker, s]));

/** null: no es una acción local o todavía no se dio de alta. */
export const stockListing = (ticker: string): StockListing | null => LISTING_BY_TICKER.get(ticker) ?? null;

/** Las acciones con ADR, que son las que dan un dólar implícito. */
export const STOCKS_WITH_ADR = STOCK_LISTINGS.filter((s) => s.adr !== null);

/** El panel líder es la composición de este índice. */
export const LEADING_INDEX_ID = "msci-merval";

/** Composición de un índice en una rueda. null: no hay una cargada para esa fecha. */
export function indexPeriodAt(indexId: string, dateISO: string): IndexPeriod | null {
  const index = EQUITY_INDICES.find((i) => i.id === indexId);
  return index?.periods.find((p) => p.from <= dateISO && (p.to === null || dateISO <= p.to)) ?? null;
}

const ACTIONS_BY_KEY = new Map<FeedKey, CorporateAction[]>();
for (const action of [...CORPORATE_ACTIONS].sort((a, b) => a.date.localeCompare(b.date))) {
  ACTIONS_BY_KEY.set(action.key, [...(ACTIONS_BY_KEY.get(action.key) ?? []), action]);
}

/** Eventos de un papel, del más viejo al más nuevo. Incluye los anunciados que todavía no pasaron. */
export const corporateActionsOf = (key: FeedKey): readonly CorporateAction[] => ACTIONS_BY_KEY.get(key) ?? [];
