import { RELEASES, type ReleaseDef } from "@/data/macro/releases";
import { endOfMonthISO, monthNumber, shiftMonth } from "@/engine/macro/months";
import type { ReleaseEvent } from "@/types/macro";

/** Lectores de los calendarios de difusión del INDEC, del BCRA y de la Secretaría de Hacienda, que son páginas web. */

const NAMED: Record<string, string> = {
  nbsp: " ", amp: "&", quot: '"', aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú", ntilde: "ñ",
  Aacute: "Á", Eacute: "É", Iacute: "Í", Oacute: "Ó", Uacute: "Ú", Ntilde: "Ñ",
};

/** Texto de un pedazo de página: sin etiquetas, con los acentos en su lugar y sin espacios de más. */
export function textOf(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&(\w+);/g, (whole, name: string) => NAMED[name] ?? whole)
    .replace(/\s+/g, " ")
    .trim();
}

const pad = (n: number) => String(n).padStart(2, "0");
const ORDINALS = ["primer", "segundo", "tercer", "cuarto"];

/** A qué mes corresponde el dato, según el final del título. En trimestres y semestres, el último. */
export function periodFromTitle(title: string, covers: ReleaseDef["covers"]): string | null {
  if (covers === 1) {
    const [, name, year] = /(\p{L}+)\s+(?:de\s+)?(\d{4})\.?$/u.exec(title) ?? [];
    const month = name ? monthNumber(name) : null;
    return month ? `${year}-${pad(month)}` : null;
  }
  const [, name, year] = /(\p{L}+)\s+(?:trimestre|semestre)\s+de\s+(\d{4})\.?$/iu.exec(title) ?? [];
  const order = name ? ORDINALS.indexOf(name.toLowerCase()) + 1 : 0;
  return order > 0 ? `${year}-${pad(order * covers)}` : null;
}

const findRelease = (org: ReleaseDef["org"], title: string) => RELEASES.find((r) => r.org === org && r.title.test(title));

/** Publicaciones de un mes del calendario del INDEC. null si la página no es un calendario. */
export function parseIndecCalendar(html: string, month: string): ReleaseEvent[] | null {
  if (!html.includes("nro-dia")) return null;
  const events: ReleaseEvent[] = [];
  let day: string | null = null;
  let open: ReleaseEvent | null = null;
  // Cada día abre con su número; después, por cada informe, el título y la hora en cajas iguales.
  for (const [, dayNumber, box] of html.matchAll(/class="nro-dia"[^>]*>\s*(\d{1,2})\s*<|class="[^"]*\btext-calendario\b[^"]*"[^>]*>([\s\S]*?)<\/div>/g)) {
    if (dayNumber) {
      day = `${month}-${pad(Number(dayNumber))}`;
      open = null;
      continue;
    }
    const text = textOf(box);
    const time = /^(\d{1,2}):(\d{2})\s*hs/i.exec(text);
    if (time) {
      if (open) open.time = `${pad(Number(time[1]))}:${time[2]}`;
      open = null;
      continue;
    }
    const release = findRelease("INDEC", text);
    const period = release && periodFromTitle(text, release.covers);
    open = day && release && period ? { release: release.id, date: day, time: null, period } : null;
    if (open) events.push(open);
  }
  return events;
}

const SHORT_MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

/** De qué mes habla cada informe del BCRA: el calendario sólo dice cuándo sale. */
const BCRA_LAG_MONTHS: Partial<Record<ReleaseDef["id"], number>> = { rem: 1, cambios: 1 };

/** Publicaciones del calendario de informes del BCRA, que cubre un año. null si no trae ninguna. */
export function parseBcraCalendar(html: string): ReleaseEvent[] | null {
  const events: ReleaseEvent[] = [];
  for (const [, row] of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)) {
    const [title, when] = Array.from(row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g), (m) => textOf(m[1]));
    const release = title ? findRelease("BCRA", title) : undefined;
    const lag = release && BCRA_LAG_MONTHS[release.id];
    const [, day, name, year] = /^(\d{1,2})\s+(\p{L}{3})\p{L}*\.?\s+(\d{4})$/u.exec(when ?? "") ?? [];
    const month = name ? SHORT_MONTHS.indexOf(name.toLowerCase()) + 1 : 0;
    if (!release || lag === undefined || month === 0) continue;
    const date = `${year}-${pad(month)}-${pad(Number(day))}`;
    events.push({ release: release.id, date, time: null, period: shiftMonth(date.slice(0, 7), -lag) });
  }
  return events.length > 0 ? events : null;
}

/**
 * Planilla de reservas internacionales: fecha del dato y fecha de publicación, en pares. Está en la
 * página de datos que el BCRA informa al FMI, junto con otros informes. null si no se encuentra.
 */
export function parseReservesTemplateCalendar(html: string): ReleaseEvent[] | null {
  const text = textOf(html);
  const start = text.indexOf("Publicaciones mensuales");
  if (start < 0) return null;
  const events: ReleaseEvent[] = [];
  for (const m of text.slice(start).matchAll(/(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2})\/(\d{2})\/(\d{4})/g)) {
    const dataDate = `${m[3]}-${m[2]}-${m[1]}`;
    // El dato es siempre de un fin de mes; cualquier otro par es de otro informe.
    if (dataDate !== endOfMonthISO(dataDate.slice(0, 7))) continue;
    events.push({ release: "planilla-reservas", date: `${m[6]}-${m[5]}-${m[4]}`, time: null, period: dataDate.slice(0, 7) });
  }
  return events.length > 0 ? events : null;
}

/**
 * Calendario de la Secretaría de Hacienda: las fechas del año vienen adentro del código de la página, con las
 * de la recaudación. null si no trae ninguna del resultado fiscal.
 */
export function parseFiscalCalendar(html: string): ReleaseEvent[] | null {
  const events: ReleaseEvent[] = [];
  for (const [, day, month, year, label] of html.matchAll(/"date":\s*"(\d{2})\/(\d{2})\/(\d{4})",\s*"label":\s*"([^"]+)"/g)) {
    const release = findRelease("Hacienda", textOf(label));
    const period = shiftMonth(`${year}-${month}`, -1);
    // La etiqueta nombra el mes del dato: si no es el anterior a la fecha, la página está mal cargada.
    if (!release || monthNumber(/(\p{L}+)\s*$/u.exec(textOf(label))?.[1] ?? "") !== Number(period.slice(5))) continue;
    events.push({ release: release.id, date: `${year}-${month}-${day}`, time: null, period });
  }
  return events.length > 0 ? events : null;
}
