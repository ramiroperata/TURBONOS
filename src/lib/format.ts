import { format, isValid, parseISO } from "date-fns";
import { es } from "date-fns/locale";

function capitalize(str: string): string {
  if (!str) return str;
  return str.charAt(0).toUpperCase() + str.slice(1);
}

/**
 * Formatea YYYY-MM a etiqueta compacta en español usando date-fns: "2027-01" -> "Ene 27"
 */
export function formatMonthLabel(monthKey: string): string {
  const parsed = parseISO(`${monthKey}-01`);
  if (!isValid(parsed)) return monthKey;
  const raw = format(parsed, "LLL yy", { locale: es }).replace(".", "");
  return capitalize(raw);
}

/**
 * Formatea YYYY-MM-DD a DD/MM/YYYY usando date-fns.
 */
export function formatDateAR(isoDate: string): string {
  const parsed = parseISO(isoDate);
  if (!isValid(parsed)) return isoDate;
  return format(parsed, "dd/MM/yyyy");
}

/**
 * Formatea YYYY-MM-DD a formato corto legible para ejes de gráficos (ej: "30 Jun 27").
 */
export function formatShortDateAR(isoDate: string): string {
  const parsed = parseISO(isoDate);
  if (!isValid(parsed)) return isoDate;
  const raw = format(parsed, "dd LLL yy", { locale: es }).replace(".", "");
  return raw.replace(/\b([a-z])/i, (m) => m.toUpperCase());
}

/**
 * Formatea un número decimal con convenciones es-AR.
 */
export function formatNumberAR(value: number | null, decimals = 2): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("es-AR", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(value);
}

/**
 * Formatea un valor en ARS (por cada 100 VN) con 2 decimales en formato es-AR.
 */
export function formatARS(value: number | null, showSign = false): string {
  if (value === null || !Number.isFinite(value)) return "—";
  const sign = showSign && value > 0 ? "+" : value < 0 ? "-" : "";
  return `${sign}$${formatNumberAR(Math.abs(value), 2)}`;
}

/**
 * Formatea un valor monetario en ARS o USD con formato es-AR.
 */
export function formatMoney(
  value: number | null,
  currency: "ARS" | "USD",
  showSign = false,
  decimals = 2
): string {
  if (value === null || !Number.isFinite(value)) return "—";
  const sign = showSign && value > 0 ? "+" : value < 0 ? "-" : "";
  const prefix = currency === "USD" ? "US$" : "$";
  return `${sign}${prefix}${formatNumberAR(Math.abs(value), decimals)}`;
}

/**
 * Formatea volúmenes nominales de caja de puntas de forma compacta (ej: 141,8M, 39,0k, 500).
 */
export function formatCompactVolume(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value <= 0) {
    return "—";
  }
  if (value >= 1_000_000_000) {
    return `${formatNumberAR(value / 1_000_000_000, 1)}B`;
  }
  if (value >= 1_000_000) {
    return `${formatNumberAR(value / 1_000_000, 1)}M`;
  }
  if (value >= 1_000) {
    return `${formatNumberAR(value / 1_000, 1)}k`;
  }
  return new Intl.NumberFormat("es-AR", {
    maximumFractionDigits: 0,
  }).format(value);
}

/**
 * Formatea porcentajes con signo opcional.
 */
export function formatPct(
  value: number | null,
  decimals = 2,
  showSign = false
): string {
  if (value === null || !Number.isFinite(value)) return "—";
  const sign = showSign && value > 0 ? "+" : value < 0 ? "-" : "";
  return `${sign}${formatNumberAR(Math.abs(value), decimals)}%`;
}

/**
 * Formatea hora de actualización en horario de Argentina.
 */
export function formatTimeAR(isoTimestamp: string | null): string {
  if (!isoTimestamp) return "—";
  const date = parseISO(isoTimestamp);
  if (!isValid(date)) return "—";
  return new Intl.DateTimeFormat("es-AR", {
    timeZone: "America/Argentina/Buenos_Aires",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
}
