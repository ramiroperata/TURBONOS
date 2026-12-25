import { format, isValid, parseISO } from "date-fns";
import { es } from "date-fns/locale";

// Construir un Intl.NumberFormat cuesta ~60 µs; la tabla y los paneles formatean
// miles de números por render, así que se reusan por cantidad de decimales.
const numberFormatCache = new Map<string, Intl.NumberFormat>();
function getNumberFormat(minDecimals: number, maxDecimals: number): Intl.NumberFormat {
  const key = `${minDecimals}|${maxDecimals}`;
  let fmt = numberFormatCache.get(key);
  if (!fmt) {
    fmt = new Intl.NumberFormat("es-AR", {
      minimumFractionDigits: minDecimals,
      maximumFractionDigits: maxDecimals,
    });
    numberFormatCache.set(key, fmt);
  }
  return fmt;
}

const timeFormatAR = new Intl.DateTimeFormat("es-AR", {
  timeZone: "America/Argentina/Buenos_Aires",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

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
  // Camino rápido para YYYY-MM-DD válido (el caso de todas las celdas de la tabla).
  const m = ISO_DATE_ONLY_RE.exec(isoDate);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d) {
      return `${m[3]}/${m[2]}/${m[1]}`;
    }
  }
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
 * Lo que se escribe en un campo, con punto decimal para `Number`. Con `thousands`, "31.000" son treinta y
 * un mil; "0.125" y "64.95" siguen siendo decimales, porque ahí el punto no puede separar miles.
 */
export function typedDecimal(raw: string, thousands = false): string {
  const plain = thousands && /^[1-9]\d{0,2}(\.\d{3})+(,\d*)?$/.test(raw.trim()) ? raw.replaceAll(".", "") : raw;
  return plain.replace(",", ".");
}

/**
 * Formatea un número decimal con convenciones es-AR.
 */
export function formatNumberAR(value: number | null, decimals = 2): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return getNumberFormat(decimals, decimals).format(value);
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
  return getNumberFormat(0, 0).format(value);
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
  const digits = formatNumberAR(Math.abs(value), decimals);
  // Lo que redondea a cero va sin signo: "-0,00%" no dice nada.
  const isZero = !/[1-9]/.test(digits);
  const sign = isZero ? "" : value < 0 ? "-" : showSign ? "+" : "";
  return `${sign}${digits}%`;
}

/**
 * Formatea hora de actualización en horario de Argentina.
 */
export function formatTimeAR(isoTimestamp: string | null): string {
  if (!isoTimestamp) return "—";
  const date = parseISO(isoTimestamp);
  if (!isValid(date)) return "—";
  return timeFormatAR.format(date);
}

const AXIS_SCALES: ReadonlyArray<{ threshold: number; suffix: string }> = [
  { threshold: 1_000_000_000_000, suffix: "B" },
  { threshold: 1_000_000_000, suffix: "MM" },
  { threshold: 1_000_000, suffix: "M" },
  { threshold: 1_000, suffix: "k" },
];

/**
 * Etiqueta compacta para ejes de gráficos, siempre a partir del valor en unidad base:
 * menos de mil → entero; k = miles; M = millones; MM = miles de millones; B = billones.
 * Coma decimal es-AR y sin ceros sobrantes ("12 M", "12,5 M"). Si el redondeo llega a
 * 1.000 de una escala, pasa a la siguiente (999.990 → "1 M", nunca "1000 k").
 * NaN o ±Infinity → "—".
 */
export function formatAxisCompact(
  value: number,
  options: { prefix?: string; suffix?: string; decimals?: number } = {}
): string {
  const { prefix = "", suffix = "", decimals = 1 } = options;
  if (!Number.isFinite(value)) return "—";
  const digits = Math.max(0, Math.min(6, Math.trunc(decimals)));
  const abs = Math.abs(value);
  const factor = 10 ** digits;
  const roundTo = (x: number) => Math.round(x * factor) / factor;

  let scaled = Math.round(abs);
  let unit = "";
  let useDecimals = false;
  // De la escala más chica a la más grande: la primera que alcanza y no redondea a 1.000.
  for (let i = AXIS_SCALES.length - 1; i >= 0; i--) {
    const { threshold, suffix: scaleSuffix } = AXIS_SCALES[i];
    const promotesFromBelow = unit === "" ? Math.round(abs) >= 1_000 : scaled >= 1_000;
    if (abs < threshold && !promotesFromBelow) break;
    scaled = roundTo(abs / threshold);
    unit = scaleSuffix;
    useDecimals = true;
  }

  if (scaled === 0) return `${prefix}0${suffix}`;
  const sign = value < 0 ? "-" : "";
  const body = useDecimals ? getNumberFormat(0, digits).format(scaled) : getNumberFormat(0, 0).format(scaled);
  return `${sign}${prefix}${body}${unit ? ` ${unit}` : ""}${suffix}`;
}
