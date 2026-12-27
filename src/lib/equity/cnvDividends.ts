/**
 * Lectura de los avisos de pago de dividendos de la CNV. El formulario trae el monto total, el porcentaje sobre
 * el capital y la fecha de pago; el PDF adjunto, el monto por acción y, muchas veces, la fecha de registro.
 * Cada empresa los carga a mano y se equivoca, así que un monto vale solo si dos datos distintos dan lo mismo.
 * Módulo puro, sin red: lo usa `scripts/update-dividends.ts`.
 */
import { isArgBusinessDay, subArgBusinessDays } from "@/lib/calendarAR";
import { readCnvDate } from "@/lib/cnvFilings";
import type { DividendCurrency, DividendNotice, DividendReading } from "@/types/equityData";

// ---------------------------------------------------------------------------
// La página de la empresa
// ---------------------------------------------------------------------------

export interface DividendNoticeRef {
  id: string;
  filedISO: string;
  url: string;
}

const SECTION = "Aviso de Pago de Dividendos";

function* listedDocuments(rows: string): Generator<DividendNoticeRef & { title: string }> {
  for (const [row] of rows.matchAll(/<tr[\s>].*?<\/tr>/g)) {
    const cells = Array.from(row.matchAll(/<td[^>]*>(.*?)<\/td>/g), ([, cell]) => decode(cell.replace(/<[^>]+>/g, " ")).trim());
    const url = /href="(https:\/\/aif2\.cnv\.gov\.ar\/presentations\/publicview\/[\w-]+)"/i.exec(row)?.[1];
    const filedISO = readCnvDate(cells[0] ?? "");
    const id = cells[3] ?? "";
    if (url && filedISO && /^\d+$/.test(id)) yield { id, filedISO, url, title: cells[2] ?? "" };
  }
}

export function parseDividendRefs(html: string): DividendNoticeRef[] {
  const page = html.replace(/\s+/g, " ");
  const start = page.indexOf(SECTION);
  if (start < 0) return [];
  const end = page.indexOf("</table>", start);
  const refs = new Map<string, DividendNoticeRef>();
  for (const { id, filedISO, url } of listedDocuments(page.slice(start, end < 0 ? undefined : end))) refs.set(id, { id, filedISO, url });
  return [...refs.values()];
}

/** Hechos relevantes que hablan de dividendos pero no traen el aviso de un pago al accionista local. */
const OTHER_FACTS = /(?:en|de) acciones|tipo de cambio|tenedores|\bAD[RS]s?\b|\bGDS\b|retencion|restriccion|obligaciones negociables|prensa/i;

/** IRSA, Cresud, Supervielle, TGN y otras avisan sus pagos como hecho relevante y no en la sección de avisos. */
export function parseDividendFacts(html: string): Array<DividendNoticeRef & { title: string }> {
  const facts = new Map<string, DividendNoticeRef & { title: string }>();
  for (const doc of listedDocuments(html.replace(/\s+/g, " "))) {
    const title = plain(doc.title);
    if (/hecho relevante/i.test(title) && /dividendo/i.test(title) && !OTHER_FACTS.test(title)) facts.set(doc.id, { ...doc, title });
  }
  return [...facts.values()];
}

// ---------------------------------------------------------------------------
// El formulario
// ---------------------------------------------------------------------------

export type DividendKind = "cash" | "in_kind" | "shares";

export interface DividendForm {
  resolutionDate: string | null;
  paymentDate: string | null;
  kind: DividendKind | null;
  currency: DividendCurrency | null;
  /** Monto de todo el pago. */
  total: number | null;
  /** Porcentaje sobre el valor nominal, como lo cargó la empresa. */
  capitalPct: number | null;
  attachments: Array<{ guid: string; name: string }>;
}

