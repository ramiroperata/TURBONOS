import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { getKvConfig, kvCommand } from "@/lib/kvRest";
import { matchDollarSpecies } from "@/lib/portfolio/quotes";
import type { EquityClass } from "@/lib/equity/quotes";
import type { EquityDay, EquityDayQuote, EquityPaperDay, EquitySample, EquitySampleColumn } from "@/types/equityData";
import type { MarketQuote } from "@/types/turbonos";

/** Lo que se guarda varias veces por rueda. `bond`: títulos públicos y letras. `corporate`: ONs. */
export type SampleClass = EquityClass | "bond" | "corporate";

/**
 * Muestras de acciones, CEDEARs, bonos y ONs, varias por rueda. Cada una es un campo nuevo de un hash de Redis
 * ("2026-12-28 17:31"), que nunca se reescribe: una corrida que sale mal no puede dañar la anterior, y si
 * mañana cambia cómo se lee una rueda, el dato original sigue ahí.
 */
export const SAMPLE_KV_HASH: Record<SampleClass, string> = {
  stock: "turbonos:equity:stocks:v1",
  cedear: "turbonos:equity:cedears:v1",
  bond: "turbonos:samples:bonds:v1",
  corporate: "turbonos:samples:corporate:v1",
};
const LOCAL_DIR = path.join(process.cwd(), ".turbonos-cache");
const LOCAL_NAME: Record<SampleClass, string> = { stock: "equity-stock", cedear: "equity-cedear", bond: "samples-bond", corporate: "samples-corporate" };
const localFile = (assetClass: SampleClass) => path.join(LOCAL_DIR, `${LOCAL_NAME[assetClass]}.json`);

/** Retención: unos dos años. */
export const MAX_EQUITY_SESSIONS = 520;
/**
 * Bonos y ONs pesan unos 190 KB por rueda entre los dos. Con dos años, sumados a lo demás, pasarían los 250 MB
 * del plan gratuito de Upstash: en la base queda un año y lo anterior, en la copia (`historyArchive.ts`).
 */
export const MAX_BOND_SESSIONS = 260;
export const MAX_SAMPLE_SESSIONS: Record<SampleClass, number> = {
  stock: MAX_EQUITY_SESSIONS,
  cedear: MAX_EQUITY_SESSIONS,
  bond: MAX_BOND_SESSIONS,
  corporate: MAX_BOND_SESSIONS,
};
/** Una muestra de CEDEARs pesa unos 50 KB. */
const READ_BATCH_SIZE = 10;

export const SAMPLE_COLUMNS: readonly EquitySampleColumn[] = ["last", "volume", "operations", "bid", "bidSize", "ask", "askSize"];

// ---------------------------------------------------------------------------
// Muestra
// ---------------------------------------------------------------------------

export function buildEquitySample(params: Omit<EquitySample, "columns" | "rows"> & { quotes: Readonly<Record<string, MarketQuote>> }): EquitySample {
  const { quotes, ...head } = params;
  const rows: EquitySample["rows"] = {};
  for (const [symbol, q] of Object.entries(quotes)) {
    const row = [q.last, q.volume ?? null, q.operationsCount ?? null, q.bid, q.bidSize ?? null, q.ask, q.askSize ?? null];
    while (row.length > 0 && row.at(-1) === null) row.pop();
    if (row.length > 0) rows[symbol] = row;
  }
  return { ...head, columns: [...SAMPLE_COLUMNS], rows };
}

const cell = (sample: EquitySample, symbol: string, column: EquitySampleColumn): number | null =>
  sample.rows[symbol]?.[sample.columns.indexOf(column)] ?? null;

/** Junta las muestras de una rueda, en orden de hora, en una fila por papel. */
export function readEquityDay(date: string, samples: readonly EquitySample[]): EquityDay {
  const quotes = new Map<string, EquityDayQuote>();
  const prices = new Map<string, number | null>();
  for (const sample of samples) {
    for (const symbol of Object.keys(sample.rows)) {
      const quote: EquityDayQuote = quotes.get(symbol) ?? { symbol, close: null, volume: null, operations: null, books: [] };
      quotes.set(symbol, quote);
      const at = (column: EquitySampleColumn) => cell(sample, symbol, column);
      const max = (a: number | null, b: number | null) => (a === null || b === null ? (a ?? b) : Math.max(a, b));
      // El volumen es acumulado: el mayor es el último que informó la fuente antes de borrarlo.
      quote.volume = max(quote.volume, at("volume"));
      quote.operations = max(quote.operations, at("operations"));
      const [last, bid, ask] = [at("last"), at("bid"), at("ask")];
      // Sin operaciones, el último es de otra rueda.
      if (last !== null && (quote.volume ?? 0) > 0) quote.close = last;
      if (sample.session === "OPEN" && (bid !== null || ask !== null)) {
        quote.books.push({ at: sample.at, bid, bidSize: at("bidSize"), ask, askSize: at("askSize") });
      }
      prices.set(symbol, last ?? bid ?? ask ?? prices.get(symbol) ?? null);
    }
  }
  const species = matchDollarSpecies(prices);
  const papers: Record<string, EquityPaperDay> = {};
  for (const [symbol, ars] of quotes) if (!species.has(symbol)) papers[symbol] = { ars, mep: null, ccl: null };
  for (const [symbol, { paper, basis }] of species) {
    if (papers[paper]) papers[paper][basis] = quotes.get(symbol)!;
  }
  return { date, isFinal: samples.at(-1)?.session === "CLOSED", papers };
}

