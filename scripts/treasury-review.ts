/**
 * Revisión de bonos nuevos del Tesoro. Solo lee: nunca escribe el catálogo.
 *
 *   npm run treasury:review -- [--cache fichas.json] [--out carpeta] [--compare-dates]
 *   npm run treasury:review -- --check S31G7,D30N7
 *
 * Sin --check: lista lo que opera o cotiza y falta en el catálogo, y con --out deja un borrador
 * por bono para catalog:add. --cache guarda las fichas ya leídas (la primera corrida pide unas 450).
 * Con --check: compara la tasa de bonos del catálogo con la de sus vecinos, a precios de hoy.
 *
 * Sale con 0 si la revisión se completó (haya o no novedades) y con 1 si algo no se pudo leer.
 */
import fs from "node:fs";
import path from "node:path";
import ignoredData from "@/data/treasury_review_ignored.json";
import remDefaultsData from "@/data/rem_defaults.json";
import { applyLiveMacroAnchor, createGlobalFromRem, valuateCatalog } from "@/engine/dcfEngine";
import { displayYieldForBond } from "@/engine/yieldDisplay";
import { fetchLiveMacro } from "@/lib/bcraMacro";
import { getLatestSessionISO } from "@/lib/calendarAR";
import { fetchBymaQuotes, fetchData912Quotes, fetchData912Rows } from "@/lib/publicPriceFeeds";
import {
  compareCatalogDates,
  compareWithNeighbors,
  findNewTreasuryBonds,
  parseBymaSheet,
  type SheetsBySymbol,
} from "@/lib/treasuryReview";
import type { BondsCatalogFile, MarketQuote, RemDefaults } from "@/types/turbonos";
import { DATA_DIR, flagString, hasFlag, parseArgs, printTable, readJsonFile, todayBuenosAires, writeTextFile } from "./cliUtils";

const BYMA = "https://open.bymadata.com.ar/vanoms-be-core/rest/api/bymadata/free";
const DATA912 = ["https://data912.com/live/arg_notes", "https://data912.com/live/arg_bonds"];
const FLAGS = new Set(["cache", "out", "compare-dates", "check"]);
const PARALLEL = 6;
/** Diferencia contra los vecinos a partir de la que hay que mirar el alta de nuevo. */
const NEIGHBOR_ALERT_BPS = 200;

const catalog = (readJsonFile(path.join(DATA_DIR, "bonds_catalog.json")) as BondsCatalogFile).bonds;

async function postByma(route: string, body: unknown): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(`${BYMA}/${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": "TURBONOS/1.0" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`BYMA respondió HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      if (attempt >= 2) throw e;
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
  }
}

/** Especies en pesos de un listado de BYMA. Un listado cortado cuenta como falla. */
async function bymaSymbols(route: string): Promise<string[]> {
  const json = (await postByma(route, { excludeZeroPxAndQty: false, T1: true, T0: false, page_number: 1, page_size: 2000 })) as {
    content?: { total_elements_count?: number };
    data?: Array<{ symbol?: string; denominationCcy?: string }>;
  };
  const rows = json.data ?? [];
  if (rows.length === 0 || rows.length < (json.content?.total_elements_count ?? 0)) {
    throw new Error(`BYMA ${route}: listado incompleto (${rows.length} de ${json.content?.total_elements_count ?? "?"})`);
  }
  return rows.flatMap((r) => (r.symbol && r.denominationCcy === "ARS" ? [r.symbol] : []));
}