const KINDS: Readonly<Record<string, DividendKind>> = { "1": "shares", "2": "cash", "3": "in_kind" };
const CURRENCIES: Readonly<Record<string, DividendCurrency>> = { "7": "ARS", "36": "USD" };
const ENTITIES: Readonly<Record<string, string>> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">" };
const decode = (text: string) =>
  text
    .replace(/&#(x?)([\da-f]+);/gi, (_, hex: string, code: string) => String.fromCodePoint(parseInt(code, hex ? 16 : 10)))
    .replace(/&([a-z]+);/gi, (whole, name: string) => ENTITIES[name.toLowerCase()] ?? whole);

/** "2026-09-10T03:00:00.000Z" o "2/10/2023". */
function readFormDate(text: string | undefined): string | null {
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(text ?? "")?.[1];
  if (iso) return iso;
  const [, day, month, year] = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text ?? "") ?? [];
  return day ? `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}` : null;
}

/**
 * Un importe del formulario: el punto es decimal, salvo que haya más de uno. "17.569" es 17,569 aunque la empresa
 * haya querido decir 17.569: el control contra los otros datos lo encuentra.
 */
export function readFormNumber(text: string | undefined): number | null {
  if (!text) return null;
  const clean = text.trim();
  const plain = /^\d{1,3}(\.\d{3}){2,}$/.test(clean) ? clean.replace(/\./g, "") : clean.replace(",", ".");
  const value = /^\d+(\.\d+)?$/.test(plain) ? Number(plain) : NaN;
  return Number.isFinite(value) && value > 0 ? value : null;
}

function readProps(html: string): Map<string, string> {
  const props = new Map<string, string>();
  for (const [, id, value] of decode(html).matchAll(/<propiedad id="([^"]+)"[^>]*>([^<]*)<\/propiedad>/g)) if (value.trim()) props.set(id, decode(value.trim()));
  return props;
}

function readAttachments(list: string | undefined): DividendForm["attachments"] {
  try {
    const files = JSON.parse(list ?? "[]") as Array<{ guid?: string; nombreArchivo?: string }>;
    return files.flatMap(({ guid, nombreArchivo }) => (guid && /^[\da-f-]{36}$/i.test(guid) ? [{ guid, name: nombreArchivo ?? "" }] : []));
  } catch {
    // Sin la lista de adjuntos queda lo que trae el formulario.
    return [];
  }
}

/** Un hecho relevante no tiene formulario de pago: todo sale del adjunto. */
export function parseRelevantFact(html: string): DividendForm {
  const props = readProps(html);
  if (!props.has("HechoRelevante")) throw new Error("el hecho relevante de la CNV cambió de formato");
  return { resolutionDate: null, paymentDate: null, kind: null, currency: null, total: null, capitalPct: null, attachments: readAttachments(props.get("HechoRelevante")) };
}

export function parseDividendForm(html: string): DividendForm {
  const props = readProps(html);
  if (!props.has("FechaDeResolucion")) throw new Error("el aviso de la CNV cambió de formato");
  return {
    resolutionDate: readFormDate(props.get("FechaDeResolucion")),
    paymentDate: readFormDate(props.get("FechaEnQueSePoneADisposicion")),
    kind: KINDS[props.get("TipoDeDividendo") ?? ""] ?? null,
    currency: CURRENCIES[props.get("MonedaDelDividendo") ?? ""] ?? null,
    total: readFormNumber(props.get("MontoDelDividendo")),
    capitalPct: readFormNumber(props.get("PorcentajeSobreElValorNonimal")),
    attachments: readAttachments(props.get("NotaDePagoDeDividendos")),
  };
}

// ---------------------------------------------------------------------------
// El PDF
// ---------------------------------------------------------------------------

const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const DATE = String.raw`(?:(\d{1,2})[°º]?\s*(?:de\s+)?(enero|febrero|marzo|abril|mayo|junio|julio|agosto|sep?tiembre|octubre|noviembre|diciembre)\s+(?:de\s+|del\s+)?(?:ano\s+)?(\d{4}|corriente|proximo)|(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b)`;

/** Sin acentos. Algunos PDF los traen en cualquier letra ("dividendós"). */
const plain = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "");

/** `year`: el del aviso, para "el 12 de mayo del corriente". */
function toISO([d1, name, y1, d2, m2, y2]: Array<string | undefined>, year: string): string | null {
  const month = name ? MONTHS.indexOf(name.toLowerCase().replace("setiembre", "septiembre")) + 1 : Number(m2);
  const written = y1 ?? (y2?.length === 2 ? `20${y2}` : y2);
  const iso = `${written && /^\d/.test(written) ? written : year}-${String(month).padStart(2, "0")}-${(d1 ?? d2 ?? "").padStart(2, "0")}`;
  return Number.isNaN(Date.parse(`${iso}T12:00:00Z`)) ? null : iso;
}

