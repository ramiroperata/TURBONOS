/**
 * Alta, depuración y validación de catálogos (src/data/).
 *
 *   npm run catalog:validate
 *   npm run catalog:add -- --file <spec-o-licitacion.json> [--target sovereign|provincial|corporate]
 *                          [--dry-run] [--force] [--fetch-cer] [--cut-date YYYY-MM-DD]
 *   npx tsx scripts/catalog-tool.ts prune --grace-days 30 [--date YYYY-MM-DD] [--dry-run]
 *
 * La lógica vive en src/lib/catalogBuilder.ts y src/lib/catalogValidation.ts.
 */
import path from "node:path";
import {
  archiveMatured,
  buildBondCatalogItem,
  buildCorporateBondItem,
  cerBaseDateFor,
  isCorporateBondSpec,
  isPrimaryAuctionCallLike,
  parseCatalogBondSpec,
  pruneExpiredBonds,
  serializeCatalogJson,
  serializeCorporateCatalog,
  specsFromPrimaryAuctionCall,
  upsertBondsIntoCatalog,
  upsertSimpleEntries,
  type CatalogBondSpec,
} from "@/lib/catalogBuilder";
import { validateAllCatalogs } from "@/lib/catalogValidation";
import { parsePrimaryAuctionCall } from "@/engine/primaryAuctionEngine";
import type {
  BondCatalogItem,
  BondsCatalogFile,
  CorporateBondItem,
  CorporateBondsFile,
  DailySeriesPoint,
  MaturedBondsFile,
  ProvincialBondItem,
} from "@/types/turbonos";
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

const FILES = {
  sovereign: path.join(DATA_DIR, "bonds_catalog.json"),
  provincial: path.join(DATA_DIR, "provinciales_catalog.json"),
  corporate: path.join(DATA_DIR, "corporate_bonds_catalog.json"),
  matured: path.join(DATA_DIR, "matured_bonds.json"),
};

function loadAll() {
  return {
    sovereign: readJsonFile(FILES.sovereign) as BondsCatalogFile,
    provincial: readJsonFile(FILES.provincial) as ProvincialBondItem[],
    corporate: readJsonFile(FILES.corporate) as CorporateBondsFile,
    matured: readJsonFile(FILES.matured) as MaturedBondsFile,
  };
}

function runValidate(): number {
  const all = loadAll();
  const report = validateAllCatalogs({
    sovereign: all.sovereign.bonds,
    provincial: all.provincial,
    corporate: all.corporate.bonds,
    retiredCorporate: all.corporate.retired,
    matured: all.matured,
  });
  console.log(
    `Catálogos: ${report.sovereignCount} soberanos · ${report.provincialCount} provinciales · ${report.corporateCount} ONs`
  );
  const meta = all.sovereign._metadata;
  if (meta && typeof meta.totalBonds === "number" && meta.totalBonds !== all.sovereign.bonds.length) {
    report.errors.push(`_metadata.totalBonds = ${meta.totalBonds} y hay ${all.sovereign.bonds.length} bonos.`);
  }
  if (report.errors.length === 0) {
    console.log("OK: sin problemas de integridad.");
    return 0;
  }
  console.error(`${report.errors.length} problema(s):`);
  for (const e of report.errors) console.error(`  · ${e}`);
  return 1;
}

function listFrom(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === "object" && raw !== null && "bonds" in raw && Array.isArray(raw.bonds)) return raw.bonds;
  return [raw];
}

function targetOf(args: ParsedArgs, raw: unknown): "sovereign" | "provincial" | "corporate" {
  const flag = flagString(args, "target");
  const fromFile =
    typeof raw === "object" && raw !== null && "target" in raw && typeof raw.target === "string" ? raw.target : undefined;
  const t = flag ?? fromFile ?? "sovereign";
  if (t !== "sovereign" && t !== "provincial" && t !== "corporate") throw new Error(`--target inválido: ${t}`);
  return t;
}

