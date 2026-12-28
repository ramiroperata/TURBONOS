/**
 * Actualización de src/data/equity/foreign_financials.json: resultados de 12 meses y balance de las empresas de afuera
 * de EE.UU. con CEDEAR. Los números salen de Yahoo Finance y cada renglón se controla contra el último balance anual
 * presentado a la SEC: el que no coincide queda sin dato.
 *
 *   npm run foreign:update [-- --dry-run] [--symbol NU] [--cache carpeta]
 *
 * Correrlo a mediados de marzo, mayo, agosto y noviembre. Los cierres que Yahoo deja de traer se conservan. Si una
 * empresa deja de cerrar contra su balance no se actualiza, y el script lo avisa.
 */
import fs from "node:fs";
import path from "node:path";
import { FOREIGN_COMPANIES, type ForeignCompany } from "@/data/equity/foreign_companies";
import { buildForeignPoints, checkLines, checkShares, FOREIGN_LINES, hasNoFinancingInterest, REQUIRED_LINES, type ByClose, type ForeignCheck, type ForeignFinancialsFile, type ForeignLine, type Rates } from "@/engine/equity/foreignFundamentals";
import type { UsFundamentalPoint } from "@/engine/equity/usFundamentals";
import { annualFilings, joinYahooAccounts, officialReader, parseYahooAccounts, parseYahooRates, yahooAccountsUrl, yahooPageUrl, yahooRatesUrl, YAHOO_PERIODS, type ForeignReadingsFile } from "@/lib/equity/foreignFacts";
import { companyFactsUrl, submissionsUrl } from "@/lib/equity/secFacts";
import { DATA_DIR, flagString, hasFlag, parseArgs, readJsonFile, todayBuenosAires, writeTextFile } from "./cliUtils";

const FILE = path.join(DATA_DIR, "equity", "foreign_financials.json");
const { readings: READINGS } = readJsonFile(path.join(DATA_DIR, "equity", "foreign_readings.json")) as ForeignReadingsFile;
/** Cuatro ejercicios y los trimestres del último año y medio. */
const MAX_POINTS = 12;
const FROM_SEC = Date.parse("2020-01-01") / 1000;
const UNTIL_SEC = Math.floor(Date.now() / 1000);
const PAUSE_MS = 150;
const PARALLEL = 4;

let nextSlot = 0;
async function get(url: string, cached: string | null): Promise<unknown> {
  if (cached && fs.existsSync(cached)) return JSON.parse(fs.readFileSync(cached, "utf8"));
  const agent = url.includes("sec.gov") ? "foreign-fundamentals-script/1.0" : "Mozilla/5.0";
  for (let attempt = 1; ; attempt++) {
    const slot = Math.max(nextSlot, Date.now());
    nextSlot = slot + PAUSE_MS;
    await new Promise((resolve) => setTimeout(resolve, slot - Date.now()));
    try {
      const res = await fetch(url, { headers: { "User-Agent": agent }, signal: AbortSignal.timeout(60_000) });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`error ${res.status}`);
      const text = await res.text();
      if (cached) fs.writeFileSync(cached, text);
      return JSON.parse(text);
    } catch (error) {
      if (attempt === 3) throw new Error(`${url.slice(0, 90)}: ${(error as Error).message}`);
    }
  }
}

const rates = new Map<string, Promise<Rates>>();
function ratesOf(currency: string, cache: string | undefined): Promise<Rates> {
  const known = rates.get(currency) ?? get(yahooRatesUrl(currency, FROM_SEC, UNTIL_SEC), cache ? path.join(cache, `${currency}.fx.json`) : null).then(parseYahooRates);
  rates.set(currency, known);
  return known;
}

interface Result {
  check: ForeignCheck;
  points: UsFundamentalPoint[];
  missing: ForeignLine[];
}

