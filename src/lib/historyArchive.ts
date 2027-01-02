import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { MACRO_CATALOG } from "@/data/macro/catalog";
import { KV_KEY as KV_CALENDAR_KEY } from "@/lib/calendar/calendarStore";
import { subArgSessions } from "@/lib/calendarAR";
import { MAX_SAMPLE_SESSIONS, SAMPLE_KV_HASH } from "@/lib/equity/snapshotStore";
import { KV_FUTURES_HASH_KEY } from "@/lib/futures/futuresHistory";
import {
  KV_CORPORATE_HASH_KEY,
  KV_CURVES_HASH_KEY,
  KV_HASH_KEY,
  KV_LEGACY_KEY,
  MAX_CORPORATE_SNAPSHOTS,
  MAX_CURVE_SNAPSHOTS,
  MAX_SNAPSHOTS,
} from "@/lib/historyStore";
import { kvCommand, type KvConfig } from "@/lib/kvRest";
import { KV_SERIES_KEY, KV_VERSIONS_PREFIX } from "@/lib/macro/macroStore";

/**
 * Copia de la historia guardada en Redis a una carpeta de archivos, y la vuelta. La carpeta es un repositorio
 * privado aparte: los precios no se publican.
 *
 * - Los valores se copian tal cual están en Redis, así que restaurar devuelve exactamente lo mismo.
 * - Exportar solo suma o actualiza: lo que Redis borró por retención, o perdió, sigue en la copia.
 * - Cada línea es `["campo","valor"]`. Lo diario va en un archivo por fecha, que después casi no cambia.
 */
export interface ArchiveSource {
  key: string;
  /** Carpeta o archivo dentro de la copia. */
  name: string;
  type: "hash" | "string";
  /** `date`: un archivo por fecha. `field`: uno por campo. `single`: uno solo. */
  files: "date" | "field" | "single";
  /** Cuántas de las últimas fechas se vuelven a leer aunque ya estén en la copia. Lo demás no cambia. */
  reread: number;
  /** Cuántas fechas guarda la app en Redis. Restaurar más las borraría en la próxima corrida. */
  maxDates?: number;
  /** Se guarda en todas las ruedas: si falta la última, algo falló. */
  daily?: boolean;
}

const daily = (key: string, name: string, maxDates: number, reread: number): ArchiveSource => ({
  key, name, type: "hash", files: "date", reread, maxDates, daily: true,
});

/** Queda afuera lo que se vuelve a bajar solo (las series de Yahoo) y lo que no es historia (los cupos por IP). */
export const ARCHIVE_SOURCES: readonly ArchiveSource[] = [
  // La completa hacia atrás el cron de las 19:45: se relee entera.
  daily(KV_HASH_KEY, "soberanos", MAX_SNAPSHOTS, Infinity),
  daily(KV_CORPORATE_HASH_KEY, "ons", MAX_CORPORATE_SNAPSHOTS, 10),
  daily(KV_CURVES_HASH_KEY, "curvas", MAX_CURVE_SNAPSHOTS, 10),
  // Cada muestra es un campo nuevo que nunca se reescribe.
  daily(SAMPLE_KV_HASH.bond, "muestras-bonos", MAX_SAMPLE_SESSIONS.bond, 0),
  daily(SAMPLE_KV_HASH.corporate, "muestras-ons", MAX_SAMPLE_SESSIONS.corporate, 0),
  daily(SAMPLE_KV_HASH.stock, "muestras-acciones", MAX_SAMPLE_SESSIONS.stock, 0),
  daily(SAMPLE_KV_HASH.cedear, "muestras-cedears", MAX_SAMPLE_SESSIONS.cedear, 0),
  { key: KV_FUTURES_HASH_KEY, name: "futuros", type: "hash", files: "field", reread: Infinity },
  { key: KV_SERIES_KEY, name: "macro-series", type: "hash", files: "field", reread: Infinity },
  ...MACRO_CATALOG.map(({ id }): ArchiveSource => ({
    key: KV_VERSIONS_PREFIX + id, name: `macro-versiones/${id}`, type: "hash", files: "single", reread: Infinity,
  })),
  { key: KV_LEGACY_KEY, name: "soberanos-formato-viejo", type: "string", files: "single", reread: Infinity },
  { key: KV_CALENDAR_KEY, name: "calendario", type: "string", files: "single", reread: Infinity },
];

type Fields = Map<string, string>;

/** Campo con el que va una clave que no es un hash. */
const STRING_FIELD = "value";
const TIMEOUT_MS = 20_000;
/** Campos por lectura: una muestra de CEDEARs pesa 50 KB. */
const READ_BATCH = 20;
/** Upstash acepta 10 MB por pedido en el plan gratuito. Con margen, porque el JSON va escapado. */
const WRITE_BATCH_CHARS = 1_000_000;
const RETRY_DELAYS_MS = [1_000, 4_000];

async function command(kv: KvConfig, args: string[]): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await kvCommand(kv, args, TIMEOUT_MS);
    } catch (err) {
      if (attempt >= RETRY_DELAYS_MS.length) throw err;
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
    }
  }
}