async function runReview(cacheFile: string | undefined, outDir: string | undefined, compareDates: boolean): Promise<number> {
  const failures: string[] = [];
  const symbols = new Set(catalog.map((b) => b.ticker));
  const lists = await Promise.allSettled([
    ...["lebacs", "public-bonds"].map(bymaSymbols),
    ...DATA912.map(async (url) => (await fetchData912Rows(url, { init: {}, retryDelaysMs: [500, 1500] })).flatMap((r) => (r.symbol ? [r.symbol] : []))),
  ]);
  for (const list of lists) {
    if (list.status === "fulfilled") list.value.forEach((s) => symbols.add(s));
    else failures.push(String(list.reason));
  }

  const cached: SheetsBySymbol = cacheFile && fs.existsSync(cacheFile) ? (readJsonFile(cacheFile) as SheetsBySymbol) : {};
  const sheets: SheetsBySymbol = {};
  const withoutSheet: string[] = [];
  const queue: string[] = [];
  for (const s of [...symbols].sort()) {
    if (cached[s]) sheets[s] = cached[s];
    else queue.push(s);
  }
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      for (let s = queue.shift(); s !== undefined; s = queue.shift()) {
        try {
          sheets[s] = parseBymaSheet(await postByma("bnown/fichatecnica/especies/general", { symbol: s }));
          if (sheets[s] === null && !(s in cached)) withoutSheet.push(s);
        } catch (e) {
          failures.push(`ficha de ${s}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    })
  );

  const today = todayBuenosAires();
  const findings = findNewTreasuryBonds({ sheets, catalog, ignored: ignoredData, today });
  if (cacheFile) {
    // Lo nuevo no se guarda: hasta que se cargue, la ficha se vuelve a leer por si BYMA la corrige.
    const pending = new Set(findings.map((f) => f.isin));
    const keep = Object.entries({ ...cached, ...sheets }).filter(([, sheet]) => !sheet || !pending.has(sheet.isin));
    writeTextFile(cacheFile, `${JSON.stringify(Object.fromEntries(keep.sort(([a], [b]) => a.localeCompare(b))), null, 1)}\n`);
  }

  console.log(`Revisión ${today}: ${symbols.size} especies, ${catalog.length} bonos en el catálogo.`);
  console.log(findings.length === 0 ? "Sin bonos nuevos del Tesoro." : `${findings.length} bono(s) del Tesoro fuera del catálogo:`);
  for (const f of findings) {
    console.log(`\n${f.draft.ticker} · ${f.officialName}`);
    console.log(`  ISIN ${f.isin} · especies ${f.symbols.join(", ")} · emisión ${f.draft.issueDate || "?"} · vence ${f.draft.maturityDate || "?"} · ${f.draft.family || "tipo ?"}`);
    for (const m of f.missing) console.log(`  falta: ${m}`);
    for (const w of f.warnings) console.log(`  aviso: ${w}`);
    if (outDir) {
      fs.mkdirSync(outDir, { recursive: true });
      const file = path.join(outDir, `alta-${f.draft.ticker}.json`);
      // Un borrador que ya existe puede estar a medio completar: no se pisa.
      if (fs.existsSync(file)) console.log(`  borrador: ${file} (ya existía, no se tocó)`);
      else {
        writeTextFile(file, `${JSON.stringify(f.draft, null, 2)}\n`);
        console.log(`  borrador: ${file}`);
      }
    }
  }
  if (withoutSheet.length > 0) {
    console.log(`\nEspecies sin ficha en BYMA, vistas por primera vez (mirar si alguna es del Tesoro): ${withoutSheet.sort().join(", ")}`);
  }
  if (compareDates) {
    console.log("\nFechas del catálogo contra BYMA:");
    const diffs = compareCatalogDates(catalog, sheets);
    if (diffs.length === 0) console.log("  sin diferencias.");
    for (const d of diffs) {
      const field = d.field === "issueDate" ? "emisión" : "vencimiento";
      console.log(`  ${d.ticker} ${field}: catálogo ${d.catalog}, BYMA ${d.byma}${d.sheetInconsistent ? " (la denominación de BYMA da la razón al catálogo)" : ""}`);
    }
  }
  if (failures.length > 0) {
    console.error(`\nRevisión incompleta, ${failures.length} falla(s):`);
    for (const f of failures.slice(0, 10)) console.error(`  · ${f}`);
    return 1;
  }
  return 0;
}

async function liveQuotes(): Promise<Record<string, MarketQuote>> {
  const options = { init: { cache: "no-store" as const }, attemptTimeoutMs: 15_000 };
  const signal = AbortSignal.timeout(60_000);
  const [data912, byma] = await Promise.allSettled([
    fetchData912Quotes(signal, { ...options, retryDelaysMs: [500, 1500] }),
    fetchBymaQuotes(signal, options),
  ]);
  if (data912.status === "rejected" && byma.status === "rejected") throw new Error(`Sin precios: ${data912.reason} · ${byma.reason}`);
  return {
    ...(byma.status === "fulfilled" ? byma.value.quotes : {}),
    ...(data912.status === "fulfilled" ? data912.value.quotes : {}),
  };
}

async function runCheck(tickers: string[]): Promise<number> {
  const unknown = tickers.filter((t) => !catalog.some((b) => b.ticker === t));
  if (tickers.length === 0 || unknown.length > 0) {
    console.error(tickers.length === 0 ? "Falta el ticker en --check." : `No están en el catálogo: ${unknown.join(", ")}`);
    return 1;
  }
  const today = todayBuenosAires();
  const session = getLatestSessionISO(new Date());
  const [quotes, macro] = await Promise.all([liveQuotes(), fetchLiveMacro(today)]);
  if (!macro.hasLiveData) console.log("Aviso: el BCRA no respondió; el CER y el dólar son los guardados.");
  const rem = applyLiveMacroAnchor(remDefaultsData as RemDefaults, macro.payload, session);
  const rates = valuateCatalog({
    catalog,
    rem,
    globalScenario: createGlobalFromRem(rem),
    overridesByTicker: {},
    quotes,
    priceMode: "mid",
    valuationDateISO: session,
    usdPriceBasis: "mep",
  }).flatMap((v) => {
    const { value, label } = displayYieldForBond(v, "tea", "tea");
    return value === null || v.isAnomalousQuote
      ? []
      : [{ ticker: v.bond.ticker, type: v.bond.type, maturityDate: v.bond.maturityDate, ratePct: value, label }];
  });

  let review = false;
  printTable(
    tickers.map((ticker) => {
      const target = rates.find((r) => r.ticker === ticker);
      if (!target) {
        review = true;
        return { Bono: ticker, Tasa: "sin precio", Vecinos: null, Esperada: null, "Dif. pb": null, Resultado: "SIN CONTROLAR" };
      }
      const c = compareWithNeighbors(target, rates.filter((r) => r.type === target.type));
      const ok = c.diffBps !== null && Math.abs(c.diffBps) <= NEIGHBOR_ALERT_BPS;
      review ||= !ok;
      return {
        Bono: ticker,
        Tasa: `${c.ratePct.toFixed(2)}% ${target.label}`,
        Vecinos: c.neighbors.join(" / ") || null,
        Esperada: c.expectedPct === null ? null : `${c.expectedPct.toFixed(2)}%`,
        "Dif. pb": c.diffBps === null ? null : Math.round(c.diffBps),
        Resultado: ok ? "OK" : c.diffBps === null ? "SIN CONTROLAR" : "REVISAR",
      };
    })
  );
  return review ? 1 : 0;
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  const unknown = [...args.flags.keys()].filter((f) => !FLAGS.has(f));
  if (unknown.length > 0 || args.positionals.length > 0) {
    console.error(`Opción desconocida: ${[...unknown.map((f) => `--${f}`), ...args.positionals].join(", ")}`);
    return 1;
  }
  if (hasFlag(args, "check")) {
    return runCheck((flagString(args, "check") ?? "").toUpperCase().split(",").filter(Boolean));
  }
  return runReview(flagString(args, "cache"), flagString(args, "out"), hasFlag(args, "compare-dates"));
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    console.error(String(e instanceof Error ? e.message : e));
    process.exitCode = 1;
  }
);
