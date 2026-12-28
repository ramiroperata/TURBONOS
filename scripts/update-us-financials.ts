/**
 * Actualización de src/data/equity/us_financials.json: resultados de 12 meses y balance de las empresas de EE.UU.
 * con CEDEAR, trimestre por trimestre, según lo que presentan a la SEC. Escribe también us_history.json, con lo que piden
 * los múltiplos de los últimos diez años.
 *
 *   npm run us:update [-- --dry-run] [--symbol NVDA] [--cache carpeta]
 *
 * Correrlo una vez por trimestre, cuando terminan de presentar (mediados de febrero, mayo, agosto y noviembre).
 * Baja unos 5 MB por empresa; con --cache guarda los archivos para no volver a pedirlos.
 *
 * La SEC acepta hasta 10 consultas por segundo.
 */
import fs from "node:fs";
import path from "node:path";
import { US_COMPANIES, type UsCompany } from "@/data/equity/us_companies";
import { usConceptsOf } from "@/data/equity/us_concepts";
import { isShareCount, readingAt, readUsPoint, US_HISTORY_KEYS, type SecFact, type UsFinancialsFile, type UsFundamentalPoint, type UsHistoryFile, type UsHistoryKey, type UsHistoryPoint, type UsReadingsFile } from "@/engine/equity/usFundamentals";
import { companyFactsUrl, filingUrl, joinCompanyFacts, parseCompanyFacts, parseDocuments, periodicFilings, submissionsUrl, type CompanyFacts, type SecFiling } from "@/lib/equity/secFacts";
import { DATA_DIR, flagString, hasFlag, parseArgs, readJsonFile, todayBuenosAires, writeTextFile } from "./cliUtils";

const FILE = path.join(DATA_DIR, "equity", "us_financials.json");
const READINGS = (readJsonFile(path.join(DATA_DIR, "equity", "us_readings.json")) as UsReadingsFile).readings;
const HISTORY_FILE = path.join(DATA_DIR, "equity", "us_history.json");
/** Tres años: alcanza para ver la tendencia y comparar cada cierre con el del año anterior. */
const QUARTERS = 12;
/** Diez años de múltiplos: el primero necesita el balance que estaba presentado al empezar. */
const HISTORY_QUARTERS = 43;
const USER_AGENT = "us-fundamentals-script/1.0";
const PAUSE_MS = 150;

let lastRequest = 0;
async function get(url: string, cached: string | null): Promise<string> {
  if (cached && fs.existsSync(cached)) return fs.readFileSync(cached, "utf8");
  for (let attempt = 1; ; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, lastRequest + PAUSE_MS - Date.now())));
    lastRequest = Date.now();
    try {
      const res = await fetch(url, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`error ${res.status}`);
      const text = await res.text();
      if (cached) fs.writeFileSync(cached, text);
      return text;
    } catch (error) {
      if (attempt === 3) throw new Error(`${url}: ${(error as Error).message}`);
    }
  }
}

type Shares = Pick<UsFundamentalPoint, "shares" | "sharesAsOfISO" | "sharesBasis">;
const inMillions = (shares: number) => Math.round(shares / 1e3) / 1e3;

/**
 * Acciones de todas las clases, en millones. Salen de la tapa de la presentación. Si la empresa las abre por clase,
 * el total no está en estos datos: van las leídas a mano (us_readings.json) y, si nadie las leyó, el promedio del
 * trimestre, que es el del resultado por acción.
 */
function readShares({ symbol, sharesConcept, averageShares }: UsCompany, facts: CompanyFacts, filing: SecFiling): Shares {
  const { shares, sharesAsOfISO } = readingAt(READINGS, symbol, filing.closeISO);
  if (shares !== undefined) return { shares, sharesAsOfISO: sharesAsOfISO ?? filing.closeISO, sharesBasis: sharesAsOfISO ? "tapa" : "balance" };
  const own = sharesConcept && facts.read(sharesConcept, "shares").find((f) => f.accession === filing.accession && f.end === filing.closeISO);
  if (own) return { shares: inMillions(own.value), sharesAsOfISO: own.end, sharesBasis: "balance" };
  const average = facts
    .read("WeightedAverageNumberOfSharesOutstandingBasic", "shares")
    .filter((f) => f.end === filing.closeISO && f.accession === filing.accession)
    .reduce<SecFact | null>((best, f) => (best === null || f.start! > best.start! ? f : best), null);
  const cover = averageShares ? undefined : facts.read("EntityCommonStockSharesOutstanding", "shares").find((f) => f.accession === filing.accession);
  if (cover && isShareCount(cover.value)) return { shares: inMillions(cover.value), sharesAsOfISO: cover.end, sharesBasis: "tapa" };
  return average
    ? { shares: inMillions(average.value), sharesAsOfISO: average.end, sharesBasis: "promedio" }
    : { shares: null, sharesAsOfISO: null, sharesBasis: null };
}

