import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { MACRO_CATALOG, type MacroSeriesId } from "@/data/macro/catalog";
import { getKvConfig, kvCommand, parseHashReply, type KvConfig } from "@/lib/kvRest";
import type { MacroCorrection, MacroPoint } from "@/types/macro";

/**
 * Lo último que se leyó bien de cada serie, para mostrarlo si la fuente se cae, y la historia de
 * versiones de cada dato: qué valor tenía y cuándo lo vio TURBONOS. Las versiones no se pueden
 * reconstruir después, así que se guardan desde el primer día.
 *
 * Un campo por serie en el hash de series y un campo por fecha en el de versiones: guardar una
 * nunca reescribe las demás.
 */
export const KV_SERIES_KEY = "turbonos:macro:v1:series";
export const KV_VERSIONS_PREFIX = "turbonos:macro:v1:versions:";
const LOCAL_DIR = path.join(process.cwd(), ".turbonos-cache");
const LOCAL_FILE = path.join(LOCAL_DIR, "macro.json");
const MAX_CORRECTIONS = 10;

export interface StoredMacroSeries {
  points: MacroPoint[];
  /** Cuándo se leyó de la fuente. */
  savedAt: string;
  /** Cuándo se vio por primera vez el último dato. null si ya estaba en la primera carga. */
  latestSeenAt: string | null;
  corrections: MacroCorrection[];
  /** De qué versión del archivo salió, en las series que vienen en archivos. */
  fileTag?: string | null;
}

export type StoredMacro = Partial<Record<MacroSeriesId, StoredMacroSeries>>;

/** Valor y cuándo se vio. null: ya estaba publicado cuando se empezó a guardar. */
export type MacroVersion = [value: number, seenAt: string | null];

export interface MacroChange {
  date: string;
  /** null si la fecha es nueva. */
  from: number | null;
  to: number;
}

/** Dónde se guarda. Hay dos: Redis en producción y un archivo en desarrollo. */
export interface MacroBackend {
  readSeries(): Promise<Record<string, string>>;
  writeSeries(entries: Record<string, string>): Promise<void>;
  readVersions(seriesId: string, dates: string[]): Promise<Record<string, string>>;
  writeVersions(seriesId: string, entries: Record<string, string>): Promise<void>;
}

// ---------------------------------------------------------------------------
// Cuentas puras
// ---------------------------------------------------------------------------

/** Fechas nuevas y valores corregidos. Sin nada guardado no hay contra qué comparar: vacío. */
export function diffPoints(prev: readonly MacroPoint[], next: readonly MacroPoint[]): MacroChange[] {
  if (prev.length === 0) return [];
  const before = new Map(prev);
  const firstStored = prev[0][0];
  const changes: MacroChange[] = [];
  for (const [date, to] of next) {
    // Una ventana que ahora empieza antes trae historia, no novedades.
    if (date < firstStored) continue;
    const from = before.get(date);
    if (from === undefined) changes.push({ date, from: null, to });
    else if (from !== to) changes.push({ date, from, to });
  }
  return changes;
}

export function mergeStoredSeries(
  prev: StoredMacroSeries | undefined,
  points: MacroPoint[],
  nowISO: string,
  {
    fileTag = null,
    isForecast = false,
  }: {
    fileTag?: string | null;
    /** Un pronóstico que cambia es una encuesta nueva, no una corrección: el REM ya guarda su historia. */
    isForecast?: boolean;
  } = {}
): { stored: StoredMacroSeries; changes: MacroChange[] } {
  const changes = prev && !isForecast ? diffPoints(prev.points, points) : [];
  const lastDate = points.at(-1)?.[0];
  const latestIsNew = changes.some((c) => c.from === null && c.date === lastDate);
  const corrections = changes.flatMap((c) =>
    c.from === null ? [] : [{ date: c.date, from: c.from, to: c.to, seenAt: nowISO }]
  );
  return {
    changes,
    stored: {
      points,
      savedAt: nowISO,
      latestSeenAt: latestIsNew ? nowISO : (prev?.latestSeenAt ?? null),
      corrections: [...(prev?.corrections ?? []), ...corrections].slice(-MAX_CORRECTIONS),
      ...(fileTag ? { fileTag } : {}),
    },
  };
}

/** Suma la versión nueva, o devuelve null si ya estaba anotada (un guardado que se repitió). */
export function appendVersion(existing: MacroVersion[], change: MacroChange, nowISO: string): MacroVersion[] | null {
  if (existing.at(-1)?.[0] === change.to) return null;
  const base: MacroVersion[] = existing.length === 0 && change.from !== null ? [[change.from, null]] : existing;
  return [...base, [change.to, nowISO]];
}

function parseJson(raw: string | undefined): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function isPoint(p: unknown): p is MacroPoint {
  return Array.isArray(p) && typeof p[0] === "string" && typeof p[1] === "number" && Number.isFinite(p[1]);
}

