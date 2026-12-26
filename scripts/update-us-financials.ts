/**
 * Actualización de src/data/equity/us_financials.json: resultados de 12 meses y balance de las empresas de EE.UU.
 * con CEDEAR, trimestre por trimestre, según lo que presentan a la SEC.
 *
 *   npm run us:update [-- --dry-run] [--symbol NVDA] [--cache carpeta]
 *
 * Correrlo una vez por trimestre, cuando terminan de presentar (mediados de febrero, mayo, agosto y noviembre).
 * Baja unos 5 MB por empresa; con --cache guarda los archivos para no volver a pedirlos.
 *
 * La SEC acepta hasta 10 consultas por segundo y pide que el programa se identifique con un mail de contacto: va
 * en la variable de entorno SEC_USER_AGENT ("Nombre mail@dominio"). Sin ella, los datos bajan igual, pero no el
 * documento de cada presentación, que hace falta para contar las acciones de las empresas con más de una clase.
 */
import fs from "node:fs";
import path from "node:path";
import { US_DEFAULT_CONCEPTS, US_ISSUERS, type UsIssuer } from "@/data/equity/us_issuers";
import { balanceAt, readUsPoint, type UsFinancialsFile, type UsFundamentalPoint } from "@/engine/equity/usFundamentals";
import { companyFactsUrl, filingUrl, instanceUrl, parseCompanyFacts, parseCoverShares, parsePeriodicFilings, submissionsUrl, type CompanyFacts, type SecFiling } from "@/lib/equity/secFacts";
import { DATA_DIR, flagString, hasFlag, parseArgs, readJsonFile, todayBuenosAires, writeTextFile } from "./cliUtils";

const FILE = path.join(DATA_DIR, "equity", "us_financials.json");
/** Tres años: alcanza para ver la tendencia y comparar cada cierre con el del año anterior. */
const QUARTERS = 12;
const USER_AGENT = process.env.SEC_USER_AGENT ?? "us-fundamentals-script/1.0";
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

type Shares = Pick<UsFundamentalPoint, "shares" | "sharesAsOfISO">;
const inMillions = (shares: number) => Math.round(shares / 1e3) / 1e3;

/** Acciones de todas las clases, en millones, según la presentación de ese cierre. */
async function readShares(issuer: UsIssuer, facts: CompanyFacts, filing: SecFiling, cache: string | undefined): Promise<Shares> {
  if (issuer.shares === "balance") {
    const shares = balanceAt(facts.read("CommonStockSharesOutstanding", "shares"), filing.closeISO);
    return shares === null ? { shares: null, sharesAsOfISO: null } : { shares: inMillions(shares), sharesAsOfISO: filing.closeISO };
  }
  if (issuer.shares === "tapa") {
    const fact = facts.read("EntityCommonStockSharesOutstanding", "shares").find((f) => f.accession === filing.accession);
    return { shares: fact ? inMillions(fact.value) : null, sharesAsOfISO: fact?.end ?? null };
  }
  const xml = await get(instanceUrl(issuer.cik, filing), cache ? path.join(cache, `${filing.accession}.xml`) : null);
  const classes = parseCoverShares(xml);
  if (classes.length === 0) return { shares: null, sharesAsOfISO: null };
  return { shares: inMillions(classes.reduce((sum, c) => sum + c.shares, 0)), sharesAsOfISO: classes[0].asOfISO };
}

async function readIssuer(issuer: UsIssuer, cache: string | undefined): Promise<UsFundamentalPoint[]> {
  const cached = (name: string) => (cache ? path.join(cache, `${issuer.symbol}.${name}.json`) : null);
  const filings = parsePeriodicFilings(JSON.parse(await get(submissionsUrl(issuer.cik), cached("sub")))).slice(-QUARTERS);
  const facts = parseCompanyFacts(JSON.parse(await get(companyFactsUrl(issuer.cik), cached("facts"))));
  const points: UsFundamentalPoint[] = [];
  for (const filing of filings) {
    const { closeISO, form, filedISO } = filing;
    const values = readUsPoint({ ...US_DEFAULT_CONCEPTS, ...issuer.concepts }, facts.read, closeISO);
    // Una presentación nueva puede tardar en llegar a los datos: sin patrimonio, el cierre todavía no está.
    if (values.equity === null) {
      console.log(`  ${issuer.symbol} ${closeISO}: todavía no está en los datos de la SEC, se saltea.`);
      continue;
    }
    const shares = await readShares(issuer, facts, filing, cache).catch((error: Error) => {
      console.log(`  ${issuer.symbol} ${closeISO}: sin cantidad de acciones, ${error.message}`);
      return { shares: null, sharesAsOfISO: null };
    });
    points.push({ closeISO, form, filedISO, url: filingUrl(issuer.cik, filing), ...values, ...shares });
  }
  if (points.length === 0) throw new Error("ningún cierre con datos");
  return points;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cache = flagString(args, "cache");
  const only = flagString(args, "symbol");
  const saved = (fs.existsSync(FILE) ? readJsonFile(FILE) : null) as UsFinancialsFile | null;
  const companies: UsFinancialsFile["companies"] = {};
  let failed = false;
  for (const issuer of US_ISSUERS) {
    const before = saved?.companies[issuer.symbol];
    if (only && issuer.symbol !== only) {
      if (before) companies[issuer.symbol] = before;
      continue;
    }
    try {
      const points = await readIssuer(issuer, cache);
      // La SEC lista las últimas 1.000 presentaciones: un cierre viejo que ya no aparece no se pierde.
      const kept = (before ?? []).filter((old) => old.closeISO < points[0].closeISO);
      companies[issuer.symbol] = [...kept, ...points].slice(-QUARTERS);
      const last = points.at(-1)!;
      const gaps = Object.entries(last).filter(([, value]) => value === null).map(([key]) => key);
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
    const body = Object.entries(companies)
      .map(([symbol, points]) => `    ${JSON.stringify(symbol)}: [\n${points.map((p) => `      ${JSON.stringify(p)}`).join(",\n")}\n    ]`)
      .join(",\n");
    writeTextFile(FILE, `{\n  "_metadata": ${JSON.stringify(metadata)},\n  "companies": {\n${body}\n  }\n}\n`);
    console.log(`Guardado ${path.relative(process.cwd(), FILE)}`);
  }
  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  console.error((error as Error).message);
  process.exitCode = 1;
});
