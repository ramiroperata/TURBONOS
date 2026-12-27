/**
 * Dividendos de las acciones locales, según los avisos de pago que las empresas presentan en la CNV:
 *
 *   src/data/equity/dividends.json
 *
 *   npm run dividends:update [-- --dry-run] [--ticker GGAL] [--todo] [--cache carpeta]
 *
 * Baja la lista de avisos de cada empresa y lee los que todavía no están guardados (con --todo, todos). El monto y la
 * fecha de pago salen del formulario; el monto por acción y la fecha de registro, del PDF. Yahoo se usa solo como
 * segundo dato: para la fecha ex vale si su monto es el del aviso. También sirve para encontrar los pagos que la empresa
 * avisó como hecho relevante, fuera de la sección de avisos; si ni así aparece, el pago queda anotado como faltante. Lo que no pasa los controles queda en cuarentena
 * y el script lo avisa: se lee el aviso a mano y se carga en src/data/equity/dividend_readings.json.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { extractText, getDocumentProxy } from "unpdf";
import { COMPANIES } from "@/data/credit/issuers";
import { fetchData912Histories } from "@/lib/data912History";
import { STOCK_LISTINGS } from "@/lib/equity/catalog";
import { applyReadings, buildDividend, dateOf, dropRepeated, isClose, parseDividendForm, parseDividendFacts, parseDividendRefs, parseDividendText, parseRelevantFact, type DividendContext, type DividendForm, type DividendNoticeRef } from "@/lib/equity/cnvDividends";
import type { EquityFinancialsFile } from "@/lib/equity/fundamentals";
import { cnvIssuerUrl } from "@/lib/cnvFilings";
import { perShareFactor } from "@/lib/equity/splits";
import { adjustSplits, cleanCloses } from "@/lib/portfolio/historyPayload";
import type { DividendGap, DividendNotice, DividendReading, DividendsFile, StockListing } from "@/types/equityData";
import { BCRA_SERIES, DATA_DIR, fetchBcraSeriesCli, flagString, hasFlag, parseArgs, readJsonFile, todayBuenosAires, writeTextFile } from "./cliUtils";

const FILE = path.join(DATA_DIR, "equity", "dividends.json");
const READINGS_FILE = path.join(DATA_DIR, "equity", "dividend_readings.json");
const EQUITY_FILE = path.join(DATA_DIR, "equity", "equity_financials.json");
/** Desde donde hay historia de precios. */
const SINCE = "2019-01-01";
const PAUSE_MS = 250;
const HEADERS = { "User-Agent": "TURBONOS/1.0" };

let lastRequest = 0;
let cacheDir: string | undefined;

async function get(url: string, { body, cacheAs }: { body?: URLSearchParams; cacheAs?: string } = {}): Promise<Buffer> {
  const cached = cacheDir && cacheAs ? path.join(cacheDir, cacheAs) : null;
  if (cached && fs.existsSync(cached)) return fs.readFileSync(cached);
  for (let attempt = 1; ; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, lastRequest + PAUSE_MS - Date.now())));
    lastRequest = Date.now();
    try {
      const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(45_000), ...(body && { method: "POST", body }) });
      if (!res.ok) throw new Error(`error ${res.status}`);
      const data = Buffer.from(await res.arrayBuffer());
      if (cached) fs.writeFileSync(cached, data);
      return data;
    } catch (error) {
      if (attempt === 3) throw new Error(`${url}: ${(error as Error).message}`);
    }
  }
}

/** El adjunto, por el mismo camino que usa el botón de descarga de la página pública del aviso. */
async function attachmentText(guid: string): Promise<string> {
  const cacheAs = `${guid}.pdf`;
  let body: URLSearchParams | undefined;
  if (!cacheDir || !fs.existsSync(path.join(cacheDir, cacheAs))) {
    const pass = JSON.parse((await get(`https://aif2.cnv.gov.ar/api/ValetKeyProvider/GetPublicValetKey/${guid}?operation=DownloadBlob`)).toString("utf8")) as { valetKeyData: string };
    body = new URLSearchParams({ ValetKey: pass.valetKeyData });
  }
  const file = await get(`https://blob.cnv.gov.ar/BlobWebService.svc/DownloadBlob/${guid}`, { body, cacheAs });
  if (!file.subarray(0, 5).toString("latin1").startsWith("%PDF")) return readWithTools(file, "doc", guid);
  const { text } = await extractText(await getDocumentProxy(new Uint8Array(file)), { mergePages: true });
  return text.replace(/\s/g, "").length > MIN_TEXT ? text : readWithTools(file, "pdf", guid);
}

