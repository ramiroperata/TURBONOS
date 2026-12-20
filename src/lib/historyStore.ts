import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { DailyMarketSnapshot } from "@/types/turbonos";

/**
 * Un campo por día en un hash de Redis (HSET turbonos:history:v2 <fecha> <json>).
 * Guardar un día nunca reescribe los demás: no hay read-modify-write, así que una
 * lectura fallida o dos crons simultáneos no pueden borrar el histórico, y cada
 * request lleva un solo snapshot (lejos de los límites de tamaño de Upstash).
 */
const KV_HASH_KEY = "turbonos:history:v2";
/** Formato anterior: un único string JSON con todo el arreglo. Se sigue leyendo y se fusiona. */
const KV_LEGACY_KEY = "turbonos:history:v1";
const MAX_SNAPSHOTS = 365;
const LOCAL_DIR = path.join(process.cwd(), ".turbonos-cache");
const LOCAL_FILE = path.join(LOCAL_DIR, "history.json");

type Backend = "kv_cron" | "local_store";

export interface StoredSnapshotsResult {
  backend: Backend;
  snapshots: DailyMarketSnapshot[];
  /** false si el almacenamiento no pudo leerse (error de red, 5xx, JSON corrupto). */
  readOk: boolean;
}

function getKvConfig(): { url: string; token: string } | null {
  const url = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) {
    return { url: url.replace(/\/+$/, ""), token };
  }
  return null;
}

function normalizeSnapshot(item: unknown): DailyMarketSnapshot | null {
  if (!item || typeof item !== "object") return null;
  const snap = item as Partial<DailyMarketSnapshot>;
  if (typeof snap.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(snap.date)) {
    return null;
  }
  return {
    date: snap.date,
    capturedAt: typeof snap.capturedAt === "string" ? snap.capturedAt : new Date().toISOString(),
    mep: typeof snap.mep === "number" ? snap.mep : null,
    ccl: typeof snap.ccl === "number" ? snap.ccl : null,
    embiBps: typeof snap.embiBps === "number" ? snap.embiBps : null,
    caucion1dTna: typeof snap.caucion1dTna === "number" ? snap.caucion1dTna : null,
    ggalPctChange: typeof snap.ggalPctChange === "number" ? snap.ggalPctChange : null,
    familyVolumesArsM:
      snap.familyVolumesArsM && typeof snap.familyVolumesArsM === "object"
        ? snap.familyVolumesArsM
        : {},
    bonds: snap.bonds && typeof snap.bonds === "object" ? snap.bonds : {},
  };
}

/** Normaliza, deduplica por fecha (gana el último) y recorta a los últimos MAX_SNAPSHOTS días. */
export function normalizeSnapshots(raw: unknown): DailyMarketSnapshot[] {
  if (!Array.isArray(raw)) return [];
  const byDate = new Map<string, DailyMarketSnapshot>();
  for (const item of raw) {
    const snap = normalizeSnapshot(item);
    if (snap) byDate.set(snap.date, snap);
  }
  return Array.from(byDate.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-MAX_SNAPSHOTS);
}

async function kvCommand(
  kv: { url: string; token: string },
  command: Array<string>,
  timeoutMs = 6000
): Promise<unknown> {
  const res = await fetch(kv.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${kv.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`KV ${command[0]} respondió HTTP ${res.status}`);
  }
  const json = (await res.json()) as { result?: unknown; error?: string };
  if (json.error) throw new Error(`KV ${command[0]}: ${json.error}`);
  return json.result ?? null;
}

