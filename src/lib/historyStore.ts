import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { subArgSessions } from "@/lib/calendarAR";
import { serializableSnapshot, upgradeStoredSnapshot } from "@/lib/historyFlowFixes";
import type { DailyCurveSnapshot } from "@/lib/curveHistory";
import { getKvConfig, kvCommand } from "@/lib/kvRest";
import type { DailyCorporateSnapshot, DailyMarketSnapshot, DailySnapshotBondEntry } from "@/types/turbonos";

/**
 * Un campo por día en un hash de Redis (HSET turbonos:history:v2 <fecha> <json>).
 * Guardar un día nunca reescribe los demás: solo se lee y fusiona la fecha que se
 * escribe, así que una lectura fallida o dos crons simultáneos no pueden borrar el
 * histórico, y cada request lleva pocos snapshots (lejos de los límites de Upstash).
 */
export const KV_HASH_KEY = "turbonos:history:v2";
/** Formato anterior: un único string JSON con todo el arreglo. Se sigue leyendo y se fusiona. */
export const KV_LEGACY_KEY = "turbonos:history:v1";
/**
 * ONs, un campo por día. Va en su propio hash: cada día trae cientos de especies y sumarlas a
 * `turbonos:history:v2` haría que /api/history, que lo lee entero, pase el tope de Upstash.
 */
export const KV_CORPORATE_HASH_KEY = "turbonos:history:corporate:v1";
/** Curvas calibradas compactas (ARS nominal/TAMAR, CER real, USD NY/ARG), un campo por día. */
export const KV_CURVES_HASH_KEY = "turbonos:curves:v1";
/** Retención: ~2 años de ruedas hábiles. */
export const MAX_SNAPSHOTS = 520;
/** Las ONs no se leen enteras en ninguna ruta, así que pueden guardar unos 4 años. */
export const MAX_CORPORATE_SNAPSHOTS = 1040;
/** Las curvas ocupan pocos KB por rueda: ~4 años de ruedas hábiles. */
export const MAX_CURVE_SNAPSHOTS = 1040;
/** Ruedas que necesita la vista de 1 año. */
export const HISTORY_TARGET_SESSIONS = 252;
/** Snapshots por comando al leer o escribir en lote (~10 KB cada uno). */
const KV_BATCH_SIZE = 25;
const LOCAL_DIR = path.join(process.cwd(), ".turbonos-cache");
const LOCAL_FILE = path.join(LOCAL_DIR, "history.json");
const LOCAL_CORPORATE_FILE = path.join(LOCAL_DIR, "history-corporate.json");
const LOCAL_CURVES_FILE = path.join(LOCAL_DIR, "history-curves.json");

type Backend = "kv_cron" | "local_store";

export interface StoredSnapshotsResult {
  backend: Backend;
  snapshots: DailyMarketSnapshot[];
  /** false si el almacenamiento no pudo leerse (error de red, 5xx, JSON corrupto). */
  readOk: boolean;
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

/** Igual que normalizeSnapshots, para lo que viene del almacenamiento (puede ser viejo). */
const parseStored = (raw: unknown): DailyMarketSnapshot[] =>
  normalizeSnapshots(Array.isArray(raw) ? raw.map(upgradeStoredSnapshot) : raw);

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
  return parseStored(items);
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
      snapshots: parseStored(JSON.parse(content)),
      readOk: true,
    };
  } catch (err) {
    const notFound = (err as NodeJS.ErrnoException)?.code === "ENOENT";
    if (!notFound) console.warn("[historyStore] Local read failed:", String(err));
    return { backend: "local_store", snapshots: [], readOk: notFound };
  }
}

export type SnapshotMergeMode = "CRON_WINS" | "FILL_MISSING_ONLY";

/**
 * Fusiona dos versiones de la misma rueda, campo por campo y bono por bono, sin perder
 * nunca un dato existente:
 * - CRON_WINS: lo no nulo de `incoming` pisa a `existing`.
 * - FILL_MISSING_ONLY: `existing` manda; `incoming` solo completa huecos.
 */