// ---------------------------------------------------------------------------
// Redis
// ---------------------------------------------------------------------------

async function listKvFields(kv: KvConfig, source: ArchiveSource): Promise<string[]> {
  if (source.type === "string") return (await command(kv, ["EXISTS", source.key])) === 1 ? [STRING_FIELD] : [];
  const fields = await command(kv, ["HKEYS", source.key]);
  if (!Array.isArray(fields)) throw new Error(`HKEYS ${source.key} devolvió una respuesta inesperada`);
  return fields.filter((f): f is string => typeof f === "string").sort();
}

async function readKvFields(kv: KvConfig, source: ArchiveSource, fields: readonly string[]): Promise<Fields> {
  const out: Fields = new Map();
  for (let i = 0; i < fields.length; i += READ_BATCH) {
    const batch = fields.slice(i, i + READ_BATCH);
    const values = source.type === "string" ? [await command(kv, ["GET", source.key])] : await command(kv, ["HMGET", source.key, ...batch]);
    if (!Array.isArray(values) || values.length !== batch.length) throw new Error(`${source.key}: lectura incompleta`);
    batch.forEach((field, j) => {
      if (typeof values[j] === "string") out.set(field, values[j]);
    });
  }
  return out;
}

async function writeKvFields(kv: KvConfig, source: ArchiveSource, fields: Fields): Promise<void> {
  if (source.type === "string") {
    for (const value of fields.values()) await command(kv, ["SET", source.key, value]);
    return;
  }
  let batch: string[] = [];
  let size = 0;
  const flush = async () => {
    if (batch.length > 0) await command(kv, ["HSET", source.key, ...batch]);
    [batch, size] = [[], 0];
  };
  for (const [field, value] of fields) {
    if (size + value.length > WRITE_BATCH_CHARS) await flush();
    batch.push(field, value);
    size += value.length;
  }
  await flush();
}

// ---------------------------------------------------------------------------
// Archivos
// ---------------------------------------------------------------------------

const dateOf = (field: string) => field.slice(0, 10);

function fileOf(dir: string, source: ArchiveSource, field: string): string {
  if (source.files === "single") return path.join(dir, `${source.name}.jsonl`);
  if (source.files === "field") return path.join(dir, source.name, `${encodeURIComponent(field)}.jsonl`);
  const date = dateOf(field);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`${source.key}: el campo "${field}" no empieza con una fecha`);
  return path.join(dir, source.name, date.slice(0, 4), `${date}.jsonl`);
}

/** Lanza si una línea no se entiende: una copia dañada no se completa ni se restaura en silencio. */
async function readArchiveFile(file: string): Promise<Fields> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return new Map();
    throw err;
  }
  const out: Fields = new Map();
  text.split("\n").forEach((line, i) => {
    if (line.trim() === "") return;
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      row = null;
    }
    if (!Array.isArray(row) || typeof row[0] !== "string" || typeof row[1] !== "string") throw new Error(`${file}: línea ${i + 1} ilegible`);
    out.set(row[0], row[1]);
  });
  return out;
}

async function writeArchiveFile(file: string, fields: Fields): Promise<void> {
  const lines = [...fields].sort(([a], [b]) => (a < b ? -1 : 1)).map((row) => JSON.stringify(row));
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, `${lines.join("\n")}\n`, "utf8");
  await rename(tmp, file); // escritura atómica
}

/** Todo lo que la copia tiene de una clave. */
export async function readArchive(dir: string, source: ArchiveSource): Promise<Fields> {
  if (source.files === "single") return readArchiveFile(path.join(dir, `${source.name}.jsonl`));
  let names: string[];
  try {
    names = (await readdir(path.join(dir, source.name), { recursive: true })).filter((n) => n.endsWith(".jsonl")).sort();
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return new Map();
    throw err;
  }
  const out: Fields = new Map();
  for (const name of names) for (const [field, value] of await readArchiveFile(path.join(dir, source.name, name))) out.set(field, value);
  return out;
}

// ---------------------------------------------------------------------------
// Exportar
// ---------------------------------------------------------------------------

function isJson(raw: string): boolean {
  try {
    JSON.parse(raw);
    return true;
  } catch {
    return false;
  }
}

export interface ExportSummary {
  key: string;
  name: string;
  /** Campos en la copia, después de exportar. */
  fields: number;
  first: string | null;
  last: string | null;
  added: number;
  updated: number;
}

export interface ExportResult {
  sources: ExportSummary[];
  /** Lo que alguien tiene que mirar. La copia se escribe igual. */
  problems: string[];
  /** Ruedas recientes sin guardar: no se recuperan, así que se informan sin contar como falla. */
  gaps: string[];
}

/** Los campos de las últimas `reread` fechas se vuelven a leer aunque ya estén copiados. */
function rereadFrom(source: ArchiveSource, fields: readonly string[]): string | null {
  if (source.reread === 0) return null;
  const dates = [...new Set(fields.map(dateOf))].sort();
  return dates[Math.max(0, dates.length - source.reread)] ?? "";
}

/** Ruedas que se revisan en busca de huecos. */
const GAP_SESSIONS = 10;

