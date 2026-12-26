/**
 * Actualización de src/data/credit/issuer_financials.json: balances trimestrales de los emisores de ONs.
 *
 *   npm run issuers:update [-- --dry-run] [--issuer "Tecpetrol"] [--cache carpeta]
 *
 * Correrlo después de cada cierre: hasta 42 días tras el trimestre y 70 tras el año. Baja de la CNV la lista
 * de presentaciones y las planillas de cada balance; con --cache guarda las planillas para no volver a pedirlas.
 * El A3500 sale del BCRA y el IPC, de ArgentinaDatos (INDEC).
 */
import fs from "node:fs";
import path from "node:path";
import { CREDIT_ISSUERS } from "@/data/credit/issuers";
import { previousYearEnd, type IssuerFinancialsFile, type IssuerFiling } from "@/engine/issuerCredit";
import { checkAcrossQuarters, cnvFilingUrl, cnvIssuerUrl, parseCnvIssuerPage, parseCnvStatement, pickFilings, toDraftFiling, type DraftFiling } from "@/lib/cnvFilings";
import { BCRA_SERIES, DATA_DIR, fetchBcraSeriesCli, flagString, hasFlag, parseArgs, readJsonFile, todayBuenosAires, writeTextFile } from "./cliUtils";

const FILE = path.join(DATA_DIR, "credit", "issuer_financials.json");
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

  const issuers: Record<string, IssuerFiling[]> = { ...saved?.issuers };
  let failed = false;
  for (const issuer of CREDIT_ISSUERS) {
    if (only && issuer.name !== only) continue;
    try {
      const refs = pickFilings(parseCnvIssuerPage((await get(cnvIssuerUrl(issuer.cuit, FIRST_CLOSE))).toString("utf8"))).filter((r) => r.closeISO >= FIRST_CLOSE);
      if (!refs.length) throw new Error("la CNV no lista balances");
      const drafts: DraftFiling[] = [];
      for (const ref of refs) {
        const cached = cache && path.join(cache, `${ref.id}.xlsx`);
        const file = cached && fs.existsSync(cached) ? fs.readFileSync(cached) : await get(cnvFilingUrl(ref));
        if (cached && !fs.existsSync(cached)) fs.writeFileSync(cached, file);
        try {
          drafts.push(toDraftFiling(ref, parseCnvStatement(file), rates(ref.closeISO, issuer.fiscalYearEndMonth)));
        } catch (error) {
          console.log(`  ${issuer.name} ${ref.closeISO}: se descarta, ${(error as Error).message}`);
        }
      }
      if (!drafts.length) throw new Error("no se pudo leer ningún balance");
      const filings = checkAcrossQuarters(drafts, issuer.fiscalYearEndMonth);
      // La CNV puede dejar de listar un balance viejo: lo guardado no se pierde.
      const kept = (saved?.issuers[issuer.name] ?? []).filter((old) => !refs.some((r) => r.closeISO === old.closeISO));
      issuers[issuer.name] = [...kept, ...filings].sort((a, b) => a.closeISO.localeCompare(b.closeISO));
      const flagged = filings.filter((f) => f.issues).map((f) => `${f.closeISO} ${f.issues!.join(", ")}`);
      console.log(`${issuer.name}: ${filings.length} balances, hasta ${filings.at(-1)?.closeISO}${flagged.length ? ` · ${flagged.join(" · ")}` : ""}`);
    } catch (error) {
      failed = true;
      console.error(`${issuer.name}: ${(error as Error).message}. Queda lo guardado.`);
    }
  }

  const next: IssuerFinancialsFile = {
    _metadata: {
      source: "CNV, estados contables presentados por cada emisora",
      url: "https://www.cnv.gov.ar/sitioweb/empresas?seccion=buscador",
      updatedISO: today,
      fxSource: "BCRA, tipo de cambio mayorista A3500",
      ipcSource: "INDEC, IPC nacional, vía ArgentinaDatos",
    },
    ipc,
    issuers,
  };
  if (hasFlag(args, "dry-run")) console.log("Simulación: no se escribió nada.");
  else {
    // Un balance por línea: así el diff muestra qué trimestre cambió.
    const body = Object.entries(next.issuers)
      .map(([name, filings]) => `    ${JSON.stringify(name)}: [\n${filings.map((f) => `      ${JSON.stringify(f)}`).join(",\n")}\n    ]`)
      .join(",\n");
    writeTextFile(FILE, `{\n  "_metadata": ${JSON.stringify(next._metadata)},\n  "ipc": ${JSON.stringify(next.ipc)},\n  "issuers": {\n${body}\n  }\n}\n`);
    console.log(`Guardado ${path.relative(process.cwd(), FILE)}`);
  }
  if (failed) process.exitCode = 1;
}

main().catch((error) => {
  console.error((error as Error).message);
  process.exitCode = 1;
});