function parseStoredSeries(raw: string | undefined): StoredMacroSeries | null {
  const value = parseJson(raw) as Partial<StoredMacroSeries> | null;
  if (!value || !Array.isArray(value.points)) return null;
  const points = value.points.filter(isPoint);
  if (points.length === 0) return null;
  return {
    points,
    savedAt: typeof value.savedAt === "string" ? value.savedAt : new Date(0).toISOString(),
    latestSeenAt: typeof value.latestSeenAt === "string" ? value.latestSeenAt : null,
    corrections: Array.isArray(value.corrections) ? value.corrections : [],
    ...(typeof value.fileTag === "string" ? { fileTag: value.fileTag } : {}),
  };
}

function parseVersions(raw: string | undefined): MacroVersion[] {
  const value = parseJson(raw);
  return Array.isArray(value) ? value.filter((v): v is MacroVersion => Array.isArray(v) && typeof v[0] === "number") : [];
}

// ---------------------------------------------------------------------------
// Dónde se guarda
// ---------------------------------------------------------------------------

export function createKvBackend(kv: KvConfig): MacroBackend {
  return {
    async readSeries() {
      return parseHashReply(await kvCommand(kv, ["HGETALL", KV_SERIES_KEY]));
    },
    async writeSeries(entries) {
      await kvCommand(kv, ["HSET", KV_SERIES_KEY, ...Object.entries(entries).flat()]);
    },
    async readVersions(seriesId, dates) {
      const reply = await kvCommand(kv, ["HMGET", KV_VERSIONS_PREFIX + seriesId, ...dates]);
      const values = Array.isArray(reply) ? reply : [];
      return Object.fromEntries(dates.flatMap((d, i) => (typeof values[i] === "string" ? [[d, values[i]]] : [])));
    },
    async writeVersions(seriesId, entries) {
      await kvCommand(kv, ["HSET", KV_VERSIONS_PREFIX + seriesId, ...Object.entries(entries).flat()]);
    },
  };
}

interface LocalFile {
  series: Record<string, string>;
  versions: Record<string, Record<string, string>>;
}

export function createFileBackend(file: string = LOCAL_FILE): MacroBackend {
  const read = async (): Promise<LocalFile> => {
    try {
      // El archivo sólo existe en desarrollo: sin la marca, el build empaqueta todo el proyecto con la ruta.
      const json = JSON.parse(await readFile(/*turbopackIgnore: true*/ file, "utf8")) as Partial<LocalFile>;
      return { series: json.series ?? {}, versions: json.versions ?? {} };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return { series: {}, versions: {} };
      throw err; // Ilegible: mejor no escribir encima.
    }
  };
  const update = async (change: (data: LocalFile) => void) => {
    const data = await read();
    change(data);
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(data), "utf8");
    await rename(tmp, file); // escritura atómica
  };
  return {
    readSeries: async () => (await read()).series,
    writeSeries: (entries) => update((data) => Object.assign(data.series, entries)),
    readVersions: async (seriesId, dates) => {
      const all = (await read()).versions[seriesId] ?? {};
      return Object.fromEntries(dates.flatMap((d) => (all[d] ? [[d, all[d]]] : [])));
    },
    writeVersions: (seriesId, entries) =>
      update((data) => {
        data.versions[seriesId] = { ...data.versions[seriesId], ...entries };
      }),
  };
}

export function getMacroBackend(): MacroBackend {
  const kv = getKvConfig();
  return kv ? createKvBackend(kv) : createFileBackend();
}

// ---------------------------------------------------------------------------
// Leer y guardar
// ---------------------------------------------------------------------------

/** Lanza si el almacenamiento no responde: no es lo mismo que no tener nada guardado. */
export async function readStoredMacro(backend: MacroBackend): Promise<StoredMacro> {
  const raw = await backend.readSeries();
  const out: StoredMacro = {};
  for (const { id } of MACRO_CATALOG) {
    const series = parseStoredSeries(raw[id]);
    if (series) out[id] = series;
  }
  return out;
}

export interface MacroSaveInput {
  stored: StoredMacroSeries;
  changes: MacroChange[];
}

/** Guarda las series con novedades: primero las versiones y después el último dato bueno. */
export async function saveMacro(
  backend: MacroBackend,
  updates: Partial<Record<MacroSeriesId, MacroSaveInput>>
): Promise<void> {
  const entries = Object.entries(updates) as Array<[MacroSeriesId, MacroSaveInput]>;
  if (entries.length === 0) return;
  for (const [id, { stored, changes }] of entries) {
    if (changes.length === 0) continue;
    const existing = await backend.readVersions(id, changes.map((c) => c.date));
    const versions = changes.flatMap((change) => {
      const next = appendVersion(parseVersions(existing[change.date]), change, stored.savedAt);
      return next ? [[change.date, JSON.stringify(next)] as const] : [];
    });
    if (versions.length > 0) await backend.writeVersions(id, Object.fromEntries(versions));
  }
  await backend.writeSeries(Object.fromEntries(entries.map(([id, { stored }]) => [id, JSON.stringify(stored)])));
}