const allDates = (text: string, pattern: string, year: string): string[] =>
  Array.from(text.matchAll(new RegExp(plain(pattern + DATE), "gi")), (match) => toISO(match.slice(-6), year)).filter((d) => d !== null);

/** Cómo dice cada empresa quiénes cobran. Sin cruzar un punto y seguido: en la frase de al lado hay otra fecha. */
const RECORD_PATTERNS = [
  String.raw`(?:record date|fecha de (?:registro|corte))(?: o registro)?(?: \(record date\))?(?: para el pago [^.;]{0,120}?)?["”)\s]*[:(]?\s*(?:es |será )?(?:el )?(?:día )?(?:(?:lunes|martes|miércoles|jueves|viernes) )?`,
  String.raw`registrad[oa]s?(?: (?:en|ante|por) [^.;]{0,80}?)? (?:al|el)(?: cierre del?)?(?: día)?(?: \w+)? `,
  String.raw`(?:existentes|inscript[oa]s|que figuren|que se encuentren registrad[oa]s)[^.;]{0,90}? al (?:cierre del )?(?:día )?`,
  String.raw`(?:revistan tal calidad|tenedores|tenencias?|accionistas|titulares)[^.;$]{0,60}? al (?:cierre del )?(?:día )?`,
  String.raw`registro (?:de acciones|de accionistas|escritural)[^.;$]{0,80}? al (?:cierre del )?(?:día )?`,
] as const;

const PAYMENT_PATTERNS = [
  String.raw`fecha de (?:puesta a disposicion|(?:efectivo |inicio del? )?pago)["”)\s]*[:(]?\s*(?:es |será )?(?:el )?(?:día )?`,
  String.raw`a partir del? (?:día )?(?:\w+ )?`,
  String.raw`(?:pago|disposicion)[^.;$]{0,60}? el (?:día )?`,
] as const;

const NUMBER = String.raw`(\d[\d.,]*\d|\d)`;
/** Con punto o con coma, según la empresa: "8.30084" y "8,30084" son lo mismo; "1.234,5", mil doscientos. */
export function readTextNumber(text: string): number | null {
  const clean = text.replace(/[.,]+$/, "");
  const [dot, comma] = [clean.lastIndexOf("."), clean.lastIndexOf(",")];
  const decimal = dot >= 0 && comma >= 0 ? (dot > comma ? "." : ",") : (clean.match(/[.,]/g)?.length ?? 0) > 1 ? null : dot >= 0 ? "." : ",";
  const plain = decimal === null ? clean.replace(/[.,]/g, "") : clean.split(decimal).map((part) => part.replace(/[.,]/g, "")).join(".");
  const value = Number(plain);
  return Number.isFinite(value) && value > 0 ? value : null;
}

const AMOUNT = String.raw`(U\$S|USD\$?|US\$|AR\$|\$|pesos)\s*${NUMBER}`;
const PER_SHARE_PATTERNS = [
  String.raw`${AMOUNT}[.\s-]*(?:\([^)]*\)\s*)?(?:\w+ ){0,2}?por (?:cada )?(?:una (?:de las )?)?accion(?:es)?`,
  String.raw`por (?:cada )?accion[^.;$]{0,60}?${AMOUNT}`,
  // "será de 121,8190921684", sin el signo de la moneda.
  String.raw`por (?:cada )?accion[^.;$]{0,60}?(?:es|ser[áa]) de()\s*${NUMBER}`,
] as const;
/** "VN $1", "V$N 1", "acción de $ 1 de valor nominal": cuánto vale nominalmente una acción, no el pago. */
const NOMINAL_PATTERN = new RegExp(
  [
    String.raw`\(?\bv\s?\/?\$?\s?n\$?\s*(?:de )?\$?\s*(\d+)(?![\d.,]*\d)(?:\s*\.-)?\)?`,
    String.raw`\b(?:de )?(?:v\.?n\.? |valor nominal )(?:de )?\$?\s*(\d+)(?![\d.,]*\d)(?:\s*\.-)?`,
    String.raw`\bde \$\s*(\d+)(?![\d.,]*\d)(?:\s*\.-)?\s*(?:de )?(?:valor nominal|v\.?n\.?\b)`,
    String.raw`(?<=accion )de \$\s*(\d+)\s*\.-`,
  ].join("|"),
  "gi",
);

