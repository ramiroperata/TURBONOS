/** Con qué se compara un papel en su ficha: el mercado local, el S&P 500 y empresas de su sector. */
import { STOCK_LISTINGS, indexPeriodAt, LEADING_INDEX_ID } from "@/lib/equity/catalog";
import { FOREIGN_COMPANIES } from "@/data/equity/foreign_companies";
import { US_COMPANIES } from "@/data/equity/us_companies";
import { BENCHMARK_PRESETS } from "@/engine/portfolio/returnPanel";
import { assetInfo } from "@/lib/portfolio/assetInfo";
import type { EquityList } from "@/types/equity";
import type { FeedKey } from "@/types/portfolio";

export interface ReferenceOption {
  id: string;
  label: string;
  /** Qué es, para leer completo. */
  detail: string;
  keys: FeedKey[];
  isPeer: boolean;
}

export const SPY_SYMBOL = "SPY";
/** Cuántas se dibujan a la vez, y cuántas de esas pueden ser del sector. */
export const MAX_REFERENCES = 3;
export const MAX_PEERS = 2;
/** Cuántas empresas del sector se ofrecen. */
const MAX_PEER_OPTIONS = 5;

/** La canasta de acciones líquidas de Cartera. */
const BASKET = BENCHMARK_PRESETS.find((b) => b.id === "acciones-ar")!.components.flatMap((c) => (c.ref.kind === "feed" ? [c.ref.key] : []));
const symbolOf = (key: FeedKey) => key.slice(key.indexOf(":") + 1);
const LIST = new Intl.ListFormat("es", { type: "conjunction" });

/**
 * El mercado local para medir a un papel: partes iguales de acciones líquidas, sin el papel que se mide. Con él adentro,
 * parte de la beta sería el papel contra sí mismo.
 */
export function marketBasket(symbol: string): ReferenceOption {
  const keys = BASKET.filter((key) => symbolOf(key) !== symbol);
  return { id: "acciones-ar", label: "Canasta local", detail: `partes iguales de ${LIST.format(keys.map(symbolOf))}`, keys, isPeer: false };
}

function peersOf(list: EquityList, symbol: string, sessionISO: string): string[] {
  const kind = list === "stocks" ? "stock" : "cedear";
  const sector = assetInfo(kind, symbol)?.sector;
  if (!sector) return [];
  const leaders = new Set(indexPeriodAt(LEADING_INDEX_ID, sessionISO)?.members ?? []);
  const covered = list === "stocks" ? STOCK_LISTINGS.map((s) => s.ticker) : [...US_COMPANIES, ...FOREIGN_COMPANIES].map((c) => c.cedear);
  return covered
    .filter((other) => other !== symbol && assetInfo(kind, other)?.sector === sector)
    .sort((a, b) => Number(leaders.has(b)) - Number(leaders.has(a)) || a.localeCompare(b))
    .slice(0, MAX_PEER_OPTIONS);
}

/** Las referencias que ofrece la ficha de un papel. La primera es la que aparece elegida. */
export function referenceOptions(list: EquityList, symbol: string, sessionISO: string): ReferenceOption[] {
  const spy: ReferenceOption = { id: SPY_SYMBOL, label: "SPY", detail: "CEDEAR del ETF que sigue al S&P 500", keys: [`cedears:${SPY_SYMBOL}`], isPeer: false };
  const general = list === "stocks" ? [marketBasket(symbol), spy] : [spy, marketBasket(symbol)];
  const peers = peersOf(list, symbol, sessionISO).map((other): ReferenceOption => ({
    id: other,
    label: other,
    detail: assetInfo(list === "stocks" ? "stock" : "cedear", other)?.name ?? other,
    keys: [`${list}:${other}`],
    isPeer: true,
  }));
  return [...general.filter((o) => o.id !== symbol), ...peers];
}

/** Prende o apaga una referencia sin pasar los topes: la nueva saca a la más vieja de las que sobran. */
export function toggleReference(chosen: readonly string[], id: string, options: readonly ReferenceOption[]): string[] {
  if (chosen.includes(id)) return chosen.filter((c) => c !== id);
  const isPeer = (c: string) => options.find((o) => o.id === c)?.isPeer ?? false;
  const next = [...chosen, id];
  if (next.filter(isPeer).length > MAX_PEERS) next.splice(next.findIndex(isPeer), 1);
  return next.slice(-MAX_REFERENCES);
}
