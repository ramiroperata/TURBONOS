import { normalTurnover } from "@/engine/equity/liquidity";
import { turnoverInPesos, type SpeciesBars } from "@/engine/portfolio/liquidity";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { isArgTradingDay } from "@/lib/calendarAR";
import type { FxHistoryPoint } from "@/lib/historyBackfill";
import { fetchFromSource, SourceBreaker } from "@/lib/macro/sources/sourceFetch";
import { paysInDollars } from "@/lib/pastBondFlows";
import { parseFeedKey } from "@/lib/portfolio/historyPayload";
import { bondOfSpecies } from "@/lib/portfolio/priceHistory";
import type { NormalTurnover } from "@/types/equity";
import type { FeedKey } from "@/types/portfolio";

/**
 * Lo que opera un bono o una ON en una rueda normal, sumando sus especies en pesos, D y C. Sale de las barras
 * diarias de BYMA, plazo 24 hs: Data912 no tiene historia de la mayoría de las letras, los BOPREAL y las ONs,
 * y cuando la tiene informa el mismo volumen. Solo servidor.
 */
const BYMA_HISTORY = "https://open.bymadata.com.ar/vanoms-be-core/rest/api/bymadata/free/chart/historical-series/history";
/** Alcanza para 20 ruedas con feriados en el medio. */
const WINDOW_DAYS = 50;
const REVALIDATE_SEC = 3600;
const TIMEOUT_MS = 6000;
/** Lo que no llegó en este tiempo queda sin volumen normal: no puede demorar la historia de precios. */
const BUDGET_MS = 12_000;
const CONCURRENCY = 6;
const ATTEMPTS = 2;
const DAY_MS = 86_400_000;
/** Con BYMA caída, la historia de precios no espera el plazo de cada especie. */
const breaker = new SourceBreaker();

type Bars = SpeciesBars["bars"];

function parseBars(json: unknown): Bars {
  const { s, t, c, v } = (json ?? {}) as { s?: unknown; t?: unknown; c?: unknown; v?: unknown };
  // La especie existe o no: en los dos casos contestó, y no operó.
  if (s === "no_data") return [];
  if (s !== "ok" || !Array.isArray(t) || !Array.isArray(c) || !Array.isArray(v)) throw new Error("respuesta inesperada");
  return t.flatMap((seconds: unknown, i) => {
    const [close, volume] = [c[i], v[i]] as unknown[];
    if (typeof seconds !== "number" || typeof close !== "number" || typeof volume !== "number") return [];
    // Argentina es UTC−3 todo el año.
    return [{ date: new Date((seconds - 3 * 3600) * 1000).toISOString().slice(0, 10), close, volume }];
  });
}

/** null: no contestó. */
async function fetchBars(ticker: string, todayISO: string, deadlineMs: number): Promise<Bars | null> {
  const to = Date.parse(`${todayISO}T00:00:00Z`) + 2 * DAY_MS;
  const query = new URLSearchParams({
    symbol: `${ticker} 24HS`,
    resolution: "D",
    from: String(to / 1000 - WINDOW_DAYS * 86_400),
    to: String(to / 1000),
  });
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const left = deadlineMs - Date.now();
    if (left <= 0 || breaker.isOpen) return null;
    try {
      return await fetchFromSource(
        `${BYMA_HISTORY}?${query}`,
        "BYMA",
        breaker,
        { headers: { Accept: "application/json", "User-Agent": "TURBONOS/1.0" }, next: { revalidate: REVALIDATE_SEC } },
        async (res) => parseBars(await res.json()),
        Math.min(TIMEOUT_MS, left)
      );
    } catch {
      // Se reintenta una vez; con la fuente caída, corta `breaker`.
    }
  }
  return null;
}

/** Barras de cada especie de los bonos pedidos, por ticker. Falta la que no contestó. */
export async function fetchBondBars(keys: readonly FeedKey[]): Promise<ReadonlyMap<string, Bars>> {
  const tickers = [...new Set(keys.flatMap((key) => speciesOf(key).map((s) => s.ticker)))];
  const todayISO = getTodayBuenosAiresISO();
  const deadlineMs = Date.now() + BUDGET_MS;
  const out = new Map<string, Bars>();
  let next = 0;
  const worker = async () => {
    while (next < tickers.length) {
      const ticker = tickers[next++];
      const bars = await fetchBars(ticker, todayISO, deadlineMs);
      if (bars) out.set(ticker, bars);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tickers.length) }, worker));
  if (out.size < tickers.length) console.warn(`[portfolio/history] BYMA no dio el volumen de ${tickers.length - out.size} de ${tickers.length} especies`);
  return out;
}

function speciesOf(key: FeedKey): Array<{ ticker: string; fx: SpeciesBars["fx"] }> {
  const parsed = parseFeedKey(key);
  const bond = parsed?.kind === "bonds" ? bondOfSpecies(parsed.ticker)?.bond : undefined;
  if (!bond) return [];
  return [
    { ticker: bond.ticker, fx: null },
    ...(paysInDollars(bond) && bond.tickerMEP ? [{ ticker: bond.tickerMEP, fx: "mep" as const }] : []),
    ...(paysInDollars(bond) && bond.tickerCCL ? [{ ticker: bond.tickerCCL, fx: "ccl" as const }] : []),
  ];
}

/**
 * Mediana de lo operado en las ruedas anteriores a `latestSessionISO`, con la misma cuenta que las acciones: una
 * rueda sin operar vale cero. Sin una de las especies no hay dato, porque la suma quedaría corta.
 */
export function bondNormals(
  keys: readonly FeedKey[],
  input: {
    bars: ReadonlyMap<string, Bars>;
    sessions: ReadonlyArray<{ date: string }>;
    fx: readonly FxHistoryPoint[];
    latestSessionISO: string;
  }
): Record<string, NormalTurnover> {
  const { bars, sessions, fx, latestSessionISO } = input;
  const previous = sessions
    .map((s) => s.date)
    .filter((d) => d < latestSessionISO && isArgTradingDay(d))
    .sort();
  return Object.fromEntries(
    keys.flatMap((key) => {
      const species = speciesOf(key);
      if (species.length === 0 || species.some((s) => !bars.has(s.ticker))) return [];
      const byDate = turnoverInPesos(species.map((s) => ({ bars: bars.get(s.ticker)!, fx: s.fx })), fx);
      const normal = byDate && normalTurnover(byDate, previous);
      return normal ? [[key, { ...normal, medianArs: Math.round(normal.medianArs) }]] : [];
    })
  );
}