export interface DividendText {
  perShare: Array<{ value: number; currency: DividendCurrency }>;
  /** Porcentajes sobre el capital que escribe el aviso. */
  capitalPcts: number[];
  /** Los que además salen de dividir dos importes del aviso: el total sobre el capital. */
  checkedPcts: number[];
  /** Lo que se paga es solo para las acciones preferidas, que no son las que cotizan. */
  onlyPreferred: boolean;
  /** Habla de un pago con títulos. */
  inKind: boolean;
  /** Valor nominal de una acción, si lo dice. */
  nominalValue: number | null;
  recordDate: string | null;
  /** Todas las que podrían ser la de pago, en orden de confianza. */
  paymentDates: string[];
}

export function parseDividendText(raw: string, filedISO: string): DividendText {
  const text = plain(raw).replace(/\s+/g, " ");
  const capitalPcts = Array.from(text.matchAll(new RegExp(`${NUMBER} ?%`, "g")), ([, n]) => readTextNumber(n)).filter((v) => v !== null);
  const totals = Array.from(text.matchAll(new RegExp(AMOUNT, "gi")), ([, , n]) => readTextNumber(n)).filter((v) => v !== null && v >= 1e6) as number[];
  const isRatio = (pct: number) => totals.some((paid) => totals.some((capital) => Math.abs((paid / capital) * 100 - pct) <= 0.001 * pct));
  const nominal = Array.from(text.matchAll(NOMINAL_PATTERN), (m) => Number(m.slice(1).find((v) => v !== undefined))).find((v) => v > 0);
  const amounts = text.replace(NOMINAL_PATTERN, " ").replace(/\s+/g, " ");
  const perShare: DividendText["perShare"] = [];
  for (const pattern of PER_SHARE_PATTERNS)
    for (const [, unit, number] of amounts.matchAll(new RegExp(plain(pattern), "gi"))) {
      const value = readTextNumber(number);
      const currency: DividendCurrency = /^(U|US)/i.test(unit) ? "USD" : "ARS";
      if (value !== null && !perShare.some((p) => p.value === value && p.currency === currency)) perShare.push({ value, currency });
    }
  const dates = (patterns: readonly string[]) => patterns.flatMap((p) => allDates(text, p, filedISO.slice(0, 4)));
  return {
    perShare,
    capitalPcts,
    checkedPcts: capitalPcts.filter(isRatio),
    onlyPreferred: /dividendos a acciones preferidas/i.test(text),
    inKind: /dividendos? en especie/i.test(text),
    nominalValue: nominal ?? null,
    recordDate: dates(RECORD_PATTERNS)[0] ?? null,
    paymentDates: dates(PAYMENT_PATTERNS),
  };
}

// ---------------------------------------------------------------------------
// Fecha ex
// ---------------------------------------------------------------------------

/** Desde esta rueda, lo que se compra a 24 hs se liquida al día siguiente; antes, a los dos. */
export const T1_SINCE = "2024-05-27";

/**
 * Primera rueda en que comprar ya no da derecho al dividendo. Con liquidación al día siguiente es la misma fecha de
 * registro; con 48 hs, el hábil anterior. Una fecha de registro inhábil vale por el hábil previo.
 */
export function exDateFromRecord(recordDate: string): string {
  const record = isArgBusinessDay(recordDate) ? recordDate : subArgBusinessDays(recordDate, 1);
  return record >= T1_SINCE ? record : subArgBusinessDays(record, 1);
}

// ---------------------------------------------------------------------------
// Controles
// ---------------------------------------------------------------------------

