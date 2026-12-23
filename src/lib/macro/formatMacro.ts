import { format, parseISO } from "date-fns";
import { es } from "date-fns/locale";
import { formatDateAR, formatMonthLabel, formatNumberAR } from "@/lib/format";
import type { MacroUnit } from "@/types/macro";

/** Espacio que no se corta: "US$" y el número van siempre en el mismo renglón. */
export const NBSP = "\u00a0";

const dateTimeAR = new Intl.DateTimeFormat("es-AR", {
  timeZone: "America/Argentina/Buenos_Aires",
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** Momento en Buenos Aires: "22/12 a las 20:40". */
export function formatDateTimeAR(iso: string): string {
  const parts = Object.fromEntries(dateTimeAR.formatToParts(new Date(iso)).map((p) => [p.type, p.value.padStart(2, "0")]));
  return `${parts.day}/${parts.month} a las ${parts.hour}:${parts.minute}`;
}

/** "17/12" */
export const formatDayMonth = (dateISO: string) => `${dateISO.slice(8, 10)}/${dateISO.slice(5, 7)}`;

/** A qué fecha corresponde un dato: "18/12/2026" o, en las mensuales, "Nov 26". */
export const formatDataDate = (dateISO: string, frequency: "D" | "M") =>
  frequency === "M" ? formatMonthLabel(dateISO.slice(0, 7)) : formatDateAR(dateISO);

/** "diciembre" */
export const formatMonthName = (monthOrDate: string) =>
  format(parseISO(`${monthOrDate.slice(0, 7)}-01`), "LLLL", { locale: es });

/** Eje de tiempo: "Nov" y, en enero, el año: "Ene 27". */
export function formatMonthTick(dateISO: string): string {
  const raw = format(parseISO(`${dateISO.slice(0, 7)}-01`), "LLL", { locale: es }).replace(".", "");
  const name = raw.charAt(0).toUpperCase() + raw.slice(1);
  return dateISO.slice(5, 7) === "01" ? `${name} ${dateISO.slice(2, 4)}` : name;
}

/** La unidad, para el encabezado de un gráfico o una columna aparte. */
export const UNIT_LABEL: Record<MacroUnit, string> = {
  USD_M: "US$ M",
  ARS_M: "$ M",
  ARS_PER_USD: "$ por US$",
  CNY_PER_USD: "yuanes por US$",
  BRL_PER_USD: "reales por US$",
  TNA_PCT: "%",
  PCT: "%",
  BPS: "pb",
  INDEX: "índice",
};

/** Un billón son un millón de millones: así viene la serie, en millones de pesos. */
const BILLION_IN_MILLIONS = 1e6;

/** Millones de dólares: el decimal sólo dice algo debajo de cien. */
const usdDecimals = (value: number) => (Math.abs(value) >= 100 ? 0 : 1);

const sign = (value: number) => (value < 0 ? "-" : "");

/** Un número que redondea a cero va sin signo: "-0,0%" no dice nada. */
const signless = (text: string) => (/[1-9]/.test(text) ? text : text.replace("-", ""));

/** "+1,2%". Lo que redondea a cero va sin signo. */
export function signedText(value: number, decimals: number, suffix = ""): string {
  const digits = formatNumberAR(Math.abs(value), decimals);
  return `${/[1-9]/.test(digits) ? (value > 0 ? "+" : "-") : ""}${digits}${suffix}`;
}

/** "800 (+7)": el nivel estimado y lo que cambió en la rueda. */
export const liveRiskText = (live: { bps: number; changeBps: number }) => `${formatNumberAR(live.bps, 0)} (${signedText(live.changeBps, 0)})`;

/** Valor con su unidad. Con `short`, los billones van abreviados para que entren en una columna. */
export function formatMacroValue(value: number, unit: MacroUnit, { short = false } = {}): string {
  const abs = Math.abs(value);
  switch (unit) {
    case "USD_M":
      return `${sign(value)}US$${NBSP}${formatNumberAR(abs, usdDecimals(value))}${NBSP}M`;
    case "ARS_M":
      return abs >= BILLION_IN_MILLIONS / 10
        ? `${sign(value)}$${NBSP}${formatNumberAR(abs / BILLION_IN_MILLIONS, 2)}${short ? `${NBSP}bill.` : " billones"}`
        : `${sign(value)}$${NBSP}${formatNumberAR(abs, 0)}${NBSP}M`;
    case "ARS_PER_USD":
      return `$${NBSP}${formatNumberAR(value, 2)}`;
    case "CNY_PER_USD":
    case "BRL_PER_USD":
      return formatNumberAR(value, 4);
    case "TNA_PCT":
      return `${formatNumberAR(value, 2)}%`;
    case "PCT":
      return `${signless(formatNumberAR(value, 1))}%`;
    case "BPS":
      return `${formatNumberAR(value, 0)} puntos`;
    case "INDEX":
      return formatNumberAR(value, 1);
  }
}

/**
 * Diferencia entre dos datos de la misma serie, siempre con signo. En un índice va la variación en %,
 * porque los puntos del índice no dicen nada.
 */
export function formatMacroChange(from: number, to: number, unit: MacroUnit): string {
  const change = to - from;
  const digits = (decimals: number) => formatNumberAR(Math.abs(change), decimals);
  const signed = (text: string) => (/[1-9]/.test(text) ? `${change > 0 ? "+" : "-"}${text}` : "0");
  switch (unit) {
    case "USD_M":
      return signed(digits(usdDecimals(change)));
    case "ARS_M":
      return Math.abs(change) >= BILLION_IN_MILLIONS / 10
        ? `${signed(formatNumberAR(Math.abs(change) / BILLION_IN_MILLIONS, 2))} bill.`
        : `${signed(digits(0))} M`;
    case "ARS_PER_USD":
      return signed(digits(2));
    case "CNY_PER_USD":
    case "BRL_PER_USD":
      return signed(digits(4));
    case "TNA_PCT":
      return `${signed(digits(2))} pp`;
    case "PCT":
      return `${signed(digits(1))} pp`;
    case "BPS":
      return signed(digits(0));
    case "INDEX":
      return `${signed(formatNumberAR(Math.abs((change / from) * 100), 1))}%`;
  }
}