/** Con menos letras que esto, el PDF es una imagen. */
const MIN_TEXT = 200;

/**
 * Los escaneados y los de Word se leen con `pdftoppm` y `tesseract`, o con `soffice`, si están instalados. Un error de
 * lectura no pasa: el monto tiene que coincidir con otro dato. Sin los programas, el aviso queda para leer a mano.
 */
function readWithTools(file: Buffer, kind: "pdf" | "doc", guid: string): string {
  const saved = cacheDir ? path.join(cacheDir, `${guid}.txt`) : null;
  if (saved && fs.existsSync(saved)) return fs.readFileSync(saved, "utf8");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aviso-"));
  const run = (command: string, args: string[]) => execFileSync(command, args, { cwd: dir, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "ignore"] });
  try {
    fs.writeFileSync(path.join(dir, `aviso.${kind}`), file);
    let text: string;
    if (kind === "doc") {
      run("soffice", ["--headless", "--convert-to", "txt:Text (encoded):UTF8", "aviso.doc"]);
      text = fs.readFileSync(path.join(dir, "aviso.txt"), "utf8");
    } else {
      run("pdftoppm", ["-r", "200", "-gray", "-l", "4", "-png", "aviso.pdf", "hoja"]);
      const pages = fs.readdirSync(dir).filter((name) => name.endsWith(".png")).sort();
      text = pages.map((page) => run("tesseract", [page, "-", "-l", "spa"])).join("\n");
    }
    if (saved) fs.writeFileSync(saved, text);
    return text;
  } catch {
    return "";
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Los dividendos que informa Yahoo para el papel en Buenos Aires, ajustados por splits. */
async function yahooDividends(ticker: string): Promise<Array<{ exDate: string; amount: number }>> {
  const from = Date.parse(`${SINCE}T00:00:00Z`) / 1000;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${ticker}.BA?period1=${from}&period2=${Math.floor(Date.now() / 1000) + 86_400}&interval=1d&events=div`;
  type Chart = { chart?: { result?: Array<{ meta?: { gmtoffset?: number }; events?: { dividends?: Record<string, { date: number; amount: number }> } }> | null } };
  const result = (JSON.parse((await get(url, { cacheAs: `yahoo-${ticker}.json` })).toString("utf8")) as Chart).chart?.result?.[0];
  const offset = result?.meta?.gmtoffset ?? -10_800;
  return Object.values(result?.events?.dividends ?? {}).map(({ date, amount }) => ({ exDate: new Date((date + offset) * 1000).toISOString().slice(0, 10), amount }));
}

/** Con qué se controla cada aviso de una empresa. */
async function contextOf(listing: StockListing, equity: EquityFinancialsFile, fx: ReadonlyMap<string, number>) {
  const { ticker, cuit, nominalValue } = listing;
  const [history] = await fetchData912Histories([{ kind: "stocks", ticker }]);
  if (history.failed) throw new Error("Data912 no contestó la historia de precios");
  const { closes, adjustments } = adjustSplits(`stocks:${ticker}`, cleanCloses(history.points));
  const yahoo = (await yahooDividends(ticker)).sort((a, b) => a.exDate.localeCompare(b.exDate));
  const issuer = COMPANIES.find((c) => c.cuit === cuit);
  const capitals = (issuer && equity.equity[issuer.name]) ?? [];
  /** Lo que hay que multiplicar un importe por acción de una fecha para llevarlo a acciones de hoy. */
  const factor = (dateISO: string) => perShareFactor(`stocks:${ticker}`, dateISO, todayBuenosAires(), adjustments);
  /** Lo mismo para el valor nominal: no cambia cuando el split vino con un aumento de capital. */
  const nominalFactor = (dateISO: string) =>
    adjustments.reduce((f, a) => {
      const before = capitals.findLast((c) => c.closeISO < a.date && c.capital !== null)?.capital;
      const after = capitals.find((c) => c.closeISO >= a.date && c.capital !== null)?.capital;
      // Una proporción que no es entera, como 2,2443 por 1, es un pago en acciones: el nominal no cambia.
      const isStockDividend = Math.abs(1 / a.factor - Math.round(1 / a.factor)) > 0.01;
      const issued = isStockDividend || (before && after && isClose(before / after, a.factor));
      return dateISO < a.date && !issued ? f * a.factor : f;
    }, 1);
  const lastUntil = <T extends { date: string }>(rows: readonly T[], dateISO: string) => rows.findLast((r) => r.date <= dateISO);
  const fxRows = [...fx].map(([date, value]) => ({ date, value }));
  const at = (dateISO: string): DividendContext => {
    const nominal = nominalValue === null ? null : nominalValue / nominalFactor(dateISO);
    const capital = capitals.findLast((c) => c.closeISO <= dateISO && c.capital !== null)?.capital ?? null;
    return {
      nominalValue: nominal,
      shares: capital !== null && nominal !== null ? (capital * 1e6) / nominal : null,
      market: yahoo.map((y) => ({ exDate: y.exDate, perShare: y.amount / factor(y.exDate) })),
      priceBefore: (iso) => {
        const before = closes.findLast((c) => c.date < iso);
        return before ? before.close / factor(before.date) : null;
      },
      fxAt: (iso) => lastUntil(fxRows, iso)?.value ?? null,
    };
  };
  return { at, yahoo };
}

/** Un aviso y la fecha ex que informa Yahoo son el mismo pago si están a menos de estos días. */
const SAME_PAYMENT_DAYS = { dated: 7, undated: 25 };
const isSamePayment = (n: DividendNotice, exDate: string) =>
  Math.abs(daysBetween(dateOf(n), exDate)) <= (n.exDate ?? n.recordDate ? SAME_PAYMENT_DAYS.dated : SAME_PAYMENT_DAYS.undated);
/** Un hecho relevante sale, como mucho, estos días antes de la fecha ex, o apenas después. */
const FACT_DAYS = { before: 45, after: 3 };
const daysBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000;

async function readNotice(ref: DividendNoticeRef, parse: (html: string) => DividendForm, at: (dateISO: string) => DividendContext): Promise<DividendNotice | null> {
  const form = parse((await get(ref.url, { cacheAs: `aviso-${ref.id}.html` })).toString("utf8"));
  const texts = [];
  for (const { guid } of form.attachments) texts.push(await attachmentText(guid));
  return buildDividend(ref, form, parseDividendText(texts.join("\n"), ref.filedISO), at(form.paymentDate ?? ref.filedISO));
}

/** Un renglón por aviso, para que el diff muestre qué cambió. */
function serialize({ _metadata, dividends, gaps }: DividendsFile): string {
  const byTicker = (group: Record<string, readonly object[]>) =>
    Object.entries(group)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([ticker, rows]) => `    "${ticker}": [\n${rows.map((r) => `      ${JSON.stringify(r)}`).join(",\n")}\n    ]`)
      .join(",\n");
  return `{\n  "_metadata": ${JSON.stringify(_metadata, null, 2).replace(/\n/g, "\n  ")},\n  "dividends": {\n${byTicker(dividends)}\n  },\n  "gaps": {\n${byTicker(gaps)}\n  }\n}\n`;
}

const describe = (n: DividendNotice) => `aviso ${n.id} del ${n.filedDate}, pago ${n.paymentDate ?? "sin fecha"}: ${n.issue}`;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  cacheDir = flagString(args, "cache");
  if (cacheDir) fs.mkdirSync(cacheDir, { recursive: true });
  const only = flagString(args, "ticker")?.toUpperCase();
  const readAll = hasFlag(args, "todo");
  const today = todayBuenosAires();
  const file: DividendsFile = fs.existsSync(FILE)
    ? (readJsonFile(FILE) as DividendsFile)
    : { _metadata: { description: "", source: "", sinceISO: SINCE, updatedISO: today }, dividends: {}, gaps: {} };
  const { readings } = readJsonFile(READINGS_FILE) as { readings: DividendReading[] };
  const equity = readJsonFile(EQUITY_FILE) as EquityFinancialsFile;
  // El BCRA devuelve hasta 1.000 días por consulta.
  const fx = new Map<string, number>();
  for (let from = SINCE; from <= today; from = `${Number(from.slice(0, 4)) + 3}-01-01`) {
    const to = `${Number(from.slice(0, 4)) + 2}-12-31`;
    for (const p of await fetchBcraSeriesCli(BCRA_SERIES.A3500, from, to < today ? to : today)) fx.set(p.date, p.value);
  }
  let failed = false;

  for (const listing of STOCK_LISTINGS) {
    const { ticker, cuit } = listing;
    if (!cuit || (only && ticker !== only)) continue;
    try {
      const page = (await get(cnvIssuerUrl(cuit, SINCE), { cacheAs: `cnv-${ticker}.html` })).toString("utf8");
      const refs = parseDividendRefs(page);
      const saved = new Map((readAll ? [] : (file.dividends[ticker] ?? [])).map((n) => [n.id, n]));
      const { at, yahoo } = await contextOf(listing, equity, fx);
      for (const ref of refs.filter((r) => !saved.has(r.id))) {
        const notice = await readNotice(ref, parseDividendForm, at);
        if (notice) saved.set(ref.id, notice);
      }
      const isCovered = (exDate: string) => [...saved.values()].some((n) => isSamePayment(n, exDate));
      const facts = parseDividendFacts(page);
      for (const { exDate } of yahoo) {
        if (isCovered(exDate)) continue;
        const near = facts.filter((f) => daysBetween(f.filedISO, exDate) >= -FACT_DAYS.after && daysBetween(f.filedISO, exDate) <= FACT_DAYS.before && !saved.has(f.id));
        // Primero el presentado más cerca: con dos pagos seguidos, el otro aviso también cae en la ventana.
        near.sort((a, b) => Math.abs(daysBetween(a.filedISO, exDate)) - Math.abs(daysBetween(b.filedISO, exDate)));
        const read = [];
        for (const fact of near) {
          const notice = await readNotice(fact, parseRelevantFact, at);
          if (notice) read.push({ notice, isPayment: /aviso|pago|disposicion/i.test(fact.title) });
        }
        // Si ninguno pasa los controles queda el que anuncia el pago, para leerlo a mano.
        const best = read.find(({ notice }) => notice.status === "verified" && isSamePayment(notice, exDate)) ?? read.find(({ notice }) => notice.recordDate && isSamePayment(notice, exDate)) ?? read.find((r) => r.isPayment) ?? read[0];
        // Uno ya leído a mano es un pago aparte, aunque no sea el de esta fecha.
        for (const r of read) if (r === best || readings.some((x) => x.ticker === ticker && x.id === r.notice.id)) saved.set(r.notice.id, r.notice);
      }
      const rows = dropRepeated(applyReadings(ticker, [...saved.values()], readings));
      const gaps: DividendGap[] = yahoo.filter((y) => !isCovered(y.exDate)).map((y) => ({ exDate: y.exDate, amountPerShare: y.amount }));
      if (rows.length > 0) file.dividends[ticker] = rows;
      if (gaps.length > 0) file.gaps[ticker] = gaps;
      else delete file.gaps[ticker];
      for (const gap of gaps) console.log(`${ticker}: falta el aviso del pago con fecha ex ${gap.exDate} ($ ${gap.amountPerShare} según Yahoo)`);
      if (rows.length === 0) continue;
      const open = rows.filter((n) => n.status !== "verified");
      const undated = rows.filter((n) => n.status === "verified" && !n.exDateVerified);
      console.log(`${ticker}: ${rows.length} pagos, ${rows.length - open.length} verificados${undated.length ? `, ${undated.length} sin fecha ex` : ""}`);
      for (const n of open) console.log(`  ${n.status === "pdf_only" ? "leer el PDF" : "cuarentena"} · ${describe(n)}`);
      for (const n of undated) console.log(`  sin fecha ex · aviso ${n.id} del ${n.filedDate}, pago ${n.paymentDate ?? "sin fecha"}`);
    } catch (error) {
      failed = true;
      console.error(`${ticker}: ${(error as Error).message}. Queda lo guardado.`);
    }
  }

  file._metadata = {
    description: "Pagos en efectivo y en especie de las acciones locales. El monto por acción es el de ese momento, sin corregir por splits posteriores. Los pagos en acciones van en corporate_actions.json.",
    source: "CNV, avisos de pago de dividendos presentados por cada empresa",
    sinceISO: SINCE,
    updatedISO: failed ? file._metadata.updatedISO : today,
  };
  if (!hasFlag(args, "dry-run")) writeTextFile(FILE, serialize(file));
  if (failed) process.exitCode = 1;
}

void main();
