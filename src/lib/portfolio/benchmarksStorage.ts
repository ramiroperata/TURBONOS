import { BENCHMARK_PRESETS } from "@/engine/portfolio/returnPanel";
import { PORTFOLIO_EXTRA_PREFIX, readRawKey, writeKey } from "@/lib/storage";
import type { Benchmark, BenchmarkComponent, BenchmarkRef, FeedKey } from "@/types/portfolio";

/** Benchmarks propios y cuál está elegido. Vive en el navegador, como el resto de la cartera. */
const BENCHMARKS_KEY = `${PORTFOLIO_EXTRA_PREFIX}benchmarks`;

export interface SavedBenchmarks {
  /** Solo los propios: los de la app no se guardan. */
  custom: Benchmark[];
  selectedId: string;
}

export const DEFAULT_BENCHMARK_ID = "spy";
export const MAX_BENCHMARK_NAME = 60;
export const MAX_BENCHMARKS = 20;
export const MAX_COMPONENTS = 12;

const FEED_KEY = /^(bonds|stocks|cedears):[A-Z0-9.]{1,12}$/;
const isFeedKey = (v: unknown): v is FeedKey => typeof v === "string" && FEED_KEY.test(v);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function readRef(raw: unknown): BenchmarkRef | null {
  if (!isRecord(raw)) return null;
  const { kind, key, route, rate } = raw;
  if (kind === "feed" && isFeedKey(key)) return { kind, key };
  if (kind === "fx" && (route === "mep" || route === "ccl" || route === "official")) return { kind, route };
  if (kind === "cer") return { kind };
  if (kind === "rate" && (rate === "plazoFijo" || rate === "tamar")) return { kind, rate };
  return null;
}

/** El mismo activo o la misma referencia, dos veces. */
export const refId = (ref: BenchmarkRef): string =>
  ref.kind === "feed" ? ref.key : ref.kind === "fx" ? `fx:${ref.route}` : ref.kind === "rate" ? `rate:${ref.rate}` : ref.kind;

/** Un ticker a medio borrar cambia el benchmark: si un componente no se puede leer, se descarta entero. */
export function sanitizeBenchmark(raw: unknown): Benchmark | null {
  if (!isRecord(raw) || !Array.isArray(raw.components)) return null;
  const { id, name } = raw;
  if (typeof id !== "string" || typeof name !== "string" || id.trim() === "" || name.trim() === "") return null;
  if (BENCHMARK_PRESETS.some((b) => b.id === id.trim())) return null;
  const byRef = new Map<string, BenchmarkComponent>();
  for (const item of raw.components) {
    const ref = isRecord(item) ? readRef(item.ref) : null;
    const weight = isRecord(item) ? item.weightPct : null;
    if (!ref || typeof weight !== "number" || !Number.isFinite(weight) || weight <= 0) return null;
    byRef.set(refId(ref), { ref, weightPct: weight + (byRef.get(refId(ref))?.weightPct ?? 0) });
  }
  if (byRef.size === 0 || byRef.size > MAX_COMPONENTS) return null;
  return { id: id.trim(), name: name.trim().slice(0, MAX_BENCHMARK_NAME), components: [...byRef.values()], custom: true };
}

export function sanitizeSavedBenchmarks(raw: unknown): SavedBenchmarks {
  const saved = isRecord(raw) ? raw : {};
  const custom: Benchmark[] = [];
  for (const item of Array.isArray(saved.custom) ? saved.custom : []) {
    const clean = sanitizeBenchmark(item);
    if (clean && custom.length < MAX_BENCHMARKS && !custom.some((b) => b.id === clean.id)) custom.push(clean);
  }
  const isKnown = [...BENCHMARK_PRESETS, ...custom].some((b) => b.id === saved.selectedId);
  return { custom, selectedId: isKnown ? (saved.selectedId as string) : DEFAULT_BENCHMARK_ID };
}

export const readRawBenchmarks = (): string | null => readRawKey(BENCHMARKS_KEY);

export function parseBenchmarks(raw: string | null): SavedBenchmarks {
  if (!raw) return sanitizeSavedBenchmarks(null);
  try {
    return sanitizeSavedBenchmarks(JSON.parse(raw));
  } catch {
    return sanitizeSavedBenchmarks(null);
  }
}

export function saveBenchmarks(saved: SavedBenchmarks): boolean {
  const clean = sanitizeSavedBenchmarks(saved);
  const isDefault = clean.custom.length === 0 && clean.selectedId === DEFAULT_BENCHMARK_ID;
  return writeKey(BENCHMARKS_KEY, isDefault ? null : JSON.stringify(clean));
}
