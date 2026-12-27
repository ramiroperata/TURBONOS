import type { FundamentalBase } from "@/engine/equity/fundamentals";
import { formatNumberAR } from "@/lib/format";
import { formatMacroValue, formatMonthName } from "@/lib/macro/formatMacro";

export const NO_DATA = "sin dato";

/** Un importe suelto, en millones: "US$ 14.840 M", "$ 9,24 billones". */
export const moneyText = (millions: number | null, base: FundamentalBase): string =>
  millions === null ? NO_DATA : formatMacroValue(millions, base === "USD" ? "USD_M" : "ARS_M");

export const timesText = (value: number | null, decimals = 1): string => (value === null ? NO_DATA : `${formatNumberAR(value, decimals)}x`);

/** "noviembre de 2026" */
export const monthYear = (month: string): string => `${formatMonthName(month)} de ${month.slice(0, 4)}`;

export interface AmountUnit {
  /** "millones de dólares" o "miles de millones de pesos de noviembre de 2026". */
  label: string;
  /** Para un eje o un encabezado: "US$ M" o "$ MM". */
  short: string;
  text: (millions: number | null) => string;
  scale: (millions: number) => number;
}

/** La unidad de una tabla: una sola para todos sus importes, con los decimales que pide el más grande. */
export function amountUnit(base: FundamentalBase, ipcMonth: string | null, values: ReadonlyArray<number | null>): AmountUnit {
  const scale = (millions: number) => (base === "USD" ? millions : millions / 1000);
  const largest = Math.max(0, ...values.map((v) => (v === null ? 0 : Math.abs(scale(v)))));
  const decimals = largest >= 1000 ? 0 : largest >= 10 ? 1 : 2;
  return {
    label: base === "USD" ? "millones de dólares" : `miles de millones de pesos${ipcMonth ? ` de ${monthYear(ipcMonth)}` : ""}`,
    short: base === "USD" ? "US$ M" : "$ MM",
    text: (millions) => (millions === null ? NO_DATA : formatNumberAR(scale(millions), decimals)),
    scale,
  };
}
