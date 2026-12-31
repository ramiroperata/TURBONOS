import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { cnvIssuerUrl, readCnvDate } from "@/lib/cnvFilings";
import { formatDateAR } from "@/lib/format";
import type { CompanyEvent, CompanyEventKind, CompanyEventsResponse } from "@/types/equity";
import { stockListing } from "./catalog";

/**
 * Hechos relevantes, avisos de dividendos y convocatorias a asamblea de una empresa, según su página pública en la
 * CNV. Se muestra el título que cargó la empresa, sin interpretarlo: el detalle está en el documento enlazado.
 */
export const COMPANY_EVENTS_REVALIDATE_SEC = 1800;
/** La página pesa entre 40 y 400 KB y tarda unos 2 segundos. */
const TIMEOUT_MS = 12_000;

const SECTIONS: Readonly<Record<string, CompanyEventKind>> = {
  "HECHOS RELEVANTES": "fact",
  "Aviso de Pago de Dividendos": "dividend",
  Convocatoria: "meeting",
};

const CATEGORIES: Readonly<Record<string, string>> = {
  "INFORMACIÓN SOCIETARIA": "Societaria",
  "INFORMACIÓN FINANCIERA": "Financiera",
  "INFORMACIÓN COMERCIAL": "Comercial",
  "INFORMACIÓN JUDICIAL": "Judicial",
  "INFORMACIÓN RELEVANTE RELATIVA A INSTRUMENTOS": "Sobre sus títulos",
  "HECHOS O SITUACIONES QUE AFECTEN LA ACTIVIDAD DE LA ENTIDAD": "Actividad",
  // La CNV la escribe así.
  "OTRA INFORMACIÓN DEL ADMINSITRADO": "Otra información",
  "OBLIGATORIA TOTAL": "Oferta pública de adquisición obligatoria",
  "VOLUNTARIA TOTAL": "Oferta pública de adquisición voluntaria",
};

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", quot: '"', apos: "'", nbsp: " ", lt: "<", gt: ">" };
const decode = (text: string) =>
  text
    .replace(/&#(x?)([\da-f]+);/gi, (_, hex: string, code: string) => String.fromCodePoint(parseInt(code, hex ? 16 : 10)))
    .replace(/&([a-z]+);/gi, (whole, name: string) => ENTITIES[name.toLowerCase()] ?? whole);
const plain = (html: string) => decode(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

/** "FEC. RESOLUC.: 16-04-2026" → "16/04/2026". */
function labelledDate(text: string, label: string): string | null {
  const [, day, month, year] = new RegExp(`${label}:\\s*(\\d{2})-(\\d{2})-(\\d{4})`).exec(text) ?? [];
  return day ? formatDateAR(`${year}-${month}-${day}`) : null;
}

/** El título sin la clasificación de adelante ni el tipo de documento de atrás, que ya se saben. */
function readFact(text: string): Pick<CompanyEvent, "title" | "category"> {
  const body = text.replace(/\s*-?\s*HECHO RELEVANTE(?: OPA-OPV-DUVA)?$/, "").replace(/^-\s*/, "");
  const known = Object.keys(CATEGORIES).find((c) => body === c || body.startsWith(`${c} -`));
  const title = known ? body.slice(known.length).replace(/^\s*-\s*/, "") : body;
  return { title: title.trim() || null, category: known ? CATEGORIES[known] : null };
}

const PAYERS: Readonly<Record<string, string>> = { ASAMBLEA: "la asamblea", DIRECTORIO: "el directorio" };

function readDividend(text: string): string {
  const payer = PAYERS[/ORGANO DISTRIB\.:\s*(\w+)/.exec(text)?.[1] ?? ""];
  const date = labelledDate(text, "FEC\\. RESOLUC\\.");
  const isCash = /TIPO PAGO:\s*EN EFECTIVO/.test(text);
  return `Aviso de pago de dividendos${isCash ? " en efectivo" : ""}${payer && date ? `, resuelto por ${payer} el ${date}` : ""}`;
}

function readMeeting(text: string): string {
  const date = labelledDate(text, "FEC\\. CONVOC\\.");
  return `Convocatoria a asamblea${date ? `, resuelta el ${date}` : ""}`;
}

/** Lanza si la página cambió de formato: no hay que confundir eso con una empresa sin novedades. */
export function parseCompanyEvents(html: string): CompanyEvent[] {
  const events = new Map<string, CompanyEvent>();
  let kind: CompanyEventKind | null = null;
  let hasFacts = false;
  for (const [block] of html.matchAll(/<a role="button"[\s\S]*?<\/a>|<tr[\s>][\s\S]*?<\/tr>/g)) {
    if (block.startsWith("<a")) {
      const heading = plain(block);
      kind = SECTIONS[heading] ?? null;
      hasFacts ||= kind === "fact";
      continue;
    }
    if (kind === null) continue;
    const cells = Array.from(block.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g), ([, cell]) => plain(cell));
    const url = /href="(https:\/\/aif2\.cnv\.gov\.ar\/presentations\/publicview\/[\w-]+)"/i.exec(block)?.[1];
    const date = readCnvDate(cells[0] ?? "");
    const [, time = "", text = "", id = ""] = cells;
    if (!url || !date || !/^\d+$/.test(id)) continue;
    events.set(id, {
      id,
      kind,
      date,
      time: /^\d{1,2}:\d{2}$/.test(time) ? time.padStart(5, "0") : null,
      ...(kind === "fact" ? readFact(text) : { title: kind === "dividend" ? readDividend(text) : readMeeting(text), category: null }),
      url,
    });
  }
  if (!hasFacts) throw new Error("la página de la CNV no trae la sección de hechos relevantes");
  return Array.from(events.values()).sort((a, b) => `${b.date} ${b.time ?? ""}`.localeCompare(`${a.date} ${a.time ?? ""}`) || Number(b.id) - Number(a.id));
}

/** Un año, desde el primer día del mes: así la dirección, y con ella la caché, cambia una vez por mes. */
export const eventsSinceISO = (todayISO: string) => `${Number(todayISO.slice(0, 4)) - 1}${todayISO.slice(4, 7)}-01`;

/** Última lectura buena de esta instancia, por CUIT. La caché de Next cubre las caídas; esto, una página mal armada. */
const lastGoodByCuit = new Map<string, CompanyEventsResponse>();

/** Hechos relevantes, dividendos y asambleas de cualquier emisora con CUIT (acciones o emisores de ONs). */
export async function loadCnvEventsByCuit(cuit: string, symbolKey: string): Promise<CompanyEventsResponse | null> {
  if (!/^\d{11}$/.test(cuit)) return null;
  const sinceISO = eventsSinceISO(getTodayBuenosAiresISO());
  const url = cnvIssuerUrl(cuit, sinceISO);
  try {
    const res = await fetch(url, {
      headers: { Accept: "text/html", "User-Agent": "TURBONOS/1.0" },
      next: { revalidate: COMPANY_EVENTS_REVALIDATE_SEC },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const read: CompanyEventsResponse = {
      symbol: symbolKey,
      sinceISO,
      readAt: new Date().toISOString(),
      isStored: false,
      url,
      events: parseCompanyEvents(await res.text()),
    };
    lastGoodByCuit.set(cuit, read);
    return read;
  } catch (err) {
    console.warn(`[equity/events] ${symbolKey} (${cuit}):`, String(err));
    const saved = lastGoodByCuit.get(cuit);
    return saved ? { ...saved, symbol: symbolKey, isStored: true } : null;
  }
}

/** null si el papel no es de una empresa con CUIT o si la CNV falla y no hubo ninguna lectura buena. */
export async function loadCompanyEvents(symbol: string): Promise<CompanyEventsResponse | null> {
  const cuit = stockListing(symbol)?.cuit;
  if (!cuit) return null;
  return loadCnvEventsByCuit(cuit, symbol);
}
