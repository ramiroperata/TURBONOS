import { format, subDays } from "date-fns";
import { NextResponse } from "next/server";
import rofexDefaultsData from "@/data/rofex_defaults.json";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { A3500_REVALIDATE_SEC } from "@/lib/bcraSeries";
import { isArgBusinessDay } from "@/lib/calendarAR";
import type { RofexApiResponse, RofexFutureQuote } from "@/types/turbonos";
import { withRateLimit } from "@/lib/rateLimit";

export const revalidate = 60;

const BCRA_A3500_URL = "https://api.bcra.gob.ar/estadisticas/v4.0/monetarias/5";
const MATBAROFEX_CLOSING_URL =
  "https://apicem.matbarofex.com.ar/api/v1/closing-prices";

const MONTH_MAP_ES: Record<string, number> = {
  ENE: 1,
  JAN: 1,
  FEB: 2,
  MAR: 3,
  ABR: 4,
  APR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  AGO: 8,
  AUG: 8,
  SEP: 9,
  SET: 9,
  OCT: 10,
  NOV: 11,
  DIC: 12,
  DEC: 12,
};

interface RofexDefaultsFile {
  spotA3500: { value: number; date: string };
  futures: RofexFutureQuote[];
}

function posOrNull(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 10000) / 10000 : null;
}

function lastBusinessDayOfMonthAR(year: number, month1To12: number): string {
  const lastDay = new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
  for (let d = lastDay; d >= 1; d--) {
    const iso = `${year}-${String(month1To12).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    if (isArgBusinessDay(iso)) return iso;
  }
  return `${year}-${String(month1To12).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
}

function inferMaturityFromSymbol(symbol: string): string | null {
  const m = symbol.toUpperCase().match(/DLR\/?([A-Z]{3})(\d{2,4})/);
  if (!m) return null;
  const month = MONTH_MAP_ES[m[1]];
  if (!month) return null;
  const yearNum = Number(m[2]);
  const year = yearNum < 100 ? 2000 + yearNum : yearNum;
  return lastBusinessDayOfMonthAR(year, month);
}

async function fetchSpotA3500(fallback: {
  value: number;
  date: string;
}): Promise<{ value: number; date: string }> {
  try {
    const todayBA = getTodayBuenosAiresISO();
    const desde = format(subDays(new Date(`${todayBA}T12:00:00`), 20), "yyyy-MM-dd");
    const url = `${BCRA_A3500_URL}?desde=${desde}&hasta=${todayBA}&limit=20`;
    const res = await fetch(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": "TURBONOS/1.0 (+https://turbonos.vercel.app)",
      },
      next: { revalidate: A3500_REVALIDATE_SEC },
      signal: AbortSignal.timeout(6000),
    });

    if (!res.ok) return fallback;
    const json = (await res.json()) as {
      results?: Array<{
        detalle?: Array<{ fecha?: string; valor?: number | string | null }>;
      }>;
    };
    const detalle = json.results?.[0]?.detalle;
    if (!Array.isArray(detalle) || detalle.length === 0) return fallback;

    const valid = detalle
      .map((row) => ({
        date: typeof row.fecha === "string" ? row.fecha.trim() : "",
        value: posOrNull(row.valor),
      }))
      .filter(
        (r): r is { date: string; value: number } =>
          /^\d{4}-\d{2}-\d{2}$/.test(r.date) && r.value !== null && r.date <= todayBA
      )
      .sort((a, b) => b.date.localeCompare(a.date));

    if (valid.length === 0) return fallback;
    return { value: valid[0].value, date: valid[0].date };
  } catch {
    return fallback;
  }
}

function normalizeMatbaRofexPayload(json: unknown): RofexFutureQuote[] {
  const rows: unknown[] = Array.isArray(json)
    ? json
    : json && typeof json === "object"
      ? Array.isArray((json as { data?: unknown }).data)
        ? ((json as { data: unknown[] }).data)
        : Array.isArray((json as { results?: unknown }).results)
          ? ((json as { results: unknown[] }).results)
          : []
      : [];

  const bySymbol = new Map<string, RofexFutureQuote>();

  for (const item of rows) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const rawSym = String(
      r.symbol ?? r.ticker ?? r.producto ?? r.instrument ?? r.contract ?? ""
    )
      .trim()
      .toUpperCase();

    if (!rawSym.startsWith("DLR")) continue;
    // Ignorar spreads/pases y opciones (ej. "DLR/ENE27 - DLR/FEB27" o "DLR/ENE27 C...")
    if (rawSym.includes(" - ") || /\s[CP]\d/.test(rawSym)) continue;

    const symMatch = rawSym.match(/^(DLR\/?[A-Z]{3}\d{2,4})/);
    if (!symMatch) continue;
    const symbol = symMatch[1].includes("/")
      ? symMatch[1]
      : `DLR/${symMatch[1].slice(3)}`;

    const rawMaturity = String(
      r.maturityDate ?? r.expiryDate ?? r.fechaVencimiento ?? ""
    ).slice(0, 10);
    const maturityDate = /^\d{4}-\d{2}-\d{2}$/.test(rawMaturity)
      ? rawMaturity
      : inferMaturityFromSymbol(symbol);
    if (!maturityDate) continue;

    const bid = posOrNull(r.bid ?? r.px_bid ?? r.compra);
    const ask = posOrNull(r.ask ?? r.px_ask ?? r.venta);
    const settlement = posOrNull(
      r.settlement ?? r.ajuste ?? r.cierre ?? r.close ?? r.precioAjuste
    );
    const last = posOrNull(r.last ?? r.ultimo ?? r.precio ?? r.c) ?? settlement;

    if (settlement === null && last === null) continue;

    const finalSettlement = settlement ?? last!;
    const finalLast = last ?? settlement!;

    bySymbol.set(symbol, {
      symbol,
      maturityDate,
      bid,
      ask,
      last: finalLast,
      settlement: finalSettlement,
    });
  }

  return Array.from(bySymbol.values()).sort((a, b) =>
    a.maturityDate.localeCompare(b.maturityDate)
  );
}

async function fetchMatbaRofexFutures(): Promise<RofexFutureQuote[] | null> {
  try {
    const res = await fetch(MATBAROFEX_CLOSING_URL, {
      headers: {
        Accept: "application/json",
        "User-Agent": "TURBONOS/1.0 (+https://turbonos.vercel.app)",
      },
      next: { revalidate: 60 },
      signal: AbortSignal.timeout(3500),
    });

    if (!res.ok) return null;
    const json: unknown = await res.json();
    const parsed = normalizeMatbaRofexPayload(json);
    return parsed.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

async function handleGet() {
  const defaults = rofexDefaultsData as RofexDefaultsFile;
  const [spotA3500, liveFutures] = await Promise.all([
    fetchSpotA3500(defaults.spotA3500),
    fetchMatbaRofexFutures(),
  ]);

  const payload: RofexApiResponse = {
    source: liveFutures ? "matbarofex" : "rofex_defaults",
    updatedAt: new Date().toISOString(),
    spotA3500,
    futures: liveFutures ?? defaults.futures,
  };

  return NextResponse.json(payload, {
    status: 200,
    headers: {
      "Cache-Control": "public, s-maxage=60, stale-while-revalidate=120",
    },
  });
}

/** Rate limit por IP: 30 consultas cada 60 s (ver src/lib/rateLimit.ts). */
export const GET = withRateLimit({ routeKey: "rofex", limit: 30, windowSec: 60 }, handleGet);
