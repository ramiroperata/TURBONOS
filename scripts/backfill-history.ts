/**
 * Backfill del histórico diario (soberanos USD, TX28, DICP, MEP, CCL y EMBI) y estado del almacén.
 *
 *   npm run history:status
 *   npm run history:backfill                              # simula: no escribe nada
 *   npm run history:backfill -- --write [--from YYYY-MM-DD]
 *   npm run history:backfill -- --write --allow-local     # escribe en .turbonos-cache
 *   npm run history:backfill -- --write --ons <archivo>   # suma las ONs con los cierres bajados de IOL
 *
 * Solo completa huecos: nunca pisa lo que guardó el cron, así que se puede repetir. El
 * destino sale de KV_REST_API_* / UPSTASH_REDIS_REST_* (del entorno o de .env.local).
 * La lógica vive en src/lib/historyBackfill.ts y src/lib/historyStore.ts.
 */
import fs from "node:fs";
import path from "node:path";
import {
  BACKFILL_FEED_TICKERS,
  buildHistoricalSnapshotsFromFeeds,
  parseData912History,
  parseEmbiHistory,
  summarizeHistoryCoverage,
  type EmbiPoint,
} from "@/lib/historyBackfill";
import {
  getHistoryBackend,
  planSnapshotUpserts,
  readCorporateSnapshotDates,
  readStoredSnapshots,
  upsertDailySnapshotsBatch,
  writeCorporateSnapshots,
} from "@/lib/historyStore";
import { buildCorporateHistoryFromIol, type IolBar } from "@/lib/corporateHistory";
import { buildTreasuryCsvUrl, parseTreasuryCurves } from "@/lib/ustCurve";
import { fetchCerHistory } from "@/lib/bcraSeries";
import {
  CER_PAIR_TICKERS,
  cerHistoryWindow,
  type HistoricalPricePoint,
} from "@/engine/relativeValueEngine";
import type { BondCatalogItem, DailyMarketSnapshot, DailySeriesPoint, UstCurve } from "@/types/turbonos";
import {
  DATA_DIR,
  flagString,
  hasFlag,
  parseArgs,
  printTable,
  readJsonFile,
  todayBuenosAires,
  type ParsedArgs,
} from "./cliUtils";

const KNOWN_FLAGS = new Set(["dry-run", "write", "from", "allow-local", "status", "ons"]);
const USAGE =
  "Uso: backfill-history [--dry-run] | --write [--from YYYY-MM-DD] [--allow-local] [--ons barras-iol.json] | --status";

/** Carga .env.local sin pisar el entorno del proceso y sin mostrar ningún valor. */
function loadLocalEnv(): void {
  const file = path.resolve(process.cwd(), ".env.local");
  if (!fs.existsSync(file)) return;
  try {
    process.loadEnvFile(file);
    console.log("Variables de .env.local cargadas.");
  } catch {
    console.warn("aviso: no se pudo leer .env.local; se usan solo las variables del proceso.");
  }
}

function backendLabel(): "upstash_redis" | "local_store" {
  return getHistoryBackend() === "kv_cron" ? "upstash_redis" : "local_store";
}

function printBackend(): void {
  const label = backendLabel();
  console.log(`Backend: ${label}`);
  if (label === "local_store") {
    console.log("  Sin variables de Upstash/KV: es el archivo .turbonos-cache/history.json, no producción.");
  }
}

function isIsoDate(v: string): boolean {
  const t = Date.parse(`${v}T12:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === v;
}

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": "TURBONOS/1.0" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function fetchFeeds(): Promise<{
  bondSeriesByTicker: Record<string, HistoricalPricePoint[]>;
  embiSeries: EmbiPoint[];
}> {
  const failed = (source: string, reason: unknown) =>
    console.warn(`aviso: ${source} sin datos (${reason instanceof Error ? reason.message : String(reason)}).`);

  let embiSeries: EmbiPoint[] = [];
  try {
    embiSeries = parseEmbiHistory(
      await fetchJson("https://api.argentinadatos.com/v1/finanzas/indices/riesgo-pais")
    );
    if (embiSeries.length === 0) failed("EMBI", "respuesta vacía");
  } catch (err) {
    failed("EMBI", err);
  }

  const bondSeriesByTicker: Record<string, HistoricalPricePoint[]> = {};
  // Lotes de 5 para no chocar con el límite de consultas de Data912
  for (let i = 0; i < BACKFILL_FEED_TICKERS.length; i += 5) {
    await Promise.all(
      BACKFILL_FEED_TICKERS.slice(i, i + 5).map(async (tk) => {
        try {
          const points = parseData912History(await fetchJson(`https://data912.com/historical/bonds/${tk}`));
          if (points.length > 0) bondSeriesByTicker[tk] = points;
          else failed(tk, "respuesta vacía");
        } catch (err) {
          failed(tk, err);
        }
      })
    );
  }
  return { bondSeriesByTicker, embiSeries };
}

