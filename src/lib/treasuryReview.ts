import { isValidIsoDate } from "@/lib/catalogValidation";
import type { BondCatalogItem, BondType } from "@/types/turbonos";

/**
 * Revisión de bonos nuevos del Tesoro: compara las especies que listan BYMA y Data912 con el
 * catálogo y arma el borrador del alta con la ficha técnica de BYMA.
 *
 * El borrador nunca inventa: lo que la ficha no dice (tasa de corte, margen, tipo de cambio
 * inicial, cronograma) queda en null y anotado en `missing`, y catalog:add no lo acepta hasta
 * completarlo. Funciones puras; la red y los archivos están en scripts/treasury-review.ts.
 */

export const TREASURY_ISSUER = "Gobierno Nacional";

/** Lo que se usa de la ficha técnica de BYMA. */
export interface BymaBondSheet {
  isin: string;
  issuer: string;
  name: string;
  issueDate: string;
  maturityDate: string;
  interest: string;
}

/** null: BYMA contestó y no tiene ficha para esa especie. */
export type SheetsBySymbol = Record<string, BymaBondSheet | null>;

export interface IgnoredTreasuryBonds {
  ignored: Array<{ isin: string; ticker: string; reason: string }>;
  ignoredNames: Array<{ pattern: string; reason: string }>;
}

/** Entrada para catalog:add, con null en lo que falta completar. */
export interface TreasuryBondDraft {
  ticker: string;
  name: string;
  family: BondType | "";
  law: "ARG";
  issueDate: string;
  maturityDate: string;
  structure: "ZERO_COUPON" | "COUPON_SCHEDULE";
  issueTem?: null;
  finalPaymentPer100VN?: number;
  spreadTNA?: null;
  fxBase?: null;
  couponRateAnnual?: null;
  frequencyPerYear?: null;
  dayCount?: null;
}

export interface TreasuryFinding {
  isin: string;
  /** Todas las especies del mismo título (pesos, MEP, cable). */
  symbols: string[];
  officialName: string;
  draft: TreasuryBondDraft;
  missing: string[];
  warnings: string[];
}

const plain = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim();

