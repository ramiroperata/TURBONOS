/**
 * Copia de la historia guardada en Redis a una carpeta, y su restauración.
 *
 *   npm run history:export -- --dir ../turbonos-historia                 # lee Redis y completa la carpeta
 *   npm run history:restore -- --dir ../turbonos-historia                # simula: no escribe nada
 *   npm run history:restore -- --dir ../turbonos-historia --write        # completa lo que falte en Redis
 *   npm run history:restore -- --dir ... --write --overwrite             # además pisa lo que sea distinto
 *
 * La carpeta es un repositorio PRIVADO: no puede estar adentro de este, que es público. El origen o destino sale
 * de KV_REST_API_* / UPSTASH_REDIS_REST_* (del entorno o de .env.local). Para exportar alcanza el token de solo
 * lectura. `export` termina con 1 si algo necesita atención, con la copia ya escrita.
 */
import fs from "node:fs";
import path from "node:path";
import { exportHistory, restoreHistory } from "@/lib/historyArchive";
import { getKvConfig } from "@/lib/kvRest";
import { flagString, hasFlag, parseArgs, printTable, todayBuenosAires } from "./cliUtils";

const KNOWN_FLAGS = new Set(["dir", "write", "overwrite"]);

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  const [action, ...extra] = args.positionals;
  const dirFlag = flagString(args, "dir");
  const unknown = [...args.flags.keys()].filter((f) => !KNOWN_FLAGS.has(f));
  if ((action !== "export" && action !== "restore") || extra.length > 0 || unknown.length > 0 || dirFlag === undefined) {
    console.error("Uso: history-archive export --dir <carpeta> | restore --dir <carpeta> [--write] [--overwrite]");
    return 2;
  }
  const dir = path.resolve(dirFlag);
  const inside = path.relative(process.cwd(), dir);
  if (!inside.startsWith("..") && !path.isAbsolute(inside)) {
    console.error("La carpeta no puede estar adentro de TURBONOS: el repositorio es público y los precios no se publican.");
    return 2;
  }
  if (!fs.existsSync(dir)) {
    console.error("La carpeta de la copia no existe.");
    return 2;
  }
  const envFile = path.resolve(process.cwd(), ".env.local");
  if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
  const kv = getKvConfig();
  if (!kv) {
    console.error("Faltan las variables de Redis (KV_REST_API_URL y KV_REST_API_TOKEN, o UPSTASH_REDIS_REST_URL y UPSTASH_REDIS_REST_TOKEN).");
    return 2;
  }

  if (action === "restore") {
    const write = hasFlag(args, "write");
    const rows = await restoreHistory(kv, dir, { write, overwrite: hasFlag(args, "overwrite") });
    if (rows.length === 0) {
      console.error("La copia está vacía: no hay nada para restaurar.");
      return 1;
    }
    printTable(
      rows.map((r) => ({
        Serie: r.name, "En la copia": r.archived, "Fuera de retención": r.beyondRetention, Distintos: r.different, [write ? "Escritos" : "A escribir"]: r.toWrite, Verificados: r.verified,
      }))
    );
    console.log(write ? "\nRestaurado: cada campo escrito se releyó y es igual a la copia." : "\nSimulación: no se escribió nada. Para restaurar, --write.");
    return 0;
  }

  const { sources, problems, gaps } = await exportHistory(kv, dir, todayBuenosAires());
  const saved = sources.filter((s) => s.fields > 0);
  const manifest = { format: 1, exportedAt: new Date().toISOString(), sources: saved.map(({ key, name, fields, first, last }) => ({ key, name, fields, first, last })), gaps, problems };
  fs.writeFileSync(path.join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  printTable(saved.map((s) => ({ Serie: s.name, Campos: s.fields, Desde: s.first, Hasta: s.last, Nuevos: s.added, Corregidos: s.updated })));
  if (gaps.length > 0) console.log(`\nRuedas recientes sin guardar:\n  ${gaps.join("\n  ")}`);
  if (saved.length === 0) problems.push("Redis no tiene historia guardada");
  if (problems.length === 0) return 0;
  console.error(`\nPara revisar:\n  ${problems.join("\n  ")}`);
  return 1;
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
