/**
 * Carga del histórico de futuros de dólar desde los cierres públicos de A3.
 *
 *   npm run futures:backfill                              # baja todo, lo controla y no escribe
 *   npm run futures:backfill -- --from 2026-12-01         # solo desde esa fecha
 *   npm run futures:backfill -- --write                   # guarda en Redis
 *
 * Se puede repetir: suma lo que falta y corrige un ajuste si A3 lo cambió. El destino sale de
 * KV_REST_API_* / UPSTASH_REDIS_REST_* (del entorno o de .env.local).
 */
import fs from "node:fs";
import path from "node:path";
import { isA3TradingDay } from "@/lib/futures/a3Calendar";
import { buildContractHistories, saveContractHistories, type ContractHistory } from "@/lib/futures/futuresHistory";
import { getKvConfig } from "@/lib/kvRest";
import { buildClosingRangeUrl, parseClosingRows, type ClosingRow } from "@/lib/matbaRofex";
import { BCRA_SERIES, fetchBcraSeriesCli, flagString, hasFlag, parseArgs, shiftDays, todayBuenosAires } from "./cliUtils";

/** Primera rueda que publica la API. */
const FIRST_SESSION = "2020-01-02";
/** Un año trae menos de 5.000 filas, contando las opciones. */
const YEAR_PAGE_SIZE = 10_000;
/** El BCRA entrega hasta 3.000 datos por consulta. */
const BCRA_CHUNK_DAYS = 1000;
/** Desde acá el calendario de la app tiene los feriados completos. */
const CALENDAR_FROM = "2022-01-01";

async function fetchYear(fromISO: string, toISO: string): Promise<ClosingRow[]> {
  const res = await fetch(buildClosingRangeUrl(fromISO, toISO, YEAR_PAGE_SIZE), {
    headers: { Accept: "application/json", "User-Agent": "TURBONOS/1.0 (+https://turbonos.vercel.app)" },
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`A3 respondió HTTP ${res.status} para ${fromISO} a ${toISO}`);
  const rows = parseClosingRows(await res.json());
  if (!rows) throw new Error(`Respuesta cortada o con otra forma para ${fromISO} a ${toISO}`);
  console.log(`  ${fromISO} a ${toISO}: ${rows.length} cierres`);
  return rows;
}

/** Problemas de los datos. Vacío si todo cierra. */
function findProblems(histories: ContractHistory[], sessions: ReadonlySet<string>, spot: ReadonlyMap<string, number>, fromISO: string, toISO: string): string[] {
  const problems: string[] = [];
  for (const { symbol, maturityDate, sessions: rows } of histories) {
    const [date, settlement, , , , openInterest] = rows[rows.length - 1];
    if (openInterest !== 0 || date !== maturityDate) continue;
    // El día del vencimiento se liquida contra el A3500: es el control más fuerte que hay.
    const official = spot.get(date);
    if (official && Math.abs(settlement - official) > 0.011) problems.push(`${symbol}: venció a ${settlement} y el A3500 fue ${official}`);
  }
  for (let day = fromISO > CALENDAR_FROM ? fromISO : CALENDAR_FROM; day <= toISO; day = shiftDays(day, 1)) {
    if (isA3TradingDay(day) !== sessions.has(day)) problems.push(`${day}: ${sessions.has(day) ? "hay cierres y el calendario no la espera" : "falta la rueda"}`);
  }
  return problems;
}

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

  console.log("Cierres de A3:");
  const rows: ClosingRow[] = [];
  for (let year = Number(from.slice(0, 4)); year <= Number(today.slice(0, 4)); year++) {
    rows.push(...(await fetchYear([from, `${year}-01-01`].sort()[1], [today, `${year}-12-31`].sort()[0])));
  }
  if (rows.length === 0) {
    console.error("A3 no devolvió cierres.");
    return 1;
  }
  const spot = new Map<string, number>();
  for (let start = from; start <= today; start = shiftDays(start, BCRA_CHUNK_DAYS)) {
    const end = [shiftDays(start, BCRA_CHUNK_DAYS - 1), today].sort()[0];
    for (const p of await fetchBcraSeriesCli(BCRA_SERIES.A3500, start, end)) spot.set(p.date, p.value);
  }

  const histories = buildContractHistories(rows, today);
  const sessions = new Set(rows.map((r) => r.date));
  const lastSession = [...sessions].sort().at(-1)!;
  const problems = findProblems(histories, sessions, spot, from, lastSession);
  const size = histories.reduce((sum, h) => sum + JSON.stringify(h).length, 0);
  console.log(`\n${histories.length} contratos, ${sessions.size} ruedas hasta el ${lastSession}, ${Math.round(size / 1024)} KB.`);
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
