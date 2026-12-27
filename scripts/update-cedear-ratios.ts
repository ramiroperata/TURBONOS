/**
 * Renueva los ratios de los CEDEARs con las dos listas oficiales: el PDF de BYMA, con todos los que se negocian, y
 * la planilla de Caja de Valores, con los que ella emite. Uso: npm run cedears:update [-- --dry-run]
 *
 * Un ratio que cambió no se pisa: hay que cargar desde qué rueda rige, acá y en `corporate_actions.json`. El precio
 * nunca decide un ratio.
 */
import path from "node:path";
import { extractText, getDocumentProxy } from "unpdf";
import { hasEnoughOperations } from "@/engine/equity/cedearSpecies";
import { newYorkLink } from "@/engine/equity/equityRows";
import { fxGapPct, impliedFx } from "@/engine/equity/impliedFx";
import { premiumChecks } from "@/engine/equity/ratioNotices";
import { medianOf } from "@/engine/macro/trimmedInflation";
import { parseBymaCedears, parseCajaCedears, type CajaRow, type CedearListRow } from "@/lib/equity/cedearLists";
import { readCedearRatios, sameRatio, validateCedearRatios, type CedearRatiosJson } from "@/lib/equity/cedearRatios";
import { listXlsxSheets, readXlsxSheet } from "@/lib/macro/sources/files/xlsx";
import { assetInfo } from "@/lib/portfolio/assetInfo";
import { normalizeEquityRows } from "@/lib/portfolio/quotes";
import { fetchData912Rows } from "@/lib/publicPriceFeeds";
import { DATA_DIR, hasFlag, parseArgs, readJsonFile, todayBuenosAires, writeTextFile } from "./cliUtils";

const FILE = path.join(DATA_DIR, "equity", "cedear_ratios.json");
const BYMA_PAGE = "https://www.byma.com.ar/productos/productos-financieros/cedears";
const CAJA_PAGE = "https://cajadevalores.com.ar/Servicios/Cedears";

/**
 * Papeles que cotizan afuera con otro símbolo. BYMA no lo publica: sale del nombre de la empresa. El que más importa
 * es TEN, que en Nueva York es de otra empresa.
 */
const UNDERLYING: Record<string, string> = {
  ADGO: "AGRO",
  "BA.C": "BAC",
  BBV: "BBVA",
  BNG: "BG",
  BRKB: "BRK.B",
  DISN: "DIS",
  KOFM: "KOF",
  NOKA: "NOK",
  ORAN: "ORANY",
  PKS: "PKX",
  TEN: "TS",
  TRVV: "TRV",
  TXR: "TX",
  WBO: "WB",
  XROX: "XRX",
  YZCA: "YZCAY",
};

type Json = CedearRatiosJson;
type Program = Json["programs"][string];

async function download(url: string): Promise<Response> {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`${new URL(url).host} respondió ${response.status}`);
  return response;
}

/** El enlace cambia con cada lista: se busca en la página. */
async function findLink(page: string, pattern: RegExp): Promise<string> {
  const [, href] = (await (await download(page)).text()).match(pattern) ?? [];
  if (!href) throw new Error(`${page} ya no enlaza la lista.`);
  return new URL(href.replaceAll("&amp;", "&"), page).href;
}

async function readByma() {
  const url = await findLink(BYMA_PAGE, /href="([^"]*CEDEARs[^"]*\.pdf)"/i);
  const pdf = await getDocumentProxy(new Uint8Array(await (await download(url)).arrayBuffer()));
  return { url, ...parseBymaCedears((await extractText(pdf, { mergePages: false })).text) };
}

async function readCaja() {
  const url = await findLink(CAJA_PAGE, /href="([^"]*uploads\/[^"]*\.xlsx)"/i);
  const book = Buffer.from(await (await download(url)).arrayBuffer());
  const [sheet] = listXlsxSheets(book);
  // La hoja dice el día y el mes ("Actualizaciones 22-12"), sin el año.
  const [, day, month] = sheet.match(/(\d{2})-(\d{2})/) ?? [];
  if (!month) throw new Error("La planilla de Caja de Valores no dice de qué día es.");
  const today = todayBuenosAires();
  const thisYear = `${today.slice(0, 4)}-${month}-${day}`;
  const listISO = thisYear <= today ? thisYear : `${Number(today.slice(0, 4)) - 1}-${month}-${day}`;
  return { url, listISO, rows: parseCajaCedears(readXlsxSheet(book, sheet)) };
}

const ratioText = ({ cedears, shares }: { cedears: number; shares: number }) => `${cedears}:${shares}`;
const isFund = (name: string) => /\b(ETF|Fund|Trust|SPDR|VIX|ProShares|iShares)\b/i.test(name);

function programOf(row: CedearListRow, caja: CajaRow | undefined, saved: Program | undefined, listISO: string): Program {
  const { symbol, name, market, cedears, shares } = row;
  const sector = assetInfo("cedear", symbol)?.sector;
  return {
    name,
    underlying: caja?.underlying ?? UNDERLYING[symbol] ?? symbol,
    market,
    issuer: caja ? "caja" : "comafi",
    kind: caja?.kind ?? ((sector ? sector.startsWith("ETF") : isFund(name)) ? "etf" : "accion"),
    ratios: saved?.ratios ?? [{ cedears, shares, from: null, source: "byma", checkedISO: listISO }],
  };
}

