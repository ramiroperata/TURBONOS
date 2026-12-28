import { addDays } from "@/engine/calendar/dates";
import type { CapitalStructure } from "@/engine/equity/capitalStructure";
import type { FundamentalBase } from "@/engine/equity/fundamentals";
import { formatDateAR, formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatMacroValue, formatMonthName } from "@/lib/macro/formatMacro";

export const NO_DATA = "sin dato";

/** Un importe suelto, en millones: "US$ 14.840 M", "US$ 5,02 billones", "$ 9,24 billones". */
export function moneyText(millions: number | null, base: FundamentalBase): string {
  if (millions === null) return NO_DATA;
  if (base === "USD" && Math.abs(millions) >= 1e6) return `US$ ${formatNumberAR(millions / 1e6, 2)} billones`;
  return formatMacroValue(millions, base === "USD" ? "USD_M" : "ARS_M");
}

/** El mes que cierra un balance. El de un ejercicio de 52 semanas puede caer en los primeros días del siguiente. */
export const closeMonthText = (closeISO: string): string => formatMonthLabel(addDays(closeISO, -7).slice(0, 7));

/** "7,9x". Lo que redondea a cero va sin signo. */
export const timesText = (value: number | null, decimals = 1): string =>
  value === null ? NO_DATA : `${formatNumberAR(Number(value.toFixed(decimals)) === 0 ? 0 : value, decimals)}x`;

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

/** De cuándo es el precio con que se midió el valor de mercado. */
export const priceNote = ({ priceISO, marketCap, priceCurrency }: Pick<CapitalStructure, "priceISO" | "marketCap" | "priceCurrency">): string =>
  marketCap !== null && priceCurrency === "USD" ? "Último precio de Nueva York" : priceISO ? `Precio del ${formatDateAR(priceISO)}` : marketCap === null ? "Sin precio de la acción" : "Precio sin fecha";
