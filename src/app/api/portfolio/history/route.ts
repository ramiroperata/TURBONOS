import { format, parseISO, subYears } from "date-fns";
import { NextResponse } from "next/server";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { getLatestSessionISO } from "@/lib/calendarAR";
import { isValidIsoDate } from "@/lib/isoDate";
import { HISTORY_MIN_DATE, MAX_HISTORY_KEYS, buildHistoryPayload, parseFeedKey } from "@/lib/portfolio/historyPayload";
import { bondNormals, fetchBondBars } from "@/lib/portfolio/bondTurnover";
import { loadHistoryBundle } from "@/lib/portfolio/priceHistory";
import { withRateLimit } from "@/lib/rateLimit";
import type { PortfolioHistoryResponse } from "@/types/portfolio";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const DEFAULT_YEARS = 3;

const defaultFrom = () => format(subYears(parseISO(getTodayBuenosAiresISO()), DEFAULT_YEARS), "yyyy-MM-dd");

async function handleGet(req: Request) {
  const params = new URL(req.url).searchParams;
  const fromParam = params.get("from");
  if (fromParam !== null && !isValidIsoDate(fromParam)) {
    return NextResponse.json({ error: "La fecha desde tiene que ser AAAA-MM-DD" }, { status: 400 });
  }
  const requested = [...new Set((params.get("keys") ?? "").split(",").map((k) => k.trim()).filter(Boolean))];
  const parsed = requested.map((raw) => ({ raw, key: parseFeedKey(raw)?.key ?? null }));
  const keys = [...new Set(parsed.flatMap(({ key }) => key ?? []))];
  const served = keys.slice(0, MAX_HISTORY_KEYS);
  const from = fromParam ?? defaultFrom();

  const latestSessionISO = getLatestSessionISO(new Date());
  const [{ histories, sessions, isPartial, ...series }, bars] = await Promise.all([loadHistoryBundle(served), fetchBondBars(served)]);
  const payload: PortfolioHistoryResponse = buildHistoryPayload({
    keys: served,
    fromISO: from < HISTORY_MIN_DATE ? HISTORY_MIN_DATE : from,
    histories,
    axis: sessions,
    latestSessionISO,
    ...series,
    updatedAt: new Date().toISOString(),
  });
  if (payload.dates.length === 0) {
    return NextResponse.json(
      { error: "La historia de precios no está disponible" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
  payload.normalTurnover = { ...payload.normalTurnover, ...bondNormals(served, { bars, sessions, fx: series.fx, latestSessionISO }) };
  payload.missing.push(...keys.slice(MAX_HISTORY_KEYS), ...parsed.flatMap(({ raw, key }) => (key === null ? [raw] : [])));

  if (isPartial) payload.isPartial = true;
  // Con algo faltante, caché corta: una caída breve de una fuente no debe durar horas.
  const cacheControl = isPartial
    ? "public, s-maxage=60, stale-while-revalidate=120"
    : "public, s-maxage=1800, stale-while-revalidate=3600";
  return NextResponse.json(payload, { headers: { "Cache-Control": cacheControl } });
}

/** Rate limit por IP: 30 consultas cada 60 s (ver src/lib/rateLimit.ts). */
export const GET = withRateLimit({ routeKey: "portfolio-history", limit: 30, windowSec: 60 }, handleGet);