/** Un programa por renglón, para que el diff muestre qué cambió. */
function serialize({ _metadata, programs }: Json): string {
  const metadata = JSON.stringify(_metadata, null, 2).replace(/\n/g, "\n  ");
  const rows = Object.entries(programs)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([symbol, program]) => `    ${JSON.stringify(symbol)}: ${JSON.stringify(program)}`);
  return `{\n  "_metadata": ${metadata},\n  "programs": {\n${rows.join(",\n")}\n  }\n}\n`;
}

/**
 * Avisa los CEDEARs que operan y cuyo dólar se aparta mucho del de los demás: el símbolo de afuera puede ser de otra
 * empresa, o el ratio haber cambiado después de la lista. No corrige nada.
 */
async function reviewPremiums(): Promise<void> {
  const options = { init: { headers: { Accept: "application/json" } }, retryDelaysMs: [2_000], attemptTimeoutMs: 30_000 };
  const [local, ...abroad] = await Promise.all(
    ["arg_cedears", "usa_stocks", "usa_adrs"].map((list) => fetchData912Rows(`https://data912.com/live/${list}`, options))
  );
  const usd = normalizeEquityRows(abroad.flat(), "CLOSED");
  // Con el mercado cerrado las operaciones quedan en la lista cruda, y acá alcanza con saber si el papel opera.
  const operations = new Map(local.map((r) => [r.symbol, Number(r.q_op ?? 0)]));
  const today = todayBuenosAires();
  const read = Object.entries(normalizeEquityRows(local, "CLOSED")).flatMap(([symbol, q]) => {
    const link = newYorkLink("cedears", symbol, today);
    const implied = link && impliedFx({ localArs: q.last, ratio: link.ratio, usd: usd[link.symbol]?.last ?? null });
    return implied ? [{ symbol, implied, operations: operations.get(symbol) ?? null }] : [];
  });
  const reference = medianOf(read.filter((r) => hasEnoughOperations(r.operations)).map((r) => r.implied));
  const checks = premiumChecks(read.map((r) => ({ ...r, premiumPct: fxGapPct(r.implied, reference) })));
  console.log(`${read.length} con precio en Nueva York; el dólar del medio es ${reference.toFixed(1)}.`);
  for (const { symbol, premiumPct, check } of checks) {
    console.log(`${symbol}: ${premiumPct.toFixed(1)}% contra los demás. ${check === "revisar-ratio" ? "Opera: revisar el ratio, el símbolo de afuera y si allá también opera." : "Casi no opera: puede ser un precio viejo."}`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const file = readJsonFile(FILE) as Json;
  const [byma, caja] = [await readByma(), await readCaja()];
  const cajaRows = new Map(caja.rows.map((r) => [r.symbol, r]));
  const problems: string[] = [];

  for (const [symbol, row] of cajaRows) {
    const listed = byma.rows.find((r) => r.symbol === symbol);
    if (!listed) console.log(`${symbol}: está en la lista de Caja de Valores y no en la de BYMA.`);
    else if (!sameRatio(listed, row)) problems.push(`${symbol}: BYMA publica ${ratioText(listed)} y Caja de Valores, ${ratioText(row)}.`);
  }

  const programs: Json["programs"] = {};
  for (const row of byma.rows) {
    const saved = file.programs[row.symbol];
    const last = saved?.ratios.at(-1);
    if (last && !sameRatio(last, row)) {
      problems.push(`${row.symbol}: pasó de ${ratioText(last)} a ${ratioText(row)}. Cargar desde qué rueda, con el aviso del emisor.`);
    }
    if (!saved) console.log(`${row.symbol}: nuevo, ${row.name}, ${ratioText(row)}. Revisar que afuera cotice con el mismo símbolo.`);
    programs[row.symbol] = programOf(row, cajaRows.get(row.symbol), saved, byma.listISO);
  }
  for (const symbol of Object.keys(file.programs)) if (!programs[symbol]) console.log(`${symbol}: ya no está en la lista de BYMA y sale del archivo.`);

  const checkedISO = todayBuenosAires();
  const { documents } = file._metadata;
  documents.byma = { name: "BYMA, CEDEARs negociables", url: byma.url, asOf: byma.listISO };
  const next: Json = {
    _metadata: {
      ...file._metadata,
      sources: [
        { issuer: "comafi", url: byma.url, listISO: byma.listISO, checkedISO },
        { issuer: "caja", url: caja.url, listISO: caja.listISO, checkedISO },
      ],
      documents,
    },
    programs,
  };
  problems.push(...validateCedearRatios(readCedearRatios(next)));
  console.log(`${byma.rows.length} CEDEARs en la lista de BYMA del ${byma.listISO}; ${caja.rows.length} en la de Caja de Valores.`);
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exitCode = 1;
  // Con un ratio sin fecha, el archivo diría que la lista nueva publica el viejo.
  if (problems.length === 0 && !hasFlag(args, "dry-run")) writeTextFile(FILE, serialize(next));
  await reviewPremiums().catch((err) => console.warn("No se pudo cruzar con los precios:", String(err)));
}

void main();
