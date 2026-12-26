/**
 * Lectura de los datos estructurados que publica la SEC de cada empresa. Módulo puro: la descarga está en
 * `scripts/update-us-financials.ts`, porque cada archivo pesa varios MB y no se pide al abrir una pantalla.
 *
 * - `companyfacts`: todos los importes de todas las presentaciones, sin los que van abiertos por clase o segmento.
 * - `submissions`: la lista de presentaciones, con la fecha de cierre y el documento.
 * - El archivo de cada presentación (`_htm.xml`), que sí trae los importes abiertos: de ahí salen las acciones
 *   de las empresas con más de una clase.
 */
import type { SecFact } from "@/engine/equity/usFundamentals";

const pad = (cik: number) => String(cik).padStart(10, "0");
export const companyFactsUrl = (cik: number) => `https://data.sec.gov/api/xbrl/companyfacts/CIK${pad(cik)}.json`;
export const submissionsUrl = (cik: number) => `https://data.sec.gov/submissions/CIK${pad(cik)}.json`;
const folderUrl = (cik: number, accession: string) => `https://www.sec.gov/Archives/edgar/data/${cik}/${accession.replace(/-/g, "")}`;
export const filingUrl = (cik: number, filing: Pick<SecFiling, "accession" | "document">) => `${folderUrl(cik, filing.accession)}/${filing.document}`;
/** El 10-Q como datos: mismo nombre que el documento, con `_htm.xml`. */
export const instanceUrl = (cik: number, filing: Pick<SecFiling, "accession" | "document">) =>
  `${folderUrl(cik, filing.accession)}/${filing.document.replace(/\.htm$/, "_htm.xml")}`;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isISO = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);

// ---------------------------------------------------------------------------
// companyfacts
// ---------------------------------------------------------------------------

export interface CompanyFacts {
  cik: number;
  entityName: string;
  /** Datos de una etiqueta. Vacío si la empresa no la usa. */
  read: (concept: string, unit?: "USD" | "shares") => SecFact[];
}

export function parseCompanyFacts(json: unknown): CompanyFacts {
  if (!isRecord(json) || !isRecord(json.facts) || !isRecord(json.facts["us-gaap"])) {
    throw new Error("la respuesta de la SEC no trae datos en normas de EE.UU.");
  }
  const { facts } = json;
  return {
    cik: Number(json.cik),
    entityName: String(json.entityName ?? ""),
    read(concept, unit = "USD") {
      const taxonomy = facts[concept.startsWith("Entity") ? "dei" : "us-gaap"];
      const entry = isRecord(taxonomy) ? taxonomy[concept] : undefined;
      const rows = isRecord(entry) && isRecord(entry.units) ? entry.units[unit] : undefined;
      if (!Array.isArray(rows)) return [];
      return rows.flatMap((row): SecFact[] => {
        if (!isRecord(row) || typeof row.val !== "number" || !isISO(row.end) || !isISO(row.filed)) return [];
        return [
          {
            start: isISO(row.start) ? row.start : null,
            end: row.end,
            value: row.val,
            accession: String(row.accn ?? ""),
            form: String(row.form ?? ""),
            filedISO: row.filed,
          },
        ];
      });
    },
  };
}

// ---------------------------------------------------------------------------
// submissions
// ---------------------------------------------------------------------------

export interface SecFiling {
  accession: string;
  form: string;
  filedISO: string;
  /** Cierre del período que informa. */
  closeISO: string;
  /** Nombre del documento principal. */
  document: string;
}

/** Balances trimestrales y anuales, del más viejo al más nuevo, sin las correcciones (10-Q/A). */
export function parsePeriodicFilings(json: unknown): SecFiling[] {
  const recent = isRecord(json) && isRecord(json.filings) && isRecord(json.filings.recent) ? json.filings.recent : null;
  const column = (name: string): unknown[] => (recent && Array.isArray(recent[name]) ? recent[name] : []);
  const [forms, accessions, filed, closes, documents] = ["form", "accessionNumber", "filingDate", "reportDate", "primaryDocument"].map(column);
  const filings = forms.flatMap((form, i): SecFiling[] =>
    (form === "10-Q" || form === "10-K") && isISO(filed[i]) && isISO(closes[i])
      ? [{ accession: String(accessions[i]), form, filedISO: filed[i], closeISO: closes[i], document: String(documents[i]) }]
      : []
  );
  if (filings.length === 0) throw new Error("la SEC no lista ningún 10-Q ni 10-K");
  return filings.sort((a, b) => a.closeISO.localeCompare(b.closeISO));
}

// ---------------------------------------------------------------------------
// Archivo de una presentación
// ---------------------------------------------------------------------------

export interface ClassShares {
  /** Etiqueta de la clase: "CommonClassAMember". null si la empresa tiene una sola. */
  member: string | null;
  shares: number;
  asOfISO: string;
}

/** Acciones en circulación de cada clase, como figuran en la tapa del 10-Q o 10-K. */
export function parseCoverShares(xml: string): ClassShares[] {
  const contexts = new Map<string, { members: string[]; asOfISO: string }>();
  for (const [, id, body] of xml.matchAll(/<(?:xbrli:)?context\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/(?:xbrli:)?context>/g)) {
    const asOfISO = /<(?:xbrli:)?instant>\s*(\d{4}-\d{2}-\d{2})/.exec(body)?.[1];
    if (!asOfISO) continue;
    contexts.set(id, { members: Array.from(body.matchAll(/<xbrldi:explicitMember[^>]*>\s*(?:[\w-]+:)?([\w-]+)\s*</g), (m) => m[1]), asOfISO });
  }
  const byMember = new Map<string | null, ClassShares>();
  for (const [, attributes, text] of xml.matchAll(/<dei:EntityCommonStockSharesOutstanding\b([^>]*)>\s*(\d+)\s*</g)) {
    const context = contexts.get(/\bcontextRef="([^"]+)"/.exec(attributes)?.[1] ?? "");
    if (!context || context.members.length > 1) continue;
    const member = context.members[0] ?? null;
    byMember.set(member, { member, shares: Number(text), asOfISO: context.asOfISO });
  }
  const rows = [...byMember.values()];
  // Si informa el total y también cada clase, sumar todo contaría dos veces.
  return rows.length > 1 ? rows.filter((r) => r.member !== null) : rows;
}
