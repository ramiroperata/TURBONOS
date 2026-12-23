/**
 * Cliente mínimo de Redis por REST (Upstash o Vercel KV). Lo comparten el histórico de
 * precios y el monitor macro.
 */
export interface KvConfig {
  url: string;
  token: string;
}

export function getKvConfig(): KvConfig | null {
  const url = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) {
    return { url: url.replace(/\/+$/, ""), token };
  }
  return null;
}

/** Ejecuta un comando y devuelve su resultado. Lanza si Redis no responde o informa un error. */
export async function kvCommand(kv: KvConfig, command: Array<string>, timeoutMs = 6000): Promise<unknown> {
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

/** HGETALL por REST devuelve [campo, valor, campo, valor, …]. */
export function parseHashReply(reply: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!Array.isArray(reply)) return out;
  for (let i = 0; i + 1 < reply.length; i += 2) {
    const [field, value] = [reply[i], reply[i + 1]];
    if (typeof field === "string" && typeof value === "string") out[field] = value;
  }
  return out;
}