/** CER oficial para TX28 y DICP. `error` indica por qué no hay serie. */
async function fetchCer(
  catalog: BondCatalogItem[],
  today: string
): Promise<{ cerSeries: DailySeriesPoint[]; error: string | null }> {
  const range = cerHistoryWindow(catalog, today);
  if (range === null) return { cerSeries: [], error: "TX28 y DICP no tienen flujos en el catálogo" };
  try {
    const cerSeries = await fetchCerHistory(range.desde, range.hasta);
    return { cerSeries, error: cerSeries.length === 0 ? "respuesta vacía" : null };
  } catch (err) {
    return { cerSeries: [], error: err instanceof Error ? err.message : String(err) };
  }
}

/** Ruedas de TX28 y DICP reconstruidas, cuántas ya estaban guardadas y avisos si faltan. */
function printCerSummary(
  snapshots: DailyMarketSnapshot[],
  stored: DailyMarketSnapshot[],
  cerError: string | null
): void {
  console.log("\nPar CER (TIR real, CER oficial del BCRA serie 30):");
  if (cerError !== null) console.warn(`  AVISO: falló el CER del BCRA (${cerError}).`);
  const missing: string[] = [];
  for (const tk of CER_PAIR_TICKERS) {
    const withYield = (list: DailyMarketSnapshot[]) =>
      list.filter((s) => (s.bonds[tk]?.yieldPct ?? null) !== null).map((s) => s.date);
    const rebuilt = withYield(snapshots);
    const already = new Set(withYield(stored));
    if (rebuilt.length === 0) missing.push(tk);
    const range = rebuilt.length > 0 ? ` (${rebuilt[0]} → ${rebuilt[rebuilt.length - 1]})` : "";
    const kept = rebuilt.filter((d) => already.has(d)).length;
    console.log(`  ${tk}: ${rebuilt.length} ruedas reconstruidas${range} · ${kept} ya guardadas, no se pisan`);
  }
  if (missing.length > 0) {
    console.warn(
      `  AVISO: sin TIR reales de ${missing.join(" y ")}. Volvé a correr antes de sacar flujos del catálogo.`
    );
  }
}

async function runStatus(): Promise<number> {
  printBackend();
  const stored = await readStoredSnapshots();
  if (!stored.readOk) {
    console.error("No se pudo leer el histórico guardado.");
    return 1;
  }
  try {
    const corporate = await readCorporateSnapshotDates();
    const range = corporate.length > 0 ? ` (${corporate[0]} → ${corporate[corporate.length - 1]})` : "";
    console.log(`Ruedas con ONs guardadas: ${corporate.length}${range}`);
  } catch (err) {
    console.warn(`aviso: no se pudieron leer las ONs guardadas (${err instanceof Error ? err.message : String(err)}).`);
  }
  const c = summarizeHistoryCoverage(stored.snapshots);
  console.log(`Snapshots guardados: ${c.count}`);
  if (c.count === 0) return 0;
  console.log(`Rango: ${c.dateMin} → ${c.dateMax}`);
  const gaps = c.missingBusinessDays;
  const shown = gaps.slice(-15);
  console.log(
    gaps.length === 0
      ? "Huecos hábiles: ninguno"
      : `Huecos hábiles: ${gaps.length}${gaps.length > shown.length ? " (últimos 15)" : ""}: ${shown.join(", ")}`
  );
  return 0;
}