export function mergeDailySnapshots(
  existing: DailyMarketSnapshot | undefined,
  incoming: DailyMarketSnapshot,
  mode: SnapshotMergeMode
): DailyMarketSnapshot {
  if (!existing) return incoming;
  const [first, second] = mode === "CRON_WINS" ? [incoming, existing] : [existing, incoming];

  const familyVolumesArsM: Record<string, number> = {};
  for (const k of new Set([
    ...Object.keys(existing.familyVolumesArsM),
    ...Object.keys(incoming.familyVolumesArsM),
  ])) {
    const v = first.familyVolumesArsM[k] ?? second.familyVolumesArsM[k];
    if (typeof v === "number") familyVolumesArsM[k] = v;
  }

  const bonds: Record<string, DailySnapshotBondEntry> = {};
  for (const tk of new Set([...Object.keys(existing.bonds), ...Object.keys(incoming.bonds)])) {
    const a = first.bonds[tk];
    const b = second.bonds[tk];
    const bidAskPct = a?.bidAskPct ?? b?.bidAskPct;
    bonds[tk] = {
      price: a?.price ?? b?.price ?? null,
      yieldPct: a?.yieldPct ?? b?.yieldPct ?? null,
      spreadVsCurveBps: a?.spreadVsCurveBps ?? b?.spreadVsCurveBps ?? null,
      volumeArsM: a?.volumeArsM ?? b?.volumeArsM ?? null,
      ...(bidAskPct !== undefined ? { bidAskPct } : {}),
    };
  }

  return {
    date: existing.date,
    capturedAt: first.capturedAt,
    mep: first.mep ?? second.mep ?? null,
    ccl: first.ccl ?? second.ccl ?? null,
    embiBps: first.embiBps ?? second.embiBps ?? null,
    caucion1dTna: first.caucion1dTna ?? second.caucion1dTna ?? null,
    ggalPctChange: first.ggalPctChange ?? second.ggalPctChange ?? null,
    familyVolumesArsM,
    bonds,
  };
}

/**
 * true si lo guardado ya alcanza para la vista de 1 año: cada ticker tiene precio en
 * `target` ruedas de la ventana. Se mide por bono y no por cantidad de días porque el
 * backfill persistido trae solo soberanos USD: contar días cortaría la serie CER.
 */
export function storedCoversHistoryWindow(
  stored: DailyMarketSnapshot[],
  tickers: string[],
  todayISO: string,
  target = HISTORY_TARGET_SESSIONS
): boolean {
  const windowStart = subArgSessions(todayISO, target);
  const inWindow = stored.filter((s) => s.date >= windowStart && s.date <= todayISO);
  if (inWindow.length < target) return false;
  return tickers.every(
    (tk) => inWindow.filter((s) => typeof s.bonds[tk]?.price === "number").length >= target
  );
}

/** true si lo guardado ya tiene el MEP y el CCL de un año: no hace falta pedir los cierres públicos. */
export function storedCoversFx(stored: DailyMarketSnapshot[], todayISO: string, target = HISTORY_TARGET_SESSIONS): boolean {
  const windowStart = subArgSessions(todayISO, target);
  return stored.filter((s) => s.date >= windowStart && s.date <= todayISO && s.mep !== null && s.ccl !== null).length >= target;
}

/** Une lo guardado con el backfill de Data912: lo guardado gana siempre, el backfill completa. */
export function mergeStoredWithBackfill(
  stored: DailyMarketSnapshot[],
  backfill: DailyMarketSnapshot[]
): DailyMarketSnapshot[] {
  const byDate = new Map(stored.map((s) => [s.date, s]));
  for (const b of backfill) {
    byDate.set(b.date, mergeDailySnapshots(byDate.get(b.date), b, "FILL_MISSING_ONLY"));
  }
  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
}

export interface SnapshotUpsertPlan {
  /** Snapshots ya fusionados que hay que escribir, en orden de fecha. */
  toWrite: DailyMarketSnapshot[];
  newDates: string[];
  updatedDates: string[];
  unchangedDates: string[];
}

