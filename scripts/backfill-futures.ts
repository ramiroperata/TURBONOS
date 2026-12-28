/**
 * Carga del histórico de futuros de dólar desde los cierres públicos de A3.
 *
 *   npm run futures:backfill                              # baja todo, lo controla y no escribe
 *   npm run futures:backfill -- --from 2026-12-01         # solo desde esa fecha
 *   npm run futures:backfill -- --write                   # guarda en Redis
 *
 * El cron diario (/api/cron/futures) hace la misma carga la primera vez que corre: esto queda para
 * simular y para rehacerla a mano. Se puede repetir: suma lo que falta y corrige un ajuste si A3 lo cambió. El destino sale de
 * KV_REST_API_* / UPSTASH_REDIS_REST_* (del entorno o de .env.local).
 */
import fs from "node:fs";
import path from "node:path";
import { fetchClosings, fetchOfficialDollar, findClosingProblems, FIRST_SESSION } from "@/lib/futures/closingsFeed";
import { buildContractHistories, saveContractHistories } from "@/lib/futures/futuresHistory";
import { getKvConfig } from "@/lib/kvRest";
import { flagString, hasFlag, parseArgs, todayBuenosAires } from "./cliUtils";

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  const envFile = path.resolve(process.cwd(), ".env.local");
  if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
  const kv = getKvConfig();
  if (hasFlag(args, "write") && !kv) {
    console.error("Faltan las variables de Redis (KV_REST_API_URL y KV_REST_API_TOKEN): no hay dónde guardar.");
    return 1;
  }
  const today = todayBuenosAires();
  const from = flagString(args, "from") ?? FIRST_SESSION;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || from > today) {
    console.error("--from espera una fecha AAAA-MM-DD, hasta hoy.");
    return 1;
  }

  const [rows, spot] = await Promise.all([fetchClosings(from, today), fetchOfficialDollar(from, today)]);
  if (rows.length === 0) {
    console.error("A3 no devolvió cierres.");
    return 1;
  }
  const histories = buildContractHistories(rows, today);
  const sessions = new Set(rows.map((r) => r.date));
  const lastSession = [...sessions].sort().at(-1)!;
  const problems = findClosingProblems({ histories, sessions, spot, fromISO: from, toISO: lastSession });
  const size = histories.reduce((sum, h) => sum + JSON.stringify(h).length, 0);
  console.log(`${rows.length} cierres de ${histories.length} contratos, ${sessions.size} ruedas hasta el ${lastSession}, ${Math.round(size / 1024)} KB.`);
  console.log(problems.length === 0 ? "Controles: cada vencimiento coincide con su A3500 y no faltan ruedas." : `Controles:\n  ${problems.join("\n  ")}`);

  if (!hasFlag(args, "write")) {
    console.log("\nSimulación: no se guardó nada. Para guardar, --write.");
    return 0;
  }
  if (problems.length > 0) {
    console.error("\nNo se guarda con controles que fallan.");
    return 1;
  }
  console.log(`\nGuardados ${await saveContractHistories(kv!, histories)} contratos.`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
);
