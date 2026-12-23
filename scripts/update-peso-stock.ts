/**
 * Actualización de src/data/outstanding_ars.json: cuánto hay en circulación de cada título en pesos y
 * dólar linked del catálogo, para los pagos de la agenda.
 *
 *   npm run stock:update [-- --dry-run]
 *   npm run stock:update -- --trimestral deuda.xlsx --fecha 2026-09-30 --enlace https://…
 *
 * Lee los resultados de licitación que publicó la Secretaría de Finanzas desde el último cargado: cada
 * uno trae el total en circulación de lo que se licitó, y las conversiones, lo emitido y lo rescatado.
 * Con --trimestral empieza de nuevo desde los datos trimestrales de la deuda (hojas A.1.7 y A.1.8, en
 * dólares al A3500 de ese día) y suma los resultados posteriores.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import catalogFile from "@/data/bonds_catalog.json";
import { CALENDAR_PAGES } from "@/data/macro/releases";
import savedFile from "@/data/outstanding_ars.json";
import { readXlsxSheet } from "@/lib/macro/sources/files/xlsx";
import {
  isAuctionResult,
  parseStockChanges,
  parseTreasuryNews,
  type StockChange,
  type TreasuryNews,
} from "@/lib/macro/sources/treasuryPages";
import type { AuctionInstrument } from "@/types/macro";
import type { BondCatalogItem, BondType } from "@/types/turbonos";
import { DATA_DIR, fetchBcraSeriesCli, flagString, hasFlag, parseArgs, writeTextFile } from "./cliUtils";

const FILE = path.join(DATA_DIR, "outstanding_ars.json");
/** El robots.txt de argentina.gob.ar pide diez segundos entre una página y la siguiente. */
const PAUSE_MS = 10_000;
const MAX_LIST_PAGES = 12;
const A3500_ID = 5;

type Stocks = Record<string, { vnoM: number; asOf: string }>;
interface StockFile {
  _metadata: {
    report: { asOf: string; a3500: number; sourceUrl: string };
    through: string;
    /** Canje con el BCRA sin monto publicado. */
    exchange?: { date: string; tickers: string[]; description: string; sourceUrl: string };
  };
  stocks: Stocks;
}

const bonds = (catalogFile.bonds as unknown as BondCatalogItem[]).filter((b) => b.currency !== "USD");

const tickerOf = ({ ticker, family, maturity }: AuctionInstrument) =>
  ticker ?? bonds.find((b) => b.type === family && b.maturityDate === maturity)?.ticker ?? null;

let lastFetchAt = 0;
async function download(url: string): Promise<string> {
  await new Promise((done) => setTimeout(done, Math.max(0, lastFetchAt + PAUSE_MS - Date.now())));
  const res = await fetch(url);
  lastFetchAt = Date.now();
  if (!res.ok) throw new Error(`${url} respondió con el error ${res.status}`);
  return res.text();
}

/** Resultados publicados después de `after`, del más viejo al más nuevo. */
async function resultsSince(after: string): Promise<TreasuryNews[]> {
  const found = new Map<string, TreasuryNews>();
  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    const news = parseTreasuryNews(await download(`${CALENDAR_PAGES.tesoro}?page=${page}`));
    if (!news) throw new Error("El listado de noticias de la Secretaría de Finanzas no trae noticias donde siempre");
    for (const item of news) if (item.date > after && isAuctionResult(item.title)) found.set(item.url, item);
    if (news.at(-1)!.date <= after) return [...found.values()].reverse().sort((a, b) => a.date.localeCompare(b.date));
  }
  throw new Error(`El listado no llega hasta el ${after}: empezá de nuevo con --trimestral`);
}

function apply(stocks: Stocks, { instrument, vnoM, kind }: StockChange, date: string): string | null {
  const ticker = tickerOf(instrument);
  // Lo que ya venció o se paga en dólares no está en el archivo.
  if (!ticker || !bonds.some((b) => b.ticker === ticker)) return null;
  const before = stocks[ticker]?.vnoM ?? 0;
  const after = kind === "total" ? vnoM : kind === "emitido" ? before + vnoM : Math.max(0, before - vnoM);
  stocks[ticker] = { vnoM: Math.round(after * 100) / 100, asOf: date };
  return `${ticker} ${before} → ${stocks[ticker].vnoM}`;
}

/** Títulos de la reestructuración de 2005 y 2010: mismo vencimiento, distinto decreto. */
const RESTRUCTURED: ReadonlyArray<[RegExp, string]> = [
  [/^PAR\/\$\+CER.*1735-04/, "PARP"],
  [/^PAR\/\$\+CER.*563-10/, "PAP0"],
  [/^DISCOUNT\/\$\+CER.*1735-04/, "DICP"],
  [/^DISCOUNT\/\$\+CER.*563-10/, "DIP0"],
  [/^CUASIPAR\/\$\+CER/, "CUAP"],
];