async function fetchUstHistory(fromYear: number, toYear: number): Promise<UstCurve[]> {
  const years = Array.from({ length: toYear - fromYear + 1 }, (_, i) => fromYear + i);
  const perYear = await Promise.all(
    years.map(async (year) => {
      try {
        const res = await fetch(buildTreasuryCsvUrl(year), { signal: AbortSignal.timeout(20_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return parseTreasuryCurves(await res.text());
      } catch (err) {
        console.warn(`aviso: curva del Tesoro ${year} sin datos (${err instanceof Error ? err.message : String(err)}).`);
        return [];
      }
    })
  );
  return perYear.flat();
}

/** ONs con los cierres diarios bajados de IOL. Los días que ya guardó el cron, con puntas, no se tocan. */
async function backfillCorporates(file: string, today: string, write: boolean): Promise<number> {
  const series = JSON.parse(fs.readFileSync(path.resolve(file), "utf8").replace(/^\uFEFF/, "")) as Array<{
    ticker: string;
    bars: IolBar[];
  }>;
  const oldest = Math.min(...series.flatMap((s) => (s.bars?.[0] ? [s.bars[0].timestamp] : [])));
  if (!Number.isFinite(oldest)) {
    console.error("El archivo de ONs no trae precios.");
    return 1;
  }
  const ustCurves = await fetchUstHistory(new Date(oldest * 1000).getUTCFullYear(), Number(today.slice(0, 4)));
  const history = buildCorporateHistoryFromIol({ series, ustCurves, beforeISO: today });
  const stored = new Set(await readCorporateSnapshotDates());
  const missing = history.filter((s) => !stored.has(s.date));
  const entries = history.flatMap((s) => Object.values(s.species));
  console.log(`\nONs: ${history.length} ruedas (${history[0]?.date} → ${history.at(-1)?.date}), ${missing.length} sin guardar`);
  console.log(`  Precios: ${entries.length} · con TIR: ${entries.filter((e) => e.teaPct !== undefined).length}`);
  if (!write) return 0;
  const saved = await writeCorporateSnapshots(missing);
  if (!saved.persisted) {
    console.error(`Falló la escritura de las ONs: ${saved.error ?? "error desconocido"}. Se puede volver a correr.`);
    return 1;
  }
  console.log(`  Guardadas ${missing.length} ruedas de ONs${saved.totalDays !== null ? ` (total: ${saved.totalDays})` : ""}.`);
  return 0;
}

async function runBackfill(args: ParsedArgs): Promise<number> {
  // Ante --write y --dry-run juntos gana la opción que no escribe.
  const write = hasFlag(args, "write") && !hasFlag(args, "dry-run");
  const from = flagString(args, "from");
  if (hasFlag(args, "from") && (from === undefined || !isIsoDate(from))) {
    console.error("--from tiene que ser una fecha válida YYYY-MM-DD.");
    return 2;
  }

  const onsFile = flagString(args, "ons");
  if (hasFlag(args, "ons") && (onsFile === undefined || !fs.existsSync(path.resolve(onsFile)))) {
    console.error("--ons necesita la ruta del archivo con los precios de IOL.");
    return 2;
  }

  printBackend();
  if (write && backendLabel() === "local_store" && !hasFlag(args, "allow-local")) {
    console.error(
      "No se escribe: faltan UPSTASH_REDIS_REST_URL/TOKEN (o KV_REST_API_URL/TOKEN). " +
        "Para escribir en el archivo local a propósito, agregá --allow-local."
    );
    return 2;
  }

  console.log("Consultando Data912, argentinadatos.com y BCRA…");
  const catalog = (readJsonFile(path.join(DATA_DIR, "bonds_catalog.json")) as { bonds: BondCatalogItem[] }).bonds;
  const today = todayBuenosAires();
  const [{ bondSeriesByTicker, embiSeries }, { cerSeries, error: cerError }] = await Promise.all([
    fetchFeeds(),
    fetchCer(catalog, today),
  ]);
  const { snapshots, stats } = buildHistoricalSnapshotsFromFeeds({
    bondSeriesByTicker,
    embiSeries,
    cerSeries,
    catalog,
    referenceDate: today,
    ...(from !== undefined ? { minDate: from } : {}),
  });
  if (snapshots.length === 0) {
    console.error("Sin ruedas para reconstruir (¿hay salida a internet?): no se escribe nada.");
    return 1;
  }

  const stored = await readStoredSnapshots();
  if (!stored.readOk) {
    console.error("No se pudo leer el histórico guardado: no se escribe nada para no pisarlo.");
    return 1;
  }
  const plan = planSnapshotUpserts(stored.snapshots, snapshots, "FILL_MISSING_ONLY");

  console.log(`\nRuedas reconstruidas: ${stats.totalDates} (${stats.dateMin} → ${stats.dateMax})`);
  console.log(
    `  Nuevas: ${plan.newDates.length} · ya guardadas a completar: ${plan.updatedDates.length} · ya guardadas sin cambios: ${plan.unchangedDates.length}`
  );
  console.log(
    `MEP: ${stats.mepCount} · CCL: ${stats.cclCount} · EMBI: ${stats.embiCount} · ruedas con MEP/CCL descartado por absurdo: ${stats.skippedOutliers}\n`
  );
  printTable(Object.entries(stats.yieldsByTicker).map(([tk, n]) => ({ Bono: tk, "TIR válidas": n })));

  printCerSummary(snapshots, stored.snapshots, cerError);

  if (onsFile !== undefined) {
    const code = await backfillCorporates(onsFile, today, write);
    if (code !== 0) return code;
  }

  if (!write) {
    console.log("\nSimulación (--dry-run): no se escribió nada. Para guardar, corré con --write.");
    return 0;
  }

  const saved = await upsertDailySnapshotsBatch(snapshots, "FILL_MISSING_ONLY");
  if (!saved.persisted) {
    console.error(
      `\nFalló la escritura tras guardar ${saved.written} ruedas: ${saved.error ?? "error desconocido"}. Se puede volver a correr.`
    );
    return 1;
  }
  console.log(
    `\nGuardadas ${saved.written} ruedas en ${backendLabel()}` +
      (saved.totalDays !== null ? ` (total: ${saved.totalDays}).` : ".")
  );
  return 0;
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  const unknown = [...args.flags.keys()].filter((f) => !KNOWN_FLAGS.has(f));
  if (unknown.length > 0 || args.positionals.length > 0) {
    console.error(`Opción desconocida: ${[...unknown.map((f) => `--${f}`), ...args.positionals].join(", ")}\n${USAGE}`);
    return 2;
  }
  loadLocalEnv();
  return hasFlag(args, "status") ? runStatus() : runBackfill(args);
}

main().then(
  (code) => {
    // exitCode en lugar de process.exit(): ver la nota de scripts/update-rem.ts (Windows).
    process.exitCode = code;
  },
  (e: unknown) => {
    console.error(String(e instanceof Error ? e.message : e));
    process.exitCode = 1;
  }
);