/** Dos datos del mismo pago no se apartan más que esto. */
export const MAX_MISMATCH = 0.05;
/** Un pago mayor a esta parte del precio se confirma a mano antes de usarlo. */
export const MAX_YIELD = 0.25;
/** El pago llega, como mucho, estos días después de la fecha ex. */
const MAX_EX_LAG_DAYS = 25;
const DAY_MS = 86_400_000;
const daysBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / DAY_MS;
export const isClose = (a: number, b: number) => Math.abs(a - b) <= MAX_MISMATCH * Math.max(a, b);

export interface DividendContext {
  /** Valor nominal de una acción a la fecha del aviso. null: sin verificar. */
  nominalValue: number | null;
  /** Acciones emitidas a la fecha del aviso. null: sin balance cargado. */
  shares: number | null;
  /** Lo que informa el proveedor de precios, por acción de ese momento. */
  market: ReadonlyArray<{ exDate: string; perShare: number }>;
  /** Último cierre anterior a una fecha, en pesos y por acción de ese momento. null: sin historia. */
  priceBefore: (dateISO: string) => number | null;
  /** Pesos por dólar en una fecha. null: sin dato. */
  fxAt: (dateISO: string) => number | null;
}

/** Un aviso presentado más tarde que esto después de la fecha que dice tiene mal cargado el pago. */
const MAX_LATE_DAYS = 3;
const MAX_ADVANCE_DAYS = 120;

function paymentOf(form: DividendForm, text: DividendText, filedISO: string): string | null {
  // La de registro es siempre anterior: si no, el formulario trae otra fecha en ese campo.
  const isAfterRecord = (date: string) => text.recordDate === null || text.recordDate < filedISO || date > text.recordDate;
  const fits = (date: string) => isAfterRecord(date) && daysBetween(filedISO, date) >= -MAX_LATE_DAYS && daysBetween(filedISO, date) <= MAX_ADVANCE_DAYS;
  if (form.paymentDate && fits(form.paymentDate)) return form.paymentDate;
  return text.paymentDates.find(fits) ?? (form.paymentDate && isAfterRecord(form.paymentDate) ? form.paymentDate : null);
}

/** Los valores nominales que usan las acciones locales. */
const USUAL_NOMINALS = [1, 10, 0.1, 0.01];
/** Un porcentaje menor puede ser una retención o una parte del capital, no un pago. */
const MIN_PAID_PCT = 50;

/** El aviso reparte más de un pago: "$8,918 por acción" y, además, "USD 0,045 por acción". */
function hasSeveralPayments(text: DividendText): boolean {
  const paid = text.capitalPcts.filter((p) => p > MIN_PAID_PCT && p !== 100);
  return paid.some((p) => paid.some((o) => !isClose(p, o)));
}