async function resolveCerSeries(specs: CatalogBondSpec[], fetchCer: boolean): Promise<DailySeriesPoint[] | undefined> {
  const pending = specs.filter((s) => (s.family === "CER" || s.family === "DUAL_CER_TAMAR") && s.cerBase === undefined);
  if (pending.length === 0) return undefined;
  if (!fetchCer) return undefined;
  const dates = pending.map((s) => cerBaseDateFor(s.issueDate)).sort();
  const desde = shiftDays(dates[0], -5);
  const hasta = shiftDays(dates[dates.length - 1], 5);
  console.log(`Consultando CER BCRA (serie ${BCRA_SERIES.CER}) ${desde} → ${hasta} para ${pending.map((s) => s.ticker).join(", ")}…`);
  try {
    return await fetchBcraSeriesCli(BCRA_SERIES.CER, desde, hasta);
  } catch (e) {
    console.error(`No pude consultar el CER del BCRA: ${String(e)}`);
    return [];
  }
}

async function runAdd(args: ParsedArgs): Promise<number> {
  const file = flagString(args, "file");
  if (!file) {
    console.error("Falta --file <spec-o-licitacion.json>.");
    return 2;
  }
  const dryRun = hasFlag(args, "dry-run");
  const force = hasFlag(args, "force");
  const raw = readJsonFile(path.resolve(file));
  const target = targetOf(args, raw);
  const all = loadAll();

  if (target !== "sovereign") {
    const entries = listFrom(raw) as Array<ProvincialBondItem | CorporateBondItem>;
    const others = [all.sovereign.bonds, target === "provincial" ? all.corporate.bonds : all.provincial];
    if (target === "provincial") {
      const res = upsertSimpleEntries(all.provincial, entries as ProvincialBondItem[], { force, otherCatalogs: others });
      return finishSimple(res, dryRun, () => writeTextFile(FILES.provincial, serializeCatalogJson(res.entries)));
    }
    const corporate: CorporateBondItem[] = [];
    const specErrors: string[] = [];
    for (const entry of entries as CorporateBondItem[]) {
      if (!isCorporateBondSpec(entry)) {
        corporate.push(entry);
        continue;
      }
      const built = buildCorporateBondItem(entry);
      if (!built.ok) {
        specErrors.push(...built.errors);
        continue;
      }
      corporate.push(built.item);
      const flows = built.item.cashflows ?? [];
      console.log(`${built.item.ticker} · ${built.item.issuer} · ${flows.length} flujos, residual ${built.item.residualPct}`);
    }
    if (specErrors.length > 0) {
      console.error(`No se escribe nada: ${specErrors.length} error(es).`);
      for (const e of specErrors) console.error(`  · ${e}`);
      return 1;
    }
    const res = upsertSimpleEntries(all.corporate.bonds, corporate, { force, otherCatalogs: others });
    return finishSimple(res, dryRun, () =>
      writeTextFile(FILES.corporate, serializeCorporateCatalog({ ...all.corporate, bonds: res.entries }))
    );
  }

  let specs: CatalogBondSpec[] = [];
  const errors: string[] = [];
  if (isPrimaryAuctionCallLike(raw)) {
    const parsed = parsePrimaryAuctionCall(raw, { catalog: all.sovereign.bonds });
    if (!parsed.ok) {
      console.error("El llamado de licitación no es válido:");
      for (const e of parsed.errors) console.error(`  · ${e}`);
      return 1;
    }
    specs = specsFromPrimaryAuctionCall(parsed.call);
    const reopenings = parsed.call.items.length - specs.length;
    console.log(`Llamado "${parsed.call.title}": ${specs.length} emisión(es) nueva(s), ${reopenings} reapertura(s) ignorada(s).`);
  } else {
    for (const item of listFrom(raw)) {
      const r = parseCatalogBondSpec(item);
      if (r.ok) specs.push(r.spec);
      else errors.push(r.error);
    }
  }

  const cerSeries = await resolveCerSeries(specs, hasFlag(args, "fetch-cer"));
  const built: BondCatalogItem[] = [];
  for (const spec of specs) {
    const r = buildBondCatalogItem(spec, cerSeries ? { cerSeries } : {});
    if (!r.ok) {
      errors.push(...r.errors);
      continue;
    }
    built.push(r.bond);
    console.log(`\n${r.bond.ticker} · ${r.bond.type} · ${r.bond.name}`);
    printTable(
      r.bond.cashflows.map((cf, i) => ({
        "Fecha contractual": cf.date,
        "Pago (Following)": r.paymentDates[i].payment,
        Renta: cf.interest ?? cf.realInterest ?? cf.usdInterest ?? null,
        Amortización: cf.amortization ?? cf.realAmortization ?? cf.usdAmortization ?? cf.usdAmount ?? null,
      }))
    );
    for (const w of r.warnings) console.log(`  aviso: ${w}`);
  }

  if (errors.length > 0) {
    console.error(`\nNo se escribe nada: ${errors.length} error(es).`);
    for (const e of errors) console.error(`  · ${e}`);
    return 1;
  }

  const res = upsertBondsIntoCatalog(all.sovereign, built, { force, cutDate: flagString(args, "cut-date") });
  console.log(`\nAltas: ${res.added.join(", ") || "—"} · Reemplazos: ${res.updated.join(", ") || "—"} · Salteados: ${res.skipped.join(", ") || "—"}`);
  for (const m of res.messages) console.log(`  · ${m}`);
  if (res.skipped.length > 0 && res.added.length === 0 && res.updated.length === 0) return 1;
  const check = validateAllCatalogs({ sovereign: res.catalog.bonds, provincial: all.provincial, corporate: all.corporate.bonds, retiredCorporate: all.corporate.retired, matured: all.matured });
  if (check.errors.length > 0) {
    console.error("El catálogo resultante no pasa la validación:");
    for (const e of check.errors) console.error(`  · ${e}`);
    return 1;
  }
  if (dryRun) {
    console.log("--dry-run: no se escribió bonds_catalog.json.");
    return 0;
  }
  writeTextFile(FILES.sovereign, serializeCatalogJson(res.catalog));
  console.log(`Escrito ${path.relative(process.cwd(), FILES.sovereign)} (${res.catalog.bonds.length} bonos).`);
  return res.skipped.length > 0 ? 1 : 0;
}

