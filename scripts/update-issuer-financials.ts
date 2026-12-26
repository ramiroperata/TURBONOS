/**
 * Balances trimestrales de los emisores de ONs y de las empresas que cotizan como acción, en una sola pasada:
 *
 *   src/data/credit/issuer_financials.json    emisores de ONs
 *   src/data/equity/equity_financials.json    empresas sin ONs y, de todas las que cotizan, lo que suma la acción
 *
 *   npm run issuers:update [-- --dry-run] [--issuer "Tecpetrol"] [--cache carpeta]
 *
 * Correrlo después de cada cierre: hasta 42 días tras el trimestre y 70 tras el año. Baja de la CNV la lista
 * de presentaciones y las planillas de cada balance; con --cache guarda las planillas para no volver a pedirlas.
 * El A3500 sale del BCRA y el IPC, de ArgentinaDatos (INDEC). Lo que la planilla trae mal se lee del balance en PDF
 * y se carga en src/data/credit/balance_readings.json: el script avisa qué falta leer en cada balance nuevo.
 */
import fs from "node:fs";
import path from "node:path";
import { COMPANIES, CREDIT_ISSUERS, EQUITY_ONLY_ISSUERS } from "@/data/credit/issuers";
import type { EquityFiling } from "@/engine/equity/fundamentals";
import { previousYearEnd, type IssuerFinancialsFile, type IssuerFiling } from "@/engine/issuerCredit";
import {
  checkAcrossQuarters,
  cnvFilingUrl,
  cnvIssuerUrl,
  pairSeparateFilings,
  parseCnvIssuerPage,
  parseCnvStatement,
  pickFilings,
  toDraftFiling,
  toEquityFiling,
  type CnvFilingRef,
  type DraftFiling,
} from "@/lib/cnvFilings";
import { applyCorrections, manualFilings } from "@/lib/balanceReadings";
import { STOCK_LISTINGS } from "@/lib/equity/catalog";
import type { EquityFinancialsFile } from "@/lib/equity/fundamentals";
import { BCRA_SERIES, DATA_DIR, fetchBcraSeriesCli, flagString, hasFlag, parseArgs, readJsonFile, todayBuenosAires, writeTextFile } from "./cliUtils";

const FILE = path.join(DATA_DIR, "credit", "issuer_financials.json");
const EQUITY_FILE = path.join(DATA_DIR, "equity", "equity_financials.json");
/** Con dos años y medio de balances alcanza para comparar los 12 meses de cada trimestre con el año anterior. */
const FIRST_CLOSE = "2023-09-30";
const FX_FROM = "2022-07-01";
const IPC_URL = "https://api.argentinadatos.com/v1/finanzas/indices/inflacion";
const PAUSE_MS = 400;

