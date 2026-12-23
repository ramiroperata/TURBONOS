import { monthNumber } from "@/engine/macro/months";
import { textOf } from "@/lib/macro/sources/calendarPages";
import { familyFromName } from "@/lib/treasuryReview";
import type { AuctionInstrument, TreasuryAuction } from "@/types/macro";

/**
 * Lectores de las páginas de la Secretaría de Finanzas en argentina.gob.ar: el listado de noticias, el
 * llamado a cada licitación, que sale unos dos días hábiles antes, y el resultado.
 */

const TREASURY_SITE = "https://www.argentina.gob.ar";

export interface TreasuryNews {
  date: string;
  title: string;
  url: string;
}

const pad = (n: string | number) => String(n).padStart(2, "0");

function isoDate(day: string, monthName: string, year: string): string | null {
  const month = monthNumber(monthName);
  return month ? `${year}-${pad(month)}-${pad(day)}` : null;
}

/** Noticias de una página del listado, de la más nueva a la más vieja. null si la página no es el listado. */
export function parseTreasuryNews(html: string): TreasuryNews[] | null {
  const news = Array.from(html.matchAll(/<a\b[^>]*href="(\/noticias\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/g)).flatMap(([, path, body]) => {
    const [, day, month, year, title] = /^(\d{1,2}) de (\p{L}+) de (\d{4}) (.+)$/u.exec(textOf(body)) ?? [];
    const date = day ? isoDate(day, month, year) : null;
    return date ? [{ date, title, url: TREASURY_SITE + path }] : [];
  });
  return news.length > 0 ? news : null;
}

export const isAuctionCall = (title: string) => /^llamado a licitación de instrumentos del tesoro/i.test(title);
/** Licitaciones por efectivo, segundas vueltas y conversiones: todas cambian lo que hay en circulación. */
export const isAuctionResult = (title: string) => /^resultado de la (licitación|segunda vuelta)/i.test(title);

/** "BONO DEL TESORO NACIONAL … VENCIMIENTO 30 DE JUNIO DE 2027 (T30J7 - reapertura)". null si es otra cosa. */
export function parseInstrument(name: string): AuctionInstrument | null {
  const [, day, month, year] = /vencimiento (?:el )?(\d{1,2})º? de (\p{L}+) de (\d{4})/iu.exec(name) ?? [];
  const maturity = day ? isoDate(day, month, year) : null;
  const family = familyFromName(name);
  if (!maturity || !family || !/^\W*(letra|bono)\b/i.test(name)) return null;
  const ticker = /\(\s*([A-Z][A-Z0-9]{3,5})\b/.exec(name)?.[1] ?? null;
  return { ticker, family, maturity };
}

const DAY = String.raw`d[ií]a (?:\p{L}+ )?(\d{1,2}) de (\p{L}+) de (\d{4})`;

/** Un llamado: cuándo se licita, cuándo liquida y qué se ofrece. null si a la página le falta alguna fecha. */
export function parseAuctionCall(html: string, url: string): TreasuryAuction | null {
  const text = textOf(html);
  const [, hour, minute, ...tender] = new RegExp(String.raw`finalizar[áa] a las (\d{1,2}):(\d{2}) horas del ${DAY}`, "iu").exec(text) ?? [];
  const [, ...settle] = new RegExp(String.raw`liquidaci[óo]n [^.]*?se efectuar[áa] el ${DAY}`, "iu").exec(text) ?? [];
  const date = tender.length === 3 ? isoDate(tender[0], tender[1], tender[2]) : null;
  const settlement = settle.length === 3 ? isoDate(settle[0], settle[1], settle[2]) : null;
  if (!date || !settlement) return null;
  const instruments = new Map<string, AuctionInstrument>();
  for (const [name] of text.matchAll(/(?:LETRA|BONO) DEL TESORO NACIONAL [^()]*\([^()]*(?:reapertura|nuev[ao])[^()]*\)/gi)) {
    const item = parseInstrument(name);
    if (item) instruments.set(`${item.family}|${item.maturity}`, item);
  }
  return { date, closes: `${pad(hour)}:${minute}`, settlement, instruments: [...instruments.values()], url };
}

/** Un cambio en lo que hay en circulación de un título, en millones de su moneda y a valor nominal original. */
export interface StockChange {
  instrument: AuctionInstrument;
  vnoM: number;
  /** total: lo que quedó en circulación. emitido y rescatado: lo que se suma o se resta en una conversión. */
  kind: "total" | "emitido" | "rescatado";
}

/** "$ 3.723.549" o "USD 1.197". Los comunicados a veces separan los miles con coma: "USD 1,126". */
function amount(text: string): number | null {
  const [, digits] = /^(?:\$|USD)\s*([\d.,]+)$/.exec(text) ?? [];
  if (!digits) return null;
  const isThousands = /,\d{3}$/.test(digits);
  return Number(isThousands ? digits.replace(/[.,]/g, "") : digits.replace(/\./g, "").replace(",", "."));
}

/**
 * Lo que cambió en circulación según un resultado: el total de cada título en una licitación por efectivo,
 * o lo emitido y lo rescatado en una conversión. `unread` trae los renglones que no se pudieron leer.
 */
export function parseStockChanges(html: string): { changes: StockChange[]; unread: string[] } {
  const changes: StockChange[] = [];
  const unread: string[] = [];
  let rescuedM = 0;
  for (const [table] of html.matchAll(/<table\b[\s\S]*?<\/table>/g)) {
    const rows = Array.from(table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g), (row) =>
      Array.from(row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/g), (cell) => textOf(cell[1]))
    );
    const find = (title: RegExp) => rows[0]?.findIndex((cell) => title.test(cell)) ?? -1;
    const total = find(/VNO total en circulación/i);
    const awarded = find(/VNO adjudicado/i);
    const rescued = find(/rescatado/i);
    if (total < 0 && awarded < 0) continue;
    for (const cells of rows.slice(1)) {
      if (!/^\W*(letra|bono)\b/i.test(cells[0] ?? "")) continue;
      const instrument = parseInstrument(cells[0]);
      const vnoM = amount(cells[total >= 0 ? total : awarded] ?? "");
      if (instrument && vnoM !== null) changes.push({ instrument, vnoM, kind: total >= 0 ? "total" : "emitido" });
      else unread.push(cells.join(" | "));
      if (rescued >= 0) rescuedM += amount(cells[rescued] ?? "") ?? 0;
    }
  }
  // En una conversión, lo rescatado va en una columna de la tabla o en una oración.
  const text = textOf(html);
  const ticker = /rescatado de la \w+ ([A-Z][A-Z0-9]{3,5})\b/.exec(text)?.[1];
  if (ticker) {
    const vnoM = amount(/rescatado de la \w+ \w+ es (USD [\d.,]*\d)/.exec(text)?.[1] ?? "") ?? rescuedM;
    if (vnoM > 0) changes.push({ instrument: { ticker, family: "DOLLAR_LINKED", maturity: "" }, vnoM, kind: "rescatado" });
    else unread.push(`Lo rescatado de ${ticker}`);
  }
  return { changes, unread };
}
