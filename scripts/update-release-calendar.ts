/**
 * Actualización de src/data/macro/release_calendar.json: cuándo sale cada dato del INDEC, del BCRA y de la
 * Secretaría de Hacienda.
 *
 *   npm run calendar:update [-- --from YYYY-MM] [--dry-run]
 *
 * Sin --from relee desde el mes pasado. La app lee sola los próximos tres meses; este archivo es
 * su respaldo y guarda las fechas anteriores.
 */
import path from "node:path";
import { getReleaseDef } from "@/data/macro/releases";
import { shiftMonth } from "@/engine/macro/months";
import {
  fetchBcraReports,
  fetchFiscalDates,
  fetchIndecMonth,
  fetchReservesTemplate,
  mergeCalendar,
  savedEvents,
  type SavedReleaseRow,
} from "@/lib/macro/releaseCalendar";
import { SourceBreaker } from "@/lib/macro/sources/sourceFetch";
import type { ReleaseEvent } from "@/types/macro";
import { DATA_DIR, flagString, hasFlag, parseArgs, todayBuenosAires, writeTextFile } from "./cliUtils";

const FILE = path.join(DATA_DIR, "macro", "release_calendar.json");
/** El INDEC publica hasta nueve meses para adelante. */
const MONTHS_AHEAD = 12;
const PARALLEL = 6;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const today = todayBuenosAires();
  const from = flagString(args, "from") ?? shiftMonth(today.slice(0, 7), -1);
  if (!/^\d{4}-\d{2}$/.test(from)) throw new Error("--from va como YYYY-MM");

  const breaker = new SourceBreaker(Infinity);
  const pages: Array<{ events: ReleaseEvent[]; covers: (e: ReleaseEvent) => boolean }> = [];
  const months: string[] = [];
  for (let month = from; month <= shiftMonth(today.slice(0, 7), MONTHS_AHEAD); month = shiftMonth(month, 1)) months.push(month);
  // De a seis, para no golpear el sitio con todos los meses juntos.
  for (let i = 0; i < months.length; i += PARALLEL) {
    await Promise.all(
      months.slice(i, i + PARALLEL).map(async (month) => {
        try {
          const events = await fetchIndecMonth(month, breaker);
          pages.push({ events, covers: (e) => getReleaseDef(e.release).org === "INDEC" && e.date.startsWith(month) });
        } catch (err) {
          console.log(`INDEC ${month}: sin fechas (${(err as Error).message}).`);
        }
      })
    );
  }
  console.log(`INDEC: ${pages.flatMap((p) => p.events).length} publicaciones en ${pages.length} meses`);
  const bcra = [...(await fetchBcraReports(breaker)), ...(await fetchReservesTemplate(breaker))];
  pages.push({ events: bcra, covers: () => false });
  console.log(`BCRA: ${bcra.length} publicaciones, hasta el ${bcra.map((e) => e.date).sort().at(-1)}`);

  const fiscal = await fetchFiscalDates(breaker);
  pages.push(fiscal);
  console.log(`Hacienda: ${fiscal.events.length} publicaciones, hasta el ${fiscal.events.map((e) => e.date).sort().at(-1)}`);

  const before = savedEvents();
  const after = mergeCalendar(before, pages);
  const rows = after.map(({ release, date, time, period }): SavedReleaseRow => [release, date, time, period]);
  console.log(`${before.length} fechas guardadas, ${after.length} con lo leído.`);
  if (hasFlag(args, "dry-run")) return;
  const text = `{\n  "savedOn": "${today}",\n  "events": [\n${rows.map((r) => `    ${JSON.stringify(r)}`).join(",\n")}\n  ]\n}\n`;
  writeTextFile(FILE, text);
  console.log(`Guardado en ${path.relative(process.cwd(), FILE)}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