/** El aviso con sus controles. null: es un pago en acciones, que va en `corporate_actions.json`, o a las preferidas. */
export function buildDividend(ref: DividendNoticeRef, form: DividendForm, text: DividendText, context: DividendContext): DividendNotice | null {
  if (form.kind === "shares" || text.onlyPreferred) return null;
  const { shares, market, priceBefore, fxAt } = context;
  const nominalValue = text.nominalValue ?? context.nominalValue;
  const paymentDate = paymentOf(form, text, ref.filedISO);
  const recordDate = text.recordDate !== null && (paymentDate === null || (text.recordDate <= paymentDate && daysBetween(text.recordDate, paymentDate) <= MAX_EX_LAG_DAYS)) ? text.recordDate : null;
  const currency = form.currency ?? text.perShare[0]?.currency ?? null;
  const base: DividendNotice = {
    id: ref.id,
    filedDate: ref.filedISO,
    resolutionDate: form.resolutionDate,
    recordDate,
    exDate: null,
    exDateVerified: false,
    exDateSource: null,
    paymentDate,
    kind: form.kind ?? (text.inKind ? "in_kind" : "cash"),
    currency: currency ?? "ARS",
    amountPerShare: null,
    totalAmount: form.total,
    capitalPct: form.capitalPct,
    status: "quarantined",
    issue: null,
    url: ref.url,
  };
  if (form.total === null && form.capitalPct === null && text.perShare.length === 0 && text.capitalPcts.length === 0) return { ...base, status: "pdf_only", issue: "El monto está solo en el adjunto y no se pudo leer." };

  if (hasSeveralPayments(text)) return { ...base, issue: "El aviso reparte más de un pago: hay que separarlos." };

  // Sin fecha de pago, la fecha ex cae poco después del aviso.
  const near = market.filter((m) =>
    paymentDate !== null ? m.exDate <= paymentDate && daysBetween(m.exDate, paymentDate) <= MAX_EX_LAG_DAYS : daysBetween(ref.filedISO, m.exDate) >= 0 && daysBetween(ref.filedISO, m.exDate) <= MAX_EX_LAG_DAYS
  );
  // El porcentaje y el monto total, llevados a una acción. En un pago en dólares, el porcentaje suele ir en pesos.
  const rate = base.currency === "USD" ? fxAt(form.resolutionDate ?? ref.filedISO) : 1;
  // Sin el valor nominal, el porcentaje solo sirve para ver si con alguno de los usuales da otro dato del aviso.
  const nominals = nominalValue === null ? USUAL_NOMINALS : [nominalValue];
  const ofCapital = (pct: number) => (rate === null ? [] : nominals.map((nominal) => ((pct / 100) * nominal) / rate));
  const loaded = [
    ...(nominalValue !== null && form.capitalPct !== null ? ofCapital(form.capitalPct).map((value) => ({ name: "porcentaje", value })) : []),
    ...(form.total !== null && shares !== null ? [{ name: "monto total", value: form.total / shares }] : []),
  ];
  const written = text.perShare.filter((p) => p.currency === base.currency).map((p) => p.value);
  const conflict =
    base.currency === "ARS"
      ? loaded.find(({ value }) => loaded.some((o) => !isClose(value, o.value)) || (written.length > 0 && !written.some((w) => isClose(w, value))))
      : undefined;
  if (conflict) return { ...base, issue: `El ${conflict.name} no coincide con el resto del aviso: más de 5% de diferencia.` };

  // Cada número vale si lo confirma otro de distinto origen: el PDF, el formulario o el proveedor de precios.
  const listedAmounts = base.currency === "ARS" ? near.map((m) => m.perShare) : [];
  const confirmedBy = (value: number, others: readonly number[]) => others.some((o) => isClose(value, o));
  const fromForm = loaded.map((l) => l.value);
  const pcts = [...(form.capitalPct !== null ? [form.capitalPct] : []), ...text.capitalPcts].flatMap(ofCapital);
  const amount =
    written.find((w) => confirmedBy(w, [...fromForm, ...pcts, ...listedAmounts])) ??
    fromForm.find((v, i) => confirmedBy(v, [...listedAmounts, ...(nominalValue !== null ? pcts.slice(form.capitalPct !== null ? 1 : 0) : []), ...fromForm.filter((_, j) => j !== i)])) ??
    pcts.find((v) => confirmedBy(v, listedAmounts)) ??
    (nominalValue !== null ? text.checkedPcts.flatMap(ofCapital)[0] : undefined) ??
    null;
  if (amount === null) return { ...base, issue: base.kind === "in_kind" ? "Se pagó con títulos y el aviso no dice cuánto valen en pesos." : "Hay un solo dato del monto y no se pudo contrastar con otro." };

  const amountPerShare = Number(amount.toPrecision(10));
  const listed = near.filter((m) => base.currency === "USD" || isClose(m.perShare, amount)).map((m) => m.exDate).sort().at(-1) ?? null;
  const fromRecord = recordDate && exDateFromRecord(recordDate);
  const exDate = fromRecord ?? listed;
  const sameDay = exDate === null ? [] : near.filter((m) => Math.abs(daysBetween(m.exDate, exDate)) <= 3);
  const dated: DividendNotice = { ...base, amountPerShare, exDate, exDateVerified: exDate !== null, exDateSource: fromRecord ? "record" : listed ? "market" : null };

  if (base.currency === "ARS" && sameDay.length > 0 && !sameDay.some((m) => isClose(m.perShare, amount)))
    return { ...dated, issue: "Yahoo informa otro monto para esa fecha: puede ser un error suyo o un split que falta." };

  const at = exDate ?? paymentDate;
  const close = at && priceBefore(at);
  const fx = base.currency === "ARS" ? 1 : at && fxAt(at);
  if (close && fx && (amountPerShare * fx) / close > MAX_YIELD) return { ...dated, issue: `Equivale a más de ${MAX_YIELD * 100}% del precio: falta confirmarlo.` };
  return { ...dated, status: "verified" };
}