async function readCompany(company: ForeignCompany, cache: string | undefined): Promise<Result> {
  const { symbol, cik, allClasses, hybridsIn } = company;
  const yahooSymbol = symbol.replace(".", "-");
  const cached = (name: string) => (cache ? path.join(cache, `${symbol}.${name}.json`) : null);
  const [annual, quarterly, trailing] = await Promise.all(
    YAHOO_PERIODS.map(async (period) => parseYahooAccounts(await get(yahooAccountsUrl(yahooSymbol, period, FROM_SEC, UNTIL_SEC), cached(period)), period))
  );
  const yahoo = joinYahooAccounts({ annual, quarterly, trailing });
  const [facts, submissions] = await Promise.all([get(companyFactsUrl(cik), cached("facts")), get(submissionsUrl(cik), cached("sub"))]);
  const own = READINGS.filter((r) => r.symbol === symbol);
  const official = officialReader(facts, yahoo.currency, own);
  const checked = checkLines(yahoo, official);
  const failed = REQUIRED_LINES.filter((key) => !checked[key]);
  if (failed.length > 0) throw new Error(`no cierra contra el balance anual en ${failed.join(", ")}`);
  if (allClasses) delete checked.commonIncome;
  const shares = checkShares(yahoo, official, company.sharesPerCoverUnit);
  // Con varias clases, los datos de la SEC traen una sola: que no coincida no dice nada.
  if (allClasses) shares.wrongCloses = [];
  if (shares.wrongCloses.includes(Object.keys(yahoo.annual.TotalAssets).sort().at(-1)!)) throw new Error("las acciones de Yahoo no son las del último balance anual");

  const filings = annualFilings(submissions, cik);
  const closes = Object.keys(yahoo.annual.TotalAssets);
  const hybrids: ByClose | undefined = !hybridsIn ? undefined : Object.fromEntries(closes.flatMap((d) => official(hybridsIn, d).slice(-1).map((v) => [d, v])));
  const everyDay = yahoo.currency === "USD" ? null : await ratesOf(yahoo.currency, cache);
  const points = buildForeignPoints(yahoo, checked, everyDay, { sharesPerPaper: company.sharesPerPaper, hybrids, wrongShares: shares.wrongCloses, noFinancingInterest: hasNoFinancingInterest(yahoo, official) }, (closeISO, isAnnual) => {
    const filing = isAnnual ? filings.get(closeISO) : undefined;
    return filing ?? { form: isAnnual ? "anual" : "trimestre", filedISO: "", url: yahooPageUrl(yahooSymbol) };
  });
  // Lo leído de la tapa manda sobre lo que trae Yahoo.
  const cover = own.find((r) => r.shares !== undefined);
  if (cover) for (const p of points) if (p.closeISO >= cover.closeISO) Object.assign(p, { shares: cover.shares! / company.sharesPerPaper, sharesAsOfISO: cover.closeISO });
  if (points.length === 0) throw new Error("ningún cierre con resultado");
  const closeISO = REQUIRED_LINES.map((key) => checked[key]!.closeISO).sort()[0];
  const source = own.find((r) => r.closeISO === closeISO) ?? filings.get(closeISO);
  if (!source) throw new Error(`no está la presentación del balance al ${closeISO}`);
  return {
    check: { currency: yahoo.currency, closeISO, form: source.form, url: source.url, isSharesChecked: shares.isChecked || cover !== undefined },
    points,
    missing: (Object.keys(FOREIGN_LINES) as ForeignLine[]).filter((key) => !checked[key] && key !== "commonIncome" && (key !== "interestInFinancing" || points.at(-1)!.interestInFinancing === null)),
  };
}

/** Lo nuevo manda; lo que ya no viene queda como estaba. */
function mergePoints(before: readonly UsFundamentalPoint[], after: readonly UsFundamentalPoint[]): UsFundamentalPoint[] {
  const byClose = new Map([...before, ...after].map((p) => [p.closeISO, p]));
  const known = new Map(before.map((p) => [p.closeISO, p]));
  // Los 12 meses de un trimestre viejo se podían sumar cuando se guardó y ahora no: Yahoo trae solo los últimos cinco.
  for (const p of after) {
    const old = known.get(p.closeISO);
    if (old && old.netIncome !== null && p.netIncome === null) byClose.set(p.closeISO, old);
  }
  return [...byClose.values()].sort((a, b) => a.closeISO.localeCompare(b.closeISO)).slice(-MAX_POINTS);
}

function render({ _metadata, checks, companies }: ForeignFinancialsFile): string {
  const bySymbol = Object.keys(companies).sort();
  const lines = (rows: string[]) => rows.join(",\n");
  return `{
  "_metadata": ${JSON.stringify(_metadata, null, 2).replace(/\n/g, "\n  ")},
  "checks": {
${lines(bySymbol.map((s) => `    ${JSON.stringify(s)}: ${JSON.stringify(checks[s])}`))}
  },
  "companies": {
${lines(bySymbol.map((s) => `    ${JSON.stringify(s)}: [\n${lines(companies[s].map((p) => `      ${JSON.stringify(p)}`))}\n    ]`))}
  }
}
`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const [only, cache] = [flagString(args, "symbol"), flagString(args, "cache")];
  if (cache) fs.mkdirSync(cache, { recursive: true });
  const before = fs.existsSync(FILE) ? (readJsonFile(FILE) as ForeignFinancialsFile) : null;
  const [checks, companies] = [{ ...before?.checks }, { ...before?.companies }];
  for (const symbol of Object.keys(companies)) {
    if (FOREIGN_COMPANIES.some((c) => c.symbol === symbol)) continue;
    delete companies[symbol];
    delete checks[symbol];
  }

  const queue = FOREIGN_COMPANIES.filter((c) => !only || c.symbol === only);
  let failures = 0;
  const worker = async () => {
    for (let company = queue.shift(); company; company = queue.shift()) {
      const { symbol } = company;
      try {
        const { check, points, missing } = await readCompany(company, cache);
        checks[symbol] = check;
        companies[symbol] = mergePoints(companies[symbol] ?? [], points);
        console.log(`${symbol}: ${points.length} cierres, hasta ${points.at(-1)!.closeISO} · control ${check.closeISO}${!check.isSharesChecked ? " · acciones sin control" : ""}${missing.length ? ` · sin ${missing.join(", ")}` : ""}`);
      } catch (error) {
        failures++;
        console.error(`${symbol}: ${(error as Error).message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  if (hasFlag(args, "dry-run")) return;
  const _metadata = {
    source: "Yahoo Finance, controlado contra el balance anual presentado a la SEC",
    url: "https://finance.yahoo.com/",
    updatedISO: todayBuenosAires(),
    units: "Millones de dólares y millones de papeles de Nueva York. Resultados y flujos de los últimos 12 meses, al dólar promedio de esos meses; saldos, al dólar del cierre.",
  };
  writeTextFile(FILE, render({ _metadata, checks, companies }));
  console.log(`Guardado ${path.relative(process.cwd(), FILE)}: ${Object.keys(companies).length} empresas${failures ? `, ${failures} sin actualizar` : ""}`);
}

main().catch((error) => {
  console.error((error as Error).message);
  process.exit(1);
});