/** Ficha de BYMA a la forma de acá; null si la respuesta no trae ninguna. */
export function parseBymaSheet(json: unknown): BymaBondSheet | null {
  const data = typeof json === "object" && json !== null && "data" in json ? json.data : undefined;
  if (!Array.isArray(data)) throw new Error("la ficha de BYMA no tiene el formato esperado");
  const row = data[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  const text = (k: string) => (typeof row[k] === "string" ? row[k].trim() : "");
  if (!text("codigoIsin") || !text("emisor")) return null;
  return {
    isin: text("codigoIsin"),
    issuer: text("emisor"),
    name: text("denominacion"),
    issueDate: text("fechaEmision").slice(0, 10),
    maturityDate: text("fechaVencimiento").slice(0, 10),
    interest: text("interes"),
  };
}

const MONTHS = [
  "ENERO",
  "FEBRERO",
  "MARZO",
  "ABRIL",
  "MAYO",
  "JUNIO",
  "JULIO",
  "AGOSTO",
  "SEPTIEMBRE",
  "OCTUBRE",
  "NOVIEMBRE",
  "DICIEMBRE",
];

const iso = (y: string, m: number, d: string) => `${y}-${String(m).padStart(2, "0")}-${d.padStart(2, "0")}`;

/** Vencimiento escrito en la denominación ("31 DE AGOSTO DE 2027", "30.11.2027"), o null. */
export function maturityFromName(name: string): string | null {
  const s = plain(name);
  const words = s.match(new RegExp(`(\\d{1,2}) DE (${MONTHS.join("|")})(?: DE)? (\\d{4})`));
  const numbers = s.match(/(\d{1,2})[./](\d{1,2})[./](\d{4})/);
  const out = words
    ? iso(words[3], MONTHS.indexOf(words[2]) + 1, words[1])
    : numbers
      ? iso(numbers[3], Number(numbers[2]), numbers[1])
      : null;
  return out !== null && isValidIsoDate(out) ? out : null;
}

/** Letra de cada mes en los tickers del Tesoro, de enero a diciembre. */
const TICKER_MONTHS = "EFMAYJLGSOND";

/** ¿El ticker de una letra o BONCAP (S31G7: 31 de agosto de un año terminado en 7) dice esa fecha? null si no trae fecha. */
export function tickerMatchesMaturity(ticker: string, maturityDate: string): boolean | null {
  const m = ticker.match(/^[STXMD](\d{2})([A-Z])(\d)$/);
  const month = m ? TICKER_MONTHS.indexOf(m[2]) + 1 : 0;
  if (!m || month === 0) return null;
  return maturityDate.slice(3) === `${m[3]}-${String(month).padStart(2, "0")}-${m[1]}`;
}

/** Familia según la denominación oficial; "" si no se reconoce. */
export function familyFromName(name: string): BondType | "" {
  const s = plain(name);
  const cer = /\bCER/.test(s);
  const tamar = /\bTAMAR\b/.test(s);
  if (/\bDUAL\b/.test(s)) return tamar && cer ? "DUAL_CER_TAMAR" : tamar && /DOLAR/.test(s) ? "DUAL_TAMAR_DL" : "";
  if (tamar) return cer ? "" : "TAMAR";
  if (/VINCULAD[OA] AL DOLAR/.test(s)) return "DOLLAR_LINKED";
  if (cer) return "CER";
  if (/EN DOLARES/.test(s)) return "HARD_DOLLAR";
  if (/CAPITALIZABLE EN PESOS|EN PESOS A TASA FIJA/.test(s)) return "FIXED";
  return "";
}

const FAMILY_LABEL: Partial<Record<BondType, [letter: string, bond: string]>> = {
  FIXED: ["LECAP", "BONCAP"],
  CER: ["LECER", "BONCER Cero Cupón"],
  TAMAR: ["Letra TAMAR", "Bono TAMAR"],
  DUAL_CER_TAMAR: ["Letra Dual CER/TAMAR", "Bono Dual CER/TAMAR"],
  DUAL_TAMAR_DL: ["Letra Dual TAMAR/DL", "Bono Dual TAMAR/DL"],
  DOLLAR_LINKED: ["LELINK Cero Cupón", "Bono Dólar Linked Cero Cupón"],
};

/** Ticker que va al catálogo: la especie en pesos, no la D, la C ni la X. */
function mainSymbol(symbols: string[]): string {
  const rank = (s: string) => (/[DCX]$/.test(s) ? 1 : 0);
  return [...symbols].sort((a, b) => rank(a) - rank(b) || b.length - a.length || a.localeCompare(b))[0];
}

export function draftFromSheet(symbols: string[], sheet: BymaBondSheet): TreasuryFinding {
  const missing: string[] = [];
  const warnings: string[] = [];
  const ticker = mainSymbol(symbols);
  if (/[DCX]$/.test(ticker)) warnings.push(`Solo aparece la especie ${ticker}: confirmar el ticker en pesos.`);

  const family = familyFromName(sheet.name);
  if (family === "") missing.push("family (la denominación no dice de qué tipo es)");

  let maturityDate = sheet.maturityDate;
  const named = maturityFromName(sheet.name);
  if (named === null) warnings.push("La denominación no trae el vencimiento: no hay con qué controlar la fecha.");
  else if (named !== maturityDate) {
    warnings.push(`BYMA se contradice: la ficha dice ${maturityDate || "nada"} y la denominación ${named}. Confirmar en la resolución.`);
    missing.push("maturityDate");
    maturityDate = "";
  }
  if (maturityDate !== "" && tickerMatchesMaturity(ticker, maturityDate) === false) {
    warnings.push(`El ticker ${ticker} no coincide con el vencimiento ${maturityDate}. Confirmar en la resolución.`);
    missing.push("maturityDate");
    maturityDate = "";
  }
  if (!isValidIsoDate(sheet.issueDate)) missing.push("issueDate");

  const text = plain(`${sheet.name} ${sheet.interest}`);
  const floating = family === "TAMAR" || family === "DUAL_CER_TAMAR" || family === "DUAL_TAMAR_DL";
  const singlePayment = floating || /CERO CUPON|A DESCUENTO|CAPITALIZABLE/.test(text);
  const isLetter = /^LETRA/.test(plain(sheet.name));

  const draft: TreasuryBondDraft = {
    ticker,
    name: "",
    family,
    law: "ARG",
    issueDate: isValidIsoDate(sheet.issueDate) ? sheet.issueDate : "",
    maturityDate,
    structure: singlePayment ? "ZERO_COUPON" : "COUPON_SCHEDULE",
  };
  const label = singlePayment && family !== "" ? FAMILY_LABEL[family]?.[isLetter ? 0 : 1] : undefined;
  if (label && maturityDate !== "") draft.name = `${label} ${maturityDate.split("-").reverse().join("/")}`;
  else missing.push("name");

  if (!singlePayment) {
    Object.assign(draft, { couponRateAnnual: null, frequencyPerYear: null, dayCount: null });
    missing.push("cupón, frecuencia, base de días, fechas de pago y amortización (de la resolución)");
  } else if (family === "FIXED") {
    draft.issueTem = null;
    missing.push("issueTem (TEM de corte de la primera licitación, en %)");
  } else {
    draft.finalPaymentPer100VN = 100;
  }
  if (floating) {
    draft.spreadTNA = null;
    missing.push("spreadTNA (margen de corte sobre TAMAR, en decimal)");
  }
  if (family === "DUAL_TAMAR_DL") {
    draft.fxBase = null;
    missing.push("fxBase (A3500 inicial de la resolución)");
  }
  if (family === "CER" || family === "DUAL_CER_TAMAR") warnings.push("Correr catalog:add con --fetch-cer para tomar el CER base del BCRA.");

  return { isin: sheet.isin, symbols: [...symbols].sort(), officialName: sheet.name, draft, missing, warnings };
}

/**
 * Títulos del Tesoro que no están en el catálogo ni en la lista de ignorados. Agrupa por ISIN,
 * así las especies en dólares de un bono ya cargado (TXD8D es TXMD8) no aparecen como nuevas.
 */
export function findNewTreasuryBonds(params: {
  sheets: SheetsBySymbol;
  catalog: BondCatalogItem[];
  ignored: IgnoredTreasuryBonds;
  today: string;
}): TreasuryFinding[] {
  const { sheets, catalog, ignored, today } = params;
  const skip = new Set(ignored.ignored.map((i) => i.isin));
  for (const b of catalog) {
    const isin = sheets[b.ticker]?.isin;
    if (isin) skip.add(isin);
  }
  const known = new Set(catalog.flatMap((b) => [b.ticker, b.tickerMEP, b.tickerCCL]));
  const patterns = ignored.ignoredNames.map((p) => new RegExp(p.pattern));

  const groups = new Map<string, { sheet: BymaBondSheet; symbols: string[] }>();
  for (const [symbol, sheet] of Object.entries(sheets)) {
    if (!sheet || sheet.issuer !== TREASURY_ISSUER || known.has(symbol) || skip.has(sheet.isin)) continue;
    if (sheet.maturityDate !== "" && sheet.maturityDate < today) continue;
    if (patterns.some((p) => p.test(plain(sheet.name)))) continue;
    const group = groups.get(sheet.isin) ?? { sheet, symbols: [] };
    group.symbols.push(symbol);
    groups.set(sheet.isin, group);
  }
  return [...groups.values()]
    .map((g) => draftFromSheet(g.symbols, g.sheet))
    .sort((a, b) => a.draft.ticker.localeCompare(b.draft.ticker));
}

export interface CatalogDifference {
  ticker: string;
  field: "issueDate" | "maturityDate";
  catalog: string;
  byma: string;
  /** La propia ficha se contradice: la denominación da la razón al catálogo. */
  sheetInconsistent: boolean;
}

/** Fechas del catálogo que no coinciden con la ficha de BYMA. */
export function compareCatalogDates(catalog: BondCatalogItem[], sheets: SheetsBySymbol): CatalogDifference[] {
  const out: CatalogDifference[] = [];
  for (const b of catalog) {
    const sheet = sheets[b.ticker];
    if (!sheet) continue;
    for (const field of ["issueDate", "maturityDate"] as const) {
      const ours = b[field];
      if (!ours || !sheet[field] || ours === sheet[field]) continue;
      out.push({
        ticker: b.ticker,
        field,
        catalog: ours,
        byma: sheet[field],
        sheetInconsistent: field === "maturityDate" && maturityFromName(sheet.name) === ours,
      });
    }
  }
  return out;
}

export interface NeighborCheck {
  ratePct: number;
  /** Tasa que da interpolar entre los vecinos de su familia; null si no tiene uno de cada lado. */
  expectedPct: number | null;
  neighbors: string[];
  diffBps: number | null;
}

/** Tasa de un bono contra la recta que une al vecino anterior y al siguiente de su familia. */
export function compareWithNeighbors(
  target: { ticker: string; maturityDate: string; ratePct: number },
  family: Array<{ ticker: string; maturityDate: string; ratePct: number }>
): NeighborCheck {
  const t = Date.parse(target.maturityDate);
  const others = family
    .filter((b) => b.ticker !== target.ticker)
    .map((b) => ({ ...b, t: Date.parse(b.maturityDate) }))
    .sort((a, b) => a.t - b.t);
  const before = others.filter((b) => b.t <= t).at(-1);
  const after = others.find((b) => b.t > t);
  const neighbors = [before, after].filter((b) => b !== undefined);
  if (!before || !after) {
    return { ratePct: target.ratePct, expectedPct: null, neighbors: neighbors.map((b) => b.ticker), diffBps: null };
  }
  const expectedPct = before.ratePct + ((after.ratePct - before.ratePct) * (t - before.t)) / (after.t - before.t);
  return {
    ratePct: target.ratePct,
    expectedPct,
    neighbors: neighbors.map((b) => b.ticker),
    diffBps: (target.ratePct - expectedPct) * 100,
  };
}
