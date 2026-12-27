import { EQUITY_CURRENCIES, type EquityCurrency } from "@/engine/equity/periodReturns";
import { readRawKey, writeKey } from "@/lib/storage";

const CURRENCY_KEY = "turbonos:v1:equity_currency";

/** En pesos la inflación tapa el resultado; en CCL se lee contra el resto del mundo. */
export const DEFAULT_EQUITY_CURRENCY: EquityCurrency = "CCL";

export const readRawEquityCurrency = (): string | null => readRawKey(CURRENCY_KEY);

export const parseEquityCurrency = (raw: string | null): EquityCurrency =>
  EQUITY_CURRENCIES.find((c) => c.value === raw)?.value ?? DEFAULT_EQUITY_CURRENCY;

/** Moneda de todos los retornos de Acciones, en la tabla y en la ficha. Se recuerda en el navegador. */
export const saveEquityCurrency = (currency: EquityCurrency): void => {
  writeKey(CURRENCY_KEY, currency);
};

const TAB_KEY = "turbonos:v1:equity_tab";

/** La última solapa elegida en la página de un papel: el siguiente se abre en la misma. */
export const readRawEquityTab = (): string | null => readRawKey(TAB_KEY);

export const saveEquityTab = (tab: string): void => {
  writeKey(TAB_KEY, tab);
};
