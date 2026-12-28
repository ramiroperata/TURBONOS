import { NO_FILTERS, type ScreenerFilters, type ScreenerMetric, type ScreenerSort } from "@/engine/equity/screener";
import { formatNumberAR, formatPct } from "@/lib/format";
import { timesText } from "./company/companyFormat";

/** Qué dice cada medida del buscador, en qué unidad se filtra y cómo se escribe. */

export type ScreenerView = "tamano" | "multiplos" | "caja" | "rentabilidad";
export const SCREENER_VIEWS: ReadonlyArray<{ value: ScreenerView; label: string }> = [
  { value: "multiplos", label: "Múltiplos" },
  { value: "rentabilidad", label: "Rentabilidad" },
  { value: "caja", label: "Caja" },
  { value: "tamano", label: "Tamaño" },
];

export interface ScreenerColumn {
  key: ScreenerMetric;
  label: string;
  /** En el encabezado de la columna y al lado del nombre del filtro. */
  unit?: string;
  /** Adentro de los campos del filtro. */
  suffix?: string;
  help: string;
  /** En el celular se ve un tema por vez. */
  view: ScreenerView;
  text: (value: number) => string;
}

const whole = (value: number) => formatNumberAR(value, value !== 0 && Math.abs(value) < 10 ? 1 : 0);
const pct = (value: number) => formatPct(value, 1);
const signedPct = (value: number) => formatPct(value, 1, true);
const times = (decimals: number) => (value: number) => timesText(value, decimals);

export const SCREENER_COLUMNS: readonly ScreenerColumn[] = [
  { key: "marketCap", label: "Valor de mercado", unit: "US$ M", help: "Precio por cantidad de acciones, en millones de dólares. El de una acción argentina, al CCL", view: "tamano", text: whole },
  { key: "normalUsd", label: "Operado normal", unit: "US$ miles", help: "Mediana de lo que opera por rueda en Buenos Aires, en miles de dólares al CCL", view: "tamano", text: whole },
  { key: "pe", label: "P/E", suffix: "x", help: "Valor de mercado sobre el resultado de 12 meses de los accionistas", view: "multiplos", text: times(1) },
  { key: "evEbitda", label: "EV/EBITDA", suffix: "x", help: "Valor empresa sobre el EBITDA de 12 meses", view: "multiplos", text: times(1) },
  { key: "pb", label: "P/B", suffix: "x", help: "Valor de mercado sobre el patrimonio de los accionistas", view: "multiplos", text: times(2) },
  { key: "fcfYield", label: "Flujo libre / valor", suffix: "%", help: "Flujo de caja libre de 12 meses sobre el valor de mercado, con la parte de los socios y las preferidas", view: "caja", text: pct },
  { key: "dividendYield", label: "Dividendos / precio", suffix: "%", help: "Lo que pagó en 12 meses, antes de impuestos. En una acción, los avisos de la CNV sobre el precio de hoy; en un CEDEAR, los dividendos del balance sobre el valor de mercado", view: "caja", text: pct },
  { key: "roe", label: "ROE", suffix: "%", help: "Resultado de 12 meses de los accionistas sobre su patrimonio promedio", view: "rentabilidad", text: pct },
  { key: "roic", label: "ROIC", suffix: "%", help: "Resultado operativo menos impuestos, sobre el patrimonio más la deuda menos la caja, promedio de dos cierres", view: "rentabilidad", text: pct },
  { key: "revenueGrowth", label: "Ventas contra un año antes", suffix: "%", help: "Ventas de 12 meses contra las de un año antes", view: "rentabilidad", text: signedPct },
  { key: "netDebtToEbitda", label: "Deuda neta / EBITDA", suffix: "x", help: "Deuda menos caja e inversiones corrientes, sobre el EBITDA de 12 meses. Negativa: más caja que deuda", view: "caja", text: times(2) },
];

/** En pesos son reales y en dólares no: un mismo mínimo pide cosas distintas. */
export const BASE_BOUND: readonly ScreenerMetric[] = ["roe", "roic", "revenueGrowth"];

/** Lo elegido en la sección. Vive arriba para no perderse al pasar a otra. */
export interface ScreenerPrefs {
  filters: ScreenerFilters;
  sort: ScreenerSort;
  view: ScreenerView;
  /** Lo que cumple, o a lo que le falta algún dato pedido. */
  shows: "cumplen" | "sin-dato";
}
export const INITIAL_SCREENER: ScreenerPrefs = { filters: NO_FILTERS, sort: { key: "marketCap", desc: true }, view: "multiplos", shows: "cumplen" };