async function readKvSnapshots(kv: { url: string; token: string }): Promise<DailyMarketSnapshot[]> {
  const [hashResult, legacyResult] = await Promise.all([
    kvCommand(kv, ["HGETALL", KV_HASH_KEY]),
    kvCommand(kv, ["GET", KV_LEGACY_KEY]),
  ]);

  const items: unknown[] = [];
  if (typeof legacyResult === "string" && legacyResult) {
    const legacy: unknown = JSON.parse(legacyResult);
    if (Array.isArray(legacy)) items.push(...legacy);
  }
  // HGETALL vía REST devuelve [campo, valor, campo, valor, ...]
  if (Array.isArray(hashResult)) {
    for (let i = 1; i < hashResult.length; i += 2) {
      const value = hashResult[i];
      if (typeof value !== "string") continue;
      try {
        items.push(JSON.parse(value));
      } catch {
        // Un día corrupto no invalida el resto
      }
    }
  }
  // Los días del hash se agregan después: ante duplicados ganan sobre el formato viejo.
  return normalizeSnapshots(items);
}

export async function readStoredSnapshots(): Promise<StoredSnapshotsResult> {
  const kv = getKvConfig();
  if (kv) {
    try {
      return { backend: "kv_cron", snapshots: await readKvSnapshots(kv), readOk: true };
    } catch (err) {
      console.warn("[historyStore] KV read failed:", String(err));
      return { backend: "kv_cron", snapshots: [], readOk: false };
    }
  }

  try {
    const content = await readFile(LOCAL_FILE, "utf8");
    return {
      backend: "local_store",
      snapshots: normalizeSnapshots(JSON.parse(content)),
      readOk: true,
    };
  } catch (err) {
    const notFound = (err as NodeJS.ErrnoException)?.code === "ENOENT";
    if (!notFound) console.warn("[historyStore] Local read failed:", String(err));
    return { backend: "local_store", snapshots: [], readOk: notFound };
  }
}

export interface UpsertSnapshotResult {
  backend: Backend;
  persisted: boolean;
  totalDays: number | null;
  error?: string;
}

export async function upsertDailySnapshot(
  snapshot: DailyMarketSnapshot
): Promise<UpsertSnapshotResult> {
  const kv = getKvConfig();
  if (kv) {
    try {
      await kvCommand(kv, ["HSET", KV_HASH_KEY, snapshot.date, JSON.stringify(snapshot)]);
    } catch (err) {
      console.warn("[historyStore] KV write failed:", String(err));
      return { backend: "kv_cron", persisted: false, totalDays: null, error: String(err) };
    }
    // Retención: borrar solo los días más viejos que excedan MAX_SNAPSHOTS. Si falla,
    // el día ya quedó guardado y se reintenta en la próxima corrida.
    let totalDays: number | null = null;
    try {
      const fields = await kvCommand(kv, ["HKEYS", KV_HASH_KEY]);
      if (Array.isArray(fields)) {
        const dates = fields.filter((f): f is string => typeof f === "string").sort();
        const excess = dates.slice(0, Math.max(0, dates.length - MAX_SNAPSHOTS));
        if (excess.length > 0) await kvCommand(kv, ["HDEL", KV_HASH_KEY, ...excess]);
        totalDays = dates.length - excess.length;
      }
    } catch (err) {
      console.warn("[historyStore] KV trim skipped:", String(err));
    }
    return { backend: "kv_cron", persisted: true, totalDays };
  }

  // Archivo local (desarrollo): read-modify-write, pero nunca sobre una lectura fallida.
  const current = await readStoredSnapshots();
  if (!current.readOk) {
    return {
      backend: "local_store",
      persisted: false,
      totalDays: null,
      error: "No se pudo leer el histórico existente: se cancela la escritura para no perderlo",
    };
  }
  const next = normalizeSnapshots([...current.snapshots, snapshot]);
  try {
    await mkdir(LOCAL_DIR, { recursive: true });
    const tmp = `${LOCAL_FILE}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(next), "utf8");
    await rename(tmp, LOCAL_FILE); // escritura atómica
    return { backend: "local_store", persisted: true, totalDays: next.length };
  } catch (err) {
    console.warn("[historyStore] Local FS write skipped:", String(err));
    return { backend: "local_store", persisted: false, totalDays: next.length, error: String(err) };
  }
}
