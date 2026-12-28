import type { ContractSeries } from "@/engine/futures/relations";
import { kvCommand, parseHashReply, type KvConfig } from "@/lib/kvRest";
import type { ClosingRow } from "@/lib/matbaRofex";

/**
 * Histórico de futuros de dólar: un campo por contrato en un hash de Redis. Las relaciones leen
 * contratos enteros, y un contrato vencido no cambia más. Sale completo de los cierres de A3 desde
 * enero de 2020, así que se puede volver a armar en cualquier momento.
 */
export const KV_FUTURES_HASH_KEY = "turbonos:history:rofex:v1";
/** Contratos por comando: cada uno pesa unos 10 KB. */
const KV_BATCH_SIZE = 20;

/** [fecha, ajuste, máximo, mínimo, volumen, contratos abiertos] */
export type StoredSession = readonly [string, number, number | null, number | null, number | null, number | null];

export interface ContractHistory {
  symbol: string;
  maturityDate: string;
  sessions: StoredSession[];
}

/** Agrupa los cierres por contrato, ordenados por fecha. */
export function buildContractHistories(rows: readonly ClosingRow[], todayISO: string): ContractHistory[] {
  const bySymbol = new Map<string, { maturityDate: string; sessions: Map<string, StoredSession> }>();
  for (const r of rows) {
    const contract = bySymbol.get(r.symbol) ?? { maturityDate: r.maturityDate, sessions: new Map<string, StoredSession>() };
    contract.sessions.set(r.date, [r.date, r.settlement, r.high, r.low, r.volume, r.openInterest]);
    bySymbol.set(r.symbol, contract);
  }
  return [...bySymbol]
    .map(([symbol, { maturityDate, sessions }]) => {
      const sorted = [...sessions.values()].sort(([a], [b]) => a.localeCompare(b));
      // Ya vencido, manda la última rueda en que operó: el calendario de los años viejos puede errar un feriado.
      const lastISO = sorted[sorted.length - 1][0];
      const expired = maturityDate < todayISO && sorted[sorted.length - 1][5] === 0;
      return { symbol, maturityDate: expired ? lastISO : maturityDate, sessions: sorted };
    })
    .sort((a, b) => a.maturityDate.localeCompare(b.maturityDate));
}

/** Suma los cierres nuevos a lo guardado. En la misma fecha gana el nuevo: A3 puede corregir un ajuste. */
export function mergeContractHistory(stored: ContractHistory | null, next: ContractHistory): ContractHistory {
  if (!stored) return next;
  const sessions = new Map([...stored.sessions, ...next.sessions].map((s) => [s[0], s]));
  return { ...next, sessions: [...sessions.values()].sort(([a], [b]) => a.localeCompare(b)) };
}

export const toContractSeries = ({ symbol, maturityDate, sessions }: ContractHistory): ContractSeries => ({
  symbol,
  maturityDate,
  settlements: sessions.map(([date, settlement]) => [date, settlement] as const),
});

/** Lo guardado, por contrato. Lanza si Redis no responde: con una lectura fallida no hay que escribir. */
export async function readContractHistories(kv: KvConfig, symbols?: readonly string[]): Promise<Map<string, ContractHistory>> {
  if (symbols?.length === 0) return new Map();
  const values = symbols
    ? await kvCommand(kv, ["HMGET", KV_FUTURES_HASH_KEY, ...symbols])
    : Object.values(parseHashReply(await kvCommand(kv, ["HGETALL", KV_FUTURES_HASH_KEY])));
  if (!Array.isArray(values)) return new Map();
  return new Map(
    values.flatMap((value) => {
      if (typeof value !== "string") return [];
      const history = JSON.parse(value) as ContractHistory;
      return [[history.symbol, history] as const];
    })
  );
}

/** El primer contrato que publica A3. */
const FIRST_CONTRACT = "DLR/ENE20";

/** Ya se cargó la historia desde 2020: la carga guarda el primer contrato al final, así una cortada no cuenta. */
export const hasFullHistory = async (kv: KvConfig) => (await readContractHistories(kv, [FIRST_CONTRACT])).size > 0;

/** Lee lo guardado, le suma lo nuevo y lo escribe de a lotes, del contrato más largo al más viejo. Devuelve cuántos guardó. */
export async function saveContractHistories(kv: KvConfig, histories: readonly ContractHistory[]): Promise<number> {
  const newestFirst = [...histories].reverse();
  for (let i = 0; i < newestFirst.length; i += KV_BATCH_SIZE) {
    const batch = newestFirst.slice(i, i + KV_BATCH_SIZE);
    const stored = await readContractHistories(kv, batch.map((h) => h.symbol));
    const fields = batch.flatMap((h) => [h.symbol, JSON.stringify(mergeContractHistory(stored.get(h.symbol) ?? null, h))]);
    await kvCommand(kv, ["HSET", KV_FUTURES_HASH_KEY, ...fields], 15_000);
  }
  return histories.length;
}
