/**
 * Actualización y vigencia de src/data/rem_defaults.json.
 *
 *   npm run rem:update -- --anchors-only [--dry-run]
 *   npm run rem:update -- --from <rem.json|rem.csv> [--as-of YYYY-MM-DD] [--offline] [--dry-run]
 *   npm run rem:check  [-- --max-days 40] [--date YYYY-MM-DD]
 *
 * Unidades: todo en % (2.5 = 2,5%). La lógica vive en src/lib/remUpdater.ts.
 */
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_REM_FRESHNESS,
  checkRemFreshness,
  mergeRemDefaults,
  parseRemInput,
  serializeRemDefaults,
  type RemAnchorUpdate,
} from "@/lib/remUpdater";
import { lastPointOnOrBefore } from "@/lib/bcraSeries";
import type { RemDefaults } from "@/types/turbonos";
import {
  BCRA_SERIES,
  DATA_DIR,
  fetchBcraSeriesCli,
  flagString,
  hasFlag,
  parseArgs,
  printTable,
  readJsonFile,
  shiftDays,
  todayBuenosAires,
  writeTextFile,
  type ParsedArgs,
} from "./cliUtils";

const REM_FILE = path.join(DATA_DIR, "rem_defaults.json");

async function fetchAnchors(today: string): Promise<RemAnchorUpdate> {
  const anchors: RemAnchorUpdate = {};
  const jobs = [
    { key: "cer" as const, id: BCRA_SERIES.CER, desde: shiftDays(today, -45) },
    { key: "tamar" as const, id: BCRA_SERIES.TAMAR_TNA, desde: shiftDays(today, -20) },
    { key: "a3500" as const, id: BCRA_SERIES.A3500, desde: shiftDays(today, -20) },
  ];
  const results = await Promise.allSettled(jobs.map((j) => fetchBcraSeriesCli(j.id, j.desde, today)));
  results.forEach((r, i) => {
    const j = jobs[i];
    if (r.status === "rejected") {
      console.error(`BCRA serie ${j.id}: ${String(r.reason)}`);
      return;
    }
    const p = lastPointOnOrBefore(r.value, today);
    if (p) anchors[j.key] = { value: p.value, date: p.date };
    else console.error(`BCRA serie ${j.id}: sin datos hasta ${today}.`);
  });
  return anchors;
}

function printDiff(rows: Array<{ field: string; before: string | number | null; after: string | number | null }>): void {
  if (rows.length === 0) {
    console.log("Sin cambios.");
    return;
  }
  printTable(rows.map((r) => ({ Campo: r.field, Antes: r.before, Después: r.after })));
}

async function runUpdate(args: ParsedArgs): Promise<number> {
  const today = flagString(args, "date") ?? todayBuenosAires();
  const dryRun = hasFlag(args, "dry-run");
  const current = readJsonFile(REM_FILE) as RemDefaults;
  const from = flagString(args, "from");

  let anchors: RemAnchorUpdate | undefined;
  if (hasFlag(args, "anchors-only") || (from && !hasFlag(args, "offline"))) {
    console.log("Consultando BCRA API v4.0 (series 30, 44 y 5)…");
    anchors = await fetchAnchors(today);
    if (!anchors.cer && !anchors.a3500 && !anchors.tamar) {
      anchors = undefined;
      if (hasFlag(args, "anchors-only")) {
        console.error("Sin datos válidos del BCRA: no se escribe nada.");
        return 1;
      }
      console.warn("Sin anclas del BCRA: se importa solo el sendero (como con --offline).");
    }
  }

  let update: Parameters<typeof mergeRemDefaults>[1];
  if (from) {
    const text = fs.readFileSync(path.resolve(from), "utf8");
    const format = from.toLowerCase().endsWith(".csv") ? "csv" : "json";
    const fxAnchor = anchors?.a3500?.value ?? current.fxA3500Current;
    const parsed = parseRemInput(text, format, fxAnchor);
    if (!parsed.ok) {
      console.error("El REM no es válido:");
      for (const e of parsed.errors) console.error(`  · ${e}`);
      return 1;
    }
    for (const w of parsed.path.warnings) console.log(`aviso: ${w}`);
    const asOf = flagString(args, "as-of") ?? parsed.path.asOfDate ?? today;
    update = { asOfDate: asOf, path: parsed.path, ...(anchors ? { anchors } : {}) };
  } else if (hasFlag(args, "anchors-only") && anchors) {
    update = { asOfDate: anchors.cer?.date ?? anchors.a3500?.date ?? today, anchors };
  } else {
    console.error("Uso: update-rem --anchors-only | --from <archivo> [--as-of] [--offline] [--dry-run] | --check-freshness [--max-days N]");
    return 2;
  }

  const merged = mergeRemDefaults(current, update);
  if (!merged.ok) {
    console.error("No se pudo actualizar:");
    for (const e of merged.errors) console.error(`  · ${e}`);
    return 1;
  }
  console.log("\nAntes vs Después:");
  printDiff(merged.diffSummary);
  for (const n of merged.notes) console.log(`nota: ${n}`);
  if (dryRun) {
    console.log("\n--dry-run: no se escribió rem_defaults.json.");
    return 0;
  }
  writeTextFile(REM_FILE, serializeRemDefaults(merged.nextRem));
  console.log(`\nEscrito ${path.relative(process.cwd(), REM_FILE)}.`);
  return 0;
}

function runCheck(args: ParsedArgs): number {
  const today = flagString(args, "date") ?? todayBuenosAires();
  const maxDaysRaw = flagString(args, "max-days");
  const maxDays = maxDaysRaw !== undefined ? Number(maxDaysRaw) : DEFAULT_REM_FRESHNESS.staleDays;
  if (!(Number.isInteger(maxDays) && maxDays > 0)) {
    console.error("--max-days tiene que ser un entero positivo.");
    return 2;
  }
  const rem = readJsonFile(REM_FILE) as RemDefaults;
  const f = checkRemFreshness(rem, today);
  const stale = f.ageDays > maxDays;
  console.log(
    `REM con corte ${f.asOfDate}: ${f.ageDays} días al ${today} · estado ${f.status} · umbral ${maxDays} días → ${stale ? "VENCIDO" : "vigente"}.`
  );
  if (stale) console.error("Actualizalo con: npm run rem:update -- --from <rem.csv> (ver scripts/update-rem.ts).");
  return stale ? 1 : 0;
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if (hasFlag(args, "check-freshness")) return runCheck(args);
  return runUpdate(args);
}

main().then(
  (code) => {
    // exitCode en lugar de process.exit(): en Windows (Node 24) cortar el proceso con
    // sockets keep-alive de fetch abiertos dispara un assert de libuv y sale con 127.
    process.exitCode = code;
  },
  (e: unknown) => {
    console.error(String(e instanceof Error ? e.message : e));
    process.exitCode = 1;
  }
);
