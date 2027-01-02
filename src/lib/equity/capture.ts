import { isDeepStrictEqual } from "node:util";
import { bondProviders, type BondSampleClass } from "@/lib/bondSamples";
import { getEquitySessionAR, getLatestSessionISO, getMarketSessionAR, isArgTradingDay } from "@/lib/calendarAR";
import { equityProviders } from "@/lib/equity/quotes";
import { buildEquitySample, readLastEquitySample, writeEquitySample, type SampleClass } from "@/lib/equity/snapshotStore";
import { resolvePriceFeed } from "@/lib/priceFeedResilience";
import type { FeedFetchOptions } from "@/lib/publicPriceFeeds";

/** Lo que no se guarda hoy no se puede volver a pedir mañana: tres intentos antes de ir al respaldo. */
const FEED_OPTIONS: FeedFetchOptions = { init: { cache: "no-store" }, retryDelaysMs: [1_500, 3_000], attemptTimeoutMs: 5_000 };
/** Mayor que los tres intentos juntos (19,5 s). Con el respaldo detrás y la base, entra en los 60 s de la tarea. */
const PROVIDER_BUDGET_MS = 20_000;

export type SampleCaptureResult =
  | { status: "saved"; species: number; withBook: number; withVolume: number; sources: Record<string, number>; bytes: number; sessions: number | null; warnings?: string[] }
  | { status: "skipped"; reason: string }
  | { status: "failed"; stage: "feed" | "store"; error: string };

/** Por qué no hay nada que guardar ahora. null si hay una rueda en curso o terminada hoy. */
export function captureSkipReason(now: Date): string | null {
  const today = new Date(now.getTime() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
  if (!isArgTradingDay(today)) return "Día sin negociación: no hay rueda que capturar";
  return getLatestSessionISO(now) === today ? null : "La rueda todavía no abrió";
}

const isBondClass = (c: SampleClass): c is BondSampleClass => c === "bond" || c === "corporate";

/** Guarda la lista completa de acciones, CEDEARs, bonos u ONs como está ahora. Nunca lanza. */
export async function captureSampleClass(assetClass: SampleClass, now: Date = new Date()): Promise<SampleCaptureResult> {
  const skip = captureSkipReason(now);
  if (skip) return { status: "skipped", reason: skip };

  const feed = await resolvePriceFeed({
    providers: isBondClass(assetClass)
      ? bondProviders(assetClass, FEED_OPTIONS, now)
      : equityProviders(assetClass, "CAPTURE", FEED_OPTIONS, now),
    breakers: {},
    catalogTickers: [],
    lastKnownGood: null,
    timeoutMs: PROVIDER_BUDGET_MS,
  });
  if (!feed.ok) {
    console.error(`[muestras] ${assetClass} sin guardar:`, feed.errors.join(" · "));
    return { status: "failed", stage: "feed", error: feed.errors.join(" · ") };
  }

  const sources: Record<string, number> = {};
  for (const source of Object.values(feed.sourceByTicker)) sources[source] = (sources[source] ?? 0) + 1;
  const sample = buildEquitySample({
    date: getLatestSessionISO(now),
    at: now.toISOString(),
    session: isBondClass(assetClass) ? getMarketSessionAR(now) : getEquitySessionAR(now),
    sources,
    quotes: feed.quotes,
  });

  // Una lista idéntica a la última guardada no es una muestra nueva: o la rueda ya terminó, o la fuente está
  // congelada y serviría precios viejos con la hora de ahora.
  const previous = await readLastEquitySample(assetClass).catch((err: unknown) => {
    // Sin poder comparar se guarda igual: cada muestra es un campo nuevo y no pisa nada.
    console.warn(`[muestras] ${assetClass}: sin leer la muestra anterior:`, String(err));
    return null;
  });
  if (previous && isDeepStrictEqual(previous.rows, sample.rows)) {
    if (previous.date === sample.date && sample.session === "CLOSED") {
      return { status: "skipped", reason: "Rueda cerrada y sin cambios desde la última muestra" };
    }
    const error = `la fuente repite la muestra del ${previous.date}: precios congelados`;
    console.error(`[muestras] ${assetClass} sin guardar:`, error);
    return { status: "failed", stage: "feed", error };
  }

  try {
    const { sessions } = await writeEquitySample(assetClass, sample);
    const quotes = Object.values(feed.quotes);
    return {
      status: "saved",
      species: quotes.length,
      withBook: quotes.filter((q) => q.bid !== null || q.ask !== null).length,
      withVolume: quotes.filter((q) => (q.volume ?? 0) > 0).length,
      sources,
      bytes: Buffer.byteLength(JSON.stringify(sample)),
      sessions,
      // Una fuente que respondió en parte deja la muestra incompleta: se guarda igual y se dice.
      ...(feed.errors.length > 0 ? { warnings: feed.errors } : {}),
    };
  } catch (err) {
    console.error(`[muestras] ${assetClass} sin guardar:`, String(err));
    return { status: "failed", stage: "store", error: err instanceof Error ? err.message : String(err) };
  }
}
