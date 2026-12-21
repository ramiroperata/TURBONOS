import fs from "node:fs";
import path from "node:path";
import { BCRA_SERIES, buildBcraSeriesUrl, parseBcraSeries } from "@/lib/bcraSeries";
import type { DailySeriesPoint } from "@/types/turbonos";

/** Utilidades mínimas de los wrappers CLI (lectura de flags, archivos y BCRA). */

export const DATA_DIR = path.resolve(process.cwd(), "src/data");

export interface ParsedArgs {
  positionals: string[];
  flags: Map<string, string | true>;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const [k, inline] = a.slice(2).split("=", 2);
      const next = argv[i + 1];
      if (inline !== undefined) flags.set(k, inline);
      else if (next !== undefined && !next.startsWith("--")) {
        flags.set(k, next);
        i++;
      } else flags.set(k, true);
    } else positionals.push(a);
  }
  return { positionals, flags };
}

export function flagString(args: ParsedArgs, name: string): string | undefined {
  const v = args.flags.get(name);
  return typeof v === "string" ? v : undefined;
}

export function hasFlag(args: ParsedArgs, name: string): boolean {
  return args.flags.has(name);
}

export function readJsonFile(file: string): unknown {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function writeTextFile(file: string, text: string): void {
  fs.writeFileSync(file, text, "utf8");
}

/** Hoy en Buenos Aires (YYYY-MM-DD). */
export function todayBuenosAires(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Argentina/Buenos_Aires",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export function shiftDays(iso: string, days: number): string {
  return new Date(Date.parse(`${iso}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** Misma URL, encabezados y parseo que /api/macro (src/lib/bcraMacro.ts). */
export async function fetchBcraSeriesCli(idVariable: number, desde: string, hasta: string): Promise<DailySeriesPoint[]> {
  const response = await fetch(buildBcraSeriesUrl(idVariable, desde, hasta), {
    headers: { Accept: "application/json", "User-Agent": "TURBONOS/1.0 (+https://turbonos.vercel.app)" },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`BCRA /monetarias/${idVariable} respondió HTTP ${response.status}`);
  return parseBcraSeries(await response.json());
}

export { BCRA_SERIES };

export function printTable(rows: Array<Record<string, string | number | null>>): void {
  if (rows.length === 0) return;
  const cols = Object.keys(rows[0]);
  const width = cols.map((c) => Math.max(c.length, ...rows.map((r) => String(r[c] ?? "—").length)));
  const line = (vals: string[]) => vals.map((v, i) => v.padEnd(width[i])).join("  ");
  console.log(line(cols));
  console.log(line(width.map((w) => "-".repeat(w))));
  for (const r of rows) console.log(line(cols.map((c) => String(r[c] ?? "—"))));
}