/** Qué cambiaría al aplicar `incoming` sobre `existing`, sin escribir nada. */
export function planSnapshotUpserts(
  existing: DailyMarketSnapshot[],
  incoming: DailyMarketSnapshot[],
  mode: SnapshotMergeMode
): SnapshotUpsertPlan {
  const byDate = new Map(existing.map((s) => [s.date, s]));
  const plan: SnapshotUpsertPlan = { toWrite: [], newDates: [], updatedDates: [], unchangedDates: [] };
  for (const snap of normalizeSnapshots(incoming)) {
    const prev = byDate.get(snap.date);
    const merged = mergeDailySnapshots(prev, snap, mode);
    if (prev && isDeepStrictEqual(prev, merged)) {
      plan.unchangedDates.push(snap.date);
      continue;
    }
    plan.toWrite.push(merged);
    (prev ? plan.updatedDates : plan.newDates).push(snap.date);
  }
  return plan;
}

/** Backend que usarían las lecturas y escrituras con las variables de entorno actuales. */
export function getHistoryBackend(): Backend {
  return getKvConfig() ? "kv_cron" : "local_store";
}

export interface UpsertSnapshotResult {
  backend: Backend;
  persisted: boolean;
  totalDays: number | null;
  error?: string;
}

export interface UpsertBatchResult extends UpsertSnapshotResult {
  /** Días efectivamente escritos (los que no cambian no se reescriben). */
  written: number;
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Lee solo las fechas pedidas del hash y, si se pide, las del formato viejo (v1). */
async function readKvDays(
  kv: { url: string; token: string },
  dates: string[],
  includeLegacy: boolean
): Promise<DailyMarketSnapshot[]> {
  const items: unknown[] = [];
  if (includeLegacy) {
    const legacyRaw = await kvCommand(kv, ["GET", KV_LEGACY_KEY]);
    if (typeof legacyRaw === "string" && legacyRaw) {
      const legacy: unknown = JSON.parse(legacyRaw);
      if (Array.isArray(legacy)) items.push(...legacy);
    }
  }
  for (const lote of chunk(dates, KV_BATCH_SIZE)) {
    const values = await kvCommand(kv, ["HMGET", KV_HASH_KEY, ...lote]);
    if (!Array.isArray(values) || values.length !== lote.length) {
      throw new Error("KV HMGET devolvió una respuesta inesperada");
    }
    for (const value of values) {
      if (typeof value !== "string") continue;
      try {
        items.push(JSON.parse(value));
      } catch {
        // Un día corrupto es ilegible para la app: se trata como ausente
      }
    }
  }
  const wanted = new Set(dates);
  return parseStored(items).filter((s) => wanted.has(s.date));
}

/** Borra los días más viejos que excedan MAX_SNAPSHOTS. Si falla, se reintenta en la próxima corrida. */
async function trimKvSnapshots(
  kv: { url: string; token: string },
  hashKey: string = KV_HASH_KEY,
  maxDays = MAX_SNAPSHOTS
): Promise<number | null> {
  try {
    const fields = await kvCommand(kv, ["HKEYS", hashKey]);
    if (!Array.isArray(fields)) return null;
    const dates = fields.filter((f): f is string => typeof f === "string").sort();
    const excess = dates.slice(0, Math.max(0, dates.length - maxDays));
    if (excess.length > 0) await kvCommand(kv, ["HDEL", hashKey, ...excess]);
    return dates.length - excess.length;
  } catch (err) {
    console.warn("[historyStore] KV trim skipped:", String(err));
    return null;
  }
}

/**
 * Guarda varios días fusionándolos con lo existente (ver mergeDailySnapshots), en lotes
 * ordenados por fecha y respetando MAX_SNAPSHOTS. Es idempotente: un día que no cambia
 * no se reescribe, y si un lote falla alcanza con volver a correrlo.
 */
export async function upsertDailySnapshotsBatch(
  snapshots: DailyMarketSnapshot[],
  mode: SnapshotMergeMode
): Promise<UpsertBatchResult> {
  const incoming = normalizeSnapshots(snapshots);
  const kv = getKvConfig();
  if (kv) {
    let existing: DailyMarketSnapshot[] = [];
    try {
      // Al rellenar huecos, un día que solo está en v1 también cuenta como existente:
      // escribirlo en v2 sin fusionar lo taparía.
      existing = await readKvDays(kv, incoming.map((s) => s.date), mode === "FILL_MISSING_ONLY");
    } catch (err) {
      console.warn("[historyStore] KV read before write failed:", String(err));
      if (mode === "FILL_MISSING_ONLY") {
        return { backend: "kv_cron", persisted: false, totalDays: null, written: 0, error: String(err) };
      }
      // El cron escribe igual: perder la rueda de hoy es irrecuperable.
    }
    const { toWrite } = planSnapshotUpserts(existing, incoming, mode);
    let written = 0;
    try {
      for (const lote of chunk(toWrite, KV_BATCH_SIZE)) {
        await kvCommand(kv, [
          "HSET",
          KV_HASH_KEY,
          ...lote.flatMap((s) => [s.date, JSON.stringify(serializableSnapshot(s))]),
        ]);
        written += lote.length;
      }
    } catch (err) {
      console.warn("[historyStore] KV write failed:", String(err));
      return { backend: "kv_cron", persisted: false, totalDays: null, written, error: String(err) };
    }
    return { backend: "kv_cron", persisted: true, totalDays: await trimKvSnapshots(kv), written };
  }

  // Archivo local (desarrollo): read-modify-write, pero nunca sobre una lectura fallida.
  const current = await readStoredSnapshots();
  if (!current.readOk) {
    return {
      backend: "local_store",
      persisted: false,
      totalDays: null,
      written: 0,
      error: "No se pudo leer el histórico existente: se cancela la escritura para no perderlo",
    };
  }
  const { toWrite } = planSnapshotUpserts(current.snapshots, incoming, mode);
  if (toWrite.length === 0) {
    return { backend: "local_store", persisted: true, totalDays: current.snapshots.length, written: 0 };
  }
  const next = normalizeSnapshots([...current.snapshots, ...toWrite]);
  try {
    await mkdir(LOCAL_DIR, { recursive: true });
    const tmp = `${LOCAL_FILE}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(next.map(serializableSnapshot)), "utf8");
    await rename(tmp, LOCAL_FILE); // escritura atómica
    return { backend: "local_store", persisted: true, totalDays: next.length, written: toWrite.length };
  } catch (err) {
    console.warn("[historyStore] Local FS write skipped:", String(err));
    return {
      backend: "local_store",
      persisted: false,
      totalDays: current.snapshots.length,
      written: 0,
      error: String(err),
    };
  }
}

/** Guarda la rueda del cron: pisa el día con lo nuevo sin borrar lo que esta corrida no trajo. */
export async function upsertDailySnapshot(
  snapshot: DailyMarketSnapshot
): Promise<UpsertSnapshotResult> {
  const { backend, persisted, totalDays, error } = await upsertDailySnapshotsBatch(
    [snapshot],
    "CRON_WINS"
  );
  return { backend, persisted, totalDays, ...(error !== undefined ? { error } : {}) };
}

async function readLocalCorporate(): Promise<Record<string, DailyCorporateSnapshot>> {
  try {
    return JSON.parse(await readFile(LOCAL_CORPORATE_FILE, "utf8")) as Record<string, DailyCorporateSnapshot>;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return {};
    throw err;
  }
}

/** Guarda las ONs de una rueda. Si el día ya estaba, queda la captura más nueva. */
export async function writeCorporateSnapshot(snapshot: DailyCorporateSnapshot): Promise<UpsertSnapshotResult> {
  return writeCorporateSnapshots([snapshot]);
}

/** Pisa los días que recibe: para rellenar historia, pasarle solo los que no están guardados. */
export async function writeCorporateSnapshots(snapshots: DailyCorporateSnapshot[]): Promise<UpsertSnapshotResult> {
  const kv = getKvConfig();
  const backend: Backend = kv ? "kv_cron" : "local_store";
  try {
    if (kv) {
      for (const lote of chunk(snapshots, KV_BATCH_SIZE)) {
        await kvCommand(kv, ["HSET", KV_CORPORATE_HASH_KEY, ...lote.flatMap((s) => [s.date, JSON.stringify(s)])]);
      }
      return {
        backend,
        persisted: true,
        totalDays: await trimKvSnapshots(kv, KV_CORPORATE_HASH_KEY, MAX_CORPORATE_SNAPSHOTS),
      };
    }
    const byDate = { ...(await readLocalCorporate()), ...Object.fromEntries(snapshots.map((s) => [s.date, s])) };
    const kept = Object.keys(byDate).sort().slice(-MAX_CORPORATE_SNAPSHOTS);
    await mkdir(LOCAL_DIR, { recursive: true });
    const tmp = `${LOCAL_CORPORATE_FILE}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(Object.fromEntries(kept.map((d) => [d, byDate[d]]))), "utf8");
    await rename(tmp, LOCAL_CORPORATE_FILE);
    return { backend, persisted: true, totalDays: kept.length };
  } catch (err) {
    console.warn("[historyStore] Corporate write failed:", String(err));
    return { backend, persisted: false, totalDays: null, error: String(err) };
  }
}

