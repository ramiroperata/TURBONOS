import { format, subDays } from "date-fns";
import { NextResponse } from "next/server";
import rofexDefaultsData from "@/data/rofex_defaults.json";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { BCRA_DAILY_REVALIDATE_SEC } from "@/lib/bcraSeries";
import {
  buildClosingPricesUrl,
  parseClosingPrices,
  ROFEX_REVALIDATE_SEC,
  spotOfSession,
  type MatbaRofexCurve,
} from "@/lib/matbaRofex";
import type { RofexApiResponse, RofexFutureQuote } from "@/types/turbonos";
import { withRateLimit } from "@/lib/rateLimit";

export const revalidate = 900;

const BCRA_A3500_URL = "https://api.bcra.gob.ar/estadisticas/v4.0/monetarias/5";
interface RofexDefaultsFile {
  _metadata: { asOfDate: string };
  spotA3500: { value: number; date: string };
  futures: RofexFutureQuote[];
}

function posOrNull(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 10000) / 10000 : null;
}

type Spot = { value: number; date: string };

/** Los últimos A3500, del más nuevo al más viejo. Si el BCRA no responde, solo el de respaldo. */
async function fetchSpotsA3500(fallback: Spot): Promise<Spot[]> {
  try {
    const todayBA = getTodayBuenosAiresISO();
    const desde = format(subDays(new Date(`${todayBA}T12:00:00`), 20), "yyyy-MM-dd");
    const url = `${BCRA_A3500_URL}?desde=${desde}&hasta=${todayBA}&limit=20`;
    const res = await fetch(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": "TURBONOS/1.0 (+https://turbonos.vercel.app)",
      },
      next: { revalidate: BCRA_DAILY_REVALIDATE_SEC },
      signal: AbortSignal.timeout(6000),
    });

    if (!res.ok) return [fallback];
    const json = (await res.json()) as {
      results?: Array<{
        detalle?: Array<{ fecha?: string; valor?: number | string | null }>;
      }>;
    };
    const detalle = json.results?.[0]?.detalle;
    if (!Array.isArray(detalle) || detalle.length === 0) return [fallback];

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

    if (valid.length === 0) return [fallback];
    return valid;
  } catch {
    return [fallback];
  }
}

async function fetchMatbaRofexCurve(): Promise<MatbaRofexCurve | null> {
  try {
    const todayBA = getTodayBuenosAiresISO();
    const res = await fetch(buildClosingPricesUrl(todayBA), {
      headers: {
        Accept: "application/json",
        "User-Agent": "TURBONOS/1.0 (+https://turbonos.vercel.app)",
      },
      next: { revalidate: ROFEX_REVALIDATE_SEC },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) {
      console.warn(`[rofex] Matba Rofex respondió ${res.status}: se usa la curva de respaldo`);
      return null;
    }
    const curve = parseClosingPrices(await res.json(), todayBA);
    if (!curve) console.warn("[rofex] Matba Rofex sin cierres DLR utilizables: se usa la curva de respaldo");
    return curve;
  } catch (err) {
    console.warn("[rofex] Falló la consulta a Matba Rofex: se usa la curva de respaldo", err);
    return null;
  }
}

async function handleGet() {
  const defaults = rofexDefaultsData as RofexDefaultsFile;
  const [spots, liveCurve] = await Promise.all([
    fetchSpotsA3500(defaults.spotA3500),
    fetchMatbaRofexCurve(),
  ]);

  const futuresDate = liveCurve?.date ?? defaults._metadata.asOfDate;
  const session = liveCurve?.session;
  const payload: RofexApiResponse = {
    source: liveCurve ? "matbarofex" : "rofex_defaults",
    updatedAt: new Date().toISOString(),
    spotA3500: spots[0],
    futuresDate,
    // La curva de respaldo trae el A3500 de su propia rueda.
    futuresSpot: (liveCurve && spotOfSession(spots, futuresDate)) ?? defaults.spotA3500,
    futures: liveCurve?.futures ?? defaults.futures,
    ...(session && { session: { ...session, previousSpot: session.previousDate ? spotOfSession(spots, session.previousDate) : null } }),
  };

  return NextResponse.json(payload, {
    status: 200,
    headers: {
      "Cache-Control": liveCurve
        ? `public, s-maxage=${ROFEX_REVALIDATE_SEC}, stale-while-revalidate=120`
        : "public, s-maxage=60, stale-while-revalidate=120",
    },
  });
}

/** Rate limit por IP: 30 consultas cada 60 s (ver src/lib/rateLimit.ts). */
export const GET = withRateLimit({ routeKey: "rofex", limit: 30, windowSec: 60 }, handleGet);
