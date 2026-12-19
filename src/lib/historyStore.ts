import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { DailyMarketSnapshot } from "@/types/turbonos";

const KV_KEY = "turbonos:history:v1";
const MAX_SNAPSHOTS = 365;
const LOCAL_DIR = path.join(process.cwd(), ".turbonos-cache");
const LOCAL_FILE = path.join(LOCAL_DIR, "history.json");

function getKvConfig(): { url: string; token: string } | null {
  const url = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) {
    return { url: url.replace(/\/+$/, ""), token };
  }
  return null;
}

function normalizeSnapshots(raw: unknown): DailyMarketSnapshot[] {
  if (!Array.isArray(raw)) return [];
  const byDate = new Map<string, DailyMarketSnapshot>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const snap = item as Partial<DailyMarketSnapshot>;
    if (typeof snap.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(snap.date)) {
      continue;
    }
    byDate.set(snap.date, {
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
    });
  }
  return Array.from(byDate.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-MAX_SNAPSHOTS);
}

export async function readStoredSnapshots(): Promise<{
  backend: "kv_cron" | "local_store";
  snapshots: DailyMarketSnapshot[];
}> {
  const kv = getKvConfig();
  if (kv) {
    try {
      const res = await fetch(`${kv.url}/get/${encodeURIComponent(KV_KEY)}`, {
        headers: { Authorization: `Bearer ${kv.token}` },
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        const json = (await res.json()) as { result?: string | DailyMarketSnapshot[] | null };
        const parsed =
          typeof json.result === "string"
            ? (JSON.parse(json.result) as unknown)
            : json.result;
        return { backend: "kv_cron", snapshots: normalizeSnapshots(parsed) };
      }
    } catch (err) {
      console.warn("[historyStore] KV read failed:", String(err));
    }
    return { backend: "kv_cron", snapshots: [] };
  }

  try {
    const content = await readFile(LOCAL_FILE, "utf8");
    const parsed: unknown = JSON.parse(content);
    return { backend: "local_store", snapshots: normalizeSnapshots(parsed) };
  } catch {
    return { backend: "local_store", snapshots: [] };
  }
}

export async function upsertDailySnapshot(snapshot: DailyMarketSnapshot): Promise<{
  backend: "kv_cron" | "local_store";
  persisted: boolean;
  totalDays: number;
}> {
  const current = await readStoredSnapshots();
  const byDate = new Map(current.snapshots.map((s) => [s.date, s]));
  byDate.set(snapshot.date, snapshot);
  const next = Array.from(byDate.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-MAX_SNAPSHOTS);

  const kv = getKvConfig();
  if (kv) {
    try {
      const res = await fetch(kv.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${kv.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(["SET", KV_KEY, JSON.stringify(next)]),
        signal: AbortSignal.timeout(6000),
      });
      return {
        backend: "kv_cron",
        persisted: res.ok,
        totalDays: next.length,
      };
    } catch (err) {
      console.warn("[historyStore] KV write failed:", String(err));
      return { backend: "kv_cron", persisted: false, totalDays: next.length };
    }
  }

  try {
    await mkdir(LOCAL_DIR, { recursive: true });
    await writeFile(LOCAL_FILE, JSON.stringify(next), "utf8");
    return { backend: "local_store", persisted: true, totalDays: next.length };
  } catch (err) {
    console.warn("[historyStore] Local FS write skipped:", String(err));
    return { backend: "local_store", persisted: false, totalDays: next.length };
  }
}
