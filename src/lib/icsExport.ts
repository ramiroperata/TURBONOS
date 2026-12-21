import { formatDateAR, formatMoney, formatNumberAR } from "@/lib/format";
import type { PortfolioCashflowEvent } from "@/types/turbonos";

/**
 * Exportador iCalendar (RFC 5545) del calendario personal de cobros. Puro: arma el
 * texto y no toca el DOM. Eventos de día completo con UID determinístico, así que
 * reimportar el archivo actualiza los eventos en lugar de duplicarlos.
 */

const CRLF = "\r\n";
const MAX_LINE_OCTETS = 75;

export interface PortfolioCashflowIcsOptions {
  /** Suma un evento el día de registro ("Corte de cupón …"). */
  includeRecordDateReminders?: boolean;
  /** Marca de tiempo DTSTAMP (default: ahora). */
  generatedAt?: Date;
}

/** Escapa TEXT según RFC 5545 §3.3.11: barra invertida, coma, punto y coma y saltos de línea. */
export function escapeIcsText(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

const encoder = new TextEncoder();

/**
 * Pliega una línea de contenido a ≤ 75 octetos por línea física (RFC 5545 §3.1):
 * cada continuación empieza con un espacio. No corta caracteres UTF-8 multibyte.
 */
export function foldIcsLine(line: string): string {
  if (encoder.encode(line).length <= MAX_LINE_OCTETS) return line;
  const out: string[] = [];
  let current = "";
  let currentOctets = 0;
  let limit = MAX_LINE_OCTETS;
  for (const ch of line) {
    const n = encoder.encode(ch).length;
    if (currentOctets + n > limit) {
      out.push(current);
      current = " ";
      currentOctets = 1;
      limit = MAX_LINE_OCTETS;
    }
    current += ch;
    currentOctets += n;
  }
  out.push(current);
  return out.join(CRLF);
}

/** YYYY-MM-DD → YYYYMMDD. */
function icsDate(iso: string): string {
  return iso.replace(/-/g, "");
}

/** Día siguiente (DTEND exclusivo de un evento de día completo). */
export function nextIsoDay(iso: string): string {
  const ms = Date.parse(`${iso}T12:00:00Z`) + 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

function icsTimestamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/** UID estable del cobro: el mismo ticker y fecha de pago siempre dan el mismo evento. */
export function cashflowEventUid(e: Pick<PortfolioCashflowEvent, "ticker" | "paymentDate">): string {
  return `turbonos-cf-${e.ticker}-${e.paymentDate}@turbonos`;
}

function recordReminderUid(e: Pick<PortfolioCashflowEvent, "ticker" | "paymentDate">): string {
  return `turbonos-corte-${e.ticker}-${e.paymentDate}@turbonos`;
}

function paymentDescription(e: PortfolioCashflowEvent): string {
  const lines = [
    `${e.bondName} (${e.ticker})`,
    `Nominales con derecho al cobro: ${formatNumberAR(e.eligibleNominals, 0)} VN`,
    `Renta: ${formatMoney(e.interestAmount, e.currency)}`,
    `Amortización: ${formatMoney(e.amortizationAmount, e.currency)}`,
    `Total: ${formatMoney(e.totalAmount, e.currency)}`,
    `Moneda de pago: ${e.currency === "USD" ? "dólares (USD)" : "pesos (ARS)"}`,
    `Fecha de registro: ${formatDateAR(e.recordDate)}`,
  ];
  if (e.contractualDate !== e.paymentDate) {
    lines.push(`Fecha contractual ${formatDateAR(e.contractualDate)}, se paga el hábil siguiente.`);
  }
  if (e.status === "CONFIRMED_EX_COUPON") {
    lines.push("El registro ya pasó con tenencia: el cobro está confirmado y pendiente de pago.");
  }
  if (e.isProjected) {
    lines.push("Monto proyectado según el escenario de TURBONOS: puede cambiar con el índice publicado.");
  }
  return lines.join("\n");
}

function recordDescription(e: PortfolioCashflowEvent): string {
  return [
    `Último día para tener ${e.ticker} acreditado y cobrar el pago del ${formatDateAR(e.paymentDate)}.`,
    "Comprando en CI hoy todavía cobrás; en 24 hs ya opera ex-cupón.",
    `Cobro estimado: ${formatMoney(e.totalAmount, e.currency)} sobre ${formatNumberAR(e.eligibleNominals, 0)} VN.`,
  ].join("\n");
}

function vevent(fields: Array<[string, string]>): string[] {
  return ["BEGIN:VEVENT", ...fields.map(([k, v]) => `${k}:${v}`), "END:VEVENT"];
}

export function buildPortfolioCashflowIcs(
  events: PortfolioCashflowEvent[],
  options: PortfolioCashflowIcsOptions = {}
): string {
  const stamp = icsTimestamp(options.generatedAt ?? new Date());
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//TURBONOS//Calendario de Cobros//ES",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeIcsText("TURBONOS · Mis cobros")}`,
  ];
  for (const e of events) {
    lines.push(
      ...vevent([
        ["UID", cashflowEventUid(e)],
        ["DTSTAMP", stamp],
        ["DTSTART;VALUE=DATE", icsDate(e.paymentDate)],
        ["DTEND;VALUE=DATE", icsDate(nextIsoDay(e.paymentDate))],
        ["SUMMARY", escapeIcsText(`Cobro ${e.ticker} · ${formatMoney(e.totalAmount, e.currency)}`)],
        ["DESCRIPTION", escapeIcsText(paymentDescription(e))],
        ["CATEGORIES", escapeIcsText("TURBONOS,Cobros")],
        ["TRANSP", "TRANSPARENT"],
      ])
    );
    if (options.includeRecordDateReminders && e.recordDate < e.paymentDate) {
      lines.push(
        ...vevent([
          ["UID", recordReminderUid(e)],
          ["DTSTAMP", stamp],
          ["DTSTART;VALUE=DATE", icsDate(e.recordDate)],
          ["DTEND;VALUE=DATE", icsDate(nextIsoDay(e.recordDate))],
          ["SUMMARY", escapeIcsText(`Corte de cupón ${e.ticker}`)],
          ["DESCRIPTION", escapeIcsText(recordDescription(e))],
          ["CATEGORIES", escapeIcsText("TURBONOS,Corte de cupón")],
          ["TRANSP", "TRANSPARENT"],
        ])
      );
    }
  }
  lines.push("END:VCALENDAR");
  return lines.map(foldIcsLine).join(CRLF) + CRLF;
}

export function cashflowIcsFileName(todayDate: string): string {
  return `turbonos-cobros-${todayDate}.ics`;
}