let lastRequest = 0;
async function get(url: string): Promise<Buffer> {
  for (let attempt = 1; ; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, lastRequest + PAUSE_MS - Date.now())));
    lastRequest = Date.now();
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(45_000) });
      if (!res.ok) throw new Error(`error ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (error) {
      if (attempt === 3) throw new Error(`${url}: ${(error as Error).message}`);
    }
  }
}

async function fetchIpc(): Promise<Record<string, number>> {
  const rows = JSON.parse((await get(IPC_URL)).toString("utf8")) as Array<{ fecha: string; valor: number }>;
  const index: Record<string, number> = {};
  let level = 100;
  for (const { fecha, valor } of rows.filter((r) => r.fecha >= FX_FROM).sort((a, b) => a.fecha.localeCompare(b.fecha))) {
    if (Object.keys(index).length) level *= 1 + valor / 100;
    index[fecha.slice(0, 7)] = Math.round(level * 100) / 100;
  }
  return index;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cache = flagString(args, "cache");
  const only = flagString(args, "issuer");
  const today = todayBuenosAires();
  const saved = (fs.existsSync(FILE) ? readJsonFile(FILE) : null) as IssuerFinancialsFile | null;

  const fx: Array<{ date: string; value: number }> = [];
  for (let year = Number(FX_FROM.slice(0, 4)); year <= Number(today.slice(0, 4)); year++)
    fx.push(...(await fetchBcraSeriesCli(BCRA_SERIES.A3500, `${year}-01-01`, `${year}-12-31`)));
  const ipc = await fetchIpc();
  const rates = (closeISO: string, fiscalYearEndMonth: number) => {
    const start = previousYearEnd(closeISO, fiscalYearEndMonth);
    const period = fx.filter((p) => p.date > start && p.date <= closeISO);
    if (!period.length) throw new Error(`sin A3500 para ${closeISO}`);
    const round = (v: number) => Math.round(v * 100) / 100;
    return { fxClose: round(period.at(-1)!.value), fxAverage: round(period.reduce((sum, p) => sum + p.value, 0) / period.length) };
  };

  const savedEquity = (fs.existsSync(EQUITY_FILE) ? readJsonFile(EQUITY_FILE) : null) as EquityFinancialsFile | null;
  const issuers: Record<string, IssuerFiling[]> = { ...saved?.issuers };
  const filingsOnlyEquity: Record<string, IssuerFiling[]> = { ...savedEquity?.filings };
  const equity: Record<string, EquityFiling[]> = { ...savedEquity?.equity };
  const listedCuits = new Set(STOCK_LISTINGS.map((s) => s.cuit));
  const onlyEquity = new Set(EQUITY_ONLY_ISSUERS);

  const download = async (ref: CnvFilingRef): Promise<Buffer> => {
    const cached = cache && path.join(cache, `${ref.id}.xlsx`);
    const file = cached && fs.existsSync(cached) ? fs.readFileSync(cached) : await get(cnvFilingUrl(ref));
    if (cached && !fs.existsSync(cached)) fs.writeFileSync(cached, file);
    return file;
  };
  /** La CNV puede dejar de listar un balance viejo: lo guardado no se pierde. */
  const merge = <T extends { closeISO: string }>(old: readonly T[] = [], next: readonly T[]): T[] =>
    [...old.filter((o) => !next.some((n) => n.closeISO === o.closeISO)), ...next].sort((a, b) => a.closeISO.localeCompare(b.closeISO));

  let failed = false;
  for (const issuer of COMPANIES) {
    if (only && issuer.name !== only) continue;
    const isListed = onlyEquity.has(issuer) || listedCuits.has(issuer.cuit);
    try {
      const refs = parseCnvIssuerPage((await get(cnvIssuerUrl(issuer.cuit, FIRST_CLOSE))).toString("utf8"));
      const picked = pickFilings(refs).filter((r) => r.closeISO >= FIRST_CLOSE);
      if (!picked.length) throw new Error("la CNV no lista balances");
      const separates = pairSeparateFilings(refs, picked);
      const drafts: DraftFiling[] = [];
      const extras: EquityFiling[] = [];
      for (const ref of picked) {
        const fx = rates(ref.closeISO, issuer.fiscalYearEndMonth);
        try {
          const statement = parseCnvStatement(await download(ref));
          drafts.push(toDraftFiling(ref, statement, fx));
          if (!isListed) continue;
          const separateRef = separates.get(ref.id);
          let separate = null;
          try {
            if (separateRef) separate = { ref: separateRef, statement: parseCnvStatement(await download(separateRef)) };
          } catch (error) {
            console.log(`  ${issuer.name} ${ref.closeISO}: sin el individual, ${(error as Error).message}`);
          }
          extras.push(toEquityFiling(ref, statement, separate, fx.fxClose));
        } catch (error) {
          console.log(`  ${issuer.name} ${ref.closeISO}: se descarta, ${(error as Error).message}`);
        }
      }
      if (!drafts.length) throw new Error("no se pudo leer ningún balance");
      for (const manual of manualFilings(issuer.name, (closeISO) => rates(closeISO, issuer.fiscalYearEndMonth))) {
        if (drafts.some((d) => d.closeISO === manual.draft.closeISO)) {
          console.log(`  ${issuer.name} ${manual.draft.closeISO}: la CNV ya publicó la planilla. Sacarlo de balance_readings.json.`);
          continue;
        }
        drafts.push(manual.draft);
        if (isListed) extras.push(manual.extra);
      }
      const corrected = applyCorrections(issuer.name, drafts, extras);
      for (const line of corrected.stale) console.log(`  ${issuer.name} ${line}. Volver a leer el balance.`);
      for (const line of corrected.missing) console.log(`  ${issuer.name} ${line}: falta leerlo del balance y cargarlo en balance_readings.json.`);
      const filings = checkAcrossQuarters(corrected.drafts, issuer.fiscalYearEndMonth);
      const target = onlyEquity.has(issuer) ? filingsOnlyEquity : issuers;
      target[issuer.name] = merge(target[issuer.name], filings);
      if (isListed) equity[issuer.name] = merge(equity[issuer.name], corrected.extras);
      const flagged = filings.filter((f) => f.issues).map((f) => `${f.closeISO} ${f.issues!.join(", ")}`);
      const noOwners = corrected.extras.filter((e) => e.netIncomeOwners === null || e.minorityInterest === null).map((e) => e.closeISO);
      console.log(
        `${issuer.name}: ${filings.length} balances, hasta ${filings.at(-1)?.closeISO}` +
          (flagged.length ? ` · ${flagged.join(" · ")}` : "") +
          (noOwners.length ? ` · sin separar terceros: ${noOwners.join(", ")}` : "")
      );
    } catch (error) {
      failed = true;
      console.error(`${issuer.name}: ${(error as Error).message}. Queda lo guardado.`);
    }
  }

  const metadata = {
    source: "CNV, estados contables presentados por cada emisora",
    url: "https://www.cnv.gov.ar/sitioweb/empresas?seccion=buscador",
    updatedISO: today,
    fxSource: "BCRA, tipo de cambio mayorista A3500",
    ipcSource: "INDEC, IPC nacional, vía ArgentinaDatos",
  };
  if (hasFlag(args, "dry-run")) console.log("Simulación: no se escribió nada.");
  else {
    // Un balance por línea: así el diff muestra qué trimestre cambió.
    const byName = (data: Record<string, unknown[]>, order: readonly { name: string }[]) =>
      order
        .filter(({ name }) => data[name])
        .map(({ name }) => `    ${JSON.stringify(name)}: [\n${data[name].map((f) => `      ${JSON.stringify(f)}`).join(",\n")}\n    ]`)
        .join(",\n");
    const save = (file: string, sections: string[]) => {
      writeTextFile(file, `{\n  "_metadata": ${JSON.stringify(metadata)},\n${sections.join(",\n")}\n}\n`);
      console.log(`Guardado ${path.relative(process.cwd(), file)}`);
    };
    save(FILE, [`  "ipc": ${JSON.stringify(ipc)}`, `  "issuers": {\n${byName(issuers, CREDIT_ISSUERS)}\n  }`]);
    save(EQUITY_FILE, [`  "filings": {\n${byName(filingsOnlyEquity, EQUITY_ONLY_ISSUERS)}\n  }`, `  "equity": {\n${byName(equity, COMPANIES)}\n  }`]);
  }
  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  console.error((error as Error).message);
  process.exitCode = 1;
});