// ---------------------------------------------------------------------------
// Guardado
// ---------------------------------------------------------------------------

async function readLocal(assetClass: SampleClass): Promise<Record<string, EquitySample>> {
  try {
    return JSON.parse(await readFile(localFile(assetClass), "utf8")) as Record<string, EquitySample>;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return {};
    throw err;
  }
}

/** "2026-12-28 17:31", en hora de Buenos Aires. */
const fieldOf = (sample: EquitySample) =>
  `${sample.date} ${new Date(Date.parse(sample.at) - 3 * 60 * 60 * 1000).toISOString().slice(11, 16)}`;
const dateOf = (field: string) => field.slice(0, 10);

/** Los nombres de las muestras guardadas, de la más vieja a la más nueva. Lanza si la base no responde. */
async function listFields(assetClass: SampleClass): Promise<string[]> {
  const kv = getKvConfig();
  const fields = kv ? await kvCommand(kv, ["HKEYS", SAMPLE_KV_HASH[assetClass]]) : Object.keys(await readLocal(assetClass));
  if (!Array.isArray(fields)) throw new Error("HKEYS devolvió una respuesta inesperada");
  return fields.filter((f): f is string => typeof f === "string").sort();
}

async function readFields(assetClass: SampleClass, fields: readonly string[]): Promise<EquitySample[]> {
  if (fields.length === 0) return [];
  const kv = getKvConfig();
  if (!kv) {
    const saved = await readLocal(assetClass);
    return fields.flatMap((f) => (saved[f] ? [saved[f]] : []));
  }
  const values = await kvCommand(kv, ["HMGET", SAMPLE_KV_HASH[assetClass], ...fields]);
  if (!Array.isArray(values)) throw new Error("HMGET devolvió una respuesta inesperada");
  return values.flatMap((value) => {
    try {
      return typeof value === "string" ? [JSON.parse(value) as EquitySample] : [];
    } catch {
      return []; // Una muestra ilegible no invalida las demás.
    }
  });
}

/** La última muestra guardada, de cualquier rueda. */
export async function readLastEquitySample(assetClass: SampleClass): Promise<EquitySample | null> {
  const last = (await listFields(assetClass)).at(-1);
  return last ? ((await readFields(assetClass, [last]))[0] ?? null) : null;
}

/** Agrega una muestra y borra las ruedas que pasan la retención. Lanza si no se pudo guardar. */
export async function writeEquitySample(assetClass: SampleClass, sample: EquitySample): Promise<{ sessions: number | null }> {
  const kv = getKvConfig();
  const excess = (fields: string[]) => {
    const dates = [...new Set(fields.map(dateOf))].sort();
    const old = new Set(dates.slice(0, Math.max(0, dates.length - MAX_SAMPLE_SESSIONS[assetClass])));
    return { old: fields.filter((f) => old.has(dateOf(f))), sessions: dates.length - old.size };
  };
  if (!kv) {
    const saved = { ...(await readLocal(assetClass)), [fieldOf(sample)]: sample };
    const { old, sessions } = excess(Object.keys(saved));
    for (const field of old) delete saved[field];
    await mkdir(LOCAL_DIR, { recursive: true });
    const tmp = `${localFile(assetClass)}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(saved), "utf8");
    await rename(tmp, localFile(assetClass)); // escritura atómica
    return { sessions };
  }
  await kvCommand(kv, ["HSET", SAMPLE_KV_HASH[assetClass], fieldOf(sample), JSON.stringify(sample)]);
  try {
    const { old, sessions } = excess(await listFields(assetClass));
    if (old.length > 0) await kvCommand(kv, ["HDEL", SAMPLE_KV_HASH[assetClass], ...old]);
    return { sessions };
  } catch (err) {
    console.warn("[muestras] Limpieza de muestras viejas salteada:", String(err));
    return { sessions: null };
  }
}

// ---------------------------------------------------------------------------
// Lectura
// ---------------------------------------------------------------------------

/** Las ruedas pedidas que estén guardadas, en orden de fecha. Lanza si la base no responde. */
export async function readEquityDays(assetClass: EquityClass, dates: Iterable<string>): Promise<EquityDay[]> {
  const wanted = new Set(dates);
  const fields = (await listFields(assetClass)).filter((f) => wanted.has(dateOf(f)));
  const byDate = new Map<string, EquitySample[]>();
  for (let i = 0; i < fields.length; i += READ_BATCH_SIZE) {
    for (const sample of await readFields(assetClass, fields.slice(i, i + READ_BATCH_SIZE))) {
      byDate.set(sample.date, [...(byDate.get(sample.date) ?? []), sample]);
    }
  }
  return [...byDate].map(([date, samples]) => readEquityDay(date, samples));
}

/**
 * La serie de un papel en las ruedas pedidas. Lee la lista completa de cada una, así que conviene pedir
 * pocas decenas de ruedas de CEDEARs por vez.
 */
export async function readEquityHistory(
  assetClass: EquityClass,
  symbol: string,
  dates: Iterable<string>
): Promise<Array<EquityPaperDay & Pick<EquityDay, "date" | "isFinal">>> {
  const days = await readEquityDays(assetClass, dates);
  return days.flatMap(({ date, isFinal, papers }) => (papers[symbol] ? [{ date, isFinal, ...papers[symbol] }] : []));
}