function finishSimple(
  res: { added: string[]; updated: string[]; skipped: string[]; messages: string[] },
  dryRun: boolean,
  write: () => void
): number {
  console.log(`Altas: ${res.added.join(", ") || "—"} · Reemplazos: ${res.updated.join(", ") || "—"} · Salteados: ${res.skipped.join(", ") || "—"}`);
  for (const m of res.messages) console.log(`  · ${m}`);
  if (res.added.length === 0 && res.updated.length === 0) return res.skipped.length > 0 ? 1 : 0;
  if (dryRun) {
    console.log("--dry-run: no se escribió nada.");
    return 0;
  }
  write();
  console.log("Catálogo actualizado.");
  return res.skipped.length > 0 ? 1 : 0;
}

function runPrune(args: ParsedArgs): number {
  const grace = Number(flagString(args, "grace-days") ?? "30");
  if (!(Number.isInteger(grace) && grace >= 0)) {
    console.error("--grace-days tiene que ser un entero ≥ 0.");
    return 2;
  }
  const date = flagString(args, "date") ?? todayBuenosAires();
  const all = loadAll();
  const res = pruneExpiredBonds(all.sovereign, date, grace);
  console.log(`Referencia ${date}, gracia ${grace} días: ${res.pruned.length} bono(s) para sacar${res.pruned.length ? `: ${res.pruned.map((b) => b.ticker).join(", ")}` : "."}`);
  if (res.pruned.length === 0 || hasFlag(args, "dry-run")) {
    if (res.pruned.length > 0) console.log("--dry-run: no se escribió bonds_catalog.json.");
    return 0;
  }
  // Primero los vencidos: si algo falla en el medio, un bono repetido lo marca catalog:validate; uno perdido, no.
  writeTextFile(FILES.matured, serializeCatalogJson(archiveMatured(all.matured, res.pruned)));
  writeTextFile(FILES.sovereign, serializeCatalogJson(res.catalog));
  console.log(`Escrito ${path.relative(process.cwd(), FILES.sovereign)} (${res.catalog.bonds.length} bonos). Los que salieron quedaron en ${path.relative(process.cwd(), FILES.matured)}.`);
  return 0;
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args.positionals[0];
  if (cmd === "validate") return runValidate();
  if (cmd === "add") return runAdd(args);
  if (cmd === "prune") return runPrune(args);
  console.error("Uso: catalog-tool <validate | add --file f [--target t] [--dry-run] [--force] [--fetch-cer] | prune --grace-days N [--dry-run]>");
  return 2;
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