/** `todayISO`: la fecha de Buenos Aires. La rueda de hoy no se exige, porque puede no haber terminado. */
export async function exportHistory(kv: KvConfig, dir: string, todayISO: string): Promise<ExportResult> {
  const result: ExportResult = { sources: [], problems: [], gaps: [] };
  for (const source of ARCHIVE_SOURCES) {
    const [inKv, archived] = [await listKvFields(kv, source), await readArchive(dir, source)];
    const from = rereadFrom(source, inKv);
    const wanted = inKv.filter((f) => !archived.has(f) || (from !== null && dateOf(f) >= from));
    const changed = new Set<string>();
    let [added, updated] = [0, 0];
    for (const [field, value] of await readKvFields(kv, source, wanted)) {
      const before = archived.get(field);
      if (before === value) continue;
      if (!isJson(value)) {
        result.problems.push(`${source.key}: "${field}" está ilegible en Redis${before === undefined ? "" : "; queda la versión de la copia"}`);
        continue;
      }
      archived.set(field, value);
      changed.add(fileOf(dir, source, field));
      if (before === undefined) added += 1;
      else updated += 1;
    }
    if (changed.size > 0) {
      const byFile = new Map<string, Fields>();
      for (const [field, value] of archived) {
        const file = fileOf(dir, source, field);
        if (changed.has(file)) byFile.set(file, (byFile.get(file) ?? new Map<string, string>()).set(field, value));
      }
      for (const [file, fields] of byFile) await writeArchiveFile(file, fields);
    }

    const fields = [...archived.keys()].sort();
    // Lo anterior a la primera fecha de Redis salió por retención; lo demás no tendría que faltar.
    const present = new Set(inKv);
    const lost = fields.filter((f) => !present.has(f) && (inKv.length === 0 || source.files !== "date" || f >= inKv[0]));
    if (lost.length > 0) {
      result.problems.push(`${source.key}: ${lost.length} de ${fields.length} campos están en la copia y no en Redis. Se recuperan con history:restore`);
    }
    if (source.daily && fields.length > 0) {
      const dates = new Set(fields.map(dateOf));
      const lastSession = subArgSessions(todayISO, 1);
      const recent: string[] = [];
      for (let d = lastSession, n = 0; n < GAP_SESSIONS && d >= dateOf(fields[0]); d = subArgSessions(d, 1), n++) recent.push(d);
      const missing = recent.filter((d) => !dates.has(d)).reverse();
      if (missing.length > 0) result.gaps.push(`${source.name}: ${missing.join(", ")}`);
      if (missing.includes(lastSession)) result.problems.push(`${source.key}: falta la rueda del ${lastSession}`);
    }
    result.sources.push({ key: source.key, name: source.name, fields: fields.length, first: fields[0] ?? null, last: fields.at(-1) ?? null, added, updated });
  }
  return result;
}

// ---------------------------------------------------------------------------
// Restaurar
// ---------------------------------------------------------------------------

export interface RestoreSummary {
  key: string;
  name: string;
  archived: number;
  /** Anteriores a lo que Redis guarda: quedan solo en la copia. */
  beyondRetention: number;
  /** Ya están en Redis con otro valor. Sin `overwrite` no se tocan. */
  different: number;
  toWrite: number;
  /** Releídos de Redis después de escribir, iguales a la copia. */
  verified: number;
}

/**
 * Devuelve la copia a Redis. Solo completa lo que falta, salvo `overwrite`. Después de escribir relee cada
 * campo y lanza si alguno no quedó igual.
 */
export async function restoreHistory(kv: KvConfig, dir: string, { write = false, overwrite = false } = {}): Promise<RestoreSummary[]> {
  const out: RestoreSummary[] = [];
  for (const source of ARCHIVE_SOURCES) {
    const archived = await readArchive(dir, source);
    if (archived.size === 0) continue;
    const dates = [...new Set([...archived.keys()].map(dateOf))].sort();
    const firstDate = source.maxDates !== undefined ? (dates.slice(-source.maxDates)[0] ?? "") : "";
    const eligible = new Map([...archived].filter(([f]) => source.maxDates === undefined || dateOf(f) >= firstDate));
    const inKv = new Set(await listKvFields(kv, source));
    const stored = await readKvFields(kv, source, [...eligible.keys()].filter((f) => inKv.has(f)));
    const different = [...stored].filter(([f, value]) => eligible.get(f) !== value).length;
    const toWrite: Fields = new Map([...eligible].filter(([f, value]) => (stored.has(f) ? overwrite && stored.get(f) !== value : true)));
    let verified = 0;
    if (write && toWrite.size > 0) {
      await writeKvFields(kv, source, toWrite);
      const after = await readKvFields(kv, source, [...toWrite.keys()]);
      verified = [...toWrite].filter(([f, value]) => after.get(f) === value).length;
      if (verified !== toWrite.size) throw new Error(`${source.key}: ${toWrite.size - verified} campos no quedaron igual que en la copia`);
    }
    out.push({
      key: source.key, name: source.name, archived: archived.size, beyondRetention: archived.size - eligible.size, different, toWrite: toWrite.size, verified,
    });
  }
  return out;
}
