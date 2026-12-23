/**
 * Actualización de src/data/macro/planilla_reservas.json: los números de cada planilla de reservas
 * del BCRA, de diciembre de 2024 en adelante.
 *
 *   npm run planilla:update [-- --dry-run]
 *
 * La app baja sola las planillas que salen después de la última guardada. Correrlo achica lo que
 * tiene que bajar y recoge las correcciones de meses viejos, que muestra antes de guardar.
 */
import path from "node:path";
import { reservesTemplateUrl } from "@/data/macro/catalog";
import savedFile from "@/data/macro/planilla_reservas.json";
import { shiftMonth } from "@/engine/macro/months";
import type { ReservesTemplate } from "@/engine/macro/netReserves";
import { readReservesTemplate } from "@/lib/macro/sources/files/reservesTemplate";
import type { SavedTemplates } from "@/lib/macro/sources/reservesTemplates";
import { DATA_DIR, hasFlag, parseArgs, todayBuenosAires, writeTextFile } from "./cliUtils";

const FILE = path.join(DATA_DIR, "macro", "planilla_reservas.json");
const FIRST_MONTH = "2024-12";
const PARALLEL = 6;

/** null si el BCRA todavía no la publicó. */
async function download(month: string): Promise<ReservesTemplate | null> {
  const res = await fetch(reservesTemplateUrl(month));
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`La planilla de ${month} respondió con el error ${res.status}`);
  return readReservesTemplate(new Uint8Array(await res.arrayBuffer()), month);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const today = todayBuenosAires();
  const before = savedFile.months as SavedTemplates;
  const months: string[] = [];
  for (let month = FIRST_MONTH; month < today.slice(0, 7); month = shiftMonth(month, 1)) months.push(month);

  const after: SavedTemplates = {};
  for (let i = 0; i < months.length; i += PARALLEL) {
    const batch = months.slice(i, i + PARALLEL);
    const templates = await Promise.all(batch.map(download));
    batch.forEach((month, j) => {
      const template = templates[j];
      if (!template) {
        if (before[month] || j + 1 < batch.length) throw new Error(`El BCRA no tiene la planilla de ${month}`);
        return console.log(`${month}: sin publicar`);
      }
      after[month] = template;
      const old = before[month] ? JSON.stringify(before[month]) : null;
      if (old !== JSON.stringify(template)) console.log(old ? `${month}: corregida\n  antes ${old}\n  ahora ${JSON.stringify(template)}` : `${month}: nueva`);
    });
  }
  const rows = Object.entries(after).map(([month, row]) => `    "${month}": ${JSON.stringify(row)}`);
  console.log(`${Object.keys(before).length} planillas guardadas, ${rows.length} con lo leído.`);
  if (hasFlag(args, "dry-run")) return;
  writeTextFile(FILE, `{\n  "savedOn": "${today}",\n  "months": {\n${rows.join(",\n")}\n  }\n}\n`);
  console.log(`Guardado en ${path.relative(process.cwd(), FILE)}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
