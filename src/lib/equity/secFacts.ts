/**
 * Lectura de los datos estructurados que publica la SEC de cada empresa. Módulo puro: la descarga está en
 * `scripts/update-us-financials.ts`, porque cada archivo pesa varios MB y no se pide al abrir una pantalla.
 *
 * - `companyfacts`: todos los importes de todas las presentaciones, sin los que van abiertos por clase o segmento.
 * - `submissions`: las últimas presentaciones, con el nombre de cada documento.
 */
import type { SecFact } from "@/engine/equity/usFundamentals";

const pad = (cik: number) => String(cik).padStart(10, "0");
export const companyFactsUrl = (cik: number) => `https://data.sec.gov/api/xbrl/companyfacts/CIK${pad(cik)}.json`;
export const submissionsUrl = (cik: number) => `https://data.sec.gov/submissions/CIK${pad(cik)}.json`;
/** El documento, o el índice de la presentación si no se sabe cómo se llama. */
export const filingUrl = (cik: number, accession: string, document: string | undefined) =>
  `https://www.sec.gov/Archives/edgar/data/${cik}/${accession.replace(/-/g, "")}/${document || `${accession}-index.htm`}`;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isISO = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);

// ---------------------------------------------------------------------------
// companyfacts
// ---------------------------------------------------------------------------

/**
 * La convocatoria a la asamblea (DEF 14A) repite el resultado del año en su cuadro de sueldos, redondeado y a veces en
 * otra unidad. Se presenta después del 10-K: sin sacarla, taparía el número del balance.
 */
const IS_PROXY = /^(DEF|PRE)/;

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
        if (!isRecord(row) || typeof row.val !== "number" || !isISO(row.end) || !isISO(row.filed) || IS_PROXY.test(String(row.form))) return [];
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

/** Una empresa que presentó con dos números de la SEC: los datos de los dos, como si fuera uno. */
export const joinCompanyFacts = (all: readonly CompanyFacts[]): CompanyFacts => ({ ...all[0], read: (concept, unit) => all.flatMap((facts) => facts.read(concept, unit)) });

// ---------------------------------------------------------------------------
// Presentaciones
// ---------------------------------------------------------------------------

export interface SecFiling {
  accession: string;
  form: string;
  filedISO: string;
  /** Cierre del período que informa. */
  closeISO: string;
}

/**
 * Balances trimestrales y anuales, del más viejo al más nuevo, sin las correcciones (10-Q/A). Salen de los propios
 * datos: la lista de presentaciones trae las últimas 1.000, que en un banco grande son dos semanas.
 */
export function periodicFilings(facts: CompanyFacts): SecFiling[] {
  const byAccession = new Map<string, SecFiling>();
  for (const { accession, form, filedISO, end } of facts.read("Assets")) {
    if (form !== "10-Q" && form !== "10-K") continue;
    const known = byAccession.get(accession);
    if (!known || end > known.closeISO) byAccession.set(accession, { accession, form, filedISO, closeISO: end });
  }
  // Un cierre presentado dos veces queda una vez, con la primera.
  const byClose = new Map<string, SecFiling>();
  for (const filing of [...byAccession.values()].sort((a, b) => b.filedISO.localeCompare(a.filedISO))) byClose.set(filing.closeISO, filing);
  if (byClose.size === 0) throw new Error("la SEC no trae ningún 10-Q ni 10-K");
  return [...byClose.values()].sort((a, b) => a.closeISO.localeCompare(b.closeISO));
}

/** Nombre del documento principal de cada presentación reciente. */
export function parseDocuments(json: unknown): Map<string, string> {
  const recent = isRecord(json) && isRecord(json.filings) && isRecord(json.filings.recent) ? json.filings.recent : {};
  const [accessions, documents] = [recent.accessionNumber, recent.primaryDocument].map((c) => (Array.isArray(c) ? c : []));
  return new Map(accessions.map((accession, i) => [String(accession), String(documents[i] ?? "")]));
}