/** Fechas con ONs guardadas, en orden. Lanza si el almacenamiento no responde. */
export async function readCorporateSnapshotDates(): Promise<string[]> {
  const kv = getKvConfig();
  const fields = kv ? await kvCommand(kv, ["HKEYS", KV_CORPORATE_HASH_KEY]) : Object.keys(await readLocalCorporate());
  return Array.isArray(fields) ? fields.filter((f): f is string => typeof f === "string").sort() : [];
}

async function readLocalCurves(): Promise<Record<string, DailyCurveSnapshot>> {
  try {
    return JSON.parse(await readFile(LOCAL_CURVES_FILE, "utf8")) as Record<string, DailyCurveSnapshot>;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return {};
    throw err;
  }
}

/** Guarda las curvas calibradas de una rueda. Si el día ya estaba, queda la captura más nueva. */
export async function writeCurveSnapshot(snapshot: DailyCurveSnapshot): Promise<UpsertSnapshotResult> {
  const kv = getKvConfig();
  const backend: Backend = kv ? "kv_cron" : "local_store";
  try {
    if (kv) {
      await kvCommand(kv, ["HSET", KV_CURVES_HASH_KEY, snapshot.date, JSON.stringify(snapshot)]);
      return {
        backend,
        persisted: true,
        totalDays: await trimKvSnapshots(kv, KV_CURVES_HASH_KEY, MAX_CURVE_SNAPSHOTS),
      };
    }
    const byDate = { ...(await readLocalCurves()), [snapshot.date]: snapshot };
    const kept = Object.keys(byDate).sort().slice(-MAX_CURVE_SNAPSHOTS);
    await mkdir(LOCAL_DIR, { recursive: true });
    const tmp = `${LOCAL_CURVES_FILE}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(Object.fromEntries(kept.map((d) => [d, byDate[d]]))), "utf8");
    await rename(tmp, LOCAL_CURVES_FILE);
    return { backend, persisted: true, totalDays: kept.length };
  } catch (err) {
    console.warn("[historyStore] Curves write failed:", String(err));
    return { backend, persisted: false, totalDays: null, error: String(err) };
  }
}

/** Fechas con curvas calibradas guardadas, en orden. Lanza si el almacenamiento no responde. */
export async function readCurveSnapshotDates(): Promise<string[]> {
  const kv = getKvConfig();
  const fields = kv ? await kvCommand(kv, ["HKEYS", KV_CURVES_HASH_KEY]) : Object.keys(await readLocalCurves());
  return Array.isArray(fields) ? fields.filter((f): f is string => typeof f === "string").sort() : [];
}

/** Lee los snapshots de curvas de las fechas pedidas en lotes, descartando entradas corruptas. */
export async function readCurveSnapshots(dates: readonly string[]): Promise<DailyCurveSnapshot[]> {
  const wanted = [...new Set(dates)].sort();
  if (wanted.length === 0) return [];
  const kv = getKvConfig();
  const out: DailyCurveSnapshot[] = [];
  if (kv) {
    for (const lote of chunk(wanted, KV_BATCH_SIZE)) {
      const values = await kvCommand(kv, ["HMGET", KV_CURVES_HASH_KEY, ...lote]);
      if (!Array.isArray(values)) continue;
      for (const raw of values) {
        if (typeof raw !== "string") continue;
        try {
          const parsed = JSON.parse(raw) as Partial<DailyCurveSnapshot>;
          if (parsed && typeof parsed.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(parsed.date)) {
            out.push(parsed as DailyCurveSnapshot);
          }
        } catch {
          // Una entrada corrupta no invalida el resto.
        }
      }
    }
    return out.sort((a, b) => a.date.localeCompare(b.date));
  }
  const byDate = await readLocalCurves();
  for (const date of wanted) {
    const snap = byDate[date];
    if (snap && typeof snap.date === "string") out.push(snap);
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