/** Un aviso ilegible presentado a estos días de otro es un complemento, no un pago más. */
const COMPLEMENT_DAYS = 10;

/** Un mismo pago se avisa a veces dos veces: queda el último aviso. Los complementos ilegibles no cuentan. */
export function dropRepeated(notices: readonly DividendNotice[]): DividendNotice[] {
  const sorted = [...notices].sort((a, b) => a.filedDate.localeCompare(b.filedDate) || Number(a.id) - Number(b.id));
  const kept: DividendNotice[] = [];
  for (const notice of sorted) {
    const at = kept.findIndex((k) => k.kind === notice.kind && k.currency === notice.currency && (isSamePaymentDay(k, notice) || isSamePerShare(k, notice)));
    // El que dice cuándo se paga es el aviso; el otro lo cuenta de nuevo.
    if (at >= 0 && notice.paymentDate === null && kept[at].paymentDate !== null) continue;
    if (at >= 0) kept.splice(at, 1);
    kept.push(notice);
  }
  const isComplement = (n: DividendNotice) => n.status === "pdf_only" && kept.some((k) => k.status !== "pdf_only" && daysApart(k.filedDate, n.filedDate) <= COMPLEMENT_DAYS);
  return kept.filter((n) => !isComplement(n)).sort((a, b) => dateOf(b).localeCompare(dateOf(a)));
}

const daysApart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;

const isSamePaymentDay = (a: DividendNotice, b: DividendNotice) => a.paymentDate !== null && a.paymentDate === b.paymentDate && sameAmount(a, b);
/** Las cuotas iguales van de a un mes: el mismo monto en la misma semana es el mismo pago. */
const REPEATED_DAYS = 7;
const isSamePerShare = (a: DividendNotice, b: DividendNotice) =>
  a.amountPerShare !== null && b.amountPerShare !== null && isClose(a.amountPerShare, b.amountPerShare) && daysApart(dateOf(a), dateOf(b)) <= REPEATED_DAYS;
const sameAmount = (a: DividendNotice, b: DividendNotice) =>
  (a.totalAmount !== null && b.totalAmount !== null && isClose(a.totalAmount, b.totalAmount)) || (a.capitalPct !== null && b.capitalPct !== null && isClose(a.capitalPct, b.capitalPct));

export const dateOf = (n: DividendNotice): string => n.exDate ?? n.recordDate ?? n.paymentDate ?? n.filedDate;

/**
 * Lo leído a mano pisa lo deducido. Un aviso con el monto confirmado queda verificado. Un aviso con dos pagos se parte
 * con una lectura de más, "3439828-2", que copia el aviso y le cambia lo que dice.
 */
export function applyReadings(ticker: string, notices: readonly DividendNotice[], readings: readonly DividendReading[]): DividendNotice[] {
  const split = readings.flatMap((r) => {
    const from = r.ticker === ticker && r.id.includes("-") && notices.every((n) => n.id !== r.id) ? notices.find((n) => n.id === r.id.split("-")[0]) : undefined;
    return from ? [{ ...from, id: r.id }] : [];
  });
  return [...notices, ...split].map((notice) => {
    const own = readings.filter((r) => r.ticker === ticker && r.id === notice.id);
    if (own.length === 0) return notice;
    const next = own.reduce<DividendNotice>((n, r) => ({ ...n, ...r.values }), notice);
    const wasRead = (field: keyof DividendReading["values"]) => own.some((r) => r.values[field] !== undefined);
    const read = wasRead("exDate");
    const exDate = read ? next.exDate : next.recordDate ? exDateFromRecord(next.recordDate) : next.exDate;
    return {
      ...next,
      exDate,
      exDateVerified: exDate !== null,
      exDateSource: exDate === null ? null : read ? "reading" : next.recordDate ? "record" : next.exDateSource,
      ...(wasRead("amountPerShare") || next.status === "verified" ? { status: "verified" as const, issue: null } : {}),
    };
  });
}