/** "BONCER/$+CER/2,25%/09-11-2028": así los nombran las planillas trimestrales. */
function tickerFromReport(name: string): string | null {
  const restructured = RESTRUCTURED.find(([pattern]) => pattern.test(name));
  if (restructured) return restructured[1];
  const [, day, month, year] = /\/(\d{2})-(\d{2})-(\d{4})/.exec(name) ?? [];
  if (!day || !/^(BONTE|BONCER|LECER|BONCAP|LECAP|LELINK)/.test(name)) return null;
  const family: BondType | null = /DUAL.*CER.*TAMAR/.test(name)
    ? "DUAL_CER_TAMAR"
    : /DLK/.test(name)
      ? "DOLLAR_LINKED"
      : /BADLAR|DUAL|ó/.test(name)
        ? null
        : /TAMAR/.test(name)
          ? "TAMAR"
          : /CER/.test(name)
            ? "CER"
            : "FIXED";
  return family && tickerOf({ ticker: null, family, maturity: `${year}-${month}-${day}` });
}

function readReport(file: string, asOf: string, a3500: number): Stocks {
  const stocks: Stocks = {};
  const book = readFileSync(file);
  for (const sheet of ["A.1.7", "A.1.8"]) {
    for (const cells of readXlsxSheet(book, sheet)) {
      const name = cells.findIndex((cell) => typeof cell === "string" && /\/(\$|DLK)/.test(cell));
      // Después del nombre van la tasa, el vencimiento y el valor nominal original, en miles de dólares.
      const [, , , vno] = cells.slice(name).filter((cell) => cell !== null && cell !== "");
      const ticker = name >= 0 ? tickerFromReport(String(cells[name]).trim()) : null;
      if (!ticker || typeof vno !== "number") continue;
      const isLinked = bonds.find((b) => b.ticker === ticker)!.type === "DOLLAR_LINKED";
      stocks[ticker] = { vnoM: Math.round((vno / 1000) * (isLinked ? 1 : a3500) * 100) / 100, asOf };
    }
  }
  if (Object.keys(stocks).length < 10) throw new Error("La planilla trimestral no trae los títulos donde siempre");
  return stocks;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const saved = savedFile as unknown as StockFile;
  const report = flagString(args, "trimestral");
  let { stocks, _metadata: metadata } = structuredClone(saved);
  if (report) {
    const asOf = flagString(args, "fecha");
    const sourceUrl = flagString(args, "enlace");
    if (!asOf || !sourceUrl) throw new Error("--trimestral va con --fecha AAAA-MM-DD y --enlace");
    const a3500 = (await fetchBcraSeriesCli(A3500_ID, asOf, asOf)).at(-1)?.value;
    if (!a3500) throw new Error(`El BCRA no trae el A3500 del ${asOf}`);
    metadata = { ...metadata, report: { asOf, a3500, sourceUrl }, through: asOf };
    stocks = readReport(report, asOf, a3500);
    // El informe trimestral ya trae el total después del canje.
    if (metadata.exchange && metadata.exchange.date <= asOf) delete metadata.exchange;
  }

  const results = await resultsSince(metadata.through);
  for (const { date, title, url } of results) {
    const { changes, unread } = parseStockChanges(await download(url));
    console.log(`\n${date} ${title.slice(0, 90)}`);
    const lines = changes.map((change) => apply(stocks, change, date)).filter((line) => line !== null);
    console.log(lines.length > 0 ? `  ${lines.join("\n  ")}` : "  Sin títulos en pesos del catálogo");
    for (const row of unread) console.log(`  NO SE PUDO LEER, cargar a mano: ${row}`);
    metadata.through = date;
  }

  const missing = bonds.filter((b) => !stocks[b.ticker]).map((b) => b.ticker);
  console.log(`\n${results.length} resultados leídos. ${missing.length > 0 ? `Sin dato: ${missing.join(", ")}` : "Están todos los del catálogo."}`);
  if (hasFlag(args, "dry-run")) return;
  const rows = bonds.filter((b) => stocks[b.ticker]).map((b) => `    "${b.ticker}": ${JSON.stringify(stocks[b.ticker])}`);
  writeTextFile(FILE, `{\n  "_metadata": ${JSON.stringify(metadata, null, 2).replace(/\n/g, "\n  ")},\n  "stocks": {\n${rows.join(",\n")}\n  }\n}\n`);
  console.log(`Guardado en ${path.relative(process.cwd(), FILE)}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