async function readIssuer(issuer: UsCompany, cache: string | undefined): Promise<{ points: UsFundamentalPoint[]; history: UsHistoryPoint[] }> {
  const documents = new Map<string, string>();
  const parts: CompanyFacts[] = [];
  for (const cik of [issuer.cik, issuer.otherCik]) {
    if (cik === undefined) continue;
    const cached = (name: string) => (cache ? path.join(cache, `${issuer.symbol}.${cik}.${name}.json`) : null);
    parseDocuments(JSON.parse(await get(submissionsUrl(cik), cached("sub")))).forEach((document, accession) => documents.set(accession, document));
    parts.push(parseCompanyFacts(JSON.parse(await get(companyFactsUrl(cik), cached("facts")))));
  }
  const facts = joinCompanyFacts(parts);
  const points: UsFundamentalPoint[] = [];
  const concepts = usConceptsOf(issuer.symbol);
  /** Las preferidas que se leyeron a mano, si los datos no las traen. */
  const withReading = <T extends Pick<UsFundamentalPoint, "preferredEquity">>(values: T, closeISO: string): T => ({
    ...values,
    preferredEquity: values.preferredEquity ?? readingAt(READINGS, issuer.symbol, closeISO).preferredEquity ?? null,
  });
  const filings = periodicFilings(facts).filter(({ closeISO }) => !issuer.fromISO || closeISO >= issuer.fromISO);
  const history = filings
    .slice(-HISTORY_QUARTERS)
    .filter(({ closeISO }) => !issuer.historyFromISO || closeISO >= issuer.historyFromISO)
    .map((filing): UsHistoryPoint => {
      // Lo que se sabía ese día: una corrección que vino después no estaba en el precio.
      const known = (concept: string) => facts.read(concept).filter((f) => f.filedISO <= filing.filedISO);
      const values = withReading(readUsPoint(concepts, known, filing.closeISO), filing.closeISO);
      const { shares, sharesAsOfISO } = readShares(issuer, facts, filing);
      return { closeISO: filing.closeISO, filedISO: filing.filedISO, ...(Object.fromEntries(US_HISTORY_KEYS.map((key) => [key, values[key]])) as Pick<UsHistoryPoint, UsHistoryKey>), shares, sharesAsOfISO };
    });
  for (const filing of filings.slice(-QUARTERS)) {
    const { accession, closeISO, form, filedISO } = filing;
    const read = withReading(readUsPoint(concepts, facts.read, closeISO), closeISO);
    const values = { ...read, capex: read.capex ?? readingAt(READINGS, issuer.symbol, closeISO).capex ?? null };
    points.push({ closeISO, form, filedISO, url: filingUrl(issuer.cik, accession, documents.get(accession)), ...values, ...readShares(issuer, facts, filing) });
  }
  if (points.length === 0) throw new Error("ningún cierre con datos");
  return { points, history };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cache = flagString(args, "cache");
  const only = flagString(args, "symbol");
  const saved = (fs.existsSync(FILE) ? readJsonFile(FILE) : null) as UsFinancialsFile | null;
  const companies: UsFinancialsFile["companies"] = {};
  const histories: UsHistoryFile["companies"] = { ...((fs.existsSync(HISTORY_FILE) ? readJsonFile(HISTORY_FILE) : null) as UsHistoryFile | null)?.companies };
  let failed = false;
  for (const issuer of US_COMPANIES) {
    const before = saved?.companies[issuer.symbol];
    if (only && issuer.symbol !== only) {
      if (before) companies[issuer.symbol] = before;
      continue;
    }
    try {
      const { points, history } = await readIssuer(issuer, cache);
      histories[issuer.symbol] = history;
      companies[issuer.symbol] = points;
      const last = points.at(-1)!;
      const rules = usConceptsOf(issuer.symbol);
      const gaps = Object.entries(last).flatMap(([key, value]) => (value === null && key in rules ? [key] : []));
      console.log(`${issuer.symbol}: ${points.length} cierres, hasta ${last.closeISO}${gaps.length ? ` · sin ${gaps.join(", ")}` : ""}`);
    } catch (error) {
      failed = true;
      if (before) companies[issuer.symbol] = before;
      console.error(`${issuer.symbol}: ${(error as Error).message}. Queda lo guardado.`);
    }
  }
  if (hasFlag(args, "dry-run")) console.log("Simulación: no se escribió nada.");
  else {
    const metadata: UsFinancialsFile["_metadata"] = {
      source: "SEC EDGAR, datos estructurados de los 10-Q y 10-K",
      url: "https://www.sec.gov/search-filings/edgar-application-programming-interfaces",
      updatedISO: todayBuenosAires(),
      units: "Millones de dólares y millones de acciones. Resultados y flujos de los últimos 12 meses; saldos al cierre.",
    };
    const save = (file: string, rows: Record<string, unknown[]>) => {
      const body = US_COMPANIES.filter(({ symbol }) => rows[symbol])
        .map(({ symbol }) => `    ${JSON.stringify(symbol)}: [\n${rows[symbol].map((p) => `      ${JSON.stringify(p)}`).join(",\n")}\n    ]`)
        .join(",\n");
      writeTextFile(file, `{\n  "_metadata": ${JSON.stringify(metadata)},\n  "companies": {\n${body}\n  }\n}\n`);
      console.log(`Guardado ${path.relative(process.cwd(), file)}`);
    };
    save(FILE, companies);
    save(HISTORY_FILE, histories);
  }
  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  console.error((error as Error).message);
  process.exitCode = 1;
});
